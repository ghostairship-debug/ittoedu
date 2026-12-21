'use strict'
// --check [run] [runtime] never starts an app server or opens an account.
// --live starts an untouched commission. --cold-r2 can only send the unsent
// second commission after an explicitly interrupted ephemeral first turn.
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { setTimeout: sleep } = require('node:timers/promises')
const edit = require('./editor.cjs')
const { standard, normalize } = require('./meters.cjs')
const lane = 'independent', model = 'gpt-6.2-sol', effort = 'high', budgets = [600, 420]
const policy = { approvalPolicy: 'never', approvalsReviewer: 'user' }
const now = () => new Date().toISOString()
const { target: here, verify } = require('./case.cjs')
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const save = (file, value, flag = 'wx') => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag })
const append = (file, row) => fs.appendFileSync(file, JSON.stringify({ at: now(), ...row }) + '\n')
const safe = e => /^[a-z0-9-]{1,70}$/i.test(e?.message) ? e.message : 'operation-failed'
const same = (a, b) => !!a && !!b && path.relative(a, b) === ''
const plainFile = file => {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  return st?.isFile() && !st.isSymbolicLink() && st.nlink === 1
}

function unused(folder, index) {
  assert.deepEqual(fs.readdirSync(folder), ['facts.json'], 'existing-evidence-or-stop')
  const facts = json(path.join(folder, 'facts.json'))
  assert(facts.budgetSeconds === budgets[index] && facts.state === 'not_started' && !facts.startedAt, 'round-started')
  return facts
}

function prepared(run, live, cold = false) {
  const order = json(path.join(run, 'operator.json'))
  verify(order)
  assert(!order.dry && order.actualModel === model && order.fast === false && order.effort === effort, 'operator')
  assert.deepEqual([...order.order].sort(), ['acp', lane, 'internal'], 'lane-order')
  const position = order.order.indexOf(lane)
  if (live) for (const other of order.order.slice(0, position)) {
    const states = ['r1', 'r2'].map(key => json(path.join(run, other, key, 'facts.json')).state)
    assert(!states.includes('sending') && states[0] !== 'not_started' &&
      (states[0] !== 'completed' || states[1] !== 'not_started'), 'previous-lane-pending')
  }
  const base = path.join(run, lane), workspace = path.join(base, 'workspace')
  const relative = path.relative(fs.realpathSync(here('../../../..')), fs.realpathSync(workspace))
  assert(path.isAbsolute(relative) || relative.startsWith('..' + path.sep), 'workspace-inside-repository')
  for (const dir of [base, workspace]) assert(!fs.lstatSync(dir).isSymbolicLink(), 'linked-directory')
  for (const i of cold ? [1] : [0, 1]) unused(path.join(base, 'r' + (i + 1)), i)
  if (cold) {
    const prior = json(path.join(base, 'channel.json'))
    const first = json(path.join(base, 'r1', 'summary.json'))
    assert(prior.ephemeral && prior.model === model && prior.effort === effort && prior.fast === false &&
      first.history && first.root === prior.root && first.userMessageObserved &&
      first.stopped === 'deadline' && first.status === 'interrupted', 'no-cold-recovery')
    const source = path.join(base, 'r1/submitted/index.html'), file = path.join(workspace, 'index.html')
    assert(plainFile(file) && plainFile(source) && fs.readFileSync(file).equals(fs.readFileSync(source)), 'draft-changed')
  }
  const original = fs.readdirSync(here('seed')).sort()
  if (!cold) assert.deepEqual(fs.readdirSync(workspace).sort(), original, 'unexpected-workspace-files')
  for (const name of original) {
    const file = path.join(workspace, name)
    assert(plainFile(file) && fs.readFileSync(file).equals(fs.readFileSync(here('seed/' + name))), 'changed-material')
  }
  return { base, workspace, position }
}

