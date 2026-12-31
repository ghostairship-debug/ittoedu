import { randomUUID } from 'node:crypto'
import { markPayloadSent, type PayloadCompiler } from '../../../../core/execution/PayloadCompiler'
import { serializeModelPayload } from '../../providers/ModelProviderRouter'
import type { ExecutionModelRecord, ExecutionRunRecord, ExecutionToolRecord } from '../../../../shared/workbench/execution'
import type { ExecutionEventInput } from '../../../../shared/workbench/executionEvents'
import type { ModelAssistantMessage, ModelProvider, ModelSelection, ModelUsage } from '../../../../shared/workbench/modelProvider'
import type { ToolResult } from '../../../../shared/workbench/tools'
import type { ExecutionEventStore } from '../ExecutionEventStore'
import type { BrainExecutor } from '../executors/types'
import type { NodeName, SourceCommit, ThinRuntimeOptions, DeliveryResult } from './types'

const labels: Record<NodeName, string> = { main_session: '主会话', author: '作者', host_deliver: '保存与交付',
  final_reply: '整理交付回执', open_agent: '开放任务' }

/** One projection of provider, Pi, CLI and delivery facts into the existing desktop journal. */
export class TurnJournal {
  node: NodeName = 'main_session'
  constructor(readonly record: ExecutionRunRecord, private events: ExecutionEventStore,
    readonly save: () => Promise<void>) {}

  private entry(itemId: string, type: ExecutionEventInput['type'], data: ExecutionEventInput['data'],
    update: ExecutionEventInput['update'] = 'snapshot') {
    const { runId, input: { conversationId, taskId } } = this.record
    const eventId = type === 'document.commit' ? runId + ':' + itemId : randomUUID()
    return { eventId, time: Date.now(), source: 'builtin',
      runId, conversationId, taskId, type, itemId, update, data } satisfies ExecutionEventInput
  }

  event(...args: Parameters<TurnJournal['entry']>) {
    return this.events.append(this.entry(...args))
  }

  enter(node: NodeName) {
    this.node = node
    return this.event('run-state', 'run.state', { status: 'running', label: labels[node],
      phase: node === 'host_deliver' ? 'tool' : 'waiting-response' })
  }

  async commit({ documentId, path, revision }: SourceCommit, itemId = randomUUID() as string) {
    const tool = this.record.tools.findLast(t => t.state === 'executing' && (t.call.name === 'write' || t.call.name === 'patch'))
    if (tool) tool.effectTargets = [{ documentId, target: { kind: 'document' } }]
    if (path) (this.record.documentPaths ??= {})[documentId] = path
    await this.save()
    await this.event(itemId, 'document.commit', { documentId, revision, status: 'applied', applicationStatus: 'applied',
      documentName: path || '网页草稿' })
  }

  private async begin(requestId: string, selection: ModelSelection) {
    const { connection, model } = selection
    const request: ExecutionModelRecord = { requestId, state: 'sending',
      ...(this.node === 'author' && { kind: 'file-author' }),
      selection: { connectionId: connection.id, connectionRevision: connection.revision,
        model, provider: connection.provider, billingKind: connection.billing.kind } }
    this.record.requests.push(request)
    await this.save()
    return request
  }

  private delta(id: string, type: 'text' | 'reasoning', text: string) {
    this.events.enqueue(this.entry(id + ':' + type + '.delta', type, { requestId: id, text }, 'append'))
  }

  private usage(request: ExecutionModelRecord, usage: ModelUsage) {
    const { inputTokens, outputTokens, totalTokens, reasoningTokens, cachedInputTokens, cacheWriteInputTokens } = usage
    const { requestId } = request
    request.usage = usage
    request.inputTokens = inputTokens
    request.outputTokens = outputTokens
    this.events.enqueue(this.entry(requestId + ':usage', 'usage', { requestId, usage: { inputTokens, outputTokens,
      totalTokens, reasoningTokens, cachedInputTokens, cacheWriteInputTokens } }))
  }

  private async finish(request: ExecutionModelRecord, assistant?: ModelAssistantMessage, usage?: ModelUsage) {
    const { requestId } = request
    if (assistant) {
      request.assistantMessageIndex = this.record.messages.push(assistant) - 1
      request.state = 'completed'
      if (assistant.content) await this.event(requestId + ':text.delta', 'text', { requestId, text: assistant.content })
    } else request.state = 'failed'
    if (usage && request.usage !== usage) this.usage(request, usage)
    await this.save()
  }

