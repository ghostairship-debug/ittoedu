import { acpAgentDefinitions, acpCommandInvocation, findAgentComponent } from '../../external/acp/AcpAgentDiscovery'
import {
  AcpAgentSession, createStdioAcpTransport, type AcpPermissionRequest, type AcpSessionOptions, type AcpTransport,
} from '../../external/acp/AcpAgentSession'
import {
  beforeEffect, cliUsage, isObject, sessionKey, SupersededProposalError, TurnOutput, type BrainEventWriter,
  type BrainExecutor, type BrainTurnRequest, type Fields, type NodeMcpServer,
} from './types'

export interface AcpCliExecutorOptions {
  createTransport?: (cwd: string) => AcpTransport
  mcpServer?: NodeMcpServer
  permissionPolicy?: AcpSessionOptions['permissionPolicy']
  agyPath?: string
}

interface ActivePrompt {
  req: BrainTurnRequest
  out: TurnOutput
  superseded?: SupersededProposalError
}
interface Connection {
  session: AcpAgentSession
  server?: ReturnType<NodeMcpServer>
  current?: ActivePrompt
}

/** Match the negotiated MCP identity only. A title or an unqualified native name grants nothing. */
function admittedTool(request: AcpPermissionRequest, server: string, names: readonly string[]) {
  if (request.mcp) {
    const { server: source, tool } = request.mcp
    return source === server && names.includes(tool) ? tool : undefined
  }
  const meta = request.toolCall._meta
  if (!isObject(meta) || meta.serverName !== undefined && meta.serverName !== server) return
  return names.find(name => meta.toolName === `mcp__${server}__${name}`
    || meta.serverName === server && meta.toolName === name)
}

export class AcpCliExecutor implements BrainExecutor {
  readonly kind = 'antigravity-cli'
  private idle = new Map<string, Connection>()
  private connections = new Set<Connection>()

  constructor(private readonly options: AcpCliExecutorOptions = {}) {}

  private async connect(req: BrainTurnRequest, cwd: string) {
    const allow = req.toolProjection.mcpAllowList
    const server = allow.length ? this.options.mcpServer?.(allow) : undefined
    if (req.mode === 'controlled' && allow.length && !server) throw new Error('受控 ACP 需要节点精简 MCP Server')
    let transport: AcpTransport
    if (this.options.createTransport) transport = this.options.createTransport(cwd)
    else {
      const agent = acpAgentDefinitions.find(agent => agent.id === 'antigravity')!
      const command = this.options.agyPath ?? await findAgentComponent(agent, 'native', { cwd })
      if (!command) throw new Error('未找到 Antigravity CLI (agy)')
      req.signal.throwIfAborted()
      transport = createStdioAcpTransport({ ...acpCommandInvocation(command, ['acp', '--stdio']), cwd })
    }
    // AcpAgentSession advertises neither client fs nor terminal. Open mode leaves workspace tools with agy.
    const connection: Connection = { server, session: new AcpAgentSession({
      transport, agentId: 'antigravity',
      onSessionUpdate: ({ update, replay }) => {
        const active = connection.current
        if (active && !replay && !active.req.signal.aborted) this.update(active.out, update)
      },
      permissionPolicy: (request, signal) => this.permission(connection, request, signal),
    }) }
    this.connections.add(connection)
    return connection
  }

  private async permission(connection: Connection, request: AcpPermissionRequest, signal: AbortSignal) {
    const active = connection.current
    if (!active || active.req.signal.aborted || active.superseded) return
    const { req, out } = active
    if (req.mode === 'open') return this.options.permissionPolicy?.(request, signal)
    const name = connection.server && admittedTool(request, connection.server.name, req.toolProjection.mcpAllowList)
    const allow = request.options.find(option => option.kind === 'allow_once')
    // Undefined selects reject_once if offered, otherwise AcpAgentSession replies cancelled.
    if (!name || !allow) return
    const { toolCallId, rawInput } = request.toolCall
    try {
      await beforeEffect(req.toolExecutor, { callId: String(toolCallId ?? ''), name,
        input: isObject(rawInput) ? rawInput : {}, threadId: out.threadId, turnId: out.turnId }, signal)
      if (!signal.aborted && !req.signal.aborted) return allow.optionId
    } catch (error) {
      if (error instanceof SupersededProposalError) {
        active.superseded = error
        void connection.session.cancel().catch(() => {})
      }
      throw error
    }
  }

  private update(out: TurnOutput, update: Fields) {
    const { sessionUpdate: kind, content, messageId } = update
    if (kind === 'user_message' && typeof messageId === 'string') out.turnId = messageId
    if (isObject(content) && typeof content.text === 'string') {
      if (kind === 'agent_message_chunk' || kind === 'agent_message') out.delta(content.text)
      if (kind === 'agent_thought_chunk' || kind === 'agent_thought') out.delta(content.text, true)
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') out.emit({ type: 'status', status: String(update.status ?? kind) })
    if (kind === 'usage_update') out.report(cliUsage(update))
  }

  async runTurn(req: BrainTurnRequest, onEvent?: BrainEventWriter) {
    const out = new TurnOutput(onEvent)
    const { signal, cwd = process.cwd() } = req
    const key = sessionKey(req)
    const active: ActivePrompt = { req, out }
    let connection: Connection | undefined
    const stop = () => {
      const session = connection!.session
      void (session.snapshot.phase === 'prompting' ? session.cancel() : session.close()).catch(() => {})
    }
    try {
      signal.throwIfAborted()
      if (req.mode === 'open' && req.toolProjection.profile !== 'open-agent') throw new Error('开放 ACP 仅用于 open-agent 节点')
      if (req.images?.length) throw new Error('ACP 回合暂不支持图片输入')
      if (!req.forceFreshThread) {
        connection = this.idle.get(key)
        this.idle.delete(key)
        if (connection && connection.session.snapshot.phase !== 'ready') {
          await this.close(connection)
          connection = undefined
        }
      }
      connection ??= await this.connect(req, cwd)
      const { session, server } = connection
      signal.throwIfAborted()
      signal.addEventListener('abort', stop, { once: true })
      if (session.snapshot.phase === 'created') {
        await session.initialize()
        const mcpServers = server ? [{ name: server.name, command: server.command, args: server.args,
          env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })) }] : []
        await session.open({ cwd, mcpServers })
        await session.configure({ modelId: req.model, effort: req.effort })
      }
      signal.throwIfAborted()
      out.threadId = session.snapshot.sessionId
      connection.current = active
      const result = await session.prompt([{ type: 'text', text: req.prompt }])
      if (typeof result.messageId === 'string') out.turnId = result.messageId
      if (isObject(result.usage)) out.report(cliUsage(result.usage))
      if (active.superseded) return out.finish('superseded', active.superseded)
      if (result.stopReason === 'cancelled') return out.finish('aborted')
      if (!req.forceFreshThread && !this.idle.has(key)) this.idle.set(key, connection)
      return out.finish('completed')
    } catch (error) { return out.failure(active.superseded ?? error, signal) }
    finally {
      signal.removeEventListener('abort', stop)
      if (connection) {
        connection.current = undefined
        if (this.idle.get(key) !== connection) await this.close(connection)
      }
    }
  }

  private close(connection: Connection) {
    this.connections.delete(connection)
    return connection.session.close()
  }

  async dispose() {
    this.idle.clear()
    await Promise.all([...this.connections].map(connection => this.close(connection)))
  }
}