// The isolated editor receives neither the CLI environment nor its subscription.
// Its Chromium session is offline via launchM20, without changing the host network.
function environment(dir, live) {
  const env = {}
  for (const key of Object.keys(process.env)) {
    if (/^(SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|PATH|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key) ||
        live && /^(USERPROFILE|HOME|APPDATA|LOCALAPPDATA|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|PROGRAMFILES.*|PROGRAMDATA|CODEX_HOME)$/i.test(key))
      env[key] = process.env[key]
  }
  if (!live) Object.assign(env, { USERPROFILE: dir, HOME: dir, CODEX_HOME: dir,
    APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local') })
  return { ...env, TEMP: dir, TMP: dir, TMPDIR: dir, npm_config_offline: 'true', npm_config_cache: path.join(dir, 'npm-cache') }
}

function protocol(exe, scratch) {
  assert(exe && path.isAbsolute(exe) && path.basename(exe).toLowerCase() === 'codex.exe' && fs.statSync(exe).isFile(), 'codex-path')
  const cwd = fs.mkdtempSync(path.join(scratch, 'protocol-'))
  const local = args => {
    const r = spawnSync(exe, args, { cwd, env: environment(cwd, false), encoding: 'utf8', timeout: 30000, windowsHide: true })
    assert(r.status === 0, 'local-schema')
    return r.stdout.trim()
  }
  const client = local(['--version'])
  local(['app-server', 'generate-json-schema', '--experimental', '--out', 'schema'])
  const props = name => json(path.join(cwd, 'schema', 'v2', name + '.json')).properties
  const start = props('ThreadStartResponse'), turn = props('TurnStartParams')
  assert(start.instructionSources && start.serviceTier && turn.serviceTierForTurn && turn.sandboxPolicy, 'unsupported-protocol')
  return { client, additionalContext: !!turn.additionalContext }
}

async function openEditor(runtime, workspace, scratch) {
  const directory = fs.mkdtempSync(path.join(scratch, 'editor-')), profile = path.join(directory, 'profile')
  const env = environment(directory, false)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env, { GUOLING_OFFICE_OFFLINE_ACCEPTANCE: '1' })
  require('tsx/cjs')
  const { launchM20, chooseM20Workspace, closeM20 } = require('../../../../tests/e2e/helpers/g20M20Harness.ts')
  const { app, page } = await launchM20({ directory, workspace, profile }, { runtimeRoot: runtime, windowTimeoutMs: 70000 })
  try {
    const instance = await app.evaluate(({ app }) => ({ version: app.getVersion(), profile: app.getPath('userData') }))
    assert(same(instance.profile, profile) && await page.evaluate(() => !navigator.onLine), 'editor-isolation')
    await chooseM20Workspace(app, page, workspace)
    await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: 'index.html', exact: true }).waitFor()
    return { page, close: () => closeM20(app), version: instance.version }
  } catch (error) { await closeM20(app); throw error }
}

async function change(editor, file, dir) {
  const { page } = editor
  const state = await edit.change(page, file, dir)
  const auto = page.getByRole('checkbox', { name: '自动保存', exact: true }).filter({ visible: true })
  if (await auto.count()) assert(!await auto.first().isChecked(), 'autosave-enabled')
  // Some entries render the title with canvas. Preserve the actual preview in
  // either case and leave the visual decision to the independent reader.
  await page.screenshot({ path: path.join(dir, 'preview.png') })
  save(path.join(dir, 'window.json'), { at: now(), version: editor.version, offline: true,
    documentId: state.documentId, epoch: state.epoch, revision: state.revision })
}

function artifact(workspace, folder) {
  const file = path.join(workspace, 'index.html')
  let previous, number = 0
  function capture() {
    if (!plainFile(file)) return
    const stat = fs.statSync(file), identity = [stat.size, stat.mtimeMs].join('/')
    if (identity === previous) return
    const name = 'index-' + (++number) + '.html'
    fs.copyFileSync(file, path.join(folder, name), fs.constants.COPYFILE_EXCL)
    append(path.join(folder, 'versions.jsonl'), { name, bytes: stat.size })
    previous = identity
  }
  function submit() {
    const tree = [], copy = path.join(folder, 'submitted')
    function visit(rel) {
      const source = path.join(workspace, rel), dest = path.join(copy, rel)
      const stat = fs.lstatSync(source)
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        fs.mkdirSync(dest)
        for (const name of fs.readdirSync(source)) {
          const child = path.join(rel, name)
          // Browser caches may be locked or disappear during shutdown. Never
          // lose the actual submission because a separate scratch file vanished.
          try { visit(child) } catch (error) {
            if (child === 'index.html') throw error
            tree.push({ name: child, skipped: error.code || 'copy-error' })
          }
        }
      } else if (plainFile(source)) {
        fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
        tree.push({ name: rel, bytes: stat.size })
      } else tree.push({ name: rel, skippedLink: true })
    }
    visit('')
    const original = fs.readdirSync(here('seed')).map(name => ({ name, unchanged:
      plainFile(path.join(copy, name)) && fs.readFileSync(path.join(copy, name)).equals(fs.readFileSync(here('seed/' + name))) }))
    save(path.join(folder, 'tree.json'), { tree, original })
    return tree.some(row => row.name === 'index.html' && row.bytes > 0)
  }
  return { file, capture, submit }
}

