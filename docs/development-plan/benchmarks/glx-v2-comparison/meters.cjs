'use strict'
// Private to the benchmark Electron process. Only counters, routing and boolean
// observations leave it. No response text, headers, payloads or settings files.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { AsyncLocalStorage } = require('node:async_hooks')
const standard = tier => tier == null || ['auto', 'default', 'standard', 'off'].includes(tier)
const normalize = s => s.replace(/\r\n?/g, '\n').trim()
function observed(value, prompt) {
  const encoded = JSON.stringify(value ?? '')
  return {
    brief: encoded.includes(JSON.stringify(normalize(prompt)).slice(1, -1)),
    hasNew: encoded.includes('雪岭剧坊'), hasOld: encoded.includes('溪桥戏社')
  }
}
function tokens(row = {}) {
  const result = {}
  for (const [target, source] of Object.entries({
    inputTokens: 'input_tokens', cachedInputTokens: 'cached_input_tokens', outputTokens: 'output_tokens',
    reasoningTokens: 'reasoning_output_tokens', cacheWriteInputTokens: 'cache_write_input_tokens', totalTokens: 'total_tokens'
  })) {
    const n = row[target] ?? row[source] ?? (target === 'cachedInputTokens' ? row.input_tokens_details?.cached_tokens : undefined)
    if (Number.isSafeInteger(n) && n >= 0) result[target] = n
  }
  return result
}

function install(root) {
  const provider = name => require(path.join(root, 'dist-electron/main/workbench/providers', name + '.js'))
  const channel = provider('ChatGPTResponsesProvider').ChatGPTResponsesProvider
  const transport = provider('modelFetch')
  const stream = channel.prototype.streamPrepared, factory = transport.modelFetch
  assert(typeof stream === 'function' && typeof factory === 'function', 'provider-interface')
  const local = new AsyncLocalStorage()
  let active, locked
  const log = (round, row) => fs.appendFileSync(round.file, JSON.stringify({ at: Date.now(), ...row }) + '\n')
  function arm(dir, until, model, prompt) {
    assert(!locked && !active && until > Date.now())
    assert(fs.existsSync(path.join(dir, 'sent-intent.json')))
    const file = path.join(dir, 'usage.jsonl')
    fs.writeFileSync(file, '', { flag: 'wx' })
    active = { file, dir, until, model, prompt, calls: new Set(), count: 0, sent: 0, closed: 0 }
  }
  function stop() {
    const row = active
    active = null
    return row && { count: row.count, sent: row.sent, closed: row.closed, locked }
  }
  const pending = round => round && active === round && !locked && Date.now() < round.until &&
    !fs.existsSync(path.join(round.dir, 'stop-next'))
  transport.modelFetch = function (...config) {
    const original = factory.apply(this, config)
    return async function (...args) {
      const ctx = local.getStore()
      if (!ctx || !pending(ctx.round) || ctx.sent || args[0] !== 'https://chatgpt.com/backend-api/codex/responses') {
        locked = 'unapproved-transport'
        throw Error(locked)
      }
      ctx.sent = true
      ctx.round.sent++
      log(ctx.round, { phase: 'sending', number: ctx.number, requestId: ctx.id })
      const response = await original.apply(this, args)
      const quota = ['primary', 'secondary'].map(k => response.headers.get('x-codex-' + k + '-used-percent'))
        .map(s => s == null || !/^[0-9.]+$/.test(s) ? null : Number(s))
      if (!response.ok || quota.some(n => n >= 100)) locked = 'quota-or-http'
      log(ctx.round, { phase: 'http', number: ctx.number, status: response.status, quota })
      return response
    }
  }
  channel.prototype.streamPrepared = async function* (input, prepared, serialized, options = {}) {
    const round = active, id = input.requestId, { body } = prepared, connection = input.selection.connection
    const fields = observed(body.input, round?.prompt ?? '')
    if (!pending(round) || input.nativeSearch || !/\.attempt-1$/.test(id) || round.calls.has(id) ||
        body.model !== round.model || body.reasoning?.effort !== 'high' || !standard(body.service_tier) ||
        connection.billing?.kind !== 'subscription' || connection.provider !== 'openai' ||
        connection.protocol !== 'chatgpt-responses' || connection.auth?.kind !== 'oauth' ||
        (!round.count && !fields.brief)) {
      locked = 'route-or-retry'
      if (round) log(round, { phase: 'blocked', reason: locked })
      yield { type: 'response.failed', requestId: id, sequence: 1,
        failure: { kind: 'configuration', outcome: 'not-sent', code: locked, message: '对照条件不符，已停止发送。' } }
      return
    }
    round.calls.add(id)
    const ctx = { round, id, number: ++round.count, sent: false }, { number } = ctx
    log(round, { phase: 'provider', number, model: body.model, effort: body.reasoning.effort,
      tier: body.service_tier ?? null, bytes: Buffer.byteLength(serialized), ...fields })
    const budget = AbortSignal.timeout(Math.max(0, round.until - Date.now()))
    const signal = options.signal ? AbortSignal.any([budget, options.signal]) : budget
    const raw = stream.call(this, input, prepared, serialized, { ...options, signal })
    let actualModel, usage, status = 'interrupted', feedback
    try {
      const iterator = { [Symbol.asyncIterator]() { return this },
        next: () => local.run(ctx, () => raw.next()), return: () => local.run(ctx, () => raw.return()) }
      for await (const event of iterator) {
        if (event.actualModel) actualModel = event.actualModel
        if (event.usage) usage = tokens(event.usage)
        if (event.type === 'response.completed' || event.type === 'response.failed') status = event.type
        if (!feedback && (event.type === 'text.delta' || event.type === 'tool.delta')) {
          feedback = true
          log(round, { phase: 'feedback', number, type: event.type })
        }
        if (actualModel && actualModel !== round.model) locked = 'actual-model'
        if (event.type === 'response.failed') locked = 'provider-failure'
        if (event.type === 'response.completed' && event.toolCalls?.length)
          log(round, { phase: 'tools', number, names: event.toolCalls.map(t => t.name) })
        yield event
      }
    } finally {
      if (status !== 'response.completed' || !ctx.sent) locked ??= 'unfinished'
      round.closed++
      log(round, { phase: 'closed', number, requestId: id, actualModel, usage, status, locked })
    }
  }
  return { arm, stop, status: () => locked }
}

