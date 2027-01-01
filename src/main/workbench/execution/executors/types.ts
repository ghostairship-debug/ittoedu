import { assertToolAdmitted, type GuolingToolProjection } from '../../../../core/tools/GuolingToolProjection'
import type { ModelChatMessage, ModelJsonObject, ModelUsage } from '../../../../shared/workbench/modelProvider'

export type BrainExecutorKind = 'raw-model' | 'codex-cli' | 'antigravity-cli' | 'claude-cli'
export type BrainMode = 'controlled' | 'open'
export type BrainImageInput = { kind: 'url'; url: string } | { kind: 'local-path'; path: string; mimeType?: string }
export interface BrainToolResultContent {
  details?: unknown
  text: string
  images?: readonly { imageUrl: string }[]
  isError?: boolean
}
export interface BrainToolInvocation {
  callId: string
  name: string
  input: Record<string, unknown>
  threadId?: string
  turnId?: string
}
export interface BrainToolExecutor {
  execute(call: BrainToolInvocation, signal: AbortSignal): Promise<BrainToolResultContent>
  isSideEffectTool?(name: string, input: Record<string, unknown>): boolean
  beforeToolEffect?(call: BrainToolInvocation, signal: AbortSignal): Promise<void>
}
export class SupersededProposalError extends Error {
  constructor(message = '前序操作已改稿，需要按新稿重新生成') {
    super(message)
    this.name = 'SupersededProposalError'
  }
}

export interface BrainTurnRequest {
  mode: BrainMode
  prompt: string
  images?: readonly BrainImageInput[]
  /** Full projected transcript, including inline images. Codex selects the suffix after leasing a thread. */
  messages?: readonly ModelChatMessage[]
  steeringCount?: number
  toolProjection: GuolingToolProjection
  toolExecutor?: BrainToolExecutor
  signal: AbortSignal
  sessionAffinityKey: string
  forceFreshThread?: boolean
  cwd?: string
  model?: string
  effort?: string
  baseInstructions?: string
  developerInstructions?: string
  approvalPolicy?: 'untrusted' | 'on-failure' | 'on-request' | 'never'
  allowApprovalInterceptionFallback?: boolean
}

export interface BrainTurnResult {
  text: string
  usage?: ModelUsage
  discontinuity?: boolean
  threadId?: string
  turnId?: string
  outcome: 'completed' | 'aborted' | 'superseded' | 'failed'
  error?: string
}
export type BrainTurnEvent =
  | { type: 'text-delta' | 'reasoning-delta'; text: string }
  | { type: 'tool-call'; call: BrainToolInvocation }
  | { type: 'tool-result'; callId: string; result: BrainToolResultContent }
  | { type: 'usage'; usage: ModelUsage }
  | { type: 'status'; status: string }
  | { type: 'completed'; outcome: BrainTurnResult['outcome'] }
  | { type: 'error'; error: string }
export type BrainEventWriter = (event: BrainTurnEvent) => void

export interface BrainExecutor {
  readonly kind: BrainExecutorKind
  runTurn(req: BrainTurnRequest, onEvent?: BrainEventWriter): Promise<BrainTurnResult>
  interrupt?(threadId: string, turnId: string): Promise<void>
  dispose?(): void | Promise<void>
}

/** Host supplies the node's trimmed stdio server. MCP itself owns the execution lease. */
export type NodeMcpServer = (allowList: readonly string[]) => {
  name: string
  command: string
  args: readonly string[]
  env?: Record<string, string>
}

