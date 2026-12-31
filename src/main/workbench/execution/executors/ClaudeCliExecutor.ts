import {
  cliUsage, isObject, sessionKey, TurnOutput, type BrainEventWriter, type BrainExecutor, type BrainTurnRequest,
} from './types'

/** One complete stream-json line per item. Only an explicitly supplied transport may run a turn. */
export type ClaudeTransport = (input: {
  argv: string[]
  stdin: string
  signal: AbortSignal
}) => AsyncIterable<string> | Iterable<string>

export interface ClaudeCliOptions {
  mcpConfigPath: string
  serverName?: string
  transport?: ClaudeTransport
  /** Open mode only. */
  allowedTools?: readonly string[]
  permissionMode?: string
}

export function claudeArgs(options: ClaudeCliOptions, req: BrainTurnRequest, resumeId?: string): string[] {
  const controlled = req.mode === 'controlled'
  const allowed = controlled
    ? req.toolProjection.mcpAllowList.map(name => `mcp__${options.serverName ?? 'guoling'}__${name}`)
    : options.allowedTools
  return ['-p', ...(controlled ? ['--tools', ''] : []), '--strict-mcp-config', '--mcp-config', options.mcpConfigPath,
    ...(allowed ? ['--allowedTools', allowed.join(',')] : []), '--output-format', 'stream-json', '--verbose',
    '--permission-mode', controlled ? 'dontAsk' : options.permissionMode ?? 'default', ...(resumeId ? ['--resume', resumeId] : [])]
}

export class ClaudeCliExecutor implements BrainExecutor {
  readonly kind = 'claude-cli'
  private sessions = new Map<string, string>()

  constructor(private readonly options: ClaudeCliOptions) {}

  async runTurn(req: BrainTurnRequest & { resumeId?: string }, onEvent?: BrainEventWriter) {
    const { transport } = this.options
    if (!transport) throw new Error('Claude CLI 仅支持模拟或受控接入，请显式注入 transport。不会自动发起付费调用。')
    const { signal } = req
    const out = new TurnOutput(onEvent)
    const key = sessionKey(req)
    const resume = req.forceFreshThread ? undefined : req.resumeId ?? this.sessions.get(key)
    const argv = claudeArgs(this.options, req, resume)
    let complete = false
    let streamed = false
    try {
      signal.throwIfAborted()
      if (req.mode === 'open' && req.toolProjection.profile !== 'open-agent') throw new Error('开放 Claude 仅用于 open-agent 节点')
      if (req.images?.length) throw new Error('Claude 文本传输暂不支持图片输入')
      if (!req.forceFreshThread) this.sessions.delete(key)
      for await (const line of transport({ argv, stdin: req.prompt, signal })) {
        signal.throwIfAborted()
        if (!line.trim()) continue
        const frame: unknown = JSON.parse(line)
        if (!isObject(frame) || complete) throw new Error('Claude stream-json 帧顺序无效')
        const { type, subtype, session_id: id, message, event } = frame
        if (id !== undefined && (typeof id !== 'string' || !id || resume && id !== resume || out.threadId && id !== out.threadId)) {
          throw new Error('Claude session_id 缺失或与原会话不匹配')
        }
        if (type === 'error' || frame.is_error || frame.error) {
          throw new Error(String(isObject(frame.error) ? frame.error.message : frame.error ?? frame.result ?? 'Claude 回合失败'))
        }
        if (type === 'system' && subtype === 'init') {
          if (typeof id !== 'string' || out.threadId) throw new Error('Claude 初始化缺少有效的 session_id')
          out.threadId = id
          out.emit({ type: 'status', status: 'initialized' })
        } else if (type === 'stream_event' && isObject(event) && isObject(event.delta)) {
          const { text, thinking } = event.delta
          if (typeof text === 'string') { out.delta(text); streamed = true }
          if (typeof thinking === 'string') { out.delta(thinking, true); streamed = true }
        } else if ((type === 'assistant' || type === 'user') && isObject(message) && Array.isArray(message.content)) {
          if (type === 'assistant' && typeof message.id === 'string') out.turnId = message.id
          for (const block of message.content) {
            if (!isObject(block)) continue
            if (!streamed && type === 'assistant') {
              if (block.type === 'text' && typeof block.text === 'string') out.delta(block.text)
              if (block.type === 'thinking' && typeof block.thinking === 'string') out.delta(block.thinking, true)
            }
            if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string' && isObject(block.input)) {
              out.emit({ type: 'tool-call', call: { callId: block.id, name: block.name, input: block.input,
                threadId: out.threadId, turnId: out.turnId } })
            }
            if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
              out.emit({ type: 'tool-result', callId: block.tool_use_id, result: { isError: block.is_error === true,
                text: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? []) } })
            }
          }
          streamed = false
        } else if (type === 'result') {
          if (!out.threadId || id !== out.threadId || subtype && subtype !== 'success' || typeof frame.result !== 'string') {
            throw new Error('Claude 未返回同一 session_id 的成功结果')
          }
          if (!out.text) out.delta(frame.result)
          else out.text = frame.result
          if (isObject(frame.usage)) out.report(cliUsage(frame.usage))
          complete = true
        }
      }
      signal.throwIfAborted()
      if (!complete || !out.threadId) throw new Error('Claude stream-json 在结果前截断')
      if (!req.forceFreshThread) this.sessions.set(key, out.threadId)
      return out.finish('completed')
    } catch (error) { return out.failure(error, signal) }
  }

  dispose() { this.sessions.clear() }
}
