import { createHash } from 'node:crypto'
import type { ModelChatMessage } from '../../../../shared/workbench/modelProvider'
import { CodexAppServerClient, CodexRpcError, type CodexAppServerOptions } from './CodexAppServerClient'
import {
  cliInput, errorMessage, isObject, sessionKey, SupersededProposalError, TurnOutput, untilAborted,
  type BrainEventWriter, type BrainExecutor, type BrainToolResultContent, type BrainTurnRequest,
  type BrainTurnResult, type Fields, type NodeMcpServer,
} from './types'

export class ControlledModeUnsupportedError extends Error {
  constructor(cause: unknown) {
    super('当前 Codex 不支持 isolatedDynamicTools，未启用审批拦截备选模式。' + errorMessage(cause), { cause })
    this.name = 'ControlledModeUnsupportedError'
  }
}

function isolationUnsupported(error: unknown) {
  if (!(error instanceof CodexRpcError)) return false
  // -32600 is also used for missing instructions and invalid isolation settings.
  if (error.code === -32600 && /^(invalid request|unsupported|unknown field)?$/i.test(error.message.trim())) return true
  return /isolated[_ ]?dynamic[_ ]?tools|unknown field.*dynamicTools/i.test(error.message)
    && /unknown|unrecognized|unsupported|unavailable|not (?:yet )?support|doesn't support|不支持|未知字段/i.test(error.message)
}

export interface CodexExecutorOptions extends CodexAppServerOptions {
  mcpServer?: NodeMcpServer
  onOpenRequest?(method: string, params: Fields, signal: AbortSignal): Promise<unknown>
  interruptTimeoutMs?: number
}

function toolResponse(result: BrainToolResultContent) {
  return { success: !result.isError, contentItems: [
    { type: 'inputText', text: result.text },
    ...(result.images ?? []).map(({ imageUrl }) => ({ type: 'inputImage', imageUrl })),
  ] }
}

function decline(method: string) {
  switch (method) {
    case 'item/tool/call': return toolResponse({ isError: true, text: '未匹配到当前有效的工具调用' })
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval': return { decision: 'decline' }
    case 'item/permissions/requestApproval': return { permissions: {}, scope: 'turn' }
    case 'item/tool/requestUserInput': return { answers: {} }
    case 'mcpServer/elicitation/request': return { action: 'decline' }
    default: throw new CodexRpcError(-32601, '不支持的 Codex 请求 ' + method)
  }
}

const counters = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'cacheWriteInputTokens', 'totalTokens'] as const
type Totals = Partial<Record<typeof counters[number], number>>

function totals(raw: unknown): Totals | undefined {
  if (!isObject(raw)) return
  const result: Totals = {}
  for (const field of counters) {
    const value = field === 'reasoningTokens' && 'reasoningOutputTokens' in raw ? raw.reasoningOutputTokens : raw[field]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return
    result[field] = value
  }
  return result
}

function minus(after: Totals, before?: Totals): Totals {
  const result: Totals = {}
  for (const field of counters) {
    const value = after[field]
    if (value !== undefined) result[field] = value - (before?.[field] ?? 0)
  }
  return result
}

interface Thread {
  id: string
  fallback: boolean
  previousTotal?: Totals
  synced?: { fingerprints: string[]; reply: string }
  steeringCount?: number
}

// Only leading instructions can move out of the transcript without reordering a later correction.
function withInstructions(req: BrainTurnRequest): BrainTurnRequest {
  if (!req.messages) return req
  const system = [req.baseInstructions], developer = [req.developerInstructions]
  let start = 0
  for (const { role, content } of req.messages) {
    if (role !== 'system' && role !== 'developer') break
    const text = typeof content === 'string' ? content
      : Array.isArray(content) && content.every(part => isObject(part) && part.type === 'text' && typeof part.text === 'string')
        ? content.map(part => isObject(part) && part.text).join('\n') : undefined
    if (text === undefined) break
    if (role === 'system') system.push(text)
    else developer.push(text)
    start++
  }
  return { ...req, baseInstructions: system.filter(Boolean).join('\n\n') || undefined,
    developerInstructions: developer.filter(Boolean).join('\n\n') || undefined, messages: req.messages.slice(start) }
}

const fingerprint = (message: ModelChatMessage) => createHash('sha256').update(JSON.stringify(message)).digest('hex')

