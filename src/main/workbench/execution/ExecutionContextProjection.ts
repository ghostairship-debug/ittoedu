import type { ModelChatMessage, ModelNativeToolCall } from '../../../shared/workbench/modelProvider'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { createHash } from 'node:crypto'
import type { ToolResult, ToolTarget } from '../../../shared/workbench/tools'
import { isCourseInstanceRange } from '../../../core/tools/ToolTargets'
import type { ProgrammaticJournalEntry } from '../../../shared/workbench/programmatic'
import { contentApplyFact, exportFact, modelToolResult, operationFact, saveFact } from '../../../core/tools/modelToolResult'
import { htmlActionToolCatalog, isHtmlActionTool } from '../../../core/tools/HtmlActionTools'
import { modelToolWireName } from '../providers/OpenAIChatProvider'
import { retireSupersededObservationMessages, type ObservationDocument } from './observationModelInput'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits, type ModelValueOmission } from '../../../core/tools/modelDeliveryBudget'
import { isViewObservationTool } from '../../../shared/workbench/viewObservation'
import { projectProgrammaticModelResult } from './ProgrammaticToolRunner'
import { familyOfTool, type InitialToolProfile } from '../../../core/tools/ToolCatalog'
import { sourceDocumentVersion, type DocumentKind } from '../../../shared/workbench/document'
import { coursewarePlanningStage, type TaskCapabilityProfile } from '../../../shared/workbench/taskCapabilities'

type TaskCapabilityContext = Pick<ExecutionStart, 'documents' | 'contentOutput' | 'fileContext' | 'capabilityProfile' | 'skills'>
const glxTargetKinds = new Set<ToolTarget['kind']>(['course-instance', 'course-surface', 'course-object', 'course-location', 'course-owner', 'course-state', 'course-asset', 'flow-block', 'flow-range'])
/** Only explicit task metadata and referenced files select a domain. Open tabs and prose do not. */
export function executionContextCapabilityProfile(input: TaskCapabilityContext, documentKinds: readonly DocumentKind[] = []): TaskCapabilityProfile {
  if (coursewarePlanningStage(input)) return 'general'
  if (input.capabilityProfile) return input.capabilityProfile
  if (input.contentOutput && glxTargetKinds.has(input.contentOutput.target.kind)) return 'glx'
  if (documentKinds.includes('course-v10') || input.documents.some(document => [...document.writable, ...document.selection ?? []]
    .some(target => glxTargetKinds.has(target.kind)))) return 'glx'
  if (input.fileContext?.officeCard) return 'office'
  for (const reference of input.fileContext?.references ?? []) {
    const file = input.fileContext?.openFiles.find(open => open.path === reference.path)
    const format = file?.format.toLowerCase() ?? reference.path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase()
    if (format === 'glx' || format === 'h5lesson' || format === 'course-v10') return 'glx'
    if (format === 'docx' || format === 'xlsx' || format === 'pptx') return 'office'
  }
  return 'general'
}

/** Initial schema focus is independent of the task's domain and existing write grants. */
function targetContextToolProfile(target?: ToolTarget): 'general' | 'text' | 'content-edit' {
  if (target?.kind === 'markdown-range' || target?.kind === 'text-selection') return 'text'
  if (target?.kind === 'course-instance') {
    // Native ranges have already passed the text-slot validator; dataPath alone is not a text focus.
    return target.authorField?.kind === 'text' || !target.authorField && isCourseInstanceRange(target) ? 'text' : 'content-edit'
  }
  if (target?.kind === 'html-author-field') return target.field === 'text' ? 'text' : 'content-edit'
  if (target?.kind === 'course-object' || target?.kind === 'flow-block' || target?.kind === 'flow-range') return 'content-edit'
  return 'general'
}
export function executionContextToolProfile(input: TaskCapabilityContext, documentKinds: readonly DocumentKind[] = []): InitialToolProfile {
  const profile = executionContextCapabilityProfile(input, documentKinds)
  if (profile === 'office') return profile
  // A planning stage or explicit general task stays general even with a focused domain source.
  if (coursewarePlanningStage(input) || input.capabilityProfile === 'general') return 'general'
  if (input.contentOutput) {
    const focus = targetContextToolProfile(input.contentOutput.target)
    return focus === 'general' ? profile : focus
  }
  const reference = input.documents.length === 1 ? input.documents[0] : undefined
  const selection = reference?.selection ?? []
  if (selection.length === 1) {
    const focus = targetContextToolProfile(selection[0])
    if (focus !== 'general') return focus
  }
  // The canvas captures the active page together with its selected object.
  // That page is context for the same focus, not a second editing target. Keep
  // the captured selection and grants intact; only initial schema disclosure changes.
  const objects = selection.filter((target): target is Extract<ToolTarget, { kind: 'course-instance' }> => target.kind === 'course-instance')
  const focus = objects.length === 1 ? objects[0] : undefined
  if (focus && selection.every(target => target === focus || target.kind === 'course-surface'
    && target.surfaceId === focus.surfaceId && (target.stateId ?? null) === (focus.stateId ?? null)))
    return targetContextToolProfile(focus)
  // A page grant is a deterministic host fact, not a keyword or an ambient tab.
  // Keep full-document, cross-document and object-focused work on their existing
  // profiles. One or several explicitly granted pages share the smaller route.
  const writable = reference?.writable ?? []
  const pages = writable.filter((target): target is Extract<ToolTarget, { kind: 'course-surface' }> => target.kind === 'course-surface')
  if (profile === 'glx' && pages.length > 0 && pages.length === writable.length
    && selection.every(target => target.kind === 'course-surface' && pages.some(page => target.surfaceId === page.surfaceId
      && (target.stateId ?? null) === (page.stateId ?? null)))) return 'glx-page'
  return profile
}