// Restrict the journal reader to the freshly opened native session and first
// prove that this session belongs to the prepared workspace. Never export text.
function nativeReader(home, segment, workspace) {
  const id = segment.nativeSessionId
  assert(/^[a-f0-9-]{36}$/i.test(id), 'native-session-id')
  let file, offset = 0, session, latest, total, failure
  const events = [], requests = [], date = new Date(segment.startedAt)
  const day = d => path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
  const canonical = s => process.platform === 'win32' ? path.resolve(s).toLowerCase() : path.resolve(s)
  function read(prompt, expected) {
    if (!file) {
      for (const dir of new Set([day(date), day(new Date())])) {
        if (!fs.existsSync(dir)) continue
        const hit = fs.readdirSync(dir).find(name => name.endsWith('-' + id + '.jsonl'))
        if (hit) { file = path.join(dir, hit); break }
      }
      if (!file) return null
      assert(fs.lstatSync(file).isFile(), 'native-source-type')
    }
    const size = fs.statSync(file).size
    assert(size >= offset, 'native-log-replaced')
    if (size > offset) {
      const fd = fs.openSync(file, 'r'), bytes = Buffer.alloc(size - offset)
      let count
      try { count = fs.readSync(fd, bytes, 0, bytes.length, offset) } finally { fs.closeSync(fd) }
      const end = bytes.lastIndexOf(10, count - 1) + 1
      for (const line of bytes.toString('utf8', 0, end).split('\n')) {
        if (!line.trim()) continue
        const { type, payload: p, timestamp } = JSON.parse(line)
        if (type === 'session_meta') {
          assert(p.id === id && canonical(p.cwd) === canonical(workspace), 'native-workspace')
          session = { sessionId: id, cliVersion: p.cli_version, provider: p.model_provider }
          if (p.model_provider && p.model_provider !== 'openai') failure = 'native-provider'
          continue
        }
        assert(session, 'native-session-missing')
        if (type === 'turn_context') {
          latest = p.turn_id
          events.push({ type, timestamp, turnId: latest, model: p.model, effort: p.effort, sandbox: p.sandbox_policy?.type,
            serviceTier: p.service_tier ?? null })
          if (p.model !== expected || p.effort !== 'high' || p.sandbox_policy?.type !== 'workspace-write' ||
              !standard(p.service_tier)) failure = 'native-configuration'
        }
        if (type === 'token_usage_record') {
          requests.push({ timestamp, turnId: p.turn_id, response: p.response_id, model: p.model,
            serviceTier: p.service_tier ?? null, usage: tokens(p.usage) })
          if (p.model && p.model !== expected || !standard(p.service_tier)) failure = 'native-model'
        }
        if (type === 'response_item' && p.type === 'message' && p.role === 'user')
          events.push({ type: 'context', timestamp, turnId: latest, ...observed(p.content, prompt) })
        if (type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(p.type))
          events.push({ type: 'tool_output', timestamp, turnId: latest, ...observed(p.output, prompt) })
        if (type === 'response_item' && ['function_call', 'custom_tool_call', 'web_search_call', 'image_generation_call'].includes(p.type))
          events.push({ type: 'tool', timestamp, turnId: latest, name: p.name ?? p.type })
        if (type === 'event_msg') {
          if (p.type === 'token_count' && p.info?.total_token_usage) total = tokens(p.info.total_token_usage)
          if (p.rate_limits?.rate_limit_reached_type || p.rate_limits?.spend_control_reached ||
              [p.rate_limits?.primary, p.rate_limits?.secondary].some(rate => rate?.used_percent >= 100)) failure = 'native-limit'
          if (['error', 'stream_error', 'model_reroute'].includes(p.type)) failure = 'native-' + p.type
          if (['task_started', 'task_complete', 'turn_aborted', 'error', 'stream_error', 'model_reroute'].includes(p.type))
            events.push({ type: p.type, timestamp, turnId: p.turn_id ?? latest })
        }
      }
      offset += end
    }
    return session && { ...session, events, requests, total, failure }
  }
  return read
}
function ledger(folder, model, meter, native, n) {
  const usable = row => row && ['inputTokens','cachedInputTokens','outputTokens'].every(k => Number.isSafeInteger(row[k])) &&
    row.inputTokens >= row.cachedInputTokens && (row.totalTokens == null || row.totalTokens === row.inputTokens + row.outputTokens)
  if (native) {
    const turns = [...new Set(native.events.filter(e => e.type === 'turn_context').map(e => e.turnId))]
    const requests = native.requests, ids = new Set(requests.map(r => r.response))
    const complete = turns.length === n && native.events.filter(e => e.type === 'task_complete').length === n &&
      !native.failure && turns.every(t => t && requests.some(r => r.turnId === t)) &&
      ids.size === requests.length && requests.every(r => r.response && turns.includes(r.turnId) &&
        r.model === model && usable(r.usage)) && usable(native.total) &&
      ['inputTokens','cachedInputTokens','outputTokens'].every(k =>
        requests.reduce((sum, r) => sum + r.usage[k], 0) === native.total[k])
    const evidence = native.events.filter(e => e.turnId === turns.at(-1) && ['context','tool_output'].includes(e.type))
    return { complete: !!complete, context: evidence.find(e => e.brief), firstNew: evidence.find(e => e.hasNew) }
  }
  const file = path.join(folder, 'usage.jsonl')
  if (!meter || !fs.existsSync(file)) return { complete: false }
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse)
  const providers = rows.filter(r => r.phase === 'provider'), closed = rows.filter(r => r.phase === 'closed')
  return { complete: !meter.locked && meter.count > 0 && meter.count === meter.sent && meter.count === meter.closed &&
      closed.length === meter.sent && closed.every(r => r.status === 'response.completed' && r.actualModel === model && usable(r.usage)),
    context: providers[0], firstNew: providers.find(r => r.hasNew) }
}

module.exports = { install, nativeReader, standard, normalize, ledger }
