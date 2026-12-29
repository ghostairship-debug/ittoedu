import path from 'node:path'
import { imageDirectoryEntries } from '../../../core/htmlImport/resourceMedia'
import type { ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import { committedFact, persistedFilePath, savedFilePath, saveFact } from '../../../core/tools/modelToolResult'
import { plannedWorkflowProduct, workflowTaskIdentity } from '../../../core/tools/WorkflowIntent'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ToolResult } from '../../../shared/workbench/tools'
import { analyzeHtmlResources } from '../htmlImport/htmlResourceAnalysis'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'
import { imageResultReference, imageResultSpans } from '../images/imageResultSources'
import type { HtmlActionObservation } from '../observation/HtmlActionService'
import { collectPageFiles, missingDiskReferences } from './directHtml'

export type PageIdentity = NonNullable<ExecutionToolRecord['hostExpectedDocument']>
export interface CurrentPage {
  path: string
  identity: PageIdentity
  source: string
  dirty: boolean
}

export interface EffectivePageDraft {
  callId: string
  path: string
  identity?: PageIdentity
  source: string
  receipt?: ToolResult
  inlined: boolean
  missing: string[]
  syntaxErrors?: string[]
  failedImages?: string[]
  status: 'verified' | 'unresolved' | 'stale' | 'unverified'
}

// One per ActiveRun. The journal only gets the small projection below.
export class EffectivePageDraftStore {
  private readonly writes = new Map<string, EffectivePageDraft>()
  get(callId: string) { return this.writes.get(callId) }
  remember(draft: EffectivePageDraft) { this.writes.set(draft.callId, draft) }
}

export function draftMetadata({ callId, path, identity, inlined, missing, failedImages, status }: EffectivePageDraft) {
  return { callId, path, identity, inlined, missing: [...new Set([...missing, ...failedImages ?? []])], status }
}

export function pageIdentity(id?: Partial<PageIdentity>): PageIdentity | undefined {
  if (id?.documentId && id.epoch && typeof id.revision === 'number' && Number.isSafeInteger(id.revision) && id.revision >= 0)
    return { documentId: id.documentId, epoch: id.epoch, revision: id.revision }
}

function sameVersion(a: PageIdentity, b: PageIdentity) {
  return a.documentId === b.documentId && a.epoch === b.epoch && a.revision === b.revision
}

type Evidence = { identity?: Partial<PageIdentity>; path?: string; dirty?: boolean; source?: string }

export function verifyEffectiveDraftIdentity(draft: Pick<EffectivePageDraft, 'identity' | 'path' | 'source'>, actual?: Evidence) {
  const id = pageIdentity(draft.identity)
  const seen = pageIdentity(actual?.identity)
  if (actual?.dirty || actual?.path !== undefined && path.relative(draft.path, actual.path)
    || actual?.source !== undefined && draft.source !== actual.source
    || id && seen && !sameVersion(id, seen)) return 'stale'
  return id && seen ? 'verified' : 'unverified'
}

export function missingPageResources(source: string, missing: readonly string[] = []) {
  const unresolved = new Set(missing)
  const spans = imageResultSpans(source, 'html', undefined, value => unresolved.add(value))
  for (const { value } of spans) unresolved.add(value)
  return [...unresolved]
}

/** The submitted HTML is a fallback. Only a clean, source-matched original can
 * supply an absent write identity. A preview cannot establish it by itself. */
