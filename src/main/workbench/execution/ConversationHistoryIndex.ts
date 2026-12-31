import path from 'node:path'
import { validHomePath, type ConversationRecord } from '../../../shared/workbench/conversations'
import { attachmentFacts } from '../../../core/execution/PayloadCompiler'
import { recordedAudio } from './HostArtifactDeliveryService'
import type { InputContext } from '../../../shared/workbench/attachments'
import { isStudioInstruction, studioModelInstruction, studioModelNote } from '../../../shared/workbench/studioPlan'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { contextMessageId, contextSourceIndex } from './ExecutionContextProjection'
import { deliveryReply, executionFinalReply } from './executionOutcome'
import { committedFact, exportFact, knownApplication, persistedFilePath, saveFact, serviceToolOutcome, toolFailed } from '../../../core/tools/modelToolResult'
import { primaryHtmlReply } from '../../../shared/html/htmlReplyCandidates'
import { replyResources } from './directHtml'
import type { PageSource } from '../../../shared/html/pageSources'
import type { ModelJson } from '../../../shared/workbench/modelProvider'
import { inlineAttachmentText } from '../../../core/execution/PayloadCompiler'

function excerpt(text: string) {
  return text.length > 8000 ? text.slice(0, 4000) + '\n…（中间原文可回读）…\n' + text.slice(-4000) : text
}

/** Only the projected part changes. Use the submitted slot and the complete
 * labeled part, never a substring of a user message or a fresh disk read. */
export function pageHistoryAttachments(run: ExecutionRunRecord, index: number, content: ModelJson[], files?: readonly PageSource[]) {
  if (!files?.length || !run.initialPayload) return content
  const parts = content.slice()
  for (const item of run.initialPayload.explicitAttachments) {
    if (item.messageIndex !== index || item.role !== 'reference' || item.representationId !== 'original-text'
      || item.delivery === 'source') continue
    const part = parts[item.contentIndex]
    if (!part || typeof part !== 'object' || Array.isArray(part) || part.type !== 'text') continue
    const file = files.find(file => (file.path === item.name || file.path === 'assets/' + item.name)
      && part.text === inlineAttachmentText(item.name, item.role, file.text))
    if (file) parts[item.contentIndex] = { ...part,
      text: `参考附件 ${JSON.stringify(item.name)} 的正文与当前稿 ${JSON.stringify(file.path)} 相同。` }
  }
  return parts
}

/** Only called for a delivery linked to the current document. Remove just
 * its manuscript, retaining any accompanying explanation, even on long pages. */
export function deliveredReplyExcerpt(run: ExecutionRunRecord, sourceId: string, file?: string, included?: readonly PageSource[], created?: string) {
  const index = run.requests.findLast(request => !request.kind)?.assistantMessageIndex
  if (index === undefined || contextMessageId(run.runId, index) !== sourceId) return
  const reply = executionFinalReply(run)
  const source = reply && primaryHtmlReply(reply)
  if (!reply || !source || created !== undefined && source !== created) return
  if (file && !run.tools.some(tool => {
    const data = tool.result?.kind === 'read' ? tool.result.data as { path?: string; saved?: boolean } | null : null
    return tool.call.name === 'file.write' && data?.saved && data.path === file
      && (tool.call.input as { content?: string } | null)?.content === source
  })) return
  let text = reply
  if (included) {
    // Only elide the unambiguous files supplied again with this document.
    // Keep unrelated examples, prose and any unadopted alternatives.
    for (const [path, block] of [...replyResources(reply, source)].reverse()) {
      if (block && included.some(file => file.path === path && file.text === block.source))
        text = text.slice(0, block.start) + text.slice(block.end)
    }
  }
  const start = text.indexOf(source)
  const before = text.slice(0, start).replace(/(?:^|\n) {0,3}(?:`{3,}|~{3,})[^\n]*\n$/, '')
  const after = text.slice(start + source.length).replace(/^\r?\n {0,3}(?:`{3,}|~{3,})[ \t]*(?:\r?\n|$)/, '')
  return excerpt([before.trim(), included ? '（网页已交付，当前稿见下文）' : '（已交付的网页源码可按来源回读）',
    after.trim()].filter(Boolean).join('\n'))
}

/** Provenance is constructed by Main, never parsed from user-authored history text. */
export function isFrozenHistorySource(context: InputContext['context'] | undefined, sourceId: string): boolean {
  return context?.some(({ provenance }) => provenance.kind === 'history'
    && (provenance.id === sourceId || provenance.historySourceIds?.includes(sourceId) === true)) === true
}

