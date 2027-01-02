import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { currentExport, exportFact, saveFact, savedFilePath } from '../../../../core/tools/modelToolResult'
import { markPayloadSent, type PayloadCompiler } from '../../../../core/execution/PayloadCompiler'
import { serializeModelPayload } from '../../providers/ModelProviderRouter'
import type { ExecutionModelRecord, ExecutionRunRecord, ExecutionToolRecord } from '../../../../shared/workbench/execution'
import type { ExecutionEventInput } from '../../../../shared/workbench/executionEvents'
import type { ModelAssistantMessage, ModelProvider, ModelSelection, ModelUsage } from '../../../../shared/workbench/modelProvider'
import { isStoryboardSuggestion, storyboardMessage } from '../../../../shared/workbench/storyboardChat'
import type { ToolResult } from '../../../../shared/workbench/tools'
import type { ExecutionEventStore } from '../ExecutionEventStore'
import type { BrainExecutor } from '../executors/types'
import type { NodeName, SourceCommit, ThinRuntimeOptions, DeliveryOperation, DeliveryResult, TargetReceipt } from './types'

type Scope = {
  role: NodeName
  nodeId: string
  requests: Map<string, string>
  calls: Map<string, ExecutionToolRecord>
  requestId?: string
  tool?: ExecutionToolRecord
}

const labels: Record<NodeName, string> = { worker: '工作节点', main_session: '主会话', author: '作者', host_deliver: '保存与交付',
  visual_review: '核查渲染画面', final_reply: '整理交付回执', open_agent: '开放任务' }

/** One projection of provider, Pi, CLI and delivery facts into the existing desktop journal. */
export class TurnJournal {
  private readonly local = new AsyncLocalStorage<Scope>()

  scope<T>(role: NodeName, nodeId: string, run: () => T, requestId?: string): T {
    return this.local.run({ role, nodeId, requestId, calls: new Map(), requests: new Map() }, run)
  }

  private get context() {
    const scope = this.local.getStore()
    if (!scope) throw new Error('缺少执行节点上下文')
    return scope
  }

  get currentTool() {
    const tool = this.context.tool
    if (!tool) throw new Error('缺少工具调用上下文')
    return tool
  }

  bindTool<T>(id: string, execute: () => T): T {
    const scope = this.context
    const tool = scope.calls.get(id)
    if (!tool) throw new Error('未登记的工具调用 ' + id)
    return this.local.run({ ...scope, tool, requestId: tool.requestId }, execute)
  }

  hasCommit = false
  storyboard = false
  constructor(readonly record: ExecutionRunRecord, private events: ExecutionEventStore,
    readonly save: () => Promise<void>) {}

  private entry(itemId: string, type: ExecutionEventInput['type'], data: ExecutionEventInput['data'],
    update: ExecutionEventInput['update'] = 'snapshot') {
    const { runId, input: { conversationId, taskId } } = this.record
    const scope = this.local.getStore()
    if (scope) data = { role: scope.role, nodeId: scope.nodeId, requestId: scope.requestId, callId: scope.tool?.callId, ...data }
    const eventId = type === 'document.commit' ? runId + ':' + itemId : randomUUID()
    return { eventId, time: Date.now(), source: 'builtin',
      runId, conversationId, taskId, type, itemId, update, data } satisfies ExecutionEventInput
  }

  event(...args: Parameters<TurnJournal['entry']>) {
    return this.events.append(this.entry(...args))
  }

  enter(node = this.context.role) {
    return this.event('run-state', 'run.state', { status: 'running', label: labels[node],
      role: node, waitReason: node === 'host_deliver' ? 'delivery' : 'model', phase: node === 'host_deliver' ? 'tool' : 'waiting-response' })
  }

  async markUsable(at: number) {
    if (this.record.firstUsableDraftAt !== undefined && this.record.firstUsableDraftAt <= at) return
    this.record.firstUsableDraftAt = at
    await this.save()
  }

  async commit({ documentId, path, revision, untitled, usableAt }: SourceCommit, itemId = randomUUID() as string, tool = this.context.tool) {
    this.hasCommit = true
    if (tool && (tool.call.name === 'write' || tool.call.name === 'patch')) tool.effectTargets = [{ documentId, target: { kind: 'document' } }]
    if (usableAt !== undefined) this.record.firstUsableDraftAt = Math.min(this.record.firstUsableDraftAt ?? usableAt, usableAt)
    if (path && !untitled) (this.record.documentPaths ??= {})[documentId] = path
    await this.save()
    await this.event(itemId, 'document.commit', { documentId, revision, callId: tool?.callId, status: 'applied', applicationStatus: 'applied',
      firstUsableDraftAt: this.record.firstUsableDraftAt, documentName: path || '网页草稿' })
  }