export function resolveEffectivePageDraft(input: {
  store?: EffectivePageDraftStore; callId: string; path: string; source: string; receipt?: ToolResult
  identity?: PageIdentity; inlined?: boolean; missing?: string[]; syntaxErrors?: string[]; current?: CurrentPage; submitted?: boolean
}) {
  const { store, callId, current } = input
  const known = store?.get(callId)
  const receipt = known?.receipt ?? input.receipt
  const data = receipt?.kind === 'read' ? receipt.data as Evidence & Partial<PageIdentity> & { missing?: string[]; syntaxErrors?: string[] } : undefined
  const written = pageIdentity(data?.identity ?? data)
  const identity = known?.identity ?? pageIdentity(input.identity) ?? written
  const source = data?.source ?? input.source
  const save = saveFact('file.save', receipt)
  const registered = save?.missing
  const syntaxErrors = known?.syntaxErrors ?? input.syntaxErrors ?? (save ? (save.syntaxErrors ?? (save.missing !== undefined ? [] : undefined)) : data?.syntaxErrors)
  const draft: EffectivePageDraft = known ?? {
    callId, path: data?.path ?? input.path, identity, receipt, source,
    inlined: !!input.inlined,
    status: identity ? 'verified' : 'unresolved',
    missing: registered ? [...new Set([...registered, ...input.missing ?? []])]
      : missingPageResources(source, [...input.missing ?? [], ...data?.missing ?? []]),
    ...(syntaxErrors !== undefined ? { syntaxErrors } : {}),
  }
  if (data?.dirty || path.relative(draft.path, input.path)
    || written && verifyEffectiveDraftIdentity(draft, { identity: written }) === 'stale') draft.status = 'stale'
  if (current && draft.status !== 'stale') {
    if (!known && input.submitted && data?.source === undefined && current.source !== source
      && verifyEffectiveDraftIdentity(draft, { ...current, source: undefined }) === 'verified') draft.status = 'unverified'
    else if (verifyEffectiveDraftIdentity(draft, current) === 'stale') draft.status = 'stale'
    else if (!draft.identity && pageIdentity(current.identity)) {
      draft.identity = pageIdentity(current.identity)
      draft.status = 'verified'
    }
  }
  store?.remember(draft)
  return draft
}

async function analyzePageSource(root: ExecutionRunRecord['input']['workspaceRoot'], file: string, source: string) {
  const collected = await collectPageFiles(source, [], undefined, false)
  const absent = collected.missing.length ? await missingDiskReferences(root, file, collected.missing) : []
  return { missing: absent, syntaxErrors: collected.syntaxErrors ?? [] }
}

export async function savedPageAnalysis(root: string, file: string, source: string) {
  const { missing, syntaxErrors } = await analyzePageSource(root, file, source)
  return { missing: missingPageResources(source, missing), syntaxErrors }
}

export async function savedPageMissing(root: string, file: string, source: string) {
  return (await savedPageAnalysis(root, file, source)).missing
}

export type PageRun = Pick<ExecutionRunRecord, 'workflow'> & {
  input: Pick<ExecutionRunRecord['input'], 'workspaceRoot'>
  tools: readonly ExecutionToolRecord[]
}

/** Keep the original ordered publication receipts, including their versions.
 * A saved script can be linked to a page even when it is not a final output. */