function server(exe, workspace, scratch) {
  const env = environment(fs.mkdtempSync(path.join(scratch, 'author-')), true)
  const args = ['app-server', '--listen', 'stdio://']
  for (const setting of ['forced_login_method="chatgpt"', 'model_provider="openai"', 'project_doc_max_bytes=0',
    'developer_instructions=""', 'web_search="disabled"', 'features.memories=false',
    ...['craft', 'maker-lua-lsp', 'openaiDeveloperDocs', 'taptap-maker'].map(name => 'mcp_servers.' + name + '.enabled=false'),
    'features.multi_agent=false', 'features.apps=false', 'features.fast_mode=false']) args.push('-c', setting)
  const proc = spawn(exe, args, { cwd: workspace, env, windowsHide: true, stdio: 'pipe' })
  const exited = new Promise(resolve => proc.once('close', resolve))
  let id = 0, failure, current
  const pending = new Map()
  const send = value => proc.stdin.write(JSON.stringify(value) + '\n')
  const fail = code => {
    failure ??= code
    for (const op of pending.values()) op.reject(Error(failure))
    pending.clear()
    current?.disconnect(failure)
  }
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    if (failure) return reject(Error(failure))
    const key = ++id
    const timeout = setTimeout(() => {
      pending.delete(key)
      reject(Error('no-rpc-receipt'))
    }, 45000)
    pending.set(key, {
      resolve(value) { clearTimeout(timeout); resolve(value) },
      reject(error) { clearTimeout(timeout); reject(error) }
    })
    send({ id: key, method, params })
  })
  proc.stderr.resume()
  proc.stdin.on('error', () => fail('transport-closed'))
  proc.on('error', () => fail('client-unavailable'))
  proc.on('close', () => fail('transport-closed'))
  const lines = readline.createInterface({ input: proc.stdout })
  lines.on('error', () => fail('transport-error')).on('close', () => fail('transport-closed'))
  lines.on('line', line => {
    try {
      const event = JSON.parse(line)
      if (event.method) {
        if (event.id != null) {
          // No human approval, host delegation, hooks or credentials are supplied.
          send({ id: event.id, error: { code: -32601, message: 'No host tools or interactive approvals' } })
          current?.note('request/declined', {})
          return
        }
        const data = event.params ?? {}
        if (current) current.note(event.method, data)
        else if (event.method === 'model/rerouted' || event.method === 'error' || data.thread?.parentThreadId)
          failure ??= 'unexpected-client-event'
        return
      }
      const op = pending.get(event.id)
      if (!op) return
      pending.delete(event.id)
      if (event.error) op.reject(Error('rpc-' + event.id + '-rejected'))
      else op.resolve(event.result)
    } catch { fail('event-processing-failed') }
  })
  async function open() {
    await rpc('initialize', { clientInfo: { name: 'independent_author', version: '1.0' }, capabilities: { experimentalApi: true } })
    send({ method: 'initialized' })
    const { account } = await rpc('account/read', { refreshToken: false })
    assert(account?.type === 'chatgpt', 'subscription-login-required')
    const list = await rpc('model/list', { modelProvider: 'openai', includeHidden: true, limit: 100 })
    const chosen = list.data.find(item => item.model === model || item.id === model)
    assert(chosen?.supportedReasoningEfforts.some(item => item.reasoningEffort === effort), 'model-or-effort-unavailable')
    const t = await rpc('thread/start', {
      cwd: workspace, model, modelProvider: 'openai', allowProviderModelFallback: false, ...policy,
      sandbox: 'workspace-write', ephemeral: true, serviceTier: null, selectedCapabilityRoots: [], runtimeWorkspaceRoots: [workspace],
      developerInstructions: '', config: { model_reasoning_effort: effort, project_doc_max_bytes: 0,
        sandbox_workspace_write: { network_access: false, writable_roots: [], exclude_tmpdir_env_var: true, exclude_slash_tmp: true } }
    })
    const root = t.thread.id
    assert(root && !t.thread.parentThreadId && !t.thread.forkedFromId && t.thread.ephemeral && !t.thread.turns.length &&
      // The user's general client defaults are not project or authoring instructions.
      (t.instructionSources ?? []).every(file => same(file, path.join(env.USERPROFILE, '.codex', 'AGENTS.md'))) &&
      same(t.cwd, workspace) && (t.runtimeWorkspaceRoots ?? []).every(dir => same(dir, workspace)),
    'thread-context')
    assert(t.model === model && t.reasoningEffort === effort && t.modelProvider === 'openai' && standard(t.serviceTier) &&
      t.approvalPolicy === 'never' && t.approvalsReviewer === 'user' && t.sandbox?.type === 'workspaceWrite' &&
      !t.sandbox.networkAccess && (t.sandbox.writableRoots ?? []).every(dir => same(dir, workspace)), 'thread-settings')
    const mcp = await rpc('mcpServerStatus/list', { threadId: root, limit: 100, detail: 'toolsAndAuthOnly' })
    assert(!mcp.nextCursor && mcp.data.every(server =>
      !/guoling|果铃/i.test(server.name) && (['cua_repl', 'node_repl'].includes(server.name) ||
        !Object.keys(server.tools ?? {}).length)), 'external-mcp')
    return { root, model: t.model, effort: t.reasoningEffort, provider: t.modelProvider, fast: false, tier: t.serviceTier ?? null,
      sandbox: t.sandbox.type, approval: t.approvalPolicy, ephemeral: true, instructionFiles: t.instructionSources?.length ?? 0, turns: 0,
      projectInstructions: 0, localTools: mcp.data.filter(s => Object.keys(s.tools ?? {}).length).map(s => s.name),
      externalServers: mcp.data.length, login: account.type, plan: account.planType }
  }
  return { open, rpc, watch(value) { current = value }, async close() {
    current = undefined
    proc.stdin.end()
    await exited
  } }
}

