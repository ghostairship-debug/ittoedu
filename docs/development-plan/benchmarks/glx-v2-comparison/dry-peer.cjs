'use strict'
// Offline-only peer. No network library, model, token, user's profile or real CLI.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')

function isolate(dir) {
  const windows = process.env.SystemRoot
  for (const key of Object.keys(process.env)) if (!/^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|AI_SCRATCH|TMP|TMPDIR|TEMP)$/i.test(key)) delete process.env[key]
  const native = path.join(dir, 'codex.cmd')
  Object.assign(process.env, {
    PATH: [dir, path.dirname(process.execPath), path.join(windows, 'System32')].join(path.delimiter),
    CODEX_PATH: native, CODEX_HOME: path.join(dir, 'codex-home'), HOME: dir, USERPROFILE: dir,
    APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'), npm_config_offline: 'true'
  })
  const peer = path.join(dir, 'dry-peer.cjs')
  fs.copyFileSync(__filename, peer)
  for (const name of [native, path.join(dir, 'codex-acp.cmd')])
    fs.writeFileSync(name, '@echo off\r\n"' + process.execPath + '" "' + peer + '" ' +
      (name === native ? '--fixture-native' : '--fixture-peer') + ' %*\r\n', { flag: 'wx' })
}

async function meter(run, runtime) {
  const { install, ledger } = require('./meters.cjs')
  const model = 'offline-fixture'
  const providers = path.join(runtime, 'dist-electron/main/workbench/providers')
  const { ChatGPTResponsesProvider } = require(path.join(providers, 'ChatGPTResponsesProvider.js'))
  const report = { type: 'response.completed', response: {
    id: 'local-fixture', model, status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '本地固定回执' }] }],
    usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6, input_tokens_details: { cached_tokens: 0 } }
  } }
  const localOnly = async () => new Response('data: ' + JSON.stringify(report) + '\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  // Exercise the actual compiled provider and meter with a fixed in-memory stream.
  require(path.join(providers, 'modelFetch.js')).modelFetch = () => localOnly
  const actor = new ChatGPTResponsesProvider({ fetch: localOnly, credentialResolver: async () =>
    ({ accountId: 'offline-fixture', accessToken: 'non-secret-offline-fixture' }) })
  const probe = install(runtime)
  for (const n of [1, 2]) {
    const folder = path.join(run, 'internal', 'r' + n)
    fs.writeFileSync(path.join(folder, 'sent-intent.json'), '{"dry":true}', { flag: 'wx' })
    const prompt = '仅用于本机离线演练'
    probe.arm(folder, Date.now() + 5000, model, prompt)
    const input = { requestId: 'test' + n + '.attempt-1', messages: [{ role: 'user', content: prompt }],
      selection: { model, parameters: { reasoning: { effort: 'high' } }, connection: {
        id: 'offline', revision: 1, accountId: 'offline-fixture', capabilities: {},
        baseURL: 'https://chatgpt.com/backend-api/codex', auth: { kind: 'oauth', credentialRef: 'offline-fixture' },
        provider: 'openai', billing: { kind: 'subscription' }, protocol: 'chatgpt-responses'
      } } }
    let final
    for await (const item of actor.stream(input)) final = item
    assert.equal(final?.type, 'response.completed')
    const meter = probe.stop()
    assert.deepEqual(meter, { count: 1, closed: 1, sent: 1, locked: undefined })
    assert(ledger(folder, model, meter, null, n).complete)
  }
}
module.exports = { isolate, meter }

if (require.main === module) {
  assert(['--fixture-native', '--fixture-peer'].includes(process.argv[2]))
  if (process.argv.includes('--version')) {
    console.log(process.argv[2] === '--fixture-native' ? 'fixture 0.170.0' : 'fixture 2.16.1')
    process.exit(0)
  }
  assert(process.argv[2] === '--fixture-peer' && path.basename(process.env.CODEX_HOME) === 'codex-home')
  const sessionId = randomUUID(), d = new Date(), model = 'offline-fixture'
  const where = path.join(process.env.CODEX_HOME, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
  fs.mkdirSync(where, { recursive: true })
  const record = (type, payload) => fs.appendFileSync(path.join(where, 'fixture-' + sessionId + '.jsonl'),
    JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n')
  const select = (id, category, values) => ({ id, category, name: id, currentValue: values[0], type: 'select',
    options: values.map(value => ({ value, name: value })) })
  const configOptions = [select('model', 'model', [model]), select('reasoning_effort', 'thought_level', ['low', 'high']),
    select('mode', 'mode', ['read-only', 'workspace-write']), select('fast-mode', 'speed', ['fast', 'off'])]
  const send = row => console.log(JSON.stringify({ jsonrpc: '2.0', ...row }))
  let directory, n = 0
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { method, id, params } = JSON.parse(line)
    const reply = result => send({ id, result })
    if (method === 'initialize') return reply({ protocolVersion: 1, agentInfo: { name: '@agentclientprotocol/codex-acp', version: '2.16.1' },
      agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
      _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } })
    if (method === 'session/new') {
      directory = params.cwd
      assert.equal(path.basename(directory), 'workspace')
      assert.equal(JSON.parse(fs.readFileSync(path.join(directory, '../../operator.json'), 'utf8')).dry, true)
      record('session_meta', { id: sessionId, cwd: directory, model_provider: 'openai', cli_version: 'fixture' })
      return reply({ sessionId, configOptions })
    }
    if (method === 'session/set_config_option') {
      configOptions.find(x => x.id === params.configId).currentValue = params.value
      return reply({ configOptions })
    }
    if (method === 'session/prompt') {
      const turn_id = 'dry-turn-' + (++n)
      record('turn_context', { turn_id, model, effort: 'high', sandbox_policy: { type: 'workspace-write' } })
      record('response_item', { type: 'message', role: 'user', content: params.prompt })
      record('token_usage_record', { turn_id, model, response_id: 'fixture-' + n,
        usage: { input_tokens: 5, cached_input_tokens: 1, output_tokens: 2 } })
      record('event_msg', { type: 'token_count', info: { total_token_usage: {
        input_tokens: 5 * n, cached_input_tokens: n, output_tokens: 2 * n, total_tokens: n * 7 } } })
      const file = path.join(directory, 'index.html')
      const source = n === 1 ? '溪桥戏社' : '雪岭剧坊'
      fs.writeFileSync(file, '<!doctype html><meta charset="utf-8"><h1>' + source + '</h1><p>离线演练 ' + n + '</p>')
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '本地固定回执' }
      } } })
      record('event_msg', { type: 'task_complete', turn_id })
      return reply({ stopReason: 'end_turn' })
    }
    if (method && id != null) reply({})
  })
}
