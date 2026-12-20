export const fakeAcpProgram = String.raw`
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
const audit = process.argv[2], agentId = process.argv[3] ?? 'codex'
let cwd = '', pending, sessionId = 'fixture-' + agentId + '-' + process.pid
let configuration = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'fixture-small', options: [{ value: 'fixture-small', name: 'Fixture small' }] },
  { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }
]
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const reply = (id, result) => send({ id, result })
const log = (method, detail = {}) => appendFileSync(audit, JSON.stringify({ method, agentId, sessionId, cwd, pid: process.pid, time: Date.now(), ...detail }) + '\n')
const update = update => send({ method: 'session/update', params: { sessionId, update } })
createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line), { id, method, params = {} } = request
  log(method)
  if (method === 'initialize') return reply(id, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {}, resume: {} } },
    ...(agentId === 'codex' && { _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } }) })
  if (method === 'session/new') { cwd = params.cwd; return reply(id, { sessionId, configOptions: configuration }) }
  if (method === 'session/set_config_option') {
    configuration = configuration.map(option => option.id === params.configId ? { ...option, currentValue: params.value } : option)
    return reply(id, { configOptions: configuration })
  }
  if (method === 'session/prompt') {
    const brief = JSON.parse(params.prompt[0].text)
    log('accepted', { goal: brief.goal, inputs: brief.inputs, handoff: brief.handoff, capabilityProfile: brief.capabilityProfile, skills: brief.skills })
    pending = { id, brief }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'progress before tools' } })
    update({ sessionUpdate: 'tool_call', toolCallId: 'write', title: 'fixture writes candidate' })
    if (brief.goal.includes('wait-for-cancel')) return
    if (brief.goal.includes('refusal')) return reply(id, { stopReason: 'refusal' })
    if (brief.goal.includes('large-output')) {
      for (let i = 0; i < 36; i++) {
        const frame = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'x'.repeat(1024 * 1024) } } } }) + '\n'
        if (!process.stdout.write(frame)) await once(process.stdout, 'drain')
        if (!process.stderr.write('y'.repeat(1024 * 1024))) await once(process.stderr, 'drain')
      }
    }
    const inputs = Object.fromEntries(brief.inputs.map(input => [input.name, readFileSync(path.join(cwd, input.name), 'utf8')]))
    const body = JSON.stringify({ goal: brief.goal, sessionId, cwd, inputs })
    for (const name of brief.outputs) { const file = path.join(cwd, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, body) }
    if (brief.goal.includes('unknown-after-write')) { log('unacknowledged-effect'); process.exit(0); return }
    setTimeout(() => {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'final:' + brief.goal } })
      if (brief.goal === 'structured-failure') return reply(id, { stopReason: 'end_turn',
        _meta: { jetbrains: { air: { version: 1, sessionFailure: { severity: 'error', category: 'service', title: 'Native failure' } } } } })
      reply(id, { stopReason: brief.goal.includes('truncated-manuscript') ? 'max_tokens' : 'end_turn' }); pending = undefined
    }, 25)
    return
  }
  if (method === 'session/cancel') { if (pending) { reply(pending.id, { stopReason: 'cancelled' }); pending = undefined } return }
  if (method === 'session/close') return reply(id, {})
  reply(id, {})
}).on('close', () => process.exit(0))
`