function limits(value) {
  const { primary, secondary, rateLimitReachedType, spendControlReached, individualLimit } = value
  return { primary: primary?.usedPercent, secondary: secondary?.usedPercent,
    reached: !!rateLimitReachedType, blocked: !!spendControlReached, used: individualLimit?.used }
}
const restricted = l => l.reached || l.blocked || l.primary >= 100 || l.secondary >= 100

async function availability(client) {
  const info = await client.rpc('account/rateLimits/read')
  const relevant = [info.rateLimits, ...Object.values(info.rateLimitsByLimitId ?? {})
    .filter(value => value.normalModelSlug === model || value.limitId === 'codex')].filter(Boolean).map(limits)
  assert(info.ordinaryUsageAllowed !== false && !relevant.some(restricted) &&
    (info.ordinaryUsageAllowed === true || relevant.some(l => Number.isFinite(l.primary))), 'subscription-limit')
  return { included: info.ordinaryUsageAllowed ?? null, main: relevant[0] }
}

const tokenKeys = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens']
function complete(records, cumulative) {
  if (!records.length) return false
  const running = { ...cumulative }
  for (const { last, total } of records) {
    if (!last || !total || last.cachedInputTokens > last.inputTokens || last.inputTokens + last.outputTokens !== last.totalTokens)
      return false
    for (const key of tokenKeys) {
      if (!Number.isSafeInteger(last[key]) || last[key] < 0) return false
      running[key] += last[key]
      if (running[key] !== total[key]) return false
    }
  }
  Object.assign(cumulative, running)
  return true
}

function params(root, workspace, prompt, additionalContext) {
  return { threadId: root, model, effort, serviceTierForTurn: 'default', ...policy,
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [workspace], networkAccess: false,
      excludeSlashTmp: true, excludeTmpdirEnvVar: true },
    ...(additionalContext && { additionalContext }), input: [{ type: 'text', text: prompt, text_elements: [] }] }
}

