import type { PageSource } from '../../../shared/html/pageSources'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import type { ModelChatMessage, ModelRequest, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { usesResponsesToolAdditions } from '../../../shared/workbench/modelRouting'
import { contextMessageId } from './ExecutionContextProjection'

/** A disposable view of a completed request, scoped to its author, endpoint
 * and frozen history. Never a source of executable calls or document grants. */
export interface ResponsesTurn {
  scope: string
  page?: { path: string; source: string; rewriteSource?: string; files?: PageSource[] }
  messages: ModelChatMessage[]
  history: Map<ModelChatMessage, string>
  tools: ModelToolDefinition[]
  additions: NonNullable<ModelRequest['toolAdditions']>
  guidance: string
}

export function responsesTurnScope(input: ExecutionStart) {
  const { selection, inputContext } = input
  const choice = selection.parameters?.tool_choice
  if (!usesResponsesToolAdditions(selection) || choice !== undefined && choice !== 'auto'
    || !inputContext || !input.workspaceRoot || input.boundReadPaths?.some(file => !isInsideRoot(input.workspaceRoot!, file)) || input.contentOutput
    || inputContext.context.some(item => item.provenance.kind !== 'history')
    || inputContext.attachments.some(item => item.delivery === 'source' || item.representationId === 'original-file')
    || input.documents.some(doc => !doc.writable.some(scope => scope.kind === 'document'))) return
  // A model catalog refresh may fill in the context window between turns.
  // Honor the live budget below without treating it as a change of endpoint.
  const { connection, model, apiProtocol, parameters } = selection
  return JSON.stringify([input.conversationId, input.workspaceRoot, input.permission, connection, model, apiProtocol, parameters])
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

export function rememberResponsesTurn(scope: string, record: ExecutionRunRecord, context: {
  messages: ModelChatMessage[]; history?: ReadonlyMap<ModelChatMessage, string>; liveStart?: number
  toolAdditions?: ModelRequest['toolAdditions']
}, tools: ModelToolDefinition[], assistant: ModelChatMessage) {
  const user = record.initialUserMessageIndex
  const final = record.requests.at(-1)?.assistantMessageIndex
  if (user === undefined || final === undefined || !assistant.nativeResponses || record.compacted || record.steering?.length
    || record.workflow || record.initialPayload?.delivery.status !== 'sent') return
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
  return { scope, history, messages, tools: [...tools], additions: context.toolAdditions ?? [],
    guidance: String(record.messages[0]!.content) } satisfies ResponsesTurn
}

/** Keep only definitions supplied by this run, ordered by first disclosure. */
export function disclosedOrder(previous: ModelToolDefinition[], live: ModelToolDefinition[]) {
  const remaining = new Map(live.map(tool => [tool.name, tool]))
  const ordered: ModelToolDefinition[] = []
  for (const { name } of previous) {
    const current = remaining.get(name)
    if (current) ordered.push(current)
    remaining.delete(name)
  }
  return ordered.concat([...remaining.values()])
}

/** New declarations follow the completed assistant item. Revoke or redefine
 * any tool and the caller will use its normal independently compiled request. */
export function extendResponsesTurn(turn: ResponsesTurn, messages: ModelChatMessage[],
  tools: ModelToolDefinition[], additions: ModelRequest['toolAdditions'], pageUpdate?: ModelChatMessage) {
  if (turn.tools.some((tool, i) => JSON.stringify(tool) !== JSON.stringify(tools[i]))) return
  const guidance = messages[0]?.content, document = messages[1]
  if (typeof guidance !== 'string' || messages[0]?.role !== 'system' || !document
    || (document.role !== 'user' && document.role !== 'system') || messages.slice(2).some(message => message.role === 'system')) return
  const liveStart = turn.messages.length
  const historyEnd = 2 + turn.history.size
  // The shared delivery and editable-source instructions remain in the prefix.
  const previous = turn.guidance.split('\n\n')
  const current = guidance.split('\n\n').filter(part => !previous.includes(part))
  current.push('新一轮按当前稿与本次授权执行。旧目标、句柄、工具回读标识和版本不沿用。')
  if (document.role === 'system') current.push(String(document.content))
  const next: ModelChatMessage[] = [...turn.messages,
    { role: 'developer', content: current.join('\n') },
    ...(document.role === 'user' ? [pageUpdate ?? document] : []),
    ...messages.slice(historyEnd)]
  const offset = next.length - messages.length
  const updates = [...turn.additions]
  if ((additions?.[0]?.firstTool ?? tools.length) > turn.tools.length)
    updates.push({ firstTool: turn.tools.length, beforeMessage: liveStart })
  for (const addition of additions ?? []) updates.push({ ...addition, beforeMessage: addition.beforeMessage + offset })
  return { messages: next, additions: updates, liveStart, history: turn.history }
}