/** Project a completed tool's working value; execution and original receipts stay with their owners. */
export function projectContentApplyNavigation(result: ToolResult, sourceId: string): ToolResult {
  if (result.kind !== 'read' || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return result
  const data = result.data as Record<string, unknown>
  if (!['committed', 'unchanged'].includes(String(data.commit)) || !Array.isArray(data.insertedIds)) return result
  if (Array.isArray(data.operations)) {
    const targets = data.operations.flatMap((item, operationIndex) => {
      const operation = item as ToolResult
      if (operation.kind !== 'read' || !operation.data || typeof operation.data !== 'object' || Array.isArray(operation.data)) return []
      const value = operation.data as Record<string, unknown>
      if (!['committed', 'unchanged'].includes(String(value.commit))
        || typeof value.path !== 'string' && typeof value.currentPath !== 'string') return []
      return [{ operationIndex: value.operationIndex ?? operationIndex, path: value.path, currentPath: value.currentPath, commit: value.commit,
        frame: value.frame, viewport: value.viewport }]
    })
    const { targets: previousTargets, ...rest } = data
    return { ...result, data: { targets, fileDetailsSource: { sourceId, read: { tool: 'context.read', input: { sourceId } } },
      ...rest, ...(previousTargets === undefined ? {} : { originalTargets: previousTargets }),
      operations: data.operations.map(item => projectContentApplyNavigation(item as ToolResult, sourceId)) } }
  }
  if (!Array.isArray(data.files)) return result
  let reduced = false
  const files = data.files.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const file = value as Record<string, unknown>
    if (!['source', 'style'].includes(String(file.type)) || typeof file.path !== 'string'
      || file.path === data.path || file.path === data.currentPath || 'complete' in file || 'content' in file) return value
    reduced = true
    // Every real path remains discoverable. Repeated outer geometry and builtin
    // implementation instructions are available in the unchanged tool journal.
    const { frame: _frame, viewport: _viewport, summary: _summary, ...retained } = file
    return retained
  })
  return reduced ? { ...result, data: { ...data, files, fileDetailsSource: { sourceId,
    read: { tool: 'context.read', input: { sourceId } }, notice: '保留所有实际文件路径；源码/样式的重复目录元数据按需回读，正文未因列出路径而视为已读取。' } } } : result
}

/** Catalog replies retain the actual request outcome while the full directory stays
 * in the original tool receipt. Compare registered family snapshots, not prose. */
export function projectToolCatalogResult(tool: ProgrammaticJournalEntry, records: readonly ProgrammaticJournalEntry[], sourceId: string): ToolResult | undefined {
  const result = tool.result
  if (tool.call.name !== 'tools.load' || result?.kind !== 'read' || !result.data || typeof result.data !== 'object'
    || Array.isArray(result.data)) return result
  type Family = { family: string; description: string; count: number }
  const directory = (value: unknown): value is Family[] => Array.isArray(value) && value.every(item => item && typeof item === 'object'
    && typeof item.family === 'string' && typeof item.description === 'string' && typeof item.count === 'number')
  const data = result.data as Record<string, unknown>
  if (!directory(data.available)) return result
  const current = data.available
  const position = records.findIndex(record => record.callId === tool.callId)
  const prior = (position < 0 ? records : records.slice(0, position)).findLast(record => record.call.name === 'tools.load'
    && record.result?.kind === 'read' && record.result.data && typeof record.result.data === 'object'
    && directory((record.result.data as Record<string, unknown>).available))
  const previous = prior?.result?.kind === 'read' ? (prior.result.data as { available: Family[] }).available : undefined
  const input = tool.call.input as { families?: unknown; names?: unknown }
  const requested = new Set([
    ...(Array.isArray(input?.families) ? input.families.filter((value): value is string => typeof value === 'string') : []),
    ...(Array.isArray(input?.names) ? input.names.flatMap(value => typeof value === 'string' && familyOfTool(value) ? [familyOfTool(value)!] : []) : []),
  ])
  const old = new Map(previous?.map(item => [item.family, item]))
  const available = current.filter(item => previous
    ? JSON.stringify(old.get(item.family)) !== JSON.stringify(item) : requested.has(item.family))
  const removed = previous?.filter(item => !current.some(value => value.family === item.family)).map(item => item.family) ?? []
  return { ...result, data: { ...data, available, availableFamilies: current.map(({ family, count }) => ({ family, count })),
    ...(removed.length ? { unavailableFamilies: removed } : {}),
    catalogSource: { sourceId, read: { tool: 'context.read', input: { sourceId } },
      notice: previous ? 'available 仅含目录变化；loaded、tools、unavailable 保留本次实际结果，完整目录可按来源回读。'
        : 'available 仅含本次涉及能力族；完整目录可按来源回读，已加载工具参数见本轮定义。' } } }
}

export function projectCurrentToolResult(tool: ProgrammaticJournalEntry, records: readonly ProgrammaticJournalEntry[], sourceId: string): ToolResult | undefined {
  if (!tool.result) return tool.result
  let projected = modelToolResult(tool.call.name, tool.call.name === 'programmatic.execute'
    ? projectProgrammaticModelResult(tool, records)! : tool.call.name === 'project.apply'
      ? projectContentApplyNavigation(tool.result, sourceId) : tool.call.name === 'tools.load'
        ? projectToolCatalogResult(tool, records, sourceId)! : tool.result, { sourceId })
  if (tool.call.name === 'compute.run' && projected.kind === 'read' && typeof (tool.call.input as { code?: unknown }).code === 'string') {
    projected = { ...projected, data: { ...projected.data as object,
      codeRead: { tool: 'context.read', input: { sourceId: sourceId + '#/input/code' } } } }
  }
  if (projected.kind === 'read' && projected.data && typeof projected.data === 'object'
    && (isViewObservationTool(tool.call.name) || isHtmlActionTool(tool.call.name))) {
    const data = projected.data as { actionReceipt?: import('../../../shared/workbench/toolPorts').ActionReceiptFacts; detail?: string; image?: unknown }
    const action = data.actionReceipt
    const actionNotice = action?.application === 'applied' && action.observation === 'complete' && action.goal === 'unverified'
      ? '动作已应用，回执包含动作后的观察。请用本次结构与可用画面判断实际目标；只有缺少具体证据或状态随后变化时才补观察。' : ''
    const stateOnly = !data.image && (data.detail === 'state' || tool.call.name === 'html.observe')
    projected = { ...projected, data: { ...data, fullObservationSource: { sourceId,
      notice: stateOnly ? '仅观察文字和控件，未截图。context.read 可回读完整状态。看画布或布局用 '
        + (isViewObservationTool(tool.call.name) ? 'view.observe' : 'html.observe') + ' 的默认截图。'
        : actionNotice + '按来源用 context.read 回读同次完整观察；imageIndexes 显式取回同次原图。历史图和句柄不代表当前活动页。' } } }
  }
  return projected
}