async function round(ctx, index, editor) {
  const { root, workspace, base, client, protocolInfo } = ctx
  const number = index + 1, seconds = budgets[index], key = 'r' + number, folder = path.join(base, key)
  const f = name => path.join(folder, name), manual = path.join(base, 'manual')
  const facts = unused(folder, index), persist = () => save(f('facts.json'), facts, 'w')
  const { file, capture, submit } = artifact(workspace, folder)
  const log = (phase, data = {}) => append(f('events.jsonl'), { phase, ...data })
  const prompt = normalize(fs.readFileSync(here('brief/' + key + '.txt'), 'utf8'))
  let additionalContext, after
  if (index) {
    const previous = json(path.join(base, 'r1', 'summary.json'))
    assert(ctx.cold ? previous.root !== root && previous.stopped === 'deadline' && previous.status === 'interrupted' :
      previous.root === root && previous.submitted && (previous.status === 'completed' ||
        previous.status === 'interrupted' && previous.stopped === 'deadline'), 'prior-turn')
    assert(plainFile(file) && fs.readFileSync(file).equals(fs.readFileSync(path.join(base, 'r1/submitted/index.html'))), 'disk-changed')
    await change(editor, file, manual)
  }
  const subscription = await availability(client)
  if (index) {
    const begin = Date.now()
    const verified = await edit.verify(editor.page, file, manual, lane)
    if (protocolInfo.additionalContext) additionalContext = verified
    const changed = json(path.join(manual, 'changed.json')), before = json(path.join(manual, 'before.json'))
    facts.manualSyncSeconds = (Date.now() - begin) / 1000
    facts.manualActiveSeconds = (Date.parse(changed.at) - Date.parse(before.start)) / 1000 + facts.manualSyncSeconds
    const contextBytes = additionalContext ? Buffer.byteLength(JSON.stringify(additionalContext)) : 0
    if (ctx.cold) facts.notes += ' New thread on the original disk draft after a confirmed deadline. No prior chat history.'
    log('manual-bridge', { contextBytes, supported: protocolInfo.additionalContext, diskOld: true })
    facts.notes = additionalContext ? 'Editor context supplied to local client only.' : 'Client lacks additionalContext. Disk only.'
  } else {
    facts.manualSyncSeconds = facts.manualActiveSeconds = 0
  }
  const request = params(root, workspace, prompt, additionalContext)
  assert(!fs.existsSync(f('stop-next')), 'operator-stop')
  const startedAt = now(), until = Date.parse(startedAt) + 1000 * seconds
  save(f('sent-intent.json'), { lane, number, root, startedAt, seconds, deadline: new Date(until).toISOString(),
    model, effort, fast: false, subscriptionOnly: true, subscription, contextSupplied: !!additionalContext,
    inputBytes: Buffer.byteLength(prompt) })
  Object.assign(facts, { startedAt, model, effort, fast: false, state: 'sending', source: 'usage.jsonl',
    client: protocolInfo.client, usageComplete: false })
  persist()
  console.log(lane, key, 'intent', startedAt)
  const records = [], users = new Set()
  let turn, acceptedAt, status, endedAt, stopped, interruptSent, timeout, timer, poll, resolve
  const done = new Promise(ok => { resolve = ok })
  function end(value) {
    if (endedAt) return
    endedAt = now()
    status = value
    resolve()
  }
  function stop(reason) {
    if (endedAt) return
    if (!stopped) {
      stopped = reason
      log('stop', { reason })
      timeout = setTimeout(() => end('unknown'), 20000)
    }
    if (turn && !interruptSent) {
      interruptSent = true
      client.rpc('turn/interrupt', { threadId: root, turnId: turn }).catch(() => log('interrupt-unknown'))
    }
  }
  function bind(id) {
    if (!id || (turn && turn !== id) || ctx.turns.has(id)) return stop('turn-mismatch')
    turn = id
    acceptedAt ??= now()
    if (stopped) stop(stopped)
  }
  function note(name, data) {
    if (endedAt) return
    const id = data.threadId ?? data.thread?.id
    if (id && id !== root) return stop('other-thread')
    if (name === 'account/rateLimits/updated') {
      const l = limits(data.rateLimits)
      log('subscription', l)
      if (restricted(l) || data.ordinaryUsageAllowed === false ||
        l.used != null && subscription.main?.used != null && Number(l.used) > Number(subscription.main.used)) stop('subscription-limit')
      return
    }
    if (name === 'request/declined' || name === 'error' || name === 'model/rerouted') {
      log('failure', { name, retry: data.willRetry === true })
      stop(name === 'model/rerouted' ? 'model-rerouted' : 'client-refusal-or-error')
      return
    }
    if (name === 'turn/started') { bind(data.turn.id); log('started', { turn }); return }
    if (data.turnId && turn && data.turnId !== turn) return stop('unexpected-turn')
    if (name === 'thread/tokenUsage/updated') {
      if (!turn || data.turnId !== turn || id !== root) return stop('unattributed-usage')
      const usage = data.tokenUsage
      records.push(usage)
      append(f('usage.jsonl'), { phase: 'usage', id, turnId: turn, number: records.length, usage })
      return
    }
    if (name === 'turn/completed') {
      bind(data.turn.id)
      if (data.turn.error) stop('turn-error')
      end(data.turn.status)
      return
    }
    const item = data.item
    if (name === 'item/agentMessage/delta' && data.delta) facts.firstFeedbackAt ??= now()
    if (!item || !['item/started', 'item/completed'].includes(name)) return
    const type = item.type
    if (['commandExecution', 'fileChange'].includes(type) || type === 'agentMessage' && item.text) facts.firstFeedbackAt ??= now()
    if (type === 'userMessage') {
      users.add(item.id)
      if (users.size !== 1 || item.content.length !== 1 || item.content[0].text !== prompt) stop('brief-mismatch')
    }
    if (['collabAgentToolCall', 'subAgentActivity', 'webSearch', 'imageGeneration', 'hookPrompt'].includes(type)) stop('outside-scope')
    log(name, { turn, type, ...(type === 'mcpToolCall' && { server: item.server, tool: item.tool }), status: item.status, exitCode: item.exitCode,
      ...(type === 'agentMessage' && { phaseName: item.phase, chars: item.text?.length }) })
  }
  const interrupt = () => stop('operator')
  try {
    client.watch({ note, disconnect(reason) { stop(reason); end('unknown') } })
    process.on('SIGINT', interrupt)
    timer = setTimeout(() => stop('deadline'), Math.max(1, until - Date.now()))
    poll = setInterval(() => {
      try {
        if (fs.existsSync(f('stop-next'))) stop('operator')
        capture()
      } catch { stop('version-capture') }
    }, 350)
    log('turn-submit')
    // No fallback send. The intent remains authoritative if the reply is lost.
    const started = await client.rpc('turn/start', request)
    bind(started.turn.id)
    log('accepted', { turn })
    await done
  } catch (e) {
    stop(safe(e))
    if (turn) await done
    else end('unknown')
  } finally {
    client.watch(undefined)
    process.off('SIGINT', interrupt)
    clearTimeout(timer)
    clearInterval(poll)
    clearTimeout(timeout)
  }
  if (turn) ctx.turns.add(turn)
  facts.endedAt = endedAt
  if (Date.parse(endedAt) > until) stopped ??= 'deadline'
  const history = !ctx.cold && ctx.turns.size === number && !!acceptedAt && stopped !== 'brief-mismatch'
  ctx.ledger = ctx.ledger && complete(records, ctx.cumulative)
  facts.usageComplete = history && ctx.ledger && status === 'completed' && !stopped
  let disk, submitted, failure
  try {
    capture()
    disk = submit()
    submitted = disk && (!index || !fs.readFileSync(f('submitted/index.html')).equals(fs.readFileSync(path.join(base, 'r1/submitted/index.html'))))
    if (index && plainFile(file)) after = await edit.finish(editor.page, file, manual)
  } catch (e) { failure = safe(e) }
  facts.firstFailure = stopped ?? (status !== 'completed' ? status : failure ?? (!submitted ? 'no-new-disk-submission' : null))
  facts.state = stopped ? 'stopped' : failure ? 'unverified' : status
  if (submitted && !stopped && status === 'completed') facts.deliveredAt = endedAt
  const summary = { root, turn, number, cold: !!ctx.cold, acceptedAt, startedAt, endedAt, status, stopped, failure,
    history, userMessageObserved: users.size === 1, disk, submitted, usageEvents: records.length,
    usageComplete: facts.usageComplete, total: records.at(-1)?.total }
  save(f('summary.json'), summary)
  save(f('receipt.json'), { ...summary, after, contextSupplied: !!additionalContext })
  persist()
  console.log(lane, key, facts.state, facts.firstFailure ?? 'received', 'ledger', facts.usageComplete)
  if (index === 0 && stopped === 'deadline' && status === 'interrupted' && submitted && history && users.size === 1) return
  assert(!facts.firstFailure && (history || (ctx.cold && users.size === 1)), 'check-receipt')
}