  provider(upstream: ModelProvider, compiler?: PayloadCompiler): ModelProvider {
    const log = this
    return { async *stream(input, options) {
      const initial = !log.record.requests.length && log.record.initialPayload
      if (compiler && initial) {
        const manifest = { ...initial, userMessageIndex: input.messages.findLastIndex(m => m.role === 'user') }
        log.record.initialPayload = compiler.finalize({ ...input, tools: input.tools ?? [], manifest,
          serialized: serializeModelPayload(input) }).manifest
      }
      const request = await log.begin(input.requestId, input.selection)
      let usage: ModelUsage | undefined
      try {
        for await (const event of upstream.stream(input, options)) {
          options?.signal?.throwIfAborted()
          if (initial && log.record.initialPayload?.delivery.status === 'prepared'
            && (event.type === 'response.started' || event.type === 'response.completed')) {
            log.record.initialPayload = markPayloadSent(log.record.initialPayload, { kind: 'backend-accepted',
              requestId: input.requestId, payloadDigest: log.record.initialPayload.payloadDigest, acceptedAt: Date.now() })
          }
          if ('usage' in event && event.usage) usage = { ...usage, ...event.usage }
          if ('responseId' in event) {
            request.responseId = event.responseId
            request.actualModel = event.actualModel ?? request.actualModel
          }
          if (event.type === 'text.delta' || event.type === 'reasoning.delta')
            log.delta(input.requestId, event.type === 'text.delta' ? 'text' : 'reasoning', event.text)
          if (event.type === 'response.completed') {
            request.finishReason = event.finishReason
            request.finishDetails = event.finishDetails
            await log.finish(request, event.assistant, usage)
          } else if (event.type === 'response.failed') {
            request.failure = event.failure
            await log.finish(request, undefined, usage)
          }
          yield event
        }
      } finally {
        if (request.state === 'sending') await log.finish(request, undefined, usage)
      }
    } }
  }

  codex(executor: BrainExecutor): ThinRuntimeOptions['codex'] {
    return { runTurn: async (input, notify) => {
      const request = await this.begin(randomUUID(), this.record.input.selection)
      try {
        const result = await executor.runTurn(input, event => {
          notify?.(event)
          if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
            this.delta(request.requestId, event.type === 'text-delta' ? 'text' : 'reasoning', event.text)
          } else if (event.type === 'usage') {
            try { this.usage(request, event.usage) }
            catch (error) {
              request.failure = { outcome: 'unknown', kind: 'transport', code: 'usage-event-failed',
                message: error instanceof Error ? error.message : String(error) }
            }
          }
        })
        request.finishReason = result.outcome === 'completed' ? 'stop' : result.outcome
        await this.finish(request, result.outcome === 'completed' ? { role: 'assistant', content: result.text } : undefined, result.usage)
        return result
      } finally {
        if (request.state === 'sending') await this.finish(request)
      }
    } }
  }

  async call(id: string, name: string, input: unknown, host = false) {
    const { tools, requests } = this.record
    const tool: ExecutionToolRecord = { callId: randomUUID(), providerCallId: id,
      requestId: requests.at(-1)?.requestId ?? this.record.runId, state: 'executing', startedAt: Date.now(),
      call: { name, input }, ...(host && { origin: 'host' }) }
    tools.push(tool)
    await this.save()
    await this.event(tool.callId, 'tool', { toolName: name, origin: tool.origin, status: 'running', input: JSON.stringify(input) })
    return tool
  }

  async returned(tool: ExecutionToolRecord, result: ToolResult) {
    tool.result = result
    tool.state = 'returned'
    tool.receiptTime = Date.now()
    await this.save()
    await this.event(tool.callId, 'tool', { toolName: tool.call.name, origin: tool.origin,
      ...(result.kind === 'error' ? { status: 'failed', error: result.message } : { status: 'completed' }),
      output: JSON.stringify(result) }, 'append')
  }

  readonly onTool: NonNullable<ThinRuntimeOptions['onTool']> = async event => {
    if (event.type === 'tool_execution_start') {
      await this.call(event.toolCallId, event.toolName, event.args)
      return
    }
    const tool = this.record.tools.findLast(t => t.providerCallId === event.toolCallId && t.state === 'executing')
    if (!tool) return
    const text = event.result.content?.filter((c: { type: string }) => c.type === 'text')
      .map((c: { text: string }) => c.text).join('\n') ?? ''
    let data: unknown = text
    try { data = JSON.parse(text) } catch { /* plain response */ }
    await this.returned(tool, event.result.details?.receipt ?? (event.isError
      ? { kind: 'error', code: 'tool-error', message: text } : { kind: 'read', data }))
  }

  async delivery(result: DeliveryResult) {
    const missing = []
    for (const target of result.targets) {
      if (target.status === 'skipped') continue
      const name = target.kind === 'source' ? 'document.save' : 'document.export'
      const tool = await this.call(target.operationId ?? randomUUID(), name,
        { destination: target.destination, format: target.kind }, true)
      if (target.status === 'failed') missing.push(target.destination + ' ' + target.error)
      await this.returned(tool, target.status === 'failed'
        ? { kind: 'error', code: target.unknown ? 'tool-outcome-unknown' : 'delivery-failed',
          message: target.error ?? '交付失败', data: target }
        : { kind: 'read', data: { ...target, path: target.destination,
          status: target.kind === 'source' ? 'saved' : 'written' } })
    }
    if (missing.length) this.record.remainingGoal = missing
  }
}