/** A source-backed working value. The caller supplies a trusted original source. */
export function projectModelDeliveryValue(value: unknown, sourceId: string, maxBytes = MODEL_DELIVERY_BYTES, maxTextChars?: number): unknown {
  const characterLimit = maxTextChars === undefined ? Infinity : Math.max(1024, maxTextChars)
  if (modelJsonFits(value, maxBytes) && (maxTextChars === undefined || (JSON.stringify(value)?.length ?? 0) <= characterLimit)) return value
  const position = contextSourceIndex(sourceId)
  const prior = (value as { modelDelivery?: { source?: { sourceId?: string }; omitted?: ModelValueOmission[] } })?.modelDelivery
  const original = prior?.source?.sourceId
  const priorOmissions = position && typeof original === 'string' && toolResultSource(original)?.runId === position.runId
    && Array.isArray(prior?.omitted) ? prior.omitted : undefined
  const make = (bytes: number) => {
    const page = boundedModelValue(value, { maxBytes: bytes, prioritizeScalars: true, contextSourceId: position ? sourceId : undefined })
    const { value: preview, ...delivery } = page
    // A second cut into an existing excerpt must still reach the stored
    // result, not stop at the end of the first preview.
    if (priorOmissions) for (const part of delivery.omitted ?? []) {
      if (!part.read) continue
      const previous = priorOmissions.find(item => item?.type === 'string' && item.nextOffset === part.total
        && JSON.stringify(item.path) === JSON.stringify(part.path))
      if (!previous) continue
      part.total = previous.total
      part.read.input.sourceId = original + part.read.input.sourceId.slice(sourceId.length)
    }
    return { ...(preview && typeof preview === 'object' && !Array.isArray(preview) ? preview : { excerpt: preview }),
      modelDelivery: { ...delivery, complete: false, sourceId,
        read: { tool: 'context.read', input: { sourceId } },
        notice: '仅交付有界片段。省略处有 read 时用其续读，原消息按 sourceId 回读。未展示不表示全部成功或已经读取。' } }
  }
  let bytes = Math.max(1024, maxBytes - 700), projected = make(bytes)
  // textLimit is the existing character-scale request-reduction hint. Measure
  // the encoded JSON characters separately from UTF-8 bytes; the Engine still
  // measures the complete provider payload and its token estimate afterwards.
  while (JSON.stringify(projected).length > characterLimit && bytes > 1024) {
    bytes = Math.max(1024, Math.floor(bytes * .6))
    projected = make(bytes)
  }
  return projected
}

/**
 * The newest tool output has the same delivery limit as older output. Native
 * assistant blocks, signatures, actual arguments and call pairing stay exact.
 * Only host-proven data messages may join this projection; a human user input
 * cannot be silently shortened into a different instruction.
 */
export function projectFinalDeliveryContext(runId: string, messages: readonly ModelChatMessage[], maxBytes = MODEL_DELIVERY_BYTES,
  hostMessageIndexes: ReadonlySet<number> = new Set(), maxTextChars?: number): ModelChatMessage[] {
  return messages.map((message, index) => {
    if (message.role !== 'tool' && !(hostMessageIndexes.has(index) && ['user', 'assistant'].includes(message.role)
      && !message.tool_calls && !message.nativeResponses && !message.nativeAnthropic) || typeof message.content !== 'string'
      || modelJsonFits(message.content, maxBytes) && (maxTextChars === undefined || message.content.length <= Math.max(1024, maxTextChars))) return message
    let value: unknown = message.content
    try { value = JSON.parse(message.content) } catch { /* Plain text has the same source/range access. */ }
    const content = JSON.stringify(projectModelDeliveryValue(value, contextMessageId(runId, index), maxBytes, maxTextChars))
    return { ...message, content }
  })
}

// Only these named envelopes need business receipt interpretation. Stored native
// history retains the previous opaque spelling; recognize it here without
// renaming calls or making old/approximate aliases executable.
const receiptWireNames = new Map(['project.read', 'project.apply', 'project.save', 'file.open', 'file.read', 'file.write', 'file.patch', 'file.save', 'document.export', 'task.delivery', 'task.note', 'programmatic.execute',
  'view.observe', 'view.navigate', 'view.click', 'view.input', 'view.check',
  'job.status', 'job.wait', 'job.cancel', 'delegate.agent', 'delegate.resume', 'delegate.readonly', 'delegate.start', 'local.run',
  ...htmlActionToolCatalog.map(tool => tool.name)].flatMap(name => [
  [modelToolWireName(name), name],
  [`tool_${createHash('sha256').update(name).digest('hex').slice(0, 48)}`, name],
]))

const imagePart = (part: unknown): part is { type: 'image_url'; image_url: { url: string } } => !!part && typeof part === 'object'
  && (part as { type?: unknown }).type === 'image_url' && typeof (part as { image_url?: { url?: unknown } }).image_url?.url === 'string'

function archivedReceiptFacts(name: string, content: string): unknown {
  try {
    const original = JSON.parse(content)
    const apply = contentApplyFact(name, original as ToolResult)
    const operation = operationFact(name, original as ToolResult)
    const saved = saveFact(name, original as ToolResult)
    const exported = exportFact(name, original as ToolResult)
    return { kind: original?.kind, ...(operation ? { operation: {
      operationId: operation.operationId, documentId: operation.documentId, status: operation.status,
      ...('revision' in operation ? { revision: operation.revision } : {}),
    } } : {}), ...(apply ? { commit: apply.commit, usability: apply.usability, diagnostics: apply.diagnostics } : {}),
      ...(saved ? { save: saved } : {}), ...(exported ? { export: exported } : {}) }
  } catch { /* The complete source remains readable even when a diagnostic wasn't JSON. */ }
}