export function workflowFileSaves({ workflow, tools, input: { workspaceRoot: root } }: PageRun, terminalHtml = false): ExecutionToolRecord[] {
  if (!root || workflow?.status !== 'completed') return []
  const requested = new Set<string>()
  for (const tool of tools) {
    if (tool.origin || tool.call.name !== 'workflow' || tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    const files = (tool.call.input as { files?: { path: string }[] } | null)?.files
    if (!Array.isArray(files)) continue
    for (const file of files) {
      const name = typeof file?.path === 'string' && file.path.trim()
      if (name && (!terminalHtml || /\.html?$/i.test(name))) requested.add(workflowTaskIdentity(name))
    }
  }
  if (!requested.size) return []
  const consumed = terminalHtml && new Set(workflow.definition.nodes.flatMap(node => node.needs ?? []))
  const publications = new Map<string, string>()
  for (const node of workflow.definition.nodes) {
    const save = workflow.nodes[node.id]
    if (!node.needs?.[0] || !requested.has(node.needs[0]) || consumed && consumed.has(node.id)
      || save?.status !== 'succeeded' || !save.callId) continue
    const product = plannedWorkflowProduct(workflow.definition, node)
    if (product) publications.set(save.callId, path.resolve(root, product.file))
  }
  return tools.filter(tool => {
    const target = publications.get(tool.callId)
    if (!target || tool.origin !== 'host' || tool.state !== 'returned') return false
    const saved = savedFilePath(tool)
    return !!saved && !path.relative(target, saved)
  })
}

/** Intermediate pages remain sources and do not open as additional entries. */
export function workflowPageSaves(run: PageRun) {
  return workflowFileSaves(run, true)
}

/** An edit in an open editor has an applied document receipt, not a disk save.
 * Only a confirmed effect can prompt a refresh. The requested path alone can't. */
function changedFile(tool: ExecutionToolRecord, currentPath?: (documentId: string) => string | undefined) {
  const { call, result } = tool
  if (tool.state !== 'returned' || !['file.write', 'file.patch', 'file.save'].includes(call.name)) return
  const data = result?.kind === 'read' ? result.data as { path?: string; status?: string } : undefined
  if (data?.status === 'unchanged') return
  const applied = committedFact(call.name, result)
  if (applied?.status === 'unchanged') return
  if (applied) return data?.path ?? currentPath?.(applied.documentId)
  return persistedFilePath(tool)
}

/** Intersect the live import closure with actual writes. A late asset can
 * complete the same directory reference as an offline export without
 * enumerating that directory or opening arbitrary workspace files. */
export async function referencedPageFiles(html: string, base: string,
  read: (file: string) => Promise<string | undefined> | undefined, candidates: Iterable<string>, firstOnly = false,
  siblingFiles?: ReadonlyMap<string, Uint8Array>) {
  const available = new Map(Array.from(candidates, file => [normalizeWorkspacePath(file), file] as const))
  const linked = new Set<string>()
  const link = (key: string) => {
    const file = available.get(key)
    if (file) linked.add(file)
  }
  const closure = await captureHtmlClosure({ html, portableData: true, siblingFiles,
    extractResources: async input => {
      const result = await analyzeHtmlResources(input)
      for (const name of result.localReferences) link(normalizeWorkspacePath(path.resolve(base, name)))
      for (const { code, reference } of result.diagnostics) {
        if (code !== 'missing-relative-directory' || !reference) continue
        const directory = normalizeWorkspacePath(path.resolve(base, reference))
        for (const image of imageDirectoryEntries(available.keys(), directory, reference)) link(image.path)
      }
      return result
    },
    readRelative: async name => {
      if ((firstOnly && linked.size || linked.size === available.size)
        || !/\.(?:css|[cm]?[jt]s|[jt]sx|html?)$/i.test(name)) return
      const file = path.resolve(base, name)
      if (!isInsideRoot(base, file)) return
      const source = await read(file)
      return source === undefined ? undefined : new TextEncoder().encode(source)
    } })
  return { linked, complete: !closure.diagnostics.some(d => d.level !== 'info') }
}

/** Select a preview, never a delivery target. Follow the same local references
 * as preview/export, including links introduced by an open, unsaved script.
 * Missing files remain observable; they don't gate a usable first draft. */
export async function assembledPage(record: ExecutionRunRecord, drafts: EffectivePageDraftStore, batch: ExecutionToolRecord[],
  readSource?: (file: string) => Promise<string | undefined>,
  currentPath?: (documentId: string, expected?: { epoch: string; bindingVersion: number }) => string | undefined,
  requestedEntry?: string) {
  const root = record.input.workspaceRoot
  if (!root) return
  const key = (file: string) => normalizeWorkspacePath(path.resolve(root, file))
  const changed = new Map<string, number>()
  const observed = new Map<string, number>()
  for (const [index, tool] of batch.entries()) {
    const file = changedFile(tool, currentPath)
    if (file) changed.set(key(file), index)
    // Saving a just-observed edit changes its persistence, not its content.
    // Keep the write for other pages that may depend on this one.
    if (file && tool.call.name === 'file.save') {
      const saved = saveFact(tool.call.name, tool.result)
      const prior = record.tools[record.tools.indexOf(tool) - 1]
      if (saved && prior?.call.name === 'view.observe' && prior.state === 'returned' && !prior.observationFailure) {
        const frame = readPageFrame(prior.result)
        const target = frame?.path ?? (prior.call.input as { path?: string })?.path
        const id = frame?.identity
        if (target && key(target) === key(file) && id && id.documentId === saved.documentId && id.epoch === saved.epoch
          && id.revision === saved.savedRevision && !saved.dirty && frame?.readyState === 'complete'
          && !frame.errors?.some(e => e.level !== 'warning') && !failedImages(frame).length)
          observed.set(key(file), index)
      }
    }
    // Only later changes to that same page or its dependencies invalidate
    // the author's view. An unrelated write must not reset the running page.
    if (tool.call.name.startsWith('view.') && tool.state === 'returned' && tool.result?.kind === 'read') {
      const frame = readPageFrame(tool.result)
      const target = frame?.path ?? (frame?.identity && currentPath?.(frame.identity.documentId))
        ?? (tool.call.input as { path?: string })?.path
      if (target) observed.set(key(target), index)
    }
  }
  if (!changed.size) return
  const entries = new Map<string, { path: string; source?: string; status?: EffectivePageDraft['status'] }>()
  for (const save of workflowPageSaves(record)) {
    const file = savedFilePath(save)!
    entries.set(key(file), { path: file })
  }
  for (const tool of record.tools) {
    const draft = drafts.get(tool.callId)
    if (draft && isInsideRoot(root, draft.path)) {
      const file = key(draft.path)
      if (entries.has(file) || tool.call.name === 'file.write'
        && (tool.call.input as { mode?: string })?.mode === 'create') entries.set(file, draft)
      continue
    }
    // Existing projects have no create receipt. Reuse only an actual author
    // preview whose document is still at that binding, never an open tab alone.
    if (tool.origin || tool.state !== 'returned' || !tool.call.name.startsWith('view.')) continue
    const frame = readPageFrame(tool.result)
    if (frame?.source !== 'isolated-html-preview' && frame?.source !== 'live-html-preview') continue
    const id = frame.identity
    const target = id && currentPath?.(id.documentId, id)
    const requested = frame.path ?? (tool.call.input as { path?: string })?.path
    if (!target || !isInsideRoot(root, target) || requested && key(requested) !== key(target)) continue
    if (!entries.has(key(target))) entries.set(key(target), { path: target })
  }
  // A named project may change only a companion on its very first edit.
  // Require an actual link to the saved change even for this explicit entry.
  if (requestedEntry && !entries.has(key(requestedEntry))) entries.set(key(requestedEntry), { path: requestedEntry })
  const sources = new Map<string, Promise<string | undefined>>()
  const current = (file: string) => {
    if (!readSource) return
    const id = key(file)
    if (!sources.has(id)) sources.set(id, readSource(file))
    return sources.get(id)
  }
  let affected: string | undefined
  for (const [file, draft] of entries) {
    if (requestedEntry && file !== key(requestedEntry)) continue
    if (draft.status === 'stale') continue
    const since = observed.get(file) ?? -1
    if ((changed.get(file) ?? -1) <= since) {
      const base = path.dirname(draft.path)
      const candidates = [...changed].flatMap(([name, index]) => index > since && isInsideRoot(base, name) ? [name] : [])
      if (!candidates.length) continue
      const html = readSource ? await current(draft.path) : draft.source
      if (html === undefined) continue
      if (!(await referencedPageFiles(html, base, current, candidates, true)).linked.size) continue
    }
    if (affected) return
    affected = draft.path
  }
  return affected
}

/** Inspect the writer's final source, including any merged edits and inline images. */
export async function registerSavedPage(root: ExecutionRunRecord['input']['workspaceRoot'], input: {
  store: EffectivePageDraftStore; callId: string; path: string; source: string; receipt?: ToolResult
  identity?: PageIdentity; inlined?: boolean; unresolvedRefs?: string[]
}) {
  // A formal save already recorded its resource facts in the delivery journal.
  // Enriching that receipt here would make a recovered save disagree with the original.
  const saved = saveFact('file.save', input.receipt)
  if (saved) return resolveEffectivePageDraft({ ...input, missing: input.unresolvedRefs })
  const analysis = await analyzePageSource(root, input.path, input.source)
  const draft = resolveEffectivePageDraft({ ...input, missing: [...input.unresolvedRefs ?? [], ...analysis.missing],
    syntaxErrors: analysis.syntaxErrors })
  if (input.receipt?.kind === 'read') Object.assign(input.receipt.data as object, { missing: draft.missing })
  return draft
}

type Observed = Partial<HtmlActionObservation> & { check?: ViewCheckReceipt; dirty?: boolean; path?: string }
export function readPageFrame(result?: ToolResult): Observed | undefined {
  return result?.kind === 'read' ? result.data as Observed : undefined
}

export function failedImages(frame?: Observed) {
  return [...frame?.observationIssues ?? [], ...frame?.quickFacts?.issues ?? []]
    .flatMap(issue => issue.kind === 'image-load-failed'
      ? [/^data:image\//i.test(issue.target) ? '内嵌图片' : issue.target || '图片加载失败'] : [])
}

export function framesOf(observations: (ToolResult | undefined)[], checked?: ToolResult) {
  const last = readPageFrame(checked), check = last?.check
  return [...observations.map(readPageFrame), ...(checked ? [last] : []), ...(check?.initial ? [readPageFrame(check.initial)] : []),
    ...(check?.steps?.map(s => readPageFrame(s.result)) ?? [])]
}

type PageResources = {
  file: string; missing: string[]; disk: boolean; version?: string
  assembly?: PageIdentity; failedImages: Map<string, string[]>
}

/** A disk write can precede opening the page. Its first observation binds the
 * session revision. A dependency refresh may advance the assembled preview,
 * but cannot settle a deliberate check of a different version or viewport. */
function observeImages(latest: Map<string, PageResources>, key: (target: string) => string, tool: ExecutionToolRecord) {
  const frame = readPageFrame(tool.result)
  if (!frame) return
  const input = tool.call.input as Pick<Observed, 'path' | 'viewport'>
  const target = input?.path ?? frame.path
  const frames = framesOf([], tool.result)
  const seen = pageIdentity(frame.identity) ?? frames.map(f => pageIdentity(f?.identity)).find(Boolean)
  const version = seen && sourceDocumentVersion(seen)
  const page = target ? latest.get(key(target)) : seen && [...latest.values()].find(p => p.version === version)
  if (!page?.disk) return
  const assembly = tool.origin === 'host' && tool.call.name === 'view.observe'
    && tool.callId === tool.requestId + ':assembled' && !!input.path && !!seen
  const previous = page.assembly
  const refreshed = assembly && previous && previous.documentId === seen.documentId
    && previous.epoch === seen.epoch && previous.revision < seen.revision
  const expected = refreshed ? version : page.version ?? version
  if (frames.some(f => f?.dirty || f?.path && key(f.path) !== key(page.file)
    || expected && f?.identity && sourceDocumentVersion(f.identity) !== expected
    || expected && f?.check?.steps?.some(step => step.before && sourceDocumentVersion(step.before) !== expected))) return
  page.version = expected
  if (assembly) page.assembly = seen
  const fallbackViewport = frame.viewport ?? frame.observationScope?.viewport ?? input?.viewport
  const sizeOf = (f?: Observed, stepViewport?: { width: number; height: number }) => {
    const vp = f?.viewport ?? f?.observationScope?.viewport ?? stepViewport ?? fallbackViewport
    return vp ? `${vp.width}x${vp.height}` : 'default'
  }
  const initialFrame = frame.check?.initial ? readPageFrame(frame.check.initial) : undefined
  const entries: { frame?: Observed; stepViewport?: { width: number; height: number } }[] = [
    { frame },
    ...(initialFrame ? [{ frame: initialFrame }] : []),
    ...(frame.check?.steps?.map(step => ({ frame: readPageFrame(step.result), stepViewport: step.viewport })) ?? []),
  ]
  const failing = entries.flatMap(entry => {
    const failures = failedImages(entry.frame)
    return failures.length ? [{ size: sizeOf(entry.frame, entry.stepViewport), failures }] : []
  })
  const scope = (size: string) => expected ? expected + '/' + size : size
  if (failing.length) {
    for (const { size, failures } of failing) {
      const bucket = assembly ? 'assembly/' + size : scope(size)
      page.failedImages.set(bucket, [...page.failedImages.get(bucket) ?? [], ...failures])
    }
  } else if ((assembly || tool.origin !== 'host') && (frame.readyState ?? frame.quickFacts?.readyState) === 'complete' && (!expected || pageIdentity(frame.identity))
    && !frame.errors?.some(e => e.level !== 'warning')
    && (tool.call.name === 'view.observe' || frame.check?.status === 'passed')) {
    const size = sizeOf(frame)
    page.failedImages.delete('assembly/' + size)
    if (!assembly) {
      page.failedImages.delete(scope(size))
      page.failedImages.delete(scope('default'))
      page.failedImages.delete('default')
    }
  }
}

/** Settle each target from its last save or still-unsaved submission. Only disk
 * references can be supplied later without a new page write. */
export async function unresolvedPageResources(run: PageRun, drafts?: EffectivePageDraftStore) {
  const root = run.input.workspaceRoot
  const key = (target: string) => {
    const file = path.resolve(root ?? '', target)
    return process.platform === 'win32' ? file.toLowerCase() : file
  }
  const latest = new Map<string, PageResources>()
  const problems: string[] = []
  const workflowPages = new Set(workflowPageSaves(run))
  for (const tool of run.tools) {
    const { callId, call, result } = tool
    if (result?.kind !== 'read') continue
    if (call.name === 'file.open' || call.name === 'file.read' && (call.input as { detail?: string })?.detail === 'object') {
      // The open receipt's source version includes documentId, epoch and revision.
      const opened = result.data as { path?: string; documentId?: string; version?: string; dirty?: boolean }
      const page = opened?.path ? latest.get(key(opened.path)) : undefined
      if (page?.disk && opened.documentId && !opened.dirty) page.version ??= opened.version
      continue
    }
    if (call.name === 'view.check' || call.name === 'view.observe') {
      observeImages(latest, key, tool)
      continue
    }
    if (!['html.create', 'file.write', 'file.patch', 'file.save', 'file.create'].includes(call.name)) continue
    const data = result.data as { savedPage?: string | null; missing?: string[]; saved?: boolean; path?: string
      identity?: PageIdentity; effectiveDraft?: ReturnType<typeof draftMetadata> }
    const unsaved = call.name === 'html.create' && data?.savedPage === null && data.missing?.length
    const draft = drafts?.get(callId)
    const saved = draft ?? (data?.effectiveDraft?.callId === callId ? data.effectiveDraft : undefined)
    const target = unsaved ? (call.input as { path?: string }).path ?? 'index.html'
      : saved?.path ?? (data?.saved || workflowPages.has(tool) ? data.path : undefined)
    if (!target) {
      if (call.name === 'file.create' || call.name === 'file.write') problems.push(...data?.missing ?? [])
      continue
    }
    const file = path.resolve(root ?? '', target)
    const id = key(file)
    const previous = latest.get(id)
    const missing = saved?.missing ?? data.missing
    // Only an explicit list (including []) supersedes the prior resource analysis.
    const identity = saved?.identity ?? pageIdentity(data.identity)
    const version = identity && sourceDocumentVersion(identity)
    const failures = !Array.isArray(missing) || version && version === previous?.version
      ? previous?.failedImages : undefined
    latest.set(id, { file, disk: !unsaved, version,
      missing: Array.isArray(missing) ? missing : previous?.missing ?? [],
      failedImages: failures ?? new Map(draft?.failedImages?.length ? [['default', draft.failedImages]] : []) })
  }
  for (const { file, missing, disk, failedImages } of latest.values()) {
    const absent = disk && missing.length ? await missingDiskReferences(root, file, missing) : missing
    const unresolved = new Set([...absent, ...[...failedImages.values()].flat()])
    if (unresolved.size) problems.push((root ? path.relative(root, file) : file) + '（' + [...unresolved].join('、') + '）')
  }
  return [...new Set(problems)]
}

export type PageInterval = { callId?: string; startedAt: number; endedAt: number }
export type PageStage = Partial<PageInterval> & {
  stage: 'artwork' | 'write' | 'desktop' | 'mobile' | 'check'
  saved?: boolean
  usable?: boolean
}
export interface PageTimingEvents {
  createdAt?: number
  model?: { startedAt?: number; endedAt?: number }
  authorizations?: readonly PageInterval[]
  approvalCallIds?: readonly string[]
  stages?: readonly PageStage[]
  verdict?: { status: 'passed' | 'failed' | 'partial'; at: number }
  missing?: readonly string[]
}

export function pageTimingEvents(run: Pick<ExecutionRunRecord, 'createdAt' | 'requests'>, requestId: string,
  authorizations: PageInterval[], stages: PageStage[] = []): PageTimingEvents {
  const timing = run.requests.find(r => r.requestId === requestId)?.timing
  return { createdAt: run.createdAt, authorizations, stages,
    model: { startedAt: timing?.adapterEnteredAt, endedAt: timing?.provider?.terminalEventAt ?? timing?.completedAt } }
}

export function toolNotStarted(tool: Pick<ExecutionToolRecord, 'notInvokedReason' | 'result'>) {
  const { result } = tool
  return !!tool.notInvokedReason || (result?.kind === 'error'
    ? result.code === 'user-denied' || result.code === 'run-stopped' || result.code === 'image-rate-limited-for-run' || result.code === 'unresolved-prior-tool'
    : result?.kind === 'read' && (result.data as { status?: string })?.status === 'not-started')
}

export function receiptStage(tool: ExecutionToolRecord, stage: PageStage['stage'], usable?: boolean): PageStage[] {
  if (toolNotStarted(tool)) return []
  return [{ callId: tool.callId, stage, startedAt: tool.startedAt, endedAt: tool.receiptTime, saved: stage === 'write', usable }]
}

/** A plain file.write can use images delivered by earlier turns of this run.
 * Charge only ready resources referenced by this page, once per producing call. */
export function referencedArtworkStages(tools: ExecutionToolRecord[], write: ExecutionToolRecord) {
  const { content } = write.call.input as { content: string }
  const refs = new Set(imageResultSpans(content, 'html').map(span => span.resource))
  if (!refs.size) return []
  const stages: PageStage[] = []
  const pending = new Map<string, ExecutionToolRecord>()
  type Artwork = { job?: string; jobId?: string; status?: string; resources?: { htmlSource?: string }[]
    createdAt?: string; updatedAt?: string }
  const referenced = (image: Artwork) => image.resources?.some(item => {
    const ref = item.htmlSource && imageResultReference(item.htmlSource)
    return ref && refs.has(ref)
  })
  for (const tool of tools) {
    if (tool === write) break
    if (tool.result?.kind !== 'read' || toolNotStarted(tool)) continue
    const data = tool.result.data as Artwork & { kind?: string; snapshot?: Artwork }
    const job = data?.job ?? data?.jobId
    if (tool.call.name === 'image.generate' || tool.call.name === 'image.edit') {
      if (data?.status === 'ready' && referenced(data)) stages.push(...receiptStage(tool, 'artwork'))
      else if (job && (data?.status === 'running' || data?.status === 'preparing')) pending.set(job, tool)
      continue
    }
    if (tool.call.name !== 'file.read' || (tool.call.input as { source?: string })?.source !== 'jobs'
      || !job || data.kind !== 'image' || data.status !== 'ready') continue
    const producer = pending.get(job), image = data.snapshot
    if (!producer || !image || image.jobId !== undefined && image.jobId !== job || !referenced(image)) continue
    // Polling can be arbitrarily late. Only the finished job knows when it became ready.
    const startedAt = image.createdAt ? Date.parse(image.createdAt) : producer.startedAt
    const endedAt = image.updatedAt ? Date.parse(image.updatedAt) : undefined
    stages.push({ callId: producer.callId, stage: 'artwork', startedAt, endedAt })
    pending.delete(job)
  }
  return stages
}

export function writtenPageTiming(run: ExecutionRunRecord, write: ExecutionToolRecord, waits: PageInterval[], preview: PageStage[] = []) {
  const stages = [...referencedArtworkStages(run.tools, write), ...receiptStage(write, 'write'), ...preview]
  return pageDeliveryTimingBreakdown(pageTimingEvents(run, write.requestId, waits, stages))
}

function mergedIntervals(intervals: PageInterval[]) {
  const merged: PageInterval[] = []
  for (const t of intervals.sort((a, b) => a.startedAt - b.startedAt)) {
    const last = merged.at(-1)
    if (last && t.startedAt <= last.endedAt) last.endedAt = Math.max(last.endedAt, t.endedAt)
    else merged.push({ startedAt: t.startedAt, endedAt: t.endedAt })
  }
  return merged
}

/** Wall-clock receipts, in milliseconds. Overlapping approvals and images count once. */
export function pageDeliveryTimingBreakdown({ createdAt, model, authorizations = [], approvalCallIds = [], stages = [], verdict, missing }: PageTimingEvents) {
  const elapsed = (start?: number, end?: number) => start !== undefined && end !== undefined && end >= start ? end - start : undefined
  // An observed job can prove ownership of an approval without providing a duration.
  const owners = new Set([...approvalCallIds, ...stages.map(t => t.callId)])
  const valid = stages.filter((t): t is PageStage & PageInterval =>
    t.startedAt !== undefined && t.endedAt !== undefined && t.endedAt >= t.startedAt)
  const waits = mergedIntervals(authorizations.filter(t => t.endedAt >= t.startedAt && (!t.callId || owners.has(t.callId))))
  const first = (items: PageInterval[]) => items.length ? Math.min(...items.map(t => t.endedAt)) : undefined
  const duration = (items: PageInterval[]) => items.length ? items.reduce((sum, { startedAt, endedAt }) => {
    const wait = waits.reduce((ms, w) => ms + Math.max(0, Math.min(endedAt, w.endedAt) - Math.max(startedAt, w.startedAt)), 0)
    return sum + endedAt - startedAt - wait
  }, 0) : undefined
  const firstSaveAt = first(valid.filter(t => t.stage === 'write' && t.saved))
  const mechanical = valid.filter(t => t.stage === 'desktop' || t.stage === 'mobile' || t.stage === 'check')
  const firstPreviewAt = first(mechanical.filter(t => t.usable))
  return {
    modelEndedAt: model?.endedAt, modelDurationMs: elapsed(model?.startedAt, model?.endedAt),
    authorizationWaitMs: waits.length ? waits.reduce((ms, t) => ms + t.endedAt - t.startedAt, 0) : undefined,
    assetDurationMs: duration(mergedIntervals(valid.filter(t => t.stage === 'artwork'))),
    firstSaveAt, firstSaveLatencyMs: elapsed(createdAt, firstSaveAt),
    firstPreviewAt, firstPreviewLatencyMs: elapsed(createdAt, firstPreviewAt),
    mechanicalCheckDurationMs: duration(mechanical),
    firstPassedAt: verdict?.status === 'passed' && !missing?.length && firstPreviewAt !== undefined ? verdict.at : undefined,
  }
}
