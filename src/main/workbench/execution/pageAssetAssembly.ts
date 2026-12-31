import { z } from 'zod'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolCall, ToolResult } from '../../../shared/workbench/tools'
import { imageResultReference, imageResultRewriter, imageResultSpans, type ResultImageReader } from '../images/imageResultSources'

const id = z.string().regex(/^(?!.*\.\.)[\p{L}\p{N}_][\p{L}\p{N}_.:@-]*$/u)
const text = z.string().trim().min(1)
function resultHandle(value: string) {
  const handle = imageResultReference(value)
  return handle && !/[\s/\\"'<>]|\.\./.test(handle) ? handle : undefined
}
export const pageAssetSlotSchema = z.object({
  id, role: z.enum(['background', 'character']),
  ref: text.refine(resultHandle).optional(),
  selector: text.optional(), source: text.optional(), prompt: text.optional(),
  referenceSlots: z.array(id).optional(), fallback: z.string().trim().optional(),
  jobId: text.optional(), operationId: text.optional(),
}).refine(slot => !!(slot.source || slot.prompt || slot.jobId || slot.operationId), '需要已有图片、生成描述或原作业号')

export type PageAssetSlot = z.infer<typeof pageAssetSlotSchema>
type Slot = PageAssetSlot & { ref: string }
type Job = {
  status?: string; stopped?: boolean; job?: string; jobId?: string; operationId?: string
  references?: string[]
  htmlSource?: string; resources?: { htmlSource?: string; resource?: string; source?: string }[]
  failure?: { message?: string }
}
type Failure = 'failed' | 'unknown' | 'unauthorized' | 'blocked'
export interface PageAssetState {
  id: string; role: Slot['role']; ref: string; status: 'ready' | 'degraded' | 'stale-dropped' | Failure
  operationId?: string; jobId?: string; source?: string; inlined: boolean; applied: boolean
  degraded: boolean; degradedFrom?: Failure; error?: string; blockedBy?: string[]
}

export interface PageAssetOptions {
  maxConcurrency?: number
  canEdit?: boolean
  authorizedSources?: ReadonlySet<string> | ((source: string) => boolean | Promise<boolean>)
  existingJobs?: Readonly<Record<string, Job>> | ReadonlyMap<string, Job>
  isAuthorized?: () => boolean
  initialRevision?: number | string
  checkCurrent?: (initialRevision?: number | string) => boolean | Promise<boolean>
  onSlotState?: (state: PageAssetState) => void
}

type AssemblyOptions = PageAssetOptions & {
  content: string; slots: readonly PageAssetSlot[]; illustration?: string; canGenerate: boolean; signal?: AbortSignal
  runTool: (id: string, call: ModelToolCall) => Promise<{ result?: ToolResult; callId?: string; notInvokedReason?: string }>
}

const reference = (slot: PageAssetSlot) => slot.ref ?? 'cw-result:' + slot.id

/** Only actual image URL positions can authorize work. The selector documents the intended location. */
export function normalizePageAssets(content: string, illustration?: string, assets?: readonly PageAssetSlot[]) {
  const legacyArtworkOnly = !assets?.length
  const slots: Slot[] = []
  if (!illustration && legacyArtworkOnly) return { slots, legacyArtworkOnly, artworkAlias: undefined }
  const used = new Set(imageResultSpans(content, 'html').map(s => s.resource))
  const refs = new Set<string>()
  const ids = new Set<string>()
  const explicit = new Set(assets?.flatMap(slot => slot.ref ? [imageResultReference(slot.ref)] : []))
  const legacyRef = illustration && used.has('artwork') && !explicit.has('artwork')
  for (const slot of assets ?? []) {
    if (!slot.ref && explicit.has(slot.id)) continue
    let ref = reference(slot)
    if (legacyRef && slot.id === 'artwork' && !used.has(imageResultReference(ref)!)) ref = 'cw-result:artwork'
    const key = imageResultReference(ref)!
    if (!used.has(key) || refs.has(key) || ids.has(slot.id)) continue
    slots.push({ ...slot, ref })
    ids.add(slot.id)
    refs.add(key)
  }
  // An unclaimed legacy URL may share the one artwork slot. Resolve that alias
  // before any requests start, never by writing a second key on completion.
  const artwork = legacyRef && slots.find(slot => slot.id === 'artwork')
  if (legacyRef && !artwork)
    slots.push({ id: 'artwork', role: 'background', ref: 'cw-result:artwork', prompt: illustration })
  return { slots, legacyArtworkOnly, artworkAlias: artwork && !refs.has('artwork') ? imageResultReference(artwork.ref) : undefined }
}

/** The workspace reader verifies ownership and readiness. The actual writer still expands handles locally. */
export function pageSourceAuthority(read: ResultImageReader) {
  return async (value: string) => {
    const resource = imageResultReference(value)
    return !!resource && !!(await read(resource))?.bytes.length
  }
}

export function dropPageAssets(assets: PageAssetState[]) {
  return assets.map(state => state.applied
    ? { ...state, status: 'stale-dropped' as const, applied: false, inlined: false } : state)
}

/** Host handles are expanded after assembly. Only the saved source proves that expansion. */
export function assetFacts(assets: PageAssetState[], draft?: { inlined: boolean; missing: string[] }) {
  return assets.map(slot => {
    const { source } = slot
    if (!slot.applied || !source) return slot
    if (/^data:/i.test(source)) return { ...slot, source: source.split(/[;,]/, 1)[0] }
    if (!imageResultReference(source)) return slot
    if (draft?.missing.includes(source))
      return { ...slot, status: 'failed', applied: false, inlined: false, error: '保存时图片句柄未解析' }
    return { ...slot, inlined: !!draft?.inlined }
  })
}

function localSource(value: string) {
  if (/^data:image\/[\w+.-]+(?:;[\w=.-]+)*,[^\s"'<>]+$/i.test(value)) return true
  if (!value || /[\x00-\x1f"'<>\\()]/.test(value)) return false
  if (resultHandle(value)) return true
  try {
    let path = value.trim()
    for (let i = 0; i < 3; i++) {
      const decoded = decodeURIComponent(path).trim()
      if (decoded === path) break
      path = decoded
    }
    return !!path && !/[\x00-\x1f"'<>\\():?#]|^\/|(?:^|\/)\.\.(?:\/|$)|%[0-9a-f]{2}/i.test(path)
  } catch { return false }
}

const operationForJob = (jobId?: string) => jobId?.startsWith('image-') ? jobId.slice(6) || undefined : undefined

// Preserve the combined receipt lookup for callers inspecting jobs. Assembly
// must distinguish a local slot name from another page's explicit job key.
class RecoveredPageJobs extends Map<string, Job> {
  constructor(readonly byIdentity: Map<string, Job>, readonly bySlot: Map<string, Job>,
    readonly requests: Map<string, PageAssetSlot>) {
    super([...byIdentity, ...bySlot])
  }
}

function pageFacts(parent?: ExecutionToolRecord) {
  return parent?.result?.kind === 'read'
    ? parent.result.data as { savedPage?: string | null; missing?: string[]; assets?: PageAssetState[] } : undefined
}

function isPageAssetParent(tool: ExecutionToolRecord) {
  return tool.call.name === 'html.create'
    && !(tool.result?.kind === 'error' && tool.result.code === 'invalid-tool-arguments')
}

/** The latest page owns the slot names. Earlier children and subsequent
 * status reads supply job receipts, never additional aliases for that page. */
export function recoverPageAssetJobs(tools: readonly ExecutionToolRecord[], parentCallId: string,
  inherited: readonly ExecutionToolRecord[] = []) {
  const jobs = new Map<string, Job>()
  const slots = new Map<string, Pick<Job, 'jobId' | 'operationId'>>()
  const prompts = new Map<string, string>()
  const prior = inherited.findLast(isPageAssetParent)
  const returned = tools.findLast(tool => tool.callId === parentCallId && tool.state === 'returned' && isPageAssetParent(tool))
  const parent = returned ?? prior
  const facts = pageFacts(parent)
  const dropped = facts?.savedPage === null || facts?.assets?.some(slot => slot.status === 'stale-dropped')
  const requests = new Map<string, PageAssetSlot>()
  if (!dropped) {
    const input = parent?.call.input as { content?: string; illustration?: string; assets?: unknown } | undefined
    const assets: PageAssetSlot[] = []
    if (Array.isArray(input?.assets)) for (const asset of input.assets) {
      const parsed = pageAssetSlotSchema.safeParse(asset)
      if (parsed.success) assets.push(parsed.data)
    }
    const inputs = input?.content ? normalizePageAssets(input.content, input.illustration, assets).slots : assets
    for (const slot of inputs) requests.set(slot.id, slot)
    for (const { id, jobId, operationId, status } of facts?.assets ?? []) {
      if (jobId || operationId || status === 'unknown') slots.set(id, { jobId, operationId })
    }
  }
  const oldPrefix = prior && prior.callId + ':art'
  for (const [records, prefix] of [[inherited, oldPrefix], [tools, parentCallId + ':art']] as const) for (const tool of records) {
    if (!['image.generate', 'image.edit', 'image.status'].includes(tool.call.name)
      || tool.notInvokedReason || tool.state !== 'returned') continue
    const result = tool.result
    if (result?.kind !== 'read' && result?.kind !== 'error') continue
    // Use direct children only when interruption left no parent asset facts.
    const slot = dropped || facts?.assets || tool.origin !== 'host' ? undefined
      : !prefix ? /:art:(.+)$/.exec(tool.callId)?.[1]
      : tool.callId === prefix ? 'artwork'
      : tool.callId.startsWith(prefix + ':') ? tool.callId.slice(prefix.length + 1) : undefined
    const data = result.data as Job | undefined
    const queried = tool.call.name === 'image.status' ? (tool.call.input as { job?: string })?.job : undefined
    const jobId = data?.jobId ?? data?.job ?? queried ?? (data?.operationId && 'image-' + data.operationId)
    if (!jobId) {
      // Older interrupted receipts may have no host identity. Keep the slot
      // unresolved without treating its call ID as permission to try again.
      if (slot && result.kind === 'error' && result.code === 'tool-outcome-unknown') slots.set(slot, {})
      continue
    }
    if (queried && jobId !== queried) continue
    const previous = jobs.get(jobId)
    const operationId = data?.operationId ?? previous?.operationId ?? operationForJob(jobId)
    if (previous?.operationId && previous.operationId !== operationId) continue
    const input = tool.call.input as { prompt?: string; references?: string[] }
    if (data?.status || !previous) {
      const references = tool.call.name === 'image.edit' ? input?.references : previous?.references
      const job = { ...data, jobId, operationId, references }
      jobs.set(jobId, job)
      if (operationId) jobs.set(operationId, job)
    }
    if (input?.prompt) prompts.set(jobId, input.prompt)
    if (slot) slots.set(slot, { jobId })
  }
  const bySlot = new Map<string, Job>()
  for (const [slot, identity] of slots) {
    const key = identity.jobId ?? identity.operationId
    const job = (key ? jobs.get(key) : undefined) ?? identity
    bySlot.set(slot, job)
    const request = requests.get(slot)
    if (request && !request.prompt && job.jobId) requests.set(slot, { ...request, prompt: prompts.get(job.jobId) })
  }
  return new RecoveredPageJobs(jobs, bySlot, requests)
}

/** Keep the original parent alongside the authorized receipts. An explicit
 * job can still be read after the page's implicit bindings were discarded. */
export function unfinishedPageAssetTools(tools: readonly ExecutionToolRecord[]) {
  const latest = tools.findLast(tool => tool.call.name === 'html.create')
  const parent = tools.findLast(isPageAssetParent)
  const hasAssets = (tool?: ExecutionToolRecord) => Array.isArray((tool?.call.input as { assets?: unknown[] } | undefined)?.assets)
    && (tool!.call.input as { assets: unknown[] }).assets.length > 0
  const latestRejected = !!latest && latest !== parent && hasAssets(latest)
  // With only a rejection (even after a completed page), ThinExecutionEngine needs a receipt to offer html.create on resume.
  // It has no children to inherit and is never a recovery parent.
  if (!parent) return latestRejected ? [latest] : []
  const facts = pageFacts(parent)
  const unfinished = hasAssets(parent) && !(facts?.savedPage && !facts.missing?.length)
  if (!unfinished) return latestRejected ? [latest] : []
  return tools.filter(tool => tool === parent || tool.origin === 'host' && tool.call.name.startsWith('image.'))
}

function findJob(jobs: PageAssetOptions['existingJobs'], slot: Slot) {
  if (!jobs) return
  if (jobs instanceof RecoveredPageJobs && !slot.jobId && !slot.operationId) {
    const request = jobs.requests.get(slot.id)
    if (request && (request.role !== slot.role || request.prompt?.trim() !== slot.prompt
      || Boolean(request.referenceSlots?.length) !== Boolean(slot.referenceSlots?.length))) return
  }
  const index = jobs instanceof RecoveredPageJobs ? slot.jobId || slot.operationId ? jobs.byIdentity : jobs.bySlot : jobs
  const lookup = (key: string) => 'get' in index && typeof index.get === 'function'
    ? index.get(key) : Object.hasOwn(index, key) ? (index as Readonly<Record<string, Job>>)[key] : undefined
  return (slot.jobId ? lookup(slot.jobId) : undefined) ?? (slot.operationId ? lookup(slot.operationId) : undefined)
    ?? (!slot.source && !slot.jobId && !slot.operationId ? lookup(slot.id) : undefined)
}

// Mark the cycle itself, leaving its consumers to report their specific blocked inputs.
function dependencyErrors(slots: Slot[]) {
  const byId = new Map(slots.map(s => [s.id, s]))
  const errors = new Map<string, string>(), seen = new Set<string>(), path: string[] = []
  function visit(slot: Slot) {
    if (seen.has(slot.id)) return
    const start = path.indexOf(slot.id)
    if (start >= 0) {
      const cycle = path.slice(start)
      for (const name of cycle) errors.set(name, '循环依赖：' + [...cycle, slot.id].join(' → '))
      return
    }
    path.push(slot.id)
    for (const name of slot.referenceSlots ?? []) {
      const parent = byId.get(name)
      if (!parent) errors.set(slot.id, '未知上游槽：' + name)
      else visit(parent)
    }
    path.pop()
    seen.add(slot.id)
  }
  for (const slot of slots) visit(slot)
  return errors
}

export async function pageAssetsCurrent(options?: PageAssetOptions, signal?: AbortSignal) {
  if (signal?.aborted) return false
  const current = await options?.checkCurrent?.(options.initialRevision)
  return current !== false && !signal?.aborted && options?.isAuthorized?.() !== false
}

export async function assemblePageAssets(options: AssemblyOptions) {
  const { content, signal, canGenerate, authorizedSources, maxConcurrency = 2 } = options
  if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1) throw new RangeError('素材并发上限必须是正整数')
  const { slots, legacyArtworkOnly, artworkAlias } = normalizePageAssets(content, options.illustration, options.slots)
  const errors = dependencyErrors(slots)
  const states = new Map<string, PageAssetState>()
  const sources = new Map<string, string>(), handles = new Map<string, string>()
  let interrupted = false

  async function current() {
    if (!interrupted && !await pageAssetsCurrent(options, signal)) interrupted = true
    return !interrupted
  }
  async function admitted(value: string) {
    if (!localSource(value)) return false
    try {
      return typeof authorizedSources === 'function' ? await authorizedSources(value) : !!authorizedSources?.has(value)
    } catch { return false }
  }
  function finish(state: PageAssetState) {
    states.set(state.id, state)
    options.onSlotState?.(state)
  }

  async function run(slot: Slot) {
    const { id, role, ref, prompt, source, fallback, referenceSlots = [] } = slot
    const blocked = referenceSlots.filter(key => !handles.has(key))
    const references = blocked.length ? [] : referenceSlots.map(key => handles.get(key)!)
    let prior = findJob(options.existingJobs, slot)
    if (!slot.jobId && !slot.operationId && references.length && (prior?.status === 'ready' || prior?.status === 'failed') && !prior.stopped) {
      // Slot names can change across pages. A recovered edit needs the same ordered resource handles.
      const canReuse = prior.references ? JSON.stringify(prior.references) === JSON.stringify(references)
        : !(options.existingJobs instanceof RecoveredPageJobs)
      if (!canReuse) prior = undefined
    }
    const priorJob = prior?.jobId ?? prior?.job
    const operationId = slot.operationId ?? prior?.operationId
    // HostToolServices derives the durable job key from the original operation.
    // A known operation without its receipt must never become a new paid request.
    const jobId = slot.jobId ?? priorJob ?? (operationId && 'image-' + operationId)
    const state: PageAssetState = { id, role, ref, status: 'failed', applied: false, inlined: false, degraded: false,
      jobId, operationId: operationId ?? operationForJob(jobId) }
    function stale() {
      interrupted = true
      finish({ ...state, status: 'stale-dropped', applied: false, error: '已停止、授权失效或页面已变更' })
    }
    function use(url: string, handle?: string) {
      sources.set(imageResultReference(ref)!, url)
      handles.set(id, handle ?? imageResultReference(url) ?? url)
      finish({ ...state, status: state.degraded ? 'degraded' : 'ready', applied: true,
        inlined: /^data:/i.test(url), source: url })
    }
    async function fail(status: Failure, error: string) {
      state.status = status
      state.error = error
      if (fallback && await admitted(fallback)) {
        if (!await current()) return stale()
        state.degraded = true
        state.degradedFrom = status
        return use(fallback)
      }
      finish(state)
    }
    if (!await current()) return stale()
    if (slot.operationId && slot.jobId && slot.jobId !== 'image-' + slot.operationId
      && !(priorJob === slot.jobId && prior?.operationId === slot.operationId))
      return fail('unknown', '操作号与原作业号不符')
    if (priorJob && slot.jobId && slot.jobId !== priorJob
      || slot.operationId && (priorJob || prior?.operationId) && slot.operationId !== (prior?.operationId ?? operationForJob(priorJob)))
      return fail('unknown', '原作业号与槽位不符')
    if (prior?.stopped || prior?.status === 'stopped') return stale()
    if (errors.has(id)) return fail('failed', errors.get(id)!)
    if (blocked.length) {
      state.blockedBy = blocked
      return fail('blocked', '上游图片未就绪：' + blocked.join('、'))
    }
    const recovering = !!prior || !!state.jobId
    let job = prior
    if (!recovering && source) {
      if (!await admitted(source)) return fail('unauthorized', '已有图片不可用或不在授权范围')
      if (!await current()) return stale()
      return use(source)
    }
    if (!recovering || !prior || ['unknown', 'running', 'preparing'].includes(prior.status ?? 'unknown')
      || prior.status === 'ready' && !prior.htmlSource && !prior.resources?.[0]?.htmlSource) {
      if (recovering && !state.jobId) return fail('unknown', '缺少原作业号，未重发')
      if (!recovering && (!prompt || !canGenerate || referenceSlots.length && options.canEdit === false))
        return fail('unauthorized', '未启用生图或改图。未发起请求。')
      const call: ModelToolCall = recovering ? { name: 'image.status', input: { job: state.jobId } }
        : referenceSlots.length ? { name: 'image.edit', input: { prompt, references } }
          : { name: 'image.generate', input: { prompt } }
      const step = legacyArtworkOnly ? 'art' : 'art:' + id
      let receipt: Awaited<ReturnType<AssemblyOptions['runTool']>>
      try {
        receipt = await options.runTool(step, call)
      } catch (error) {
        if (!await current() || error instanceof Error && error.name === 'AbortError') return stale()
        return fail('unknown', error instanceof Error ? error.message : '图片作业回执未知')
      }
      const { result } = receipt
      job = result?.kind === 'read' || result?.kind === 'error' ? result.data as Job | undefined : undefined
      const returned = job?.jobId ?? job?.job
      state.jobId ??= returned
      state.operationId ??= job?.operationId ?? operationForJob(state.jobId)
      if (!await current() || receipt.notInvokedReason === 'steering'
        || result?.kind === 'error' && (result.code === 'run-stopped' || result.code === 'steering')) return stale()
      if (result?.kind === 'error' && result.code === 'user-denied') {
        if (legacyArtworkOnly) return stale()
        return finish({ ...state, status: 'unauthorized', error: result.message })
      }
      if (job?.stopped || ['not-started', 'stopped', 'steering', 'cancelled'].includes(job?.status ?? '')) return stale()
      if (returned && returned !== state.jobId || job?.operationId && job.operationId !== state.operationId)
        return fail('unknown', '回执作业号与原作业不符')
      if (!result) return fail('unknown', '图片作业回执未知')
      if (result.kind === 'error') return fail(recovering || result.code === 'tool-outcome-unknown' ? 'unknown' : 'failed', result.message)
    }
    const image = job?.resources?.[0]
    const url = job?.htmlSource ?? image?.htmlSource
    if (!job?.stopped && (!job?.status || job.status === 'ready') && url && localSource(url))
      return use(url, image?.resource ?? image?.source)
    const unknown = recovering && job?.status !== 'failed' || ['unknown', 'preparing', 'running'].includes(job?.status ?? '')
    const reason = job?.status === 'ready' ? '回执缺少可用的图片地址' : job?.status
    return fail(unknown ? 'unknown' : 'failed', job?.failure?.message ?? reason ?? '未取得可用图片')
  }

  const pending = new Set(slots), running = new Set<Promise<void>>()
  while (pending.size || running.size) {
    for (const slot of pending) {
      if (running.size >= maxConcurrency) break
      if (!interrupted && !errors.has(slot.id) && slot.referenceSlots?.some(key => !states.has(key))) continue
      pending.delete(slot)
      const task = run(slot).finally(() => running.delete(task))
      running.add(task)
    }
    if (running.size) await Promise.race(running)
  }
  const rewritten = !interrupted && sources.size
    ? await imageResultRewriter(async resource => sources.get(resource === 'artwork' && artworkAlias ? artworkAlias : resource))(content, 'html') : content
  const applied = await current()
  const ordered = slots.map(slot => states.get(slot.id)!)
  const assets = applied ? ordered : dropPageAssets(ordered)
  const missing = assets.filter(s => !s.applied).map(s => s.ref)
  if (artworkAlias && !sources.has(artworkAlias)) missing.push('cw-result:artwork')
  return { content: applied ? rewritten : content, assets, applied, legacyArtworkOnly, missing }
}