/** Accepted messages are append-only within an active Run. Cache only their
 * immutable metadata; retention, recent rounds and live host facts stay policy
 * inputs to every projection. Weak keys also release disposable projections. */
export class ContextProjectionMetadata {
  private readonly images = new WeakMap<object, number>()
  private readonly facts = new WeakMap<ModelChatMessage, { name: string; value: unknown }>()
  private readonly receipts = new WeakMap<ModelChatMessage, { name: string; message: ModelChatMessage }>()
  private readonly sizes = new WeakMap<ModelChatMessage, number>()
  private readonly contentSizes = new WeakMap<ModelChatMessage, number>()

  imageBytes(part: { image_url: { url: string } }): number {
    let bytes = this.images.get(part)
    if (bytes === undefined) { bytes = Buffer.byteLength(part.image_url.url, 'utf8'); this.images.set(part, bytes) }
    return bytes
  }
  archiveFacts(message: ModelChatMessage, name: string): unknown {
    const previous = this.facts.get(message)
    if (previous?.name === name) return previous.value
    const value = archivedReceiptFacts(name, String(message.content))
    this.facts.set(message, { name, value })
    return value
  }
  receipt(message: ModelChatMessage, name: string): ModelChatMessage {
    const previous = this.receipts.get(message)
    if (previous?.name === name) return previous.message
    const projected = { ...message, content: JSON.stringify(modelToolResult(name, JSON.parse(String(message.content)))) }
    this.receipts.set(message, { name, message: projected })
    return projected
  }
  contentBytes(message: ModelChatMessage): number {
    let bytes = this.contentSizes.get(message)
    if (bytes === undefined) { bytes = Buffer.byteLength(String(message.content ?? ''), 'utf8'); this.contentSizes.set(message, bytes) }
    return bytes
  }
  messageBytes(message: ModelChatMessage): number {
    let bytes = this.sizes.get(message)
    if (bytes === undefined) { bytes = modelJsonBytes(message); this.sizes.set(message, bytes) }
    return bytes
  }
}

export const contextMessageId = (runId: string, index: number) => `run:${runId}:${index}`
/** Match frozen history provenance to its first unused original position in one pass.
 * The temporary serialized keys die with this lookup; no live document fact is cached. */
export function initialHistorySources(record: Pick<ExecutionRunRecord, 'runId' | 'messages' | 'initialMessageCount'> & {
  input: Pick<ExecutionRunRecord['input'], 'inputContext' | 'context'>
}): Map<number, string> {
  const entries = record.input.inputContext ? record.input.inputContext.context.filter(entry => entry.provenance.kind === 'history')
    .map(entry => ({ message: entry.message, sourceId: entry.provenance.id }))
    : (record.input.context ?? []).map(message => ({ message, sourceId: undefined }))
  if (!entries.length) return new Map()
  const positions = new Map<string, { indexes: number[]; next: number }>()
  const keys = entries.map(entry => {
    const key = JSON.stringify(entry.message)
    if (!positions.has(key)) positions.set(key, { indexes: [], next: 0 })
    return key
  })
  record.messages.slice(0, record.initialMessageCount).forEach((message, index) => {
    positions.get(JSON.stringify(message))?.indexes.push(index)
  })
  const sources = new Map<number, string>()
  entries.forEach((entry, index) => {
    const queue = positions.get(keys[index]!)!, position = queue.indexes[queue.next++]
    if (position !== undefined) sources.set(position, entry.sourceId ?? contextMessageId(record.runId, position))
  })
  return sources
}
/** The text-only working view: image payloads stay host-retained; the model sees a reference note. */
export function projectImagesForTextModel(messages: readonly ModelChatMessage[]): ModelChatMessage[] {
  return messages.map(message => {
    if (!Array.isArray(message.content) || !message.content.some(imagePart)) return message
    let imageIndex = -1
    const content = message.content.map(part => {
      if (!imagePart(part)) return part
      imageIndex++
      return { type: 'text' as const, text: `图片由宿主保留；本连接不接收图片。需要时用 context.read 配合 imageIndexes=[${imageIndex}] 或独立视觉观察取回。` }
    })
    return { ...message, content }
  })
}
export function contextSourceIndex(sourceId: string): { runId: string; index: number } | null {
  const matched = /^run:([^:]+):(\d+)$/.exec(sourceId), index = matched ? Number(matched[2]) : -1
  return matched && Number.isSafeInteger(index) && index >= 0 ? { runId: matched[1], index } : null
}
export function toolResultSource(sourceId: string) {
  const match = /^run:([^:]+):tool:(.+)$/.exec(sourceId)
  if (!match) return null
  try { return { runId: match[1]!, callId: decodeURIComponent(match[2]!) } } catch { return null }
}

// A limit explicitly requests that page, including its version and cursor.
// Use the same frozen read as context.read, never reopen the path.
function requestedSourcePage(runId: string, content: string, journal: readonly ProgrammaticJournalEntry[]) {
  let source
  try { source = toolResultSource(JSON.parse(content)?.modelDelivery?.source?.sourceId) }
  catch { return }
  if (source?.runId !== runId) return
  const tool = journal.findLast(entry => entry.callId === source.callId)
  if (tool?.result?.kind !== 'read') return
  const input = tool.call.input as { limit?: number; cursor?: string }
  if (tool.call.name === 'read' && (input.cursor || input.limit) && typeof (tool.result.data as { text?: string })?.text === 'string')
    return JSON.stringify(tool.result)
  if (tool.call.name === 'file.read' && typeof input.limit === 'number') return JSON.stringify({ kind: 'read', data: tool.result.data })
}