async function check(scratch, runtime, trial, protocolInfo) {
  const workspace = path.join(scratch, 'workspace'), dir = path.join(scratch, 'manual')
  fs.mkdirSync(workspace)
  const file = path.join(workspace, 'index.html')
  fs.writeFileSync(file, '<!doctype html><meta charset="utf-8"><h1>溪桥戏社</h1>')
  const root = 'synthetic'
  const totals = Object.fromEntries(tokenKeys.map(k => [k, 0]))
  const packet = n => ({ inputTokens: n * 4, cachedInputTokens: n, outputTokens: n * 2, totalTokens: n * 6 })
  const first = { last: packet(1), total: packet(1) }
  assert(complete([first], totals))
  assert(complete([{ last: packet(1), total: packet(2) }], totals))
  assert(!complete([first], { ...totals }))
  assert(!restricted({ primary: 65 }) && restricted({ secondary: 100 }))
  const folder = path.join(scratch, 'r1')
  fs.mkdirSync(folder)
  const disk = artifact(workspace, folder)
  disk.capture()
  assert(disk.submit())
  const one = params(root, workspace, 'synthetic')
  assert(!one.additionalContext && one.serviceTierForTurn === 'default' && !one.sandboxPolicy.networkAccess)
  if (runtime) {
    const editor = await openEditor(runtime, workspace, scratch)
    try {
      await change(editor, file, dir)
      const extra = await edit.verify(editor.page, file, dir, lane)
      assert.deepEqual(JSON.parse(extra.editor.value), { file: 'index.html', dirty: true, unsavedText: '雪岭剧坊' })
      const request = params(root, workspace, 'synthetic-2', extra)
      assert(request.additionalContext === extra && request.threadId === one.threadId)
      const state = await edit.finish(editor.page, file, dir)
      assert(state.editorNew && state.diskOld && state.dirty && !state.memMatchesDisk)
    } finally { await editor.close() }
  }
  console.log(JSON.stringify({ mode: 'offline-check', prepared: !!trial, editor: !!runtime, protocol: protocolInfo,
    accountAccess: false, appServer: false, userTurns: 0 }))
}

