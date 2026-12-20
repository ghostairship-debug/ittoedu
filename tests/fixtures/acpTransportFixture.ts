import type { AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession'

type Message = Parameters<AcpTransport['send']>[0]
export function acpTransportFixture(options: { onPrompt?(): void | Promise<void>; cancellationAcknowledged?: boolean } = {}) {
  const listeners = new Set<(value: Message) => void>(), closed = new Set<(error: Error) => void>()
  const calls: Message[] = []
  let promptId: string | number | undefined, closeCount = 0
  const emit = (value: Message) => { for (const listener of listeners) listener({ jsonrpc: '2.0', ...value }) }
  const finish = (stopReason = 'end_turn') => { if (promptId !== undefined) { const id = promptId; promptId = undefined; emit({ id, result: { stopReason } }) } }
  const transport: AcpTransport = {
    send(value) {
      calls.push(value)
      void Promise.resolve().then(async () => {
        if (value.method === 'initialize') emit({ id: value.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } },
          _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } } })
        else if (value.method === 'session/new') emit({ id: value.id, result: { sessionId: 'fixture-session', configOptions: [] } })
        else if (value.method === 'session/prompt') { promptId = value.id; await options.onPrompt?.() }
        else if (value.method === 'session/cancel') { if (options.cancellationAcknowledged !== false) finish('cancelled') }
        else if (value.id !== undefined) emit({ id: value.id, result: {} })
      }).catch(error => { for (const listener of closed) listener(error instanceof Error ? error : new Error(String(error))) })
    },
    onMessage(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    onClose(listener) { closed.add(listener); return () => { closed.delete(listener) } },
    async close() { closeCount++ },
  }
  return { transport, calls, finish, get closeCount() { return closeCount },
    update(update: Record<string, unknown>) { emit({ method: 'session/update', params: { sessionId: 'fixture-session', update } }) } }
}