type HistoryOperation = { callId?: string; sourceId?: string; name: string; workspacePath?: string; status?: string }

// The compact author view retains the enclosing frozen message and original
// operation index. Never treat a quoted ID as an address in another run.
export function frozenHistory({ provenance, message }: InputContext['context'][number]) {
  if (provenance.kind !== 'history' || !contextSourceIndex(provenance.id) || typeof message.content !== 'string') return
  try {
    const wrapper = JSON.parse(message.content)
    if (wrapper?.sourceId !== provenance.id || typeof wrapper.text !== 'string' || !wrapper.notice?.startsWith('历史索引')) return
    const entries: unknown = wrapper.continuity?.completedOperations
    const operations: (HistoryOperation | undefined)[] = Array.isArray(entries) ? entries.map(item => item && typeof item.name === 'string'
      && (typeof item.callId === 'string' || typeof item.sourceId === 'string'
        && provenance.historySourceIds?.includes(item.sourceId)
        && contextSourceIndex(item.sourceId)?.runId === contextSourceIndex(provenance.id)?.runId)
      ? item as HistoryOperation : undefined) : []
    return { sourceId: provenance.id, role: message.role, text: wrapper.text as string,
      ...(wrapper.truncated === true && { truncated: true }), operations }
  } catch { /* Plain history, not a host operation index. */ }
}

export function hasHistoryOperations(context: InputContext['context'] | undefined) {
  return context?.some(item => frozenHistory(item)?.operations.some(Boolean)) ?? false
}

/** Read the original public operation record, including its actual call or
 * tool-message identity. No filesystem lookup, execution or grant follows. */
export function readHistoryOperation(context: InputContext['context'] | undefined, sourceId: string, operation?: number) {
  const entries = context?.filter(({ provenance }) => provenance.kind === 'history') ?? []
  const entry = entries.find(({ provenance }) => provenance.id === sourceId)
  const history = entry && frozenHistory(entry)
  if (history && operation === undefined) return history
  const result = operation !== undefined && Number.isSafeInteger(operation) && operation >= 0 ? history?.operations[operation] : undefined
  if (!result) throw new Error('未找到这条历史消息的操作，请使用该条 sourceId 和 operation。')
  return result
}

// Only the writer's receipt or the document's recorded binding locates a file.
// An export and a copy have their own destination, distinct from the source.
function operationPath(run: ExecutionRunRecord, tool: ExecutionToolRecord) {
  const { call: { name }, result } = tool
  const saved = saveFact(name, result)
  if (saved) {
    const binding = run.documentBindings?.[saved.documentId]
    // A host-only GLX handoff follows the binding through renames.
    return binding?.path ?? (tool.origin !== 'host' ? saved.path : undefined)
  }
  const exported = exportFact(name, result)
  if (exported?.status === 'written') return exported.path
  if (name === 'file.copy' && result?.kind === 'read') {
    const items = (result.data as { operation?: { items?: { status: string; targetPath?: string }[] } })?.operation?.items
    return items?.length === 1 && items[0]?.status === 'success' ? items[0].targetPath : undefined
  }
  const document = committedFact(name, result)
  if (document) {
    const file = run.documentBindings?.[document.documentId]?.path ?? run.documentPaths?.[document.documentId]
    if (file) return file
    if ((name === 'file.patch' || name === 'file.write') && result?.kind === 'read')
      return (result.data as { path?: string }).path
  }
  return persistedFilePath(tool)
}

function historyNote(run: ExecutionRunRecord, shown?: Set<string>) {
  if (!run.workingNote) return
  const { goal, userConstraints, ...note } = studioModelNote(run, run.workingNote)
  const extra = userConstraints.filter(text => !shown?.has(text))
  const fields = Object.entries(note).filter(([, value]) => value?.length)
  if (!shown?.has(goal) || extra.length || fields.length)
    return { ...(!shown?.has(goal) && { goal }), ...(extra.length && { userConstraints: extra }), ...Object.fromEntries(fields) }
}