  private async begin(requestId: string, selection: ModelSelection, preparationStartedAt = Date.now()) {
    if (this.storyboard && this.context.role === 'main_session') delete this.record.storyboardSuggestionIndex
    const { connection, model } = selection
    const { role, nodeId } = this.context
    const request: ExecutionModelRecord = { requestId, role, nodeId, state: 'sending', waitReason: 'model',
      timing: { preparationStartedAt, preparationFinishedAt: Date.now() },
      ...((role === 'author' || role === 'visual_review' || role === 'worker') && { kind: 'file-author' }),
      selection: { connectionId: connection.id, connectionRevision: connection.revision,
        model, provider: connection.provider, billingKind: connection.billing.kind } }
    this.record.requests.push(request)
    await this.save()
    return request
  }

  private delta(id: string, type: 'text' | 'reasoning', text: string) {
    // A storyboard reply can be a JSON edit. Display the completed text or its preview notice once.
    if (this.storyboard && this.context.role === 'main_session' && type === 'text') return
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
    request.timing!.completedAt ??= Date.now()
    if (assistant) {
      request.assistantMessageIndex = this.record.messages.push(assistant) - 1
      request.state = 'completed'
      if (assistant.content) {
        const proposal = this.storyboard && request.role === 'main_session' && request.finishReason === 'stop'
          && !assistant.tool_calls?.length && isStoryboardSuggestion(assistant.content)
        if (proposal) this.record.storyboardSuggestionIndex = request.assistantMessageIndex
        await this.event(requestId + ':text.delta', 'text', { requestId, text: proposal ? storyboardMessage : assistant.content })
      }
    } else request.state = 'failed'
    if (usage && request.usage !== usage) this.usage(request, usage)
  }