async function main() {
  const [mode, ...args] = process.argv.slice(2)
  const cold = mode === '--cold-r2'
  const live = mode === '--live' || cold
  assert(live ? args.length === 2 : mode === '--check' && args.length <= 2, 'usage')
  assert(process.env.AI_SCRATCH, 'scratch-required')
  const scratch = fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'independent-'))
  const runtime = args.length && path.resolve(args.at(-1))
  const trial = args.length === 2 && prepared(path.resolve(args[0]), live, cold)
  const exe = process.env.CODEX_PATH
  const protocolInfo = (live || exe) ? protocol(exe, scratch) : undefined
  if (!live) return check(scratch, runtime, trial, protocolInfo)
  for (const file of ['package.json', 'dist-electron/main/index.js', 'dist-renderer/index.html'])
    assert(fs.statSync(path.join(runtime, file)).isFile(), 'runtime')
  const client = server(exe, trial.workspace, scratch)
  let editor
  try {
    const selected = await client.open()
    const ctx = { ...trial, cold, client, protocolInfo, root: selected.root, turns: new Set(), ledger: true,
      cumulative: Object.fromEntries(tokenKeys.map(k => [k, 0])) }
    save(path.join(trial.base, cold ? 'cold-channel.json' : 'channel.json'), { at: now(), lane, ...selected, ...protocolInfo, position: trial.position, cold })
    if (!cold) await round(ctx, 0)
    assert(!fs.existsSync(path.join(trial.base, 'r2', 'stop-next')), 'operator-stop')
    editor = await openEditor(runtime, trial.workspace, scratch)
    await round(ctx, 1, editor)
  } catch (e) {
    const error = path.join(trial.base, cold ? 'cold-driver-failure.json' : 'driver-failure.json')
    if (!fs.existsSync(error)) save(error, { at: now(), code: safe(e) })
    throw e
  } finally {
    try { await editor?.close() } finally { await client.close() }
  }
}
module.exports = { openEditor }
if (require.main === module) main().catch(error => {
  if (process.argv[2] === '--check') console.error(error)
  else console.error('Stopped', safe(error))
  process.exitCode = 1
})
