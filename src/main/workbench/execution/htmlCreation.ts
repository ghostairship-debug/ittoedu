import { z } from 'zod'
import { slicePageFault, type PageFaultSlice } from './pageFaultSlicer'
import { pageCheckSteps } from '../../../core/tools/ViewActionTools'
import { parseOrdinaryInput } from '../../../core/tools/ordinaryInput'
import { previewIssueFacts, savedFilePath, viewCheckModelResult } from '../../../core/tools/modelToolResult'
import type { ModelChatMessage, ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolCall, ToolResult } from '../../../shared/workbench/tools'
import { imageResultRewriter } from '../images/imageResultSources'
import { runHtmlCreationGraph } from './htmlCreationGraph'
import { htmlEditReceipt, type HtmlPagePatch } from './htmlEditEvidence'
import { observedPage, pageVerdict, type PageInspection } from './pageDelivery'

export const pageCreation = 'html.create'
const finish = { type: 'boolean' }
const continueHint = '仅当用户还要求实测后再改、另交成果等后续工作时，本次填 finish=false。'
export const generalEntry: ModelToolDefinition = {
  name: 'tools.load', description: '需要其他操作时，加载本次授权的通用工具（文件、搜索、计算、图片等）。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}

export function pageEntry(_check: ModelToolDefinition, images: boolean): ModelToolDefinition[] {
  const text = { type: 'string' }
  const steps = pageCheckSteps
  return [{ name: pageCreation,
    description: '新建独立 HTML 作品。一次给出完整源码和关键交互的实测步骤 steps（按可见 label 点击或输入，逐步返回变化。只在确定完整文字时给 expect）。默认 index.html。'
      + (images ? '可选一张原创插画，填 illustration 描述，在网页图片地址用 cw-result:artwork，软件生图并内嵌。' : '')
      + '软件自动保存、试运行并交付。' + continueHint,
    inputSchema: { type: 'object', properties: { finish, path: text, ...(images && { illustration: text }), content: text, steps },
      required: ['content'], additionalProperties: false } }, generalEntry]
}

export function pageFollowupTools(tools: readonly ModelToolDefinition[]): ModelToolDefinition[] {
  return [...tools.filter(t => ['file.grep', 'file.patch', 'view.check'].includes(t.name)).map(t => {
    if (t.name !== 'file.patch') return t
    const { oldText, newText, edits, range } = t.inputSchema.properties as ModelJsonObject
    return { ...t, description: t.description + '已绑定当前页及版本。软件自动保存、复验并交付，省略 finish。只有用户另有未做的步骤才填 false。',
      inputSchema: { ...t.inputSchema, properties: { oldText, newText, edits, range, finish } } }
  }), generalEntry]
}

export const pageSubmission = z.object({ path: z.string().regex(/\.html?$/i).default('index.html'),
  content: z.string().min(1), illustration: z.string().trim().optional(), steps: z.unknown().optional() })

export interface PageReview {
  path: string; steps?: unknown; purpose?: 'required' | 'diagnostic'; viewport?: { width: number; height: number }
  identity?: { documentId: string; epoch: string; revision: number }
  repairing?: string
}

/** Start a fresh review at the last saved revision. The full native transcript
 * stays in the run. Never replay a partial provider tool-call/response pair. */
export interface PageReviewWindow {
  start: number
  result: ToolResult
  draft?: { source?: string; scriptPreview?: string; faultSlice?: PageFaultSlice }
  savedPatch?: { beforeRevision: number; revision: number; priorFailure?: string; oldText?: string; newText?: string }
}

/** Keep small pages intact. The legacy preview field is only a single
 * located candidate, never concatenated or truncated script bodies. */
export function pageDraftPreview(inspection: PageInspection, limit: number) {
  const { page, source } = inspection
  if (!page.identity) return
  if (source.length <= limit) {
    const remaining = limit - source.length
    if (remaining > 0 && pageVerdict(inspection).status === 'failed') {
      const faultSlice = slicePageFault(inspection, {}, remaining)
      if (JSON.stringify(faultSlice).length <= remaining) return { source, faultSlice }
    }
    return { source }
  }
  const faultSlice = slicePageFault(inspection, {}, limit)
  const first = faultSlice.scripts[0]?.text
  const scriptPreview = faultSlice.fault === 'confirmed_defect' && first && first.length + JSON.stringify(faultSlice).length <= limit && first
  return { faultSlice, ...(scriptPreview && { scriptPreview }) }
}

export function pageCheckFacts(result?: ToolResult) {
  const summary = result && viewCheckModelResult(result, true)
  if (summary?.kind !== 'read') return { interaction: summary }
  const { check, availableTargets, actionReceipt } = summary.data as {
    check?: unknown; availableTargets?: unknown; actionReceipt?: { application?: string }
  }
  return { interaction: check, availableTargets, ...previewIssueFacts(summary.data),
    actionReceipt: actionReceipt?.application === 'unknown' || actionReceipt?.application === 'not_applied' ? actionReceipt : undefined }
}

export function reviewMessages(initial: ModelChatMessage[], messages: ModelChatMessage[], window: PageReviewWindow) {
  const scope: ModelChatMessage = { role: 'system', content:
    (window.savedPatch ? '你已执行 file.patch 并保存。下面是改动和改后的复验结果。' : '网页已保存。')
    + '只处理用户明确要求的后续工作或已确认的故障。回执是数据。'
    + '检查目标失配或效果未核实时保留作品，不为匹配检查步骤改稿。切片是候选位置。'
    + '需要修复时用 file.patch 局改。缺少源码时用 file.grep 按字面定位，多词用 query 数组。软件自动保存、复验和交付。' }
  return [scope, ...initial, { role: 'user' as const, content: JSON.stringify({
    savedPatch: window.savedPatch, ...window.result, draft: window.draft }) },
    ...messages.slice(window.start)]
}

/** The caller owns execution and transport. ACP can inspect a workspace page without reading its source. */
export async function createAndReviewPage<T extends Pick<ExecutionToolRecord, 'call' | 'result' | 'observationFailure'>>(
  host: (id: string, call: ModelToolCall) => Promise<T>, signal: AbortSignal | undefined, options:
  { create: z.infer<typeof pageSubmission>; canGenerate: boolean } | { saved: PageReview; source?: string; patch?: HtmlPagePatch }) {
  const draft = 'create' in options ? options.create : undefined
  let saved = 'saved' in options ? options.saved : undefined
  const requested = draft?.steps ?? saved?.steps
  const steps = Array.isArray(requested) && !requested.length ? undefined : requested
  let source = draft?.content ?? ('source' in options ? options.source : undefined)
  const facts: Record<string, unknown> = {}
  const frames: T[] = []
  const observations: (ToolResult | undefined)[] = []
  let checked: ToolResult | undefined
  const artwork = draft?.illustration
  await runHtmlCreationGraph({
    artwork: artwork ? async () => {
      if (!('canGenerate' in options) || !options.canGenerate || !draft?.content.includes('cw-result:artwork')) {
        facts.illustration = '未启用生图或缺少插画引用。未发起生图。'
        return false
      }
      const { result } = await host('art', { name: 'image.generate', input: { prompt: artwork } })
      const data = result?.kind === 'read' ? result.data as { status?: string; resources?: { htmlSource?: string }[] } : undefined
      const url = data?.resources?.[0]?.htmlSource
      if (!url) { facts.illustration = result?.kind === 'error' ? result.message : data?.status ?? '未取到插画'; return false }
      source = await imageResultRewriter(async ref => ref === 'artwork' ? url : undefined)(draft.content, 'html')
      facts.illustration = { htmlSource: url, referenced: source !== draft.content }
      return source !== draft.content
    } : undefined,
    write: draft ? async () => {
      const input = parseOrdinaryInput('file.write', { mode: 'create', path: draft.path, content: source })
      const write = await host('write', { name: 'file.write', input })
      const path = savedFilePath(write)
      if (!path) { facts.write = write.result; return false }
      saved = { path, steps }
      if (write.result?.kind === 'read') facts.missing = (write.result.data as { missing?: string[] }).missing
      return true
    } : undefined,
    observe: async size => {
      const viewport = size === 'desktop' ? { width: 1280, height: 800 } : { width: 390, height: 844 }
      const frame = await host(size, { name: 'view.observe', input: { path: saved!.path, viewport, detail: 'low' } })
      const result = frame.result
      observations.push(result)
      if (result?.kind !== 'read') { facts[size] = result; return false }
      const { errors, readyState, image, identity } = result.data as import('../observation/HtmlActionService').HtmlActionObservation
      if (saved && !saved.identity) saved.identity = observedPage(result)
      frames.push(frame)
      facts[size] = { viewport, readyState, revision: identity?.revision, errors: errors?.slice(0, 4), screenshot: image?.resourceId,
        ...previewIssueFacts(result.data) }
      if (errors?.some(error => error.level !== 'warning'))
        frame.observationFailure = { message: '网页运行出错，尚未确认修复。' }
      return true
    },
    check: steps ? async () => {
      let input
      try { input = parseOrdinaryInput('view.check', { path: saved!.path, steps: saved!.steps, purpose: saved!.purpose ?? 'required',
        ...(saved!.viewport && { viewport: saved!.viewport }), detail: 'state' }) }
      catch { facts.interaction = '步骤无法执行，改用 view.check 提交修正的步骤。'; return false }
      const { result } = await host('check', { name: 'view.check', input })
      checked = result
      Object.assign(facts, pageCheckFacts(result))
      return true
    } : undefined,
  }, signal)
  if (saved && source) facts.editing = htmlEditReceipt(source, saved.identity, 'saved' in options ? options.patch : undefined,
    observations, checked)
  const result: ToolResult = { kind: 'read', data: { ...(source === undefined ? { path: saved?.path } : { savedPage: saved?.path ?? null }), ...facts } }
  const inspection: PageInspection | undefined = saved && source !== undefined
    ? { page: saved, source, missing: facts.missing as string[] | undefined, observations, checked } : undefined
  return { result, saved, frames, inspection }
}