  provider(upstream: ModelProvider, compiler?: PayloadCompiler): ModelProvider {
    const log = this
    return { async *stream(input, options) {
      const start = Date.now()
      const scope = log.context
      const workflowInput = log.record.input.workflow && (scope.role === 'author' || scope.role === 'worker' &&
        log.record.input.workflow.nodes.some(n => n.kind === 'worker' && n.singlePass && !n.materialHandoff &&
          scope.nodeId === log.record.runId + ':' + n.id))
      const initial = (scope.role === 'main_session' && !log.record.requests.length || workflowInput &&
        log.record.initialPayload?.delivery.status === 'prepared') && log.record.initialPayload
      if (compiler && initial) {
        const manifest = { ...initial, userMessageIndex: input.messages.findLastIndex(m => m.role === 'user') }
        log.record.initialPayload = compiler.finalize({ ...input, tools: input.tools ?? [], manifest,
          serialized: serializeModelPayload(input) }).manifest
      }
      const request = await log.begin(input.requestId, input.selection, start)
      const timing = request.timing!
      const consumption = timing.consumption = { events: 0, totalMs: 0, maxMs: 0 }
      timing.adapterEnteredAt = Date.now()
      let usage: ModelUsage | undefined
      try {
        for await (const event of upstream.stream(input, { ...options, onTiming: snapshot => {
          timing.provider = { ...snapshot }
          options?.onTiming?.(snapshot)
        } })) {
          const received = Date.now()
          if (request.firstEventWaitMs === undefined) {
            request.firstEventWaitMs = received - start
            await log.event('run-state', 'run.state', { phase: 'generating', status: 'running', requestId: request.requestId })
          }
          if (event.type === 'text.delta' && event.text && !event.nonDelivery
            || event.type === 'tool.delta' && event.argumentsDelta
            || event.type === 'response.completed' && (event.assistant.content || event.toolCalls.some(call => call.argumentsText)))
            request.firstContentWaitMs ??= received - start
          if (event.type === 'response.completed' || event.type === 'response.failed') timing.completedAt = received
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
            for (const call of event.toolCalls) scope.requests.set(call.id, request.requestId)
            request.finishReason = event.finishReason
            request.finishDetails = event.finishDetails
            await log.finish(request, event.finishReason === 'content_filter' ? undefined : event.assistant, usage)
          } else if (event.type === 'response.failed') {
            request.failure = event.failure
            await log.finish(request, undefined, usage)
          }
          const elapsed = Date.now() - received
          consumption.events++
          consumption.totalMs += elapsed
          consumption.maxMs = Math.max(consumption.maxMs, elapsed)
          if (request.state !== 'sending') await log.save()
          yield event
        }
      } finally {
        if (request.state === 'sending') {
          await log.finish(request, undefined, usage)
          await log.save()
        }
      }
    } }
  }

  codex(executor: BrainExecutor): NonNullable<ThinRuntimeOptions['codex']> {
    return { runTurn: async (input, notify) => {
      const request = await this.begin(this.context.requestId ?? randomUUID(), this.record.input.selection)
      try {
        const { requestId, timing } = request
        const scope = { ...this.context, requestId }
        const tools = input.toolExecutor
        const note = (content: boolean) => {
          const elapsed = Date.now() - timing!.preparationStartedAt
          request.firstEventWaitMs ??= elapsed
          if (content) request.firstContentWaitMs ??= elapsed
        }
        timing!.adapterEnteredAt = Date.now()
        const result = await executor.runTurn({ ...input, toolExecutor: tools && { ...tools,
          execute: (call, signal) => this.local.run(scope, () => tools.execute(call, signal)) } }, event => this.local.run(scope, () => {
          note(event.type === 'text-delta' && !!event.text)
          notify?.(event)
          if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
            this.delta(request.requestId, event.type === 'text-delta' ? 'text' : 'reasoning', event.text)
          } else if (event.type === 'usage') this.usage(request, event.usage)
        }))
        note(!!result.text)
        request.finishReason = result.outcome === 'completed' ? 'stop' : result.outcome
        await this.finish(request, result.outcome === 'completed' ? { role: 'assistant', content: result.text } : undefined, result.usage)
        return result
      } finally {
        if (request.state === 'sending') await this.finish(request)
        await this.save()
      }
    } }
  }

  private startTool(id: string, name: string, input: unknown, host: boolean) {
    const { tools } = this.record
    const { role, nodeId, requests, requestId: bound } = this.context
    const requestId = host ? bound ?? this.record.runId : bound ?? requests.get(id)
    if (!requestId) throw new Error('未绑定模型请求的工具调用 ' + id)
    const tool: ExecutionToolRecord = { callId: host ? id : randomUUID(), providerCallId: id,
      requestId, role, nodeId, waitReason: name, state: 'executing', startedAt: Date.now(),
      call: { name, input }, ...(host && { origin: 'host' }) }
    if (!host) this.context.calls.set(id, tool)
    tools.push(tool)
    return tool
  }

  async call(id: string, name: string, input: unknown, host = false) {
    const tool = this.startTool(id, name, input, host)
    try {
      await this.save()
      await this.event(tool.callId, 'tool', { requestId: tool.requestId, callId: tool.callId, waitReason: tool.waitReason,
        toolName: name, origin: tool.origin, status: 'running', input: JSON.stringify(input) })
      return tool
    } catch (error) {
      if (!host) this.releaseCall(id, tool)
      throw error
    }
  }

  async beginMedia(job: NonNullable<ExecutionToolRecord['mediaJob']>) {
    const tool = this.currentTool
    tool.mediaJob = job
    tool.result = { kind: 'read', data: { status: job.status, jobId: job.jobId, path: job.path } }
    await this.save()
    return async (receipt: ToolResult) => {
      if (job.status !== 'in_progress') return
      job.status = receipt.kind !== 'error' ? 'completed' : receipt.code === 'tool-outcome-unknown' ? 'unknown' : 'failed'
      await this.returned(tool, receipt)
    }
  }

  async returned(tool: ExecutionToolRecord, result: ToolResult, projection?: ExecutionEventInput['data']) {
    tool.result = result
    tool.state = 'returned'
    tool.receiptTime = Date.now()
    await this.save()
    const name = tool.call.name
    const file = savedFilePath(tool), saved = saveFact(name, result), exported = exportFact(name, result)
    const publication = file ? { operationId: tool.providerCallId, saveStatus: 'saved' as const, saved: true as const, savedRevision: saved?.savedRevision,
      documentId: saved?.documentId, revision: saved?.savedRevision, targetLabel: file, destination: file }
      : exported?.path && currentExport(exported) ? { operationId: tool.providerCallId, exported: true as const, exportedRevision: exported.exportedRevision,
        documentId: exported.documentId, revision: exported.exportedRevision, targetLabel: exported.path, destination: exported.path,
        ...(exported.format === 'html-offline' && { offlinePage: 'written' as const }) } : {}
    await this.event(tool.callId, 'tool', { requestId: tool.requestId, callId: tool.callId, waitReason: tool.waitReason, toolName: name, origin: tool.origin, ...publication, ...projection,
      ...(tool.notInvokedReason ? { status: 'not-started' } : result.kind === 'error' ? { status: 'failed', error: result.message } : { status: 'completed' }),
      output: JSON.stringify(result) }, projection ? 'snapshot' : 'append')
  }

  private releaseCall(id: string, tool: ExecutionToolRecord) {
    const { calls, requests } = this.context
    if (calls.get(id) !== tool) return
    calls.delete(id)
    requests.delete(id)
  }

  readonly onTool: NonNullable<ThinRuntimeOptions['onTool']> = async event => {
    if (event.type === 'tool_execution_start') {
      await this.call(event.toolCallId, event.toolName, event.args)
      return
    }
    const tool = this.context.calls.get(event.toolCallId)
    if (!tool) throw new Error('工具回执缺少调用 ' + event.toolCallId)
    this.releaseCall(event.toolCallId, tool)
    const text = event.result.content?.filter((c: { type: string }) => c.type === 'text')
      .map((c: { text: string }) => c.text).join('\n') ?? ''
    let data: unknown = text
    try { data = JSON.parse(text) } catch { /* plain response */ }
    // A fast background completion can arrive before Pi echoes the acceptance.
    if ((tool.call.name === 'image' || tool.call.name === 'sound') && (data as { status?: string })?.status === 'in_progress') {
      if (!tool.mediaJob) {
        tool.result = { kind: 'read', data }
        await this.save()
      }
      return
    }
    await this.returned(tool, event.result.details?.receipt ?? (event.isError
      ? { kind: 'error', code: 'tool-error', message: text } : { kind: 'read', data }))
  }

  async beginDelivery({ operationId, destination, kind, requestDigest, revision, source, companion }: DeliveryOperation) {
    await this.call(operationId, kind === 'source' ? 'document.save' : 'document.export',
      { destination, format: kind, requestDigest, revision, source, ...(companion && { companion }) }, true)
  }

  async delivered(target: TargetReceipt) {
    if (target.status === 'skipped') return
    const { operationId, destination, revision, fact } = target
    if (target.reusedFrom) return
    const pending = operationId ? this.record.tools.find(t => t.origin === 'host' && t.providerCallId === operationId) : undefined
    if (pending?.state === 'returned') return
    const source = target.kind === 'source'
    const name = source ? 'document.save' : 'document.export'
    // A clean new file already has its exclusive creation receipt.
    const input = { destination, format: target.kind }
    const tool = pending ?? this.startTool(operationId ?? randomUUID(), name, input, true)
    if (fact && revision !== undefined)
      tool.hostExpectedDocument = { documentId: fact.documentId, epoch: fact.epoch, revision }
    const published = fact ? fact.status === 'saved' || fact.status === 'written' : target.status === 'delivered'
    const projection = { operationId, input: JSON.stringify(input) }
    const identity = { ...projection, destination, revision, targetLabel: destination, documentId: fact?.documentId }
    if (!published) {
      await this.returned(tool, { kind: 'error', code: target.unknown ? 'tool-outcome-unknown' : target.failureCode ?? 'delivery-failed',
        message: target.error ?? '交付失败', data: target }, identity)
      return
    }
    // Publication and validation are independent. Keep an actual write even
    // when diagnostics make this revision unsuitable for the next step.
    const data = { ...fact, operationId, destination, path: destination, ...(source
      ? { status: 'saved', saved: true, savedRevision: fact && 'dirty' in fact ? fact.savedRevision : revision }
      : { status: 'written', exported: true, format: target.kind,
          exportedRevision: fact && 'format' in fact ? fact.exportedRevision : revision }) }
    if (target.status === 'delivered' && (target.kind === 'source' || target.kind === 'html-offline'))
      this.record.firstUsableDraftAt ??= Date.now()
    await this.returned(tool, { kind: 'read', data }, fact ? projection : {
      ...identity, ...(source ? { saveStatus: 'saved', saved: true, savedRevision: revision }
        : { exported: true, exportedRevision: revision, ...(target.kind === 'html-offline' && { offlinePage: 'written' }) }),
    })
  }

  async delivery(result: DeliveryResult) {
    for (const target of result.targets) await this.delivered(target)
    this.remaining(result)
  }

  remaining(result: DeliveryResult) {
    const missing = result.targets.filter(t => t.status === 'failed').map(t => t.destination + ' ' + t.error)
    this.record.remainingGoal = missing.length ? missing : undefined
  }
}