export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
export type Fields = Record<string, unknown>
export function isObject(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function cliInput(messages: readonly ModelChatMessage[]) {
  const images: BrainImageInput[] = []
  const prompt = messages.map(({ role, content, tool_calls, tool_call_id }) => {
    const body = !Array.isArray(content) ? content : content.map(part => {
      if (isObject(part)) {
        if (part.type === 'text') return part.text
        if (part.type === 'image_url') {
          const image = part.image_url
          const url = isObject(image) ? image.url : image
          if (typeof url === 'string') { images.push({ kind: 'url', url }); return '附图 ' + images.length }
        }
      }
      return JSON.stringify(part)
    }).join('\n')
    return [role, tool_call_id, body, tool_calls && JSON.stringify(tool_calls)].filter(Boolean).join('\n')
  }).join('\n\n')
  return { prompt, images }
}

export function cliUsage(raw: Fields): ModelUsage {
  const count = (value: unknown) => typeof value === 'number' ? value : undefined
  return { raw: raw as ModelJsonObject, inputTokens: count(raw.inputTokens ?? raw.input_tokens),
    outputTokens: count(raw.outputTokens ?? raw.output_tokens), totalTokens: count(raw.totalTokens ?? raw.total_tokens),
    reasoningTokens: count(raw.reasoningOutputTokens ?? raw.thoughtTokens),
    cachedInputTokens: count(raw.cachedInputTokens ?? raw.cache_read_input_tokens),
    cacheWriteInputTokens: count(raw.cacheWriteInputTokens ?? raw.cache_creation_input_tokens) }
}

export function sessionKey(req: BrainTurnRequest): string {
  return JSON.stringify([req.mode, req.toolProjection.profile, req.toolProjection.digest, req.sessionAffinityKey, req.cwd,
    req.model, req.effort, req.baseInstructions, req.developerInstructions, req.approvalPolicy])
}

/** Only race work that cannot commit an effect. Once execute starts its actual settlement is authoritative. */
export async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let stop!: () => void
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try { return await Promise.race([promise, aborted]) }
  finally { signal.removeEventListener('abort', stop) }
}

export async function beforeEffect(executor: BrainToolExecutor | undefined, call: BrainToolInvocation, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!executor?.beforeToolEffect) return
  const effect = executor.isSideEffectTool?.(call.name, call.input)
    ?? (await import('../../../../core/tools/ToolCatalog.js')).toolEffectNames(call).length > 0
  signal.throwIfAborted()
  if (effect) await untilAborted(executor.beforeToolEffect(call, signal), signal)
}

/** Per-turn output only. Provider history and domain transactions stay with their existing owners. */
export class TurnOutput {
  text = ''
  usage?: ModelUsage
  threadId?: string
  turnId?: string

  constructor(readonly emit: BrainEventWriter = () => {}) {}

  delta(text: string, reasoning = false) {
    if (!reasoning) this.text += text
    if (text) this.emit({ type: reasoning ? 'reasoning-delta' : 'text-delta', text })
  }

  report(usage: ModelUsage) {
    this.usage = usage
    this.emit({ type: 'usage', usage })
  }

  async execute(req: BrainTurnRequest, call: BrainToolInvocation, signal: AbortSignal) {
    assertToolAdmitted(req.toolProjection, call.name)
    signal.throwIfAborted()
    this.emit({ type: 'tool-call', call })
    if (!req.toolExecutor) throw new Error('本轮未绑定果铃工具执行器')
    await beforeEffect(req.toolExecutor, call, signal)
    signal.throwIfAborted()
    const result = await req.toolExecutor.execute(call, signal)
    signal.throwIfAborted()
    this.emit({ type: 'tool-result', callId: call.callId, result })
    return result
  }

  finish(outcome: BrainTurnResult['outcome'], reason?: unknown): BrainTurnResult {
    const error = reason === undefined ? undefined : errorMessage(reason)
    if (outcome === 'failed') this.emit({ type: 'error', error: error ?? '回合失败' })
    this.emit({ type: 'completed', outcome })
    return { text: this.text, usage: this.usage, threadId: this.threadId, turnId: this.turnId, outcome, error }
  }

  failure(error: unknown, signal: AbortSignal) {
    if (error instanceof SupersededProposalError) return this.finish('superseded', error)
    return signal.aborted ? this.finish('aborted') : this.finish('failed', error)
  }
}