// A local edit often changes the label before the code that implements it.
// Keep the original versioned read and the actual patch calls together. Stop
// on a different operation, a missing receipt or a break in the version chain.
function workingAuthorRead(messages: readonly ModelChatMessage[], tools: ReadonlyMap<number, string>,
  bounded: readonly ModelChatMessage[], initialCount: number) {
  let base: { path: string; version: string } | undefined
  for (let index = messages.length - 1; index >= initialCount; index--) {
    const message = messages[index]!
    if (message.role !== 'tool') continue
    if (bounded[index]?.role !== 'tool') return
    const name = tools.get(index)
    if (name !== 'file.patch' && !(base && name === 'file.read')) return
    if (typeof message.content !== 'string') return
    try {
      const { data } = JSON.parse(message.content)
      if (!data || typeof data.path !== 'string' || (base && data.path !== base.path)) return
      if (name === 'file.read') {
        if (data.view === 'author' && data.version === base?.version && data.offset === 0 && data.truncated === false) return index
        return
      }
      if (data.status !== 'applied' || typeof data.beforeVersion !== 'string' || typeof data.afterVersion !== 'string'
        || (base && data.afterVersion !== base.version)) return
      base = { path: data.path, version: data.beforeVersion }
    } catch { return }
  }
}

// A paged raw read can otherwise leave many copies of the playback runtime in
// every later preview. Only retire excerpts of versions actually replaced here.
function replacedWebPages(journal: readonly ProgrammaticJournalEntry[]) {
  const replaced = new Set<string>()
  for (const { call, result } of journal) {
    if (call.name !== 'file.patch' || result?.kind !== 'read') continue
    const write = result.data as { status?: string; path?: string; beforeVersion?: string }
    if (write?.status === 'applied' && write.path && write.beforeVersion)
      replaced.add(JSON.stringify([write.path, write.beforeVersion]))
  }
  return replaced
}

// A program edit may span several reads and an unrelated workbook change.
// Keep the actual, versioned read, never synthesize an updated source or edit target.
function workingProgramReads(messages: readonly ModelChatMessage[], tools: ReadonlyMap<number, string>, initialCount: number,
  journal: readonly ProgrammaticJournalEntry[]) {
  const pending = new Map<string, { index: number; revision: number }>()
  type Change = { commit?: string; path?: string; currentPath?: string }
  const release = (data: Change & { receipt?: { documentId?: string }; targets?: Change[] }) => {
    const documentId = data.receipt?.documentId
    for (const target of Array.isArray(data.targets) ? data.targets : [data]) {
      if (target?.commit !== 'committed') continue
      if (target.path) pending.delete(JSON.stringify([documentId, target.path]))
      if (target.currentPath) pending.delete(JSON.stringify([documentId, target.currentPath]))
    }
  }
  const writes = new Map(journal.filter(entry => entry.call.name === 'project.apply').map(entry => [entry.callId, entry.result]))
  for (const [index, name] of tools) {
    if (index < initialCount || (name !== 'project.read' && name !== 'project.apply'
      && !(name === 'programmatic.execute' && pending.size && writes.size))) continue
    const content = messages[index]?.content
    if (typeof content !== 'string') continue
    try {
      const data = JSON.parse(content)?.data
      if (!data) continue
      if (name === 'project.apply') release(data)
      else if (name === 'programmatic.execute') {
        // Child results are journaled separately. The script's return value
        // is neither a receipt nor a reason to retain new source text.
        for (const child of data.children ?? []) {
          if (!child.callId?.startsWith(data.read?.callId + ':ptc:')) continue
          const result = writes.get(child.callId)
          if (result?.kind !== 'read') continue
          const applied = projectContentApplyNavigation(result, child.callId)
          if (applied.kind === 'read') release(applied.data as Parameters<typeof release>[0])
        }
      } else if (data.path && data.type === 'source' && data.programMember && data.basis === 'current' && data.documentId) {
        const key = JSON.stringify([data.documentId, data.path])
        if (data.complete && !data.modelDelivery && modelJsonFits(content, MODEL_DELIVERY_BYTES))
          pending.set(key, { index, revision: data.revision })
        else if (pending.get(key)?.revision !== data.revision) pending.delete(key)
      }
    } catch { /* Unknown receipts follow the normal archive policy. */ }
  }
  return new Set([...pending.values()].map(value => value.index))
}