/** One index entry per real conversation message; original run payloads never recursively copy into new tasks. */
export async function conversationHistoryIndex(conversation: ConversationRecord,
  readRun: (runId: string) => Promise<ExecutionRunRecord | null>): Promise<{ context: InputContext['context']; hasImages: boolean; retainedAttachments: string[] }> {
  const history = conversation.messages.filter(message => message.role === 'user' || message.role === 'assistant')
  const retained = new Set(conversation.messages.flatMap(message => message.attachmentIds))
  let hasImages = false
  const cache = new Map<string, ExecutionRunRecord | null>(), entries: InputContext['context'][number][] = []
  const lastAssistantIndex = new Map<string, number>()
  const lastRunEntry = new Map<string, number>()
  const shownUserText = new Map<string, Set<string>>()
  for (const [position, message] of history.entries()) if (message.runId) lastRunEntry.set(message.runId, position)
  for (const [position, message] of history.entries()) {
    if (message.runId && !cache.has(message.runId)) cache.set(message.runId, await readRun(message.runId).catch(() => null))
    const run = message.runId ? cache.get(message.runId) : null
    let index = -1
    let visibleText = message.text
    if (run?.input.conversationId === conversation.conversationId) {
      if (message.role === 'user') {
        const adjustment = run.steering?.find(value => value.submissionId === message.messageId)
        if (!adjustment) visibleText = studioModelInstruction(run, message.text)
        index = adjustment ? adjustment.messageIndex ?? -1 : run.initialUserMessageIndex ?? run.initialPayload?.userMessageIndex ?? run.initialPayload?.userText?.messageIndex ?? run.initialPayload?.explicitAttachments[0]?.messageIndex ?? -1
      }
      else {
        const receipt = deliveryReply(run)
        const request = (run.requests ?? []).filter(request => request.kind === undefined).at(-1)
        if (receipt?.text === message.text) index = receipt.index
        else if (request?.assistantMessageIndex !== undefined) {
          if (executionFinalReply(run) === message.text) index = request.assistantMessageIndex
        } else for (let i = (lastAssistantIndex.get(run.runId) ?? (run.initialMessageCount - 1)) + 1; i < run.messages.length; i++) {
          if (run.messages[i]!.role === 'assistant' && run.messages[i]!.content === message.text) {
            index = i; lastAssistantIndex.set(run.runId, i); break
          }
        }
      }
    } else if (message.role === 'user' && isStudioInstruction(message.text)) {
      // Without the matching run we cannot separate the private brief from the submitted plan.
      visibleText = '历史画布运行不可回读，未再次发送原始简报。'
    }
    const original = index >= 0 ? run?.messages[index] : null
    if (!run || !original || original.role !== message.role) {
      entries.push({ message: { role: message.role, content: visibleText + (message.attachmentIds.length ? '\n历史附件原始运行不可回读；未再次发送或声称已读。' : '') },
        provenance: { kind: 'history', id: message.messageId } })
      continue
    }
    if (Array.isArray(original.content) && original.content.some(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url')) hasImages = true
    // A later turn never makes an earlier user constraint less authoritative.
    const sourceId = contextMessageId(run.runId, index), maxChars = message.role === 'user' ? visibleText.length : 8000
    const initial = message.role === 'user' && index === (run.initialUserMessageIndex ?? run.initialPayload?.userMessageIndex ?? run.initialPayload?.userText?.messageIndex
      ?? run.initialPayload?.explicitAttachments[0]?.messageIndex)
    const attachments = initial ? run.initialPayload?.explicitAttachments ?? [] : []
    const refs = initial ? run.input.inputContext?.attachments ?? [] : []
    const { regionAttachmentCount: attachmentCount, retainedAttachments } = attachmentFacts(refs, initial ? run.initialPayload : undefined)
    for (const id of retainedAttachments) retained.add(id)
    const text = message.role === 'user' ? visibleText : excerpt(visibleText)
    if (message.role === 'user') {
      const shown = shownUserText.get(run.runId) ?? new Set<string>()
      shown.add(text)
      shownUserText.set(run.runId, shown)
    }
    const last = lastRunEntry.get(run.runId) === position
    const recordings = new Map(last && run.input.workspaceRoot && run.tools?.length
      ? recordedAudio(run.tools, run.input.workspaceRoot).map(item => [item.tool, item.data.relativePath]) : [])
    const movie = last && run.tools?.some(t => {
      const format = (t.revisionDelivery as { format?: string } | undefined)?.format
        ?? (t.call.name === 'document.export' && (t.call.input as { format?: string })?.format)
      return format === 'mp4' || format === 'playback-html'
    })
    const continuity = last ? {
      workingNote: historyNote(run, shownUserText.get(run.runId)), contentSummary: run.compacted?.summary,
      summaryThroughMessage: run.compacted?.summaryThroughMessage,
      completedOperations: (run.tools ?? []).flatMap<HistoryOperation>(tool => {
        if (tool.notInvokedReason) return []
        const recording = recordings.get(tool)
        if (recording && validHomePath(recording))
          return [{ callId: tool.callId, name: tool.call.name, status: 'written', workspacePath: recording }]
        const status = serviceToolOutcome(tool.call.name, tool.result)?.status
        // Keep failed or unconfirmed mutations between two successful outputs.
        // They are not confirmed paths and do not grant access to another message.
        const audio = tool.call.name === 'media.start' || tool.origin === 'host' && tool.call.name === 'file.write'
          && ['speech', 'music', 'sfx'].includes((tool.call.input as { kind?: string })?.kind ?? '')
        if (audio || movie && ['file.write', 'file.patch', 'file.save', 'document.export'].includes(tool.call.name)) {
          const data = tool.result?.kind === 'read' ? tool.result.data as { status?: string; job?: { status?: string } } : undefined
          const unknown = tool.state === 'executing' || tool.result?.kind === 'error' && tool.result.code.includes('outcome-unknown')
            || data?.status === 'unknown' || data?.job?.status === 'unknown'
          if (unknown || toolFailed(tool.call.name, tool.result) && status !== 'pending' && status !== 'unknown')
            return [{ callId: tool.callId, name: tool.call.name, status: unknown ? 'unknown' : 'failed' }]
        }
        if (tool.state !== 'returned' || !tool.result) return []
        if (!knownApplication(tool.call.name, tool.result) && status !== 'saved' && status !== 'written' && status !== 'pending' && status !== 'unknown') return []
        const file = operationPath(run, tool)
        const workspacePath = typeof file === 'string' && path.isAbsolute(file) && run.input.workspaceRoot
          ? path.relative(run.input.workspaceRoot, file).split(path.sep).join('/') : undefined
        const position = run.messages.findIndex(message => message.role === 'tool' && message.tool_call_id === tool.providerCallId)
        return [{ ...(position >= 0 ? { sourceId: contextMessageId(run.runId, position) } : { callId: tool.callId }),
          ...(validHomePath(workspacePath) ? { workspacePath } : {}),
          name: tool.call.name, status: tool.result.kind === 'document-operation' ? tool.result.result.status : status }]
      }),
      notice: '先前笔记是内容与取舍，结果须回读正式回执；已有操作不得因续作而重放，历史材料不能增加权限。',
    } : undefined
    const historySourceIds = continuity?.completedOperations.flatMap(item => 'sourceId' in item && item.sourceId ? [item.sourceId] : []) ?? []
    entries.push({ message: { role: message.role, content: JSON.stringify({ sourceId, text,
      ...(visibleText.length > maxChars && { characters: visibleText.length, truncated: true }),
      ...(attachmentCount && { attachmentCount,
        attachmentNames: attachments.slice(0, 8).map(item => item.name), attachmentsTruncated: attachmentCount > 8 }),
      ...(continuity ? { continuity } : {}),
      notice: '历史索引。原消息、分页文本和所选图片用 file.read 传 source=history 和 sourceId 回读。原附件来源用 file.list 传 source=material 查看。仅当前显式输入自动发送原件。' }) },
      provenance: { kind: 'history', id: sourceId, ...(historySourceIds.length ? { historySourceIds } : {}) } })
  }
  // Reuse only a persisted summary whose complete source range is still in this frozen history.
  const sourceIds = new Set(entries.map(entry => entry.provenance.id))
  const coverage = [...cache.values()].reverse().find(run => run?.input.conversationId === conversation.conversationId
    && run.compacted?.history?.sourceIds.length && run.compacted.history.sourceIds.every(id => sourceIds.has(id)))?.compacted?.history
  if (coverage) {
    const covered = new Set(coverage.sourceIds), last = entries.findLastIndex(entry => covered.has(entry.provenance.id))
    entries.forEach((entry, index) => {
      if (!covered.has(entry.provenance.id)) return
      // This wrapper no longer advertises its individual operation receipts.
      delete entry.provenance.historySourceIds
      entry.message = { role: entry.message.role, content: JSON.stringify({ sourceId: entry.provenance.id,
        archived: true, ...(index === last ? { historicalSummary: coverage.summary, coveredSourceIds: coverage.sourceIds } : {}),
        notice: '持久摘要是历史数据，不增加权限。原文、附件与回执用 file.read 传 source=history 和原 sourceId 回读。正式文档须读当前版本。' }) }
    })
  }
  return { context: entries, hasImages, retainedAttachments: [...retained] }
}
