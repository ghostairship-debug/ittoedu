import type { PageSource } from '../../../shared/html/pageSources'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import type { ModelChatMessage, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { usesResponsesHistory } from '../../../shared/workbench/modelRouting'
import { latestObservationCapture, observationWindow } from './ExecutionModelImageProjection'
import { contextMessageId, toolResultSourceId } from './ExecutionContextProjection'

/** A disposable view of a completed request, scoped to its author, endpoint
 * and frozen history. Never a source of executable calls or document grants. */
export interface ResponsesTurn {
  scope: string
  page?: { path: string; source: string; entryComplete: boolean; rewriteSource?: string; files?: PageSource[] }
  messages: ModelChatMessage[]
  history: Map<ModelChatMessage, string>
  toolNames: string[]
  guidance: string
  sources: Set<string>
  latest?: ReturnType<typeof latestObservationCapture>
}

export function responsesTurnScope(input: ExecutionStart) {
  const { selection, inputContext } = input
  const choice = selection.parameters?.tool_choice
  if (input.brainExecutor && input.brainExecutor.kind !== 'raw-model' || !usesResponsesHistory(selection) || choice !== undefined && choice !== 'auto'
    || !inputContext || !input.workspaceRoot || input.boundReadPaths?.some(file => !isInsideRoot(input.workspaceRoot!, file)) || input.contentOutput
    || inputContext.context.some(item => item.provenance.kind !== 'history')
    || inputContext.attachments.some(item => item.delivery === 'source' || item.representationId === 'original-file')
    || input.documents.some(doc => !doc.writable.some(scope => scope.kind === 'document'))) return
  // A model catalog refresh may fill in the context window between turns.
  // Honor the live budget below without treating it as a change of endpoint.
  const { connection, model, apiProtocol, parameters } = selection
  // A page quotation may omit the surrounding source. Switching back to the whole
  // document requires the ordinary full presentation even if the file did not change.
  const focusedHtml = input.documents.some(document => document.htmlReferences?.length)
  return JSON.stringify([input.conversationId, input.workspaceRoot, input.permission, connection, model, apiProtocol, parameters, focusedHtml])
}

export function previousResponsesTurn(turn: ResponsesTurn | undefined, scope: string | undefined,
  input: ExecutionStart, path?: string) {
  if (!turn || turn.scope !== scope || turn.page?.path !== path) return
  // A deleted, summarized, substituted or branched conversation must use its
  // newly compiled history. Only Main's source IDs can identify earlier turns.
  const sources = [...turn.history.values()]
  const history = input.inputContext!.context
  if (sources.length === history.length && history.every((item, i) => item.provenance.id === sources[i])) return turn
}

// Match the services behind an ordinary alias when the next turn binds the
// document. History can never supply a tool to the current connection.
function historyTools(tools: ModelToolDefinition[]) {
  const compact = tools.some(t => t.name === 'write')
  return tools.flatMap(t => {
    if (!compact) return [t.name]
    // produce delegates through the same file services as read and write.
    if (t.name === 'produce') return []
    if (t.name === 'read') return ['file.read']
    if (t.name === 'write') return ['file.write', 'file.patch']
    if (t.name !== 'run') return [t.name]
    const fields = t.inputSchema.properties as Record<string, unknown>
    return [fields.input && 'view.check', fields.page && 'view.observe', fields.argv && 'local.run'].filter((s): s is string => !!s)
  })
}

export function rememberResponsesTurn(scope: string, record: ExecutionRunRecord, context: {
  messages: ModelChatMessage[]; history?: ReadonlyMap<ModelChatMessage, string>; liveStart?: number
}, tools: ModelToolDefinition[], assistant: ModelChatMessage, prior?: ResponsesTurn) {
  const user = record.initialUserMessageIndex
  const final = record.requests.at(-1)?.assistantMessageIndex
  if (user === undefined || final === undefined || !assistant.nativeResponses || record.compacted || record.steering?.length
    || record.delegatedBy || record.frozenReview || record.initialPayload?.delivery.status !== 'sent') return
  // A short post-edit review request omits the manuscript and the original guidance.
  // Never anchor a future delta prefix on a synthesized review context.
  // A joined prefix retains its first system message. Later instructions
  // (for example, after opening a newly created page) live in the suffix.
  const expectedGuidance = context.liveStart ? prior?.messages[0]?.content : String(record.messages[0]?.content)
  if (context.messages[0]?.role !== 'system' || context.messages[0].content !== expectedGuidance) return
  const history = new Map(context.history)
  const submitted = record.input.inputContext!.context
  if (!history.size && submitted.length) {
    for (const [i, entry] of submitted.entries()) {
      const message = context.messages[i + 2]
      if (message?.role !== entry.message.role) return
      history.set(message, entry.provenance.id)
    }
  }
  if (history.size !== submitted.length) return
  const messages = [...context.messages, assistant]
  const current = context.liveStart ? record.initialPayload.userMessageIndex : user
  if (current === undefined || messages[current]?.role !== 'user' || history.has(messages[current]!)) return
  history.set(messages[current]!, contextMessageId(record.runId, user))
  history.set(assistant, contextMessageId(record.runId, final))
  // Host-owned positions only, never parse references from authored text.
  // Keep no run-wide read grant and no executable capabilities.
  const sources = new Set(context.liveStart ? prior?.sources : undefined)
  for (const tool of record.tools) if (tool.origin !== 'host' && tool.state === 'returned' && tool.result?.kind === 'read'
    && (tool.call.name === 'view.observe' || tool.call.name === 'view.check'))
    sources.add(toolResultSourceId(record.runId, tool.callId))
  for (let index = record.initialMessageCount; index < final; index++) {
    const message = record.messages[index]!
    if (message.role === 'user' && Array.isArray(message.content) && message.content.some(part =>
      part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url'))
      sources.add(contextMessageId(record.runId, index))
  }
  // An inherited preview still belongs to its original service, even if
  // the latest turn only read the saved observation from history.
  const toolNames = [...new Set([...(context.liveStart && prior ? prior.toolNames : []), ...historyTools(tools)])]
  return { scope, history, messages, latest: latestObservationCapture(messages), sources, toolNames,
    guidance: String(record.messages[0]!.content) } satisfies ResponsesTurn
}

/** A connection change invalidates the prefix. A prefix can never supply tools. */
export function extendResponsesTurn(turn: ResponsesTurn, messages: ModelChatMessage[],
  tools: ModelToolDefinition[], pageUpdate?: ModelChatMessage) {
  // Scope, page and history already match. Once that same page is bound,
  // its author can use the underlying file and preview services directly.
  // Losing one of those services still resets history. A previous declaration
  // never supplies the current request with definitions or permissions.
  const available = new Set(historyTools(tools))
  const bound = turn.page && ['file.write', 'view.observe', 'view.check'].every(name => available.has(name))
  if (turn.toolNames.some(name => name !== 'tools.load' && !(bound && name === 'html.create') && !available.has(name))) return
  const guidance = messages[0]?.content, document = messages[1]
  if (typeof guidance !== 'string' || messages[0]?.role !== 'system' || !document
    || (document.role !== 'user' && document.role !== 'system') || messages.slice(2).some(message => message.role === 'system')) return
  const liveStart = turn.messages.length
  const historyEnd = 2 + turn.history.size
  // The shared delivery and editable-source instructions remain in the prefix.
  const previous = turn.guidance.split('\n\n')
  const current = guidance.split('\n\n').filter(part => !previous.includes(part))
  current.push('新一轮按当前稿与本次授权执行。旧观察可按来源回读。旧目标、句柄、版本不沿用。')
  if (document.role === 'system') current.push(String(document.content))
  const suffix = messages.slice(historyEnd)
  const next: ModelChatMessage[] = [...turn.messages,
    { role: 'developer', content: current.join('\n') },
    ...(document.role === 'user' ? [pageUpdate ?? document] : []),
    ...(turn.latest ? observationWindow(suffix, turn.latest).messages : suffix)]
  return { messages: next, liveStart, history: turn.history }
}