/** A disposable model working view. Original messages and native tool pairing remain owned by RunStore. */
export function projectExecutionContext(runId: string, messages: readonly ModelChatMessage[], initialCount: number, retainToolTurns = 2, textLimit?: number, historicalMessageIndexes: ReadonlySet<number> = new Set(), hostMessageIndexes: ReadonlySet<number> = new Set(), metadata?: ContextProjectionMetadata,
  journal: readonly ProgrammaticJournalEntry[] = [],
  ordinary?: { tools: readonly { name: string }[]; delivered?: ReadonlyMap<string, string>
    revisedSource?: (document: ObservationDocument, messages: readonly ModelChatMessage[]) => string | undefined },
  documents: readonly ObservationDocument[] = []) {
  // A newly requested observation batch must reach the next model turn intact.
  // Older working images are cached by individual image, not by a message that may contain six pages.
  const lastAssistant = messages.map(message => message.role).lastIndexOf('assistant')
  const retained = new Set<string>(), seenImages = new Set<string>()
  let retainedBytes = 0, retainedCount = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    const parts = messages[index]!.content
    if (!Array.isArray(parts)) continue
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex--) {
      const part = parts[partIndex]
      if (!imagePart(part)) continue
      const bytes = metadata ? metadata.imageBytes(part) : Buffer.byteLength(part.image_url.url, 'utf8')
      const fresh = index < initialCount && lastAssistant < initialCount || lastAssistant >= initialCount && index > lastAssistant
      if (fresh || !seenImages.has(part.image_url.url) && retainedCount < 2
        && (retainedCount === 0 || retainedBytes + bytes <= 4 * 1024 * 1024)) {
        retained.add(`${index}:${partIndex}`)
        retainedCount++; retainedBytes += bytes; seenImages.add(part.image_url.url)
      }
    }
  }
  const assistantTurns = messages.flatMap((message, index) => (index >= initialCount || historicalMessageIndexes.has(index)) && message.role === 'assistant'
    && Array.isArray(message.tool_calls) && message.tool_calls.length ? [index] : [])
  const recentStart = retainToolTurns > 0 ? assistantTurns.at(-retainToolTurns) ?? initialCount : messages.length
  // Only the newest, not-yet-consumed round is protected. An old user message
  // cannot pin every later completed tool round for the rest of a long task.
  // Steering and observations after this assistant remain in the same round.
  const lastUser = messages.map(message => message.role).lastIndexOf('user')
  const protectedStart = lastAssistant >= initialCount || historicalMessageIndexes.has(lastAssistant) ? lastAssistant
    : lastUser >= initialCount ? lastUser : messages.length
  const archiveThreshold = Number.isSafeInteger(textLimit) && textLimit! > 0 ? textLimit! : 8000
  const callNames = new Map<string, string>(), messageTools = new Map<number, string>()
  messages.forEach((message, index) => {
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if (!call || typeof call !== 'object' || Array.isArray(call) || typeof call.id !== 'string'
        || !call.function || typeof call.function !== 'object' || Array.isArray(call.function)
        || typeof call.function.name !== 'string') continue
      callNames.set(call.id, receiptWireNames.get(call.function.name) ?? call.function.name)
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string' && callNames.has(message.tool_call_id))
      messageTools.set(index, callNames.get(message.tool_call_id)!)
  })
  const workingMessages = retireSupersededObservationMessages(runId, messages, protectedStart, documents)
  const replaced = ordinary && replacedWebPages(journal)
  const revisedOpenings = new Map<string, ObservationDocument>()
  const programReads = retainToolTurns > 0 && textLimit === undefined
    ? workingProgramReads(workingMessages, messageTools, initialCount, journal) : undefined
  const sourceExcerpts = new Map<number, ModelChatMessage>()
  const latestNoteIndex = [...messageTools].findLast(([, name]) => name === 'task.note')?.[0]
  let imagesArchived = 0, encodedImageBytesRemoved = 0, toolBytesRemoved = 0
  const projected = workingMessages.map((message, index): ModelChatMessage => {
    const name = messageTools.get(index)
    // Only retire an opening preview after the model has received it and
    // the same live document has advanced. An old path alone proves neither.
    if (name === 'file.open' && index >= initialCount && index < protectedStart && typeof message.content === 'string') {
      try {
        const receipt = JSON.parse(message.content)
        const data = receipt?.data
        const doc = documents.find(doc => doc.documentId === data?.documentId)
        const revision = Number(data?.version?.split(':').at(-1))
        if (doc && receipt.kind === 'read' && (data.text || data.markdown)
          && Number.isSafeInteger(revision) && revision >= 0 && revision < doc.revision
          && data.version === sourceDocumentVersion(doc, revision)) {
          revisedOpenings.set(sourceDocumentVersion(doc), doc)
          const { text, markdown, target, writable, ...original } = data
          const content = JSON.stringify({ ...receipt, data: original, archivedContext: contextMessageId(runId, index),
            notice: '打开后已改版。原预览可用 context.read 回读，当前稿以最新文档为准。' })
          toolBytesRemoved += Buffer.byteLength(message.content) - Buffer.byteLength(content)
          return { ...message, content }
        }
      } catch { /* Keep unrecognized or unversioned openings intact. */ }
    }
    if (replaced?.size && name === 'file.read' && index >= initialCount && index < protectedStart
      && typeof message.content === 'string') {
      try {
        const { data, modelDelivery } = JSON.parse(message.content)
        const sourceId = modelDelivery?.source?.sourceId
        if (sourceId && (data?.view === 'raw' || data?.view === 'author')
          && replaced.has(JSON.stringify([data.path, data.version]))) {
          const content = JSON.stringify({ kind: 'read', archivedContext: sourceId,
            data: { path: data.path, version: data.version, view: data.view, offset: data.offset, total: data.total },
            notice: '修改前的原始读取已归档，可用 context.read 按 sourceId 回读。' })
          toolBytesRemoved += Buffer.byteLength(message.content) - Buffer.byteLength(content)
          return { ...message, content }
        }
      } catch { /* Preserve unfamiliar receipts unchanged. */ }
    }
    if (message.role === 'tool' && typeof message.content === 'string'
      && name && (/^job\.(?:status|wait|cancel)$/.test(name) || /^delegate\./.test(name) || name === 'local.run')) {
      try { message = metadata ? metadata.receipt(message, name) : { ...message, content: JSON.stringify(modelToolResult(name, JSON.parse(message.content))) } }
      catch { /* The raw journal stays readable; an unrecognized receipt is not reinterpreted. */ }
    }
    if (historicalMessageIndexes.has(index) && typeof message.content === 'string' && !message.nativeResponses && !message.nativeAnthropic
      && !message.tool_calls && (message.role === 'assistant' || message.role === 'user')) {
      try {
        const wrapper = JSON.parse(message.content), continuity = wrapper?.continuity
        const source = typeof wrapper?.sourceId === 'string' ? contextSourceIndex(wrapper.sourceId) : null
        if (ordinary && source && wrapper.notice?.startsWith('历史索引') && ordinary.tools.some(t => t.name === 'context.read')) {
          const delivered = message.role === 'assistant' && ordinary.delivered?.get(wrapper.sourceId)
          const { workingNote, completedOperations, contentSummary } = continuity ?? {}
          // An initial note just mirrors the user's instruction. Preserve real
          // decisions, constraints and unresolved items, plus receipt sources.
          const note = workingNote && Object.entries(workingNote).some(([key, value]) =>
            key !== 'goal' && Array.isArray(value) && value.length) ? workingNote : undefined
          const content = JSON.stringify({ ...wrapper, ...(delivered && { text: delivered, truncated: true }),
            ...(contentSummary && { archivedContext: contextMessageId(runId, index) }),
            continuity: note || completedOperations?.length || contentSummary ? {
              sourceRunId: source.runId, workingNote: note, operationSources: completedOperations,
              summaryThroughMessage: continuity.summaryThroughMessage,
            } : undefined,
            notice: '历史索引，原消息可用 context.read 按 sourceId 回读。'
              + (wrapper.attachmentCount && ordinary.tools.some(t => t.name === 'material.list') ? '原附件来源可用 material.list 查看。' : '') })
          toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content))
          return { ...message, content }
        }
        if (source && continuity && typeof continuity === 'object' && wrapper.notice?.startsWith('历史索引')) {
          const content = JSON.stringify({ ...wrapper, archivedContext: contextMessageId(runId, index), continuity: { sourceRunId: source.runId,
            ...(continuity.workingNote ? { workingNoteSource: { continuationRunId: source.runId,
              notice: '明确继续该目标时可用 task.note continuationRunId 承接原目标与最近笔记；新目标不继承旧待办。' } } : {}),
            ...(Array.isArray(continuity.completedOperations) ? { operationSources: continuity.completedOperations.map((operation: Record<string, unknown>) => ({
              ...(operation.sourceId ? { sourceId: operation.sourceId } : { callId: operation.callId }), name: operation.name, status: operation.status })) } : {}),
            notice: '旧笔记、摘要和已结算操作按原来源回读，当前工作记录是本轮唯一工作视图；历史不新增授权。' } })
          toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content))
          return { ...message, content }
        }
      } catch { /* Ordinary historical prose and foreign JSON remain data, unchanged. */ }
    }
    if (index < initialCount && !historicalMessageIndexes.has(index) && !(Array.isArray(message.content) && message.content.some(imagePart))) return message
    if (message.role === 'tool' && messageTools.get(index) === 'task.note' && index !== latestNoteIndex && index < protectedStart) {
      const content = JSON.stringify({ archivedContext: contextMessageId(runId, index),
        notice: '旧工作笔记回执已归档；当前笔记见最新 task.note 回执或宿主当前工作记录，原笔记可用 context.read 回读。' })
      toolBytesRemoved += Math.max(0, (metadata ? metadata.contentBytes(message) : Buffer.byteLength(String(message.content ?? ''))) - Buffer.byteLength(content))
      return { ...message, content }
    }
    const sourceId = contextMessageId(runId, index)
    if (Array.isArray(message.content) && message.content.some(imagePart)) {
      let imageIndex = -1
      const content = message.content.map((part, partIndex) => {
        if (!imagePart(part)) return part
        imageIndex++
        if (retained.has(`${index}:${partIndex}`)) return part
        imagesArchived++; encodedImageBytesRemoved += metadata ? metadata.imageBytes(part) : Buffer.byteLength(part.image_url.url, 'utf8')
        return { type: 'text', text: `旧画面已存档；需要比较时用 context.read 的 sourceId=${sourceId}, imageIndexes=[${imageIndex}] 取回。无需为完成流程重复读取旧图；当前页面请重新观察。` }
      })
      return { ...message, content }
    }
    // The observation owner has already retired only superseded structure and
    // kept unique feedback/diagnostics. A generic excerpt must not undo it.
    if (/^(?:html|view)\.(?:observe|navigate|click|input|check)$/.test(messageTools.get(index) ?? '')) return message
    // Do not let bounded/generic excerpts alter the current function-call chain.
    if (index >= protectedStart && message.role === 'tool') return message
    if (index < recentStart && message.role === 'tool' && typeof message.content === 'string' && message.content.length > archiveThreshold) {
      const name = messageTools.get(index) ?? ''
      const receipt = metadata ? metadata.archiveFacts(message, name) : archivedReceiptFacts(name, message.content)
      const excerptLimit = Math.max(200, Math.floor(archiveThreshold * 0.55)), tailLimit = Math.max(100, Math.floor(archiveThreshold * .25))
      const content = JSON.stringify({ archivedContext: sourceId, receipt, characters: message.content.length,
        excerpt: message.content.slice(0, excerptLimit), tail: { offset: Math.max(excerptLimit, message.content.length - tailLimit),
          text: message.content.slice(Math.max(excerptLimit, message.content.length - tailLimit)) },
        notice: '工作上下文片段，非完整结果；context.read 可按原位置重读。' })
      if (programReads?.has(index)) {
        sourceExcerpts.set(index, { ...message, content })
        return message
      }
      toolBytesRemoved += (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content, 'utf8')) - Buffer.byteLength(content, 'utf8')
      return { ...message, content }
    }
    if (index < recentStart && message.role === 'assistant') {
      // Native call history must describe actual tool inputs. An archive wrapper
      // in function.arguments teaches the model to submit that wrapper as a new
      // business call. Archive prose/results only; originals remain Run-owned.
      const content = typeof message.content === 'string' && message.content.length > archiveThreshold
        ? `历史过程文本（${message.content.length}字符）已保留于 ${sourceId}；context.read 可重读，当前以正式回执和目标为准。` : message.content
      if (typeof message.content === 'string' && typeof content === 'string') toolBytesRemoved += (metadata ? metadata.contentBytes(message) : Buffer.byteLength(message.content)) - Buffer.byteLength(content)
      return { ...message, content }
    }
    return message
  })
  // Retire a complete old native round as one unit. Editing only `content`
  // leaves Responses replaying the original source in nativeResponses.output;
  // rewriting individual signed items/arguments would corrupt continuation.
  // Keep indexes stable for context.read and boundedThroughMessage.
  const archivedOverviews = new Set<string>()
  const archiveIndexes = new Set(hostMessageIndexes)
  for (let index = 0; index < protectedStart; index++) {
    if (index < initialCount && !historicalMessageIndexes.has(index)) continue
    const original = messages[index]!
    if (original.role !== 'assistant') continue
    const rawCalls = Array.isArray(original.tool_calls) ? original.tool_calls : []
    const calls = rawCalls.filter((call): call is ModelNativeToolCall => !!call && typeof call === 'object' && !Array.isArray(call)
      && typeof call.id === 'string' && call.type === 'function' && !!call.function && typeof call.function === 'object'
      && !Array.isArray(call.function) && typeof call.function.name === 'string' && typeof call.function.arguments === 'string')
    if (!calls.length || calls.length !== rawCalls.length) continue
    const containsNote = calls.some(call => (receiptWireNames.get(call.function.name) ?? call.function.name) === 'task.note')
    if (containsNote && calls.some(call => call.id === messages[latestNoteIndex ?? -1]?.tool_call_id)) continue
    if (!containsNote && (index >= recentStart || (metadata ? metadata.messageBytes(original) : modelJsonBytes(original)) <= Math.max(8000, archiveThreshold))) continue
    const end = messages.findIndex((message, next) => next > index && message.role === 'assistant')
    const through = end < 0 ? messages.length : end
    if (through > protectedStart || !containsNote && through > recentStart) continue
    if (index < initialCount && Array.from({ length: through - index }, (_, offset) => index + offset)
      .some(position => position < initialCount && !historicalMessageIndexes.has(position))) continue
    const outputs = new Map<string, number>()
    for (let next = index + 1; next < through; next++) {
      const message = messages[next]!
      if (message.role === 'tool' && typeof message.tool_call_id === 'string') outputs.set(message.tool_call_id, next)
    }
    if (calls.some(call => !outputs.has(call.id))) continue
    if ([...outputs.keys()].some(id => !calls.some(call => call.id === id))) continue
    // File I/O alone does not retire a visual. Only the matching archived
    // observation gets a smaller working copy with its original read address.
    if (ordinary?.tools.some(tool => tool.name === 'context.read')) for (const call of calls) {
      const output = outputs.get(call.id)!
      if (messageTools.get(output) !== 'html.observe') continue
      try {
        if (JSON.parse(call.function.arguments)?.detail !== 'overview') continue
      } catch { continue }
      for (let i = output + 1; i < through; i++) {
        const frame = messages[i]!, label = Array.isArray(frame.content) ? frame.content[0] : undefined
        if (frame.role === 'user' && label && typeof label === 'object' && !Array.isArray(label)
          && label.type === 'text' && typeof label.text === 'string'
          && label.text.startsWith('工具 html.observe 后的真实画面。toolCallId=' + call.id + ';'))
          archivedOverviews.add(contextMessageId(runId, i))
      }
    }
    const sourceId = contextMessageId(runId, index)
    const content = projected[index]!.content
    const archived: ModelChatMessage = { role: 'assistant', content: JSON.stringify({ archivedContext: sourceId,
      ...(typeof content === 'string' && content ? { text: content } : {}),
      calls: calls.map(call => ({ id: call.id, resultSourceId: contextMessageId(runId, outputs.get(call.id)!), name: call.function.name })),
      notice: '完整旧回合已归档；这些是历史调用记录，不是待执行调用。原生记录由 Run 保留；实际输入、正文与源码可用 context.read 按来源回读；当前以近轮回执、正式目标和人工调整为准。' }) }
    let beforeBytes = Buffer.byteLength(JSON.stringify(projected[index]))
    projected[index] = archived
    archiveIndexes.add(index)
    for (const [id, outputIndex] of outputs) {
      beforeBytes += Buffer.byteLength(JSON.stringify(projected[outputIndex]))
      const output = sourceExcerpts.get(outputIndex) ?? projected[outputIndex]!
      sourceExcerpts.delete(outputIndex)
      projected[outputIndex] = { role: 'assistant', content: JSON.stringify({ archivedContext: contextMessageId(runId, outputIndex),
        callId: id, receipt: output.content, notice: '已归档回合的实际工具回执，不是新授权；完整原文可用 context.read 回读。' }) }
      archiveIndexes.add(outputIndex)
    }
    const afterBytes = Buffer.byteLength(JSON.stringify(archived))
      + [...outputs.values()].reduce((sum, outputIndex) => sum + Buffer.byteLength(JSON.stringify(projected[outputIndex])), 0)
    toolBytesRemoved += beforeBytes - afterBytes
  }
  const bounded = projectFinalDeliveryContext(runId, projected, MODEL_DELIVERY_BYTES, archiveIndexes,
    Number.isSafeInteger(textLimit) && textLimit! > 0 ? textLimit : undefined)
  // Final delivery preserves positions and unchanged identities. JSON array
  // punctuation cancels, so count only messages actually changed by that step.
  toolBytesRemoved += Math.max(0, projected.length === bounded.length ? projected.reduce((sum, message, index) =>
    message === bounded[index] ? sum : sum + modelJsonBytes(message) - modelJsonBytes(bounded[index]), 0)
    : modelJsonBytes(projected) - modelJsonBytes(bounded))
  // A requested page normally lasts one turn. Only the ongoing edit keeps
  // its base. The engine can still revert to the excerpt under pressure.
  if (retainToolTurns > 0 && textLimit === undefined && ordinary) {
    const index = workingAuthorRead(workingMessages, messageTools, bounded, initialCount)
    if (index !== undefined && index < protectedStart) {
      const original = workingMessages[index]!
      const content = requestedSourcePage(runId, String(original.content), journal) ?? original.content
      if (content !== bounded[index]!.content) {
        sourceExcerpts.set(index, bounded[index]!)
        bounded[index] = { ...original, content }
      }
    }
  }
  if (retainToolTurns > 0 && textLimit === undefined) for (let index = protectedStart; index < bounded.length; index++) {
    const message = projected[index]!
    if (!['file.read', 'read'].includes(messageTools.get(index) ?? '') || typeof message.content !== 'string') continue
    const content = requestedSourcePage(runId, message.content, journal)
    if (content) {
      sourceExcerpts.set(index, bounded[index]!)
      bounded[index] = { ...message, content }
    }
  }
  // A file opened during this run has no submitted-page slot. Pair its
  // current excerpt with the corresponding commit, never with the old open.
  if (ordinary?.revisedSource && revisedOpenings.size && retainToolTurns > 0 && textLimit === undefined) {
    for (const [index, name] of messageTools) {
      if (index < initialCount || name !== 'file.patch' && name !== 'file.write') continue
      const message = bounded[index]
      if (message?.role !== 'tool' || typeof message.content !== 'string') continue
      let receipt
      try { receipt = JSON.parse(message.content) } catch { continue }
      const doc = revisedOpenings.get(receipt?.data?.afterVersion)
      if (!doc || receipt.data.status !== 'applied') continue
      const currentSource = ordinary.revisedSource(doc, bounded)
      if (!currentSource) continue
      sourceExcerpts.set(index, message)
      bounded[index] = { ...message, content: JSON.stringify({ ...receipt, currentSource }) }
    }
  }
  return { messages: bounded, archivedOverviews, imagesArchived, encodedImageBytesRemoved, toolBytesRemoved, sourceExcerpts }
}