export class CodexAppServerExecutor implements BrainExecutor {
  readonly kind = 'codex-cli'
  private client?: CodexAppServerClient
  private idle = new Map<string, Thread>()
  private active = new Map<string, CodexTurn>()

  constructor(private readonly options: CodexExecutorOptions = {}) {}

  private connect() {
    if (this.client) return this.client
    const client = new CodexAppServerClient({ ...this.options, experimentalApi: true, onExit: error => {
      if (this.client !== client) return
      this.client = undefined
      this.idle.clear()
      for (const turn of this.active.values()) turn.disconnected(error)
      this.active.clear()
      this.options.onExit?.(error)
    } })
    client.onServerRequest((method, params) => {
      const turn = typeof params.threadId === 'string' && this.active.get(params.threadId)
      return turn ? turn.handle(method, params) : decline(method)
    })
    this.client = client
    return client
  }

  private async startThread(client: CodexAppServerClient, req: BrainTurnRequest): Promise<Thread> {
    const { toolProjection, signal, model, baseInstructions, developerInstructions } = req
    const start = async (params: Fields, fallback = false) => {
      const { thread } = await client.request('thread/start', { model, ...params }, signal)
      if (!isObject(thread) || typeof thread.id !== 'string' || !thread.id) throw new Error('Codex 未返回线程 ID')
      return { id: thread.id, fallback }
    }
    if (req.mode === 'open') {
      return start({ cwd: req.cwd, approvalPolicy: req.approvalPolicy ?? 'on-request', baseInstructions, developerInstructions })
    }
    try {
      if (client.capabilities.isolatedDynamicTools === false) throw new CodexRpcError(-32600, 'isolatedDynamicTools unavailable')
      return await start({
        ephemeral: true, isolatedDynamicTools: true, environments: [],
        baseInstructions: baseInstructions ?? '你是果铃助手。', developerInstructions: developerInstructions ?? '根据实际工具结果回答。',
        dynamicTools: toolProjection.codexDynamicTools.map(tool => ({ ...tool, type: 'function' })),
      })
    } catch (error) {
      if (!isolationUnsupported(error)) throw error
      if (!req.allowApprovalInterceptionFallback) throw new ControlledModeUnsupportedError(error)
      const server = this.options.mcpServer?.(toolProjection.mcpAllowList)
      if (!server && toolProjection.mcpAllowList.length) throw new Error('审批拦截模式需要节点精简 MCP Server')
      const servers = server ? { [server.name]: { command: server.command, args: server.args, env: server.env,
        enabled_tools: toolProjection.mcpAllowList, default_tools_approval_mode: 'approve' } } : {}
      return start({ cwd: req.cwd, sandbox: 'read-only', approvalPolicy: 'on-request', baseInstructions, developerInstructions,
        config: { web_search: 'disabled', mcp_servers: servers } }, true)
    }
  }

  async runTurn(req: BrainTurnRequest, onEvent?: BrainEventWriter): Promise<BrainTurnResult> {
    const out = new TurnOutput(onEvent)
    if (req.mode === 'open' && (req.toolProjection.profile !== 'open-agent' || !req.cwd)) {
      throw new Error('开放 Codex 仅适用于指定工作区的 open-agent 节点')
    }
    req = withInstructions(req)
    const key = sessionKey(req)
    try {
      req.signal.throwIfAborted()
      const client = this.connect()
      await untilAborted(client.initialize(), req.signal)
      req.signal.throwIfAborted()
      // Lease only idle threads. A speculative turn never takes or replaces the original lease.
      const cached = req.forceFreshThread ? undefined : this.idle.get(key)
      if (cached) this.idle.delete(key)
      const fingerprints = req.messages?.map(fingerprint)
      const synced = cached?.synced
      const samePrefix = synced ? fingerprints && synced.fingerprints.every((hash, i) => fingerprints[i] === hash)
        : !fingerprints
      const reuse = cached && samePrefix && cached.steeringCount === req.steeringCount
        && (!cached.fallback || req.allowApprovalInterceptionFallback)
      const thread = reuse ? cached : await this.startThread(client, req)
      req.signal.throwIfAborted()
      if (client !== this.client || this.active.has(thread.id)) throw new Error('Codex 线程不可用或已占用')
      out.threadId = thread.id
      if (thread.fallback) out.emit({ type: 'status', status: 'approval-interception' })
      if (req.messages) {
        let from = reuse && synced ? synced.fingerprints.length : 0
        // The host may have appended the exact final answer (e.g. a whole project batch).
        // It is already in this thread. Keep all new tool observations and user input.
        if (reuse && synced && fingerprints?.[from] === synced.reply) from++
        req = { ...req, ...cliInput(req.messages.slice(from)) }
      }
      const turn = new CodexTurn(client, thread, req, out, this.options)
      this.active.set(thread.id, turn)
      try {
        const result = await turn.run()
        if (result.outcome === 'completed' && !req.forceFreshThread && !turn.invalidTotal && client === this.client) {
          thread.steeringCount = req.steeringCount
          if (fingerprints) thread.synced = { fingerprints, reply: fingerprint({ role: 'assistant', content: result.text }) }
          this.idle.set(key, thread)
        }
        return result
      } finally {
        if (this.active.get(thread.id) === turn) this.active.delete(thread.id)
      }
    } catch (error) {
      if (error instanceof ControlledModeUnsupportedError) throw error
      return out.failure(error, req.signal)
    }
  }

  async interrupt(threadId: string, turnId: string) {
    const turn = this.active.get(threadId)
    if (turn?.out.turnId === turnId) await turn.stop()
  }

  dispose() { this.client?.dispose() }
}

/** Per-turn state is never shared across concurrent threads or process restarts. */
class CodexTurn {
  private local = new AbortController()
  private currentTotal?: Totals
  private discontinuity = false
  // An unresolved bad total would charge unaccounted calls to the next turn.
  invalidTotal = false
  private calls = new Set<string>()
  private pending = new Set<Promise<unknown>>()
  private started!: Promise<void>
  private ended = false
  private stopping?: 'aborted' | 'superseded'
  private resolve!: (result: Pick<BrainTurnResult, 'outcome' | 'error'>) => void
  private done = new Promise<Pick<BrainTurnResult, 'outcome' | 'error'>>(resolve => { this.resolve = resolve })

  constructor(private client: CodexAppServerClient, private thread: Thread, private req: BrainTurnRequest,
    readonly out: TurnOutput, private options: CodexExecutorOptions) {}

  async run() {
    const { signal, prompt, images, model, effort } = this.req
    const input = [{ type: 'text', text: prompt }, ...(images ?? []).map(image => image.kind === 'url'
      ? { type: 'image', url: image.url } : { type: 'localImage', path: image.path })]
    // A response, notifications and a reverse call may share one stdout chunk. Bind only the acknowledged ID.
    const early: [string, Fields][] = []
    const off = this.client.onNotification((method, params) => {
      if (params.threadId !== this.thread.id || this.ended) return
      if (!this.out.turnId) early.push([method, params])
      else this.update(method, params)
    })
    const abort = () => { void this.stop(signal.reason instanceof SupersededProposalError ? 'superseded' : 'aborted') }
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      // Do not lose the ID to cancellation while turn/start is in flight.
      this.started = this.client.request('turn/start', { threadId: this.thread.id, input, model, effort }).then(({ turn }) => {
        if (!isObject(turn) || typeof turn.id !== 'string' || !turn.id) throw new Error('Codex 未返回回合 ID')
        this.out.turnId = turn.id
        if (this.stopping) this.interrupt()
        for (const frame of early) this.update(...frame)
        if (turn.status && turn.status !== 'inProgress') this.complete(turn)
      })
      await this.started.catch(error => this.disconnected(error))
      const final = await this.done
      await Promise.allSettled(this.pending)
      if (final.outcome === 'completed' && this.currentTotal) this.thread.previousTotal = this.currentTotal
      const result = this.out.finish(final.outcome, final.error)
      if (this.discontinuity) {
        result.discontinuity = true
        result.usage = { ...result.usage, raw: { ...result.usage?.raw, discontinuity: true } }
      }
      return result
    } finally {
      signal.removeEventListener('abort', abort)
      off()
    }
  }

  private settle(outcome: BrainTurnResult['outcome'], error?: string) {
    if (this.ended) return
    this.ended = true
    this.local.abort()
    this.resolve({ outcome, error })
  }

  disconnected(error: unknown) {
    if (this.req.mode === 'controlled' && this.stopping) this.settle(this.stopping)
    else this.settle('failed', errorMessage(error))
  }

  stop(reason: 'aborted' | 'superseded' = 'aborted') {
    if (!this.ended && !this.stopping) {
      this.stopping = reason
      this.local.abort()
      if (this.out.turnId) this.interrupt()
    }
    return this.done
  }

  private interrupt() {
    const timeout = AbortSignal.timeout(this.options.interruptTimeoutMs ?? 5000)
    const params = { threadId: this.thread.id, turnId: this.out.turnId }
    void this.client.request('turn/interrupt', params, timeout).catch(error => this.disconnected(error))
    if (this.req.mode === 'controlled') this.settle(this.stopping!)
    else {
      // The RPC acknowledgement alone says nothing about termination of native workspace operations.
      timeout.addEventListener('abort', () => this.settle('failed', 'Codex 未确认开放回合终止'), { once: true })
    }
  }

  async handle(method: string, params: Fields) {
    try { await this.started } catch { return decline(method) }
    if (this.ended || this.stopping || !this.out.turnId || params.turnId !== this.out.turnId) return decline(method)
    if (this.req.mode === 'open') {
      const answer = await this.options.onOpenRequest?.(method, params, this.local.signal)
      return this.local.signal.aborted ? decline(method) : answer ?? decline(method)
    }
    if (method !== 'item/tool/call' || this.thread.fallback) return decline(method)
    const { callId, tool, arguments: input } = params
    if (typeof callId !== 'string' || !callId.trim() || this.calls.has(callId) || typeof tool !== 'string'
      || params.namespace != null || !isObject(input)) return decline(method)
    this.calls.add(callId)
    const call = { callId, name: tool, input, threadId: this.thread.id, turnId: this.out.turnId }
    const task = this.out.execute(this.req, call, this.local.signal)
    this.pending.add(task)
    try { return toolResponse(await task) }
    catch (error) {
      if (error instanceof SupersededProposalError) void this.stop('superseded')
      return toolResponse({ isError: true, text: errorMessage(error) })
    } finally { this.pending.delete(task) }
  }

  private update(method: string, params: Fields) {
    if (this.ended) return
    if (method === 'turn/completed' && isObject(params.turn) && params.turn.id === this.out.turnId) {
      this.complete(params.turn)
      return
    }
    if (this.stopping || params.turnId !== this.out.turnId) return
    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') this.out.delta(params.delta)
    if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta')
      && typeof params.delta === 'string') this.out.delta(params.delta, true)
    if (method === 'thread/tokenUsage/updated') this.updateUsage(params.tokenUsage)
  }

  private markDiscontinuity() {
    if (this.discontinuity) return
    this.discontinuity = true
    this.out.emit({ type: 'status', status: 'usage-discontinuity' })
  }

  private updateUsage(usage: unknown) {
    this.invalidTotal = true
    if (!isObject(usage)) return this.markDiscontinuity()
    const total = totals(usage.total)
    if (!total) return this.markDiscontinuity()
    const before = this.currentTotal ?? this.thread.previousTotal
    const delta = minus(total, before)
    if (counters.some(k => (before?.[k] ?? 0) > 0 && total[k] === undefined || (delta[k] ?? 0) < 0)
      || (delta.inputTokens ?? 0) < (delta.cachedInputTokens ?? 0)) return this.markDiscontinuity()
    this.invalidTotal = false
    if (counters.every(k => !delta[k])) return
    if (usage.last !== undefined) {
      const last = totals(usage.last)
      if (!last || counters.some(k => (last[k] ?? 0) !== (delta[k] ?? 0))) this.markDiscontinuity()
    }
    // last describes one model call. Each published snapshot replaces the previous one for this turn.
    this.currentTotal = total
    const turnTotal = minus(total, this.thread.previousTotal)
    this.out.report({ ...turnTotal, raw: { ...turnTotal, ...(this.discontinuity && { discontinuity: true }) } })
  }

  private complete(turn: Fields) {
    if (this.ended) return
    if (turn.status === 'interrupted' || turn.status === 'cancelled') return this.settle(this.stopping ?? 'aborted')
    if (turn.status !== 'completed') {
      return this.settle('failed', String(isObject(turn.error) ? turn.error.message : turn.error ?? turn.status))
    }
    if (this.stopping) return this.settle('failed', 'Codex 在中断确认前已完成，请核对实际操作')
    if (Array.isArray(turn.items)) {
      const final = turn.items.filter(item => item.type === 'agentMessage' && typeof item.text === 'string')
      const answer = final.findLast(item => item.phase === 'final_answer')?.text ?? final.at(-1)?.text
      if (answer && !this.out.text) this.out.delta(answer)
      else if (answer) this.out.text = answer
    }
    this.settle('completed')
  }
}
