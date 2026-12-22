'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const { standard, nativeReader, normalize, ledger } = require('./meters.cjs')
const edit = require('./editor.cjs')
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const json = file => JSON.parse(read(file))
const write = (file, data, flag = 'wx') => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag })
const now = () => new Date().toISOString()
const same = (a, b) => path.relative(path.resolve(a), path.resolve(b)) === ''
const { target, verify } = require('./case.cjs')
const safeCode = error => /^[a-z0-9-]{1,64}$/i.test(error?.message) ? error.message :
  /^[A-Z0-9_]{2,48}$/.test(error?.code) ? error.code : error?.name || 'error'
const key = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' }).first()
async function reveal(page) {
  const open = key(page, '配置')
  if (await open.isVisible() && !await page.getByRole('dialog', { name: '助手配置' }).isVisible()) await open.click()
}
async function permission(page) {
  await reveal(page)
  const button = key(page, /^权限：/)
  await button.waitFor()
  if (await button.getAttribute('aria-label') !== '权限：完全访问（工作空间）') {
    await button.click()
    await page.getByRole('menu', { name: '权限模式' }).getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
    await reveal(page)
  }
  assert(await button.getAttribute('aria-label') === '权限：完全访问（工作空间）', 'workspace-permission')
}

function environment(lane, dry, directory) {
  for (const k of Object.keys(process.env)) {
    if (/^(OPENAI_|CODEX_|DEEPSEEK_|TEAMOROUTER_|ANTHROPIC_|MODEL_PROVIDER$|NODE_OPTIONS$|GUOLING_PIXABAY_DEFAULT_KEY$|COURSEWARE_E2E_PACKAGED_EXECUTABLE$)/i.test(k)
        && !['CODEX_PATH','CODEX_HOME'].includes(k.toUpperCase())) delete process.env[k]
  }
  Object.assign(process.env, { TEMP: directory, TMP: directory, TMPDIR: directory,
    npm_config_offline: 'true', npm_config_cache: path.join(directory, 'npm-cache') })
  if (dry) {
    require('./dry-peer.cjs').isolate(directory)
    process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    return
  }
  assert(process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE !== '1', 'offline-flag')
  if (lane === 'internal') {
    assert(process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE, 'missing-oauth-owner')
    return
  }
  const bin = process.env.GLX_ACP_BIN, exe = process.env.CODEX_PATH
  assert(bin && path.isAbsolute(bin) && fs.existsSync(path.join(bin, 'codex-acp.cmd')), 'missing-adapter')
  assert(exe && path.isAbsolute(exe) && fs.statSync(exe).isFile(), 'missing-native')
  process.env.PATH = bin + path.delimiter + process.env.PATH
  const status = spawnSync(exe, ['login', 'status'], { windowsHide: true, timeout: 20000, cwd: directory, encoding: 'utf8' })
  assert(status.status === 0 && /^Logged in using ChatGPT\s*$/m.test(status.stdout + '\n' + status.stderr), 'chatgpt-login-missing')
}

async function channel(app, page, lane, model, workspace) {
  await permission(page)
  const ids = await page.evaluate(async root => {
    const api = window.desktopAPI.execution
    const scope = await api.workspace(root)
    if (scope.conversations.length !== 1) throw Error('conversation-count')
    const ids = { workspaceId: scope.workspace.workspaceId, conversationId: scope.conversations[0].conversationId }
    api.subscribeAcp(e => {
      if (e.conversationId === ids.conversationId && e.snapshot.selectedAgentId === 'codex') window.__benchAcp = e.snapshot
    })
    api.subscribe(e => {
      const turn = window.__benchTurn
      if (!turn || !e.runId || e.conversationId !== ids.conversationId || turn.previous === e.runId) return
      if (!turn.id && e.type === 'run.state' && e.itemId === 'native-session') return
      turn.id ??= e.runId
      if (e.runId !== turn.id) return
      const when = new Date().toISOString()
      turn.accepted ??= when
      if (e.type === 'text' && e.data?.text || ['tool','edit','document.commit'].includes(e.type)) turn.feedback ??= when
      if (e.type === 'run.end') { turn.end = when; turn.status = e.data?.status }
      if (e.type !== 'text') turn.log.push({ when, type: e.type, status: e.data?.status, phase: e.data?.phase })
    })
    return ids
  }, workspace)
  if (lane === 'internal') {
    const verify = async () => {
      const actual = await page.evaluate(async () => {
        const state = await window.desktopAPI.executionSettings.read(), r = state.profile.roles.conversation
        const c = state.connections.find(x => x.connection.id === r.connectionId).connection
        return { model: r.model, effort: r.parameters.reasoning.effort, tier: r.parameters.service_tier,
          official: c.baseURL === 'https://chatgpt.com/backend-api/codex', provider: c.provider,
          protocol: c.protocol, auth: c.auth.kind, billing: c.billing.kind }
      })
      assert(actual.model === model && actual.effort === 'high' && standard(actual.tier) &&
        actual.official && actual.provider === 'openai' && actual.protocol === 'chatgpt-responses' &&
        actual.auth === 'oauth' && actual.billing === 'subscription', 'subscription-mismatch')
      return actual
    }
    const info = await verify()
    await app.evaluate(({ app }, file) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      globalThis.__benchMeter = load(file).install(app.getAppPath())
    }, target('meters.cjs'))
    await page.keyboard.press('Escape')
    return { ids, info, verify, client: 'Guoling OAuth' }
  }

  await key(page, '选择 Agent').click()
  await page.getByRole('menuitemradio', { name: /^Codex/ }).click()
  const ready = async () => {
    await page.waitForFunction(() => ['ready', 'error'].includes(window.__benchAcp?.phase), null, { timeout: 80000 })
    const state = await page.evaluate(() => {
      const { phase, segment, configuration } = window.__benchAcp
      return { phase, segment, configuration: configuration.map(({ id, currentValue, options }) =>
        ({ id, currentValue, choices: options?.map(o => o.value) })) }
    })
    if (model === 'offline-fixture' && state.phase !== 'ready') console.error(await page.evaluate(() => window.__benchAcp.error))
    assert(state.phase === 'ready', 'native-setup')
    return state
  }
  const requested = { model, reasoning_effort: 'high', mode: 'workspace-write', 'fast-mode': 'off' }
  for (const [id, value] of Object.entries(requested)) {
    const control = (await ready()).configuration.find(c => c.id === id)
    assert(control?.choices?.includes(value), 'unavailable-' + id)
    if (control.currentValue !== value) {
      await page.evaluate(async input => {
        await window.desktopAPI.execution.acp({ ...input.ids, action: 'configure', values: { [input.id]: input.value } })
      }, { ids, id, value })
      await page.waitForFunction(({ id, value }) => window.__benchAcp?.configuration.some(c =>
        c.id === id && c.currentValue === value), { id, value })
    }
  }
  const { segment } = await ready()
  assert(segment.nativeCommand && same(segment.nativeCommand, process.env.CODEX_PATH), 'native-command')
  const verify = async () => {
    const state = await ready()
    assert(state.segment.nativeSessionId === segment.nativeSessionId && state.segment.modelId === model &&
      state.segment.effort === 'high' && Object.entries(requested).every(([id, v]) =>
        state.configuration.find(o => o.id === id)?.currentValue === v), 'native-session-changed')
  }
  await verify()
  await reveal(page)
  const menu = key(page, /^原生权限：/)
  await menu.click()
  const bridge = page.getByLabel('允许果铃代办的操作', { exact: true })
  if (!await bridge.isVisible()) await page.locator('.execution-assistant__bridge-access > summary').click()
  if (await bridge.inputValue() !== 'workspace') await bridge.selectOption('workspace')
  assert(await bridge.inputValue() === 'workspace', 'bridge-permission')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  const { nativeSessionId, startedAt, protocolVersion, nativeVersion, adapterVersion } = segment
  const info = { nativeSessionId, startedAt, protocolVersion, nativeVersion, adapterVersion, requested }
  const home = process.env.CODEX_HOME || path.join(process.env.USERPROFILE, '.codex')
  return { ids, info, verify, client: [nativeVersion, adapterVersion].filter(Boolean).join(' / ') || 'Codex ACP',
    native: nativeReader(home, info, workspace) }
}

function artifact(workspace, folder) {
  const file = path.join(workspace, 'index.html')
  let previous, version = 0
  const capture = () => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.nlink !== 1) return
    const identity = [stat.mtimeMs, stat.size].join('/')
    if (previous === identity) return
    const bytes = fs.readFileSync(file)
    previous = identity
    const name = 'index-' + (++version) + '.html'
    fs.writeFileSync(path.join(folder, name), bytes, { flag: 'wx' })
    fs.appendFileSync(path.join(folder, 'versions.jsonl'), JSON.stringify({ at: now(), name, bytes: bytes.length }) + '\n')
  }
  const submit = () => {
    const copy = path.join(folder, 'submitted'), tree = []
    function visit(relative) {
      const source = path.join(workspace, relative)
      const dest = path.join(copy, relative)
      const stat = fs.lstatSync(source)
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        fs.mkdirSync(dest)
        for (const child of fs.readdirSync(source)) visit(path.join(relative, child))
      } else if (stat.isFile() && stat.nlink === 1) {
        fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
        tree.push({ name: relative, bytes: stat.size })
      } else tree.push({ name: relative, skippedLink: true })
    }
    visit('')
    const original = fs.readdirSync(target('seed')).map(name => ({ name, unchanged:
      fs.existsSync(path.join(copy, name)) && fs.statSync(path.join(copy, name)).isFile() &&
      fs.readFileSync(path.join(copy, name)).equals(fs.readFileSync(target('seed/' + name))) }))
    write(path.join(folder, 'tree.json'), { tree, original })
    return tree.some(entry => entry.name === 'index.html' && entry.bytes > 0)
  }
  return { file, capture, submit }
}

// Only affirmative, one-shot human decisions are applied. Command details stay
// in the isolated local scratch folder so the operator can inspect the actual UI.
function permissions(page, lane, directory, folder, log) {
  const seen = new Map()
  return async () => {
    const requests = lane === 'acp' ? await page.evaluate(() => window.__benchAcp.pendingPermissions || [])
      : await page.locator('.execution-approval').first().isVisible() ? [{ title: 'builtin' }] : []
    for (const request of requests) {
      const card = lane === 'acp' ? page.getByRole('group', { name: request.title, exact: true }).first()
        : page.locator('.execution-approval').first()
      if (!await card.isVisible()) {
        if (await key(page, '展开对话').isVisible()) await key(page, '展开对话').click()
        continue
      }
      const text = await card.innerText()
      const id = request.id || text
      let item = seen.get(id)
      if (!item) {
        const name = 'approval-' + path.basename(folder) + '-' + (seen.size + 1)
        item = { name, text }
        seen.set(id, item)
        write(path.join(directory, name + '.json'), { at: now(), text, request })
        log('permission', { name, kind: request.kind })
        console.log('Awaiting operator approval', path.join(directory, name + '.json'))
      }
      const decision = path.join(directory, item.name + '.txt')
      if (item.done || text !== item.text || !fs.existsSync(decision)) continue
      const choice = read(decision).trim()
      if (!['allow_once', 'reject_once'].includes(choice)) continue
      const name = lane === 'acp' ? request.options.find(option => option.kind === choice)?.name
        : choice === 'allow_once' ? '允许' : '拒绝'
      if (!name) continue
      const label = choice === 'allow_once' ? '允许一次' : '拒绝'
      const button = lane === 'acp'
        ? card.getByRole('button', { name: label + ' ' + name, exact: true }).or(card.getByRole('button', { name, exact: true }))
        : card.getByRole('button', { name, exact: true })
      if (await button.count() === 1 && await button.isEnabled() && await card.innerText() === text) {
        item.done = true
        await button.click({ timeout: 5000 })
        log('decision', { name: item.name, choice })
      }
    }
  }
}

async function turn({ page, app, workspace, directory, lane, model, dry, channel, base }, number) {
  const keyName = 'r' + number, folder = path.join(base, keyName), manual = path.join(base, 'manual')
  const f = name => path.join(folder, name)
  const facts = json(f('facts.json')), seconds = number === 1 ? 600 : 420
  const save = () => write(f('facts.json'), facts, 'w')
  const log = (type, fields = {}) => fs.appendFileSync(f('events.jsonl'), JSON.stringify({ at: now(), type, ...fields }) + '\n')
  const { file, capture, submit } = artifact(workspace, folder)
  const { ids, info, native } = channel
  const prompt = normalize(read(target('brief/' + keyName + '.txt')))
  const approvals = permissions(page, lane, directory, folder, log)
  assert(!fs.existsSync(f('stop-next')), 'operator-stop')
  assert(facts.state === 'not_started' && facts.budgetSeconds === seconds && !fs.existsSync(f('sent-intent.json')), 'already-started')
  if (number === 2) {
    const previousEditor = path.join(base, 'r1', 'editor.html')
    await edit.change(page, file, manual, fs.existsSync(previousEditor) ? read(previousEditor) : undefined)
    const before = json(path.join(manual, 'before.json')), change = json(path.join(manual, 'changed.json'))
    facts.manualActiveSeconds = (Date.parse(change.at) - Date.parse(before.start)) / 1000
    facts.manualSyncSeconds = 0
    log('manual-edit', { revision: change.revision, diskOld: change.diskOld })
  }
  const box = page.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
  if (!await box.isVisible() && await key(page, '展开对话').isVisible()) await key(page, '展开对话').click()
  await box.fill(prompt)
  assert(normalize(await box.inputValue()) === prompt, 'composer-differs')
  const send = key(page, '发送')
  await send.waitFor()
  await channel.verify()
  assert(await send.isEnabled(), 'send-disabled')
  if (number === 2) await edit.verify(page, file, manual, lane)
  const previous = number === 1 ? null : json(path.join(base, 'r1', 'receipt.json')).runId
  await page.evaluate(previous => { window.__benchTurn = { previous, log: [] } }, previous)
  const startedAt = now(), until = Date.parse(startedAt) + seconds * 1000
  const intent = { lane, number, startedAt, seconds, deadline: new Date(until).toISOString(),
    ...ids, model, effort: 'high', fast: false, subscriptionOnly: !dry, dry, session: info.nativeSessionId }
  write(f('sent-intent.json'), intent)
  Object.assign(facts, { state: 'sending', startedAt, model, effort: 'high', fast: false, client: channel.client,
    source: dry ? 'offline fixture' : native ? 'native.json' : 'usage.jsonl', usageComplete: false })
  save()
  console.log(lane, keyName, 'intent', startedAt)
  let stopped, record = {}, lastNative, timer, stopping, failure, after, terminal
  const stop = reason => {
    if (stopping || terminal) return stopping
    stopped = reason
    log('stop', { reason })
    stopping = page.evaluate(async ({ lane, ids }) => {
      const execution = window.desktopAPI.execution
      if (lane === 'acp') await execution.acp({ ...ids, action: 'cancel' })
      else if (window.__benchTurn?.id) await execution.stop(window.__benchTurn.id)
    }, { lane, ids }).catch(() => log('stop-unknown'))
    return stopping
  }
  const saveNative = () => {
    lastNative = native(prompt, model)
    if (lastNative) write(f('native.json'), lastNative, 'w')
    return lastNative
  }
  try {
    if (!native) await app.evaluate((_, value) => {
      globalThis.__benchMeter.arm(value.dir, value.until, value.model, value.prompt)
    }, { dir: folder, until, model, prompt })
    timer = setTimeout(() => { void stop('deadline') }, Math.max(0, until - Date.now()))
    await send.click()
    log('clicked')
    let lastCheck = 0
    while (!terminal && !stopped) {
      await wait(350)
      // Copy the full event stream once at the end, including for a long tool stream.
      record = await page.evaluate(() => {
        const { log, ...turn } = window.__benchTurn
        return { ...turn, eventCount: log.length }
      })
      terminal = record.end
      if (!record.id && Date.now() - Date.parse(startedAt) > 40000) throw Error('no-receipt')
      if (!facts.firstFeedbackAt && record.feedback) { facts.firstFeedbackAt = record.feedback; save() }
      capture()
      if (fs.existsSync(f('stop-next'))) await stop('operator')
      if (Date.now() - lastCheck > 1000) {
        lastCheck = Date.now()
        const status = native ? saveNative()?.failure : await app.evaluate(() => globalThis.__benchMeter.status())
        if (status) { failure = status; await stop(status) }
        write(f('progress.json'), { when: now(), runId: record.id, accepted: record.accepted,
          state: record.status, eventCount: record.eventCount, nativeRecords: lastNative?.requests.length }, 'w')
      }
      if (!terminal && !stopped) await approvals()
    }
  } catch (error) {
    failure = safeCode(error)
    const line = error?.stack?.match(/drive\.cjs:(\d+):\d+/)?.[1]
    log('observer-failed', { code: failure, line })
    await stop(failure)
  } finally {
    clearTimeout(timer)
    if (stopping) await stopping
    record = await page.evaluate(() => window.__benchTurn).catch(() => record)
    facts.endedAt = record.end || now()
    const meter = native ? undefined : await app.evaluate(() => globalThis.__benchMeter.stop()).catch(() => null)
    if (meter?.locked) failure ??= meter.locked
    if (native && record.end) {
      for (let i = 0; i < 12; i++) {
        const facts = saveNative()
        if (facts?.events.filter(e => e.type === 'task_complete').length === number) break
        await wait(300)
      }
      const contexts = lastNative?.events.filter(e => e.type === 'turn_context') ?? []
      if (new Set(contexts.map(e => e.turnId)).size !== number) failure ??= 'native-turn-count'
      if (lastNative?.failure) failure ??= lastNative.failure
    }
    const sameHistory = await page.evaluate(async ({ ids, count, prompt }) => {
      const history = await window.desktopAPI.execution.conversation(ids.workspaceId, ids.conversationId)
      const users = history?.messages?.filter(m => m.role === 'user') ?? []
      return users.length === count && users.at(-1).text.trim().replace(/\r\n?/g, '\n') === prompt
    }, { ids, count: number, prompt }).catch(() => false)
    if (!sameHistory) failure ??= 'history-mismatch'
    let execution
    if (!native && record.id) {
      execution = await page.evaluate(async id => {
        const run = await window.desktopAPI.execution.run(id)
        return run && { permission: run.input.permission, requests: run.requests.map(r => ({ state: r.state, model: r.actualModel })),
          tools: run.tools.map(t => ({ name: t.call.name, state: t.state, result: t.result?.kind, code: t.result?.code })) }
      }, record.id)
    }
    capture()
    const disk = submit()
    if (number === 2 && disk) after = await edit.finish(page, file, manual)
    const document = await page.evaluate(async file => {
      const api = window.desktopAPI.documents
      const tab = (await api.list()).find(d => d.binding?.path === file)
      if (!tab) return null
      const doc = await api.read(tab.documentId)
      return { dirty: doc.dirty, revision: doc.revision, source: doc.model.source }
    }, file)
    if (document?.source) fs.writeFileSync(f('editor.html'), document.source, { flag: 'wx' })
    const evidence = ledger(folder, model, meter, lastNative, number)
    facts.usageComplete = !dry && evidence.complete && !!sameHistory
    facts.firstFeedbackAt ??= record.feedback ?? null
    if (!native && meter?.sent && meter.count === meter.sent && !meter.locked) facts.retries = 0
    if (dry) assert(evidence.complete, 'synthetic-ledger')
    // Cancellation can produce a later provider error. Keep both in the receipt.
    facts.firstFailure = stopped ?? failure ?? (record.status === 'completed' ? null : record.status || 'unknown')
    facts.state = dry ? 'fixture' : stopped ? 'stopped' : failure ? 'unverified' : record.status || 'unknown'
    // An unchanged R1 file still on disk is not an R2 delivery.
    const submitted = disk && (number === 1 || read(f('submitted/index.html')) !== read(path.join(base, 'r1/submitted/index.html')))
    if (submitted && !dry && !stopped && record.status === 'completed') facts.deliveredAt = facts.endedAt
    if (!submitted) facts.firstFailure ??= 'no-new-disk-submission'
    const receipt = { runId: record.id, ...ids, status: record.status, acceptedAt: record.accepted, end: record.end,
      sameHistory, meter, evidence, stopped, failure, execution, after, disk, submitted, editorDirty: document?.dirty, events: record.log }
    write(f('receipt.json'), receipt)
    save()
    console.log(lane, keyName, facts.state, facts.firstFailure ?? 'received', 'disk', submitted)
  }
  if (facts.firstFailure || !record.end) throw Error('check-receipt')
}

async function drive(run, lane, runtime, dry, check = false, resume = false) {
  assert(['internal', 'acp'].includes(lane), 'lane')
  assert(process.env.AI_SCRATCH, 'scratch-required')
  const directory = fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'drive-' + lane + '-'))
  const base = path.join(run, lane), workspace = path.join(base, 'workspace')
  let profile = path.join(directory, 'profile'), prior
  const operator = json(path.join(run, 'operator.json')), model = operator.actualModel
  assert(model && operator.effort === 'high' && operator.fast === false, 'operator')
  assert(!fs.existsSync(path.join(base, 'r2', 'sent-intent.json')), 'intent-exists')
  const expected = fs.readdirSync(target('seed'))
  if (resume) {
    assert(!dry, 'live-only')
    prior = json(path.join(base, 'r1', 'receipt.json'))
    assert(prior.status === 'stopped' && prior.end && prior.submitted && prior.sameHistory, 'cannot-continue')
    if (lane === 'internal') {
      assert(prior.evidence?.complete && !prior.meter.locked && prior.meter.count === prior.meter.closed, 'missing-usage')
      assert(prior.evidence.context.model === model && prior.evidence.context.effort === 'high', 'model-changed')
    } else {
      const native = json(path.join(base, 'r1', 'native.json'))
      const turns = native.events.filter(e => e.type === 'turn_context')
      const first = json(path.join(base, 'channel.json'))
      assert(!native.failure && native.sessionId === first.nativeSessionId &&
        turns.length === 1 && turns[0].model === model && turns[0].effort === 'high' &&
        native.events.some(e => e.type === 'turn_aborted' && e.turnId === turns[0].turnId), 'native-not-stopped')
    }
    profile = fs.realpathSync(process.env.GLX_COMPARISON_PROFILE)
    assert(new RegExp('^drive-' + lane + '-[a-z0-9]+$', 'i').test(path.basename(path.dirname(profile))) &&
      path.basename(profile) === 'profile' && fs.existsSync(path.join(profile, 'workbench-v2', 'conversations')), 'profile')
    assert(read(path.join(workspace, 'index.html')) === read(path.join(base, 'r1', 'submitted', 'index.html')), 'changed-r1')
    expected.push('index.html')
  } else assert(!fs.existsSync(path.join(base, 'r1', 'sent-intent.json')), 'intent-exists')
  assert.deepEqual(fs.readdirSync(workspace).sort(), expected.sort())
  for (const name of fs.readdirSync(target('seed')))
    assert(read(path.join(workspace, name)) === read(target('seed/' + name)), 'seed-changed')
  assert(!fs.lstatSync(workspace).isSymbolicLink(), 'linked-workspace')
  environment(lane, dry, directory)
  require('tsx/cjs')
  const { launchM20, chooseM20Workspace, closeM20 } = require('../../../../tests/e2e/helpers/g20M20Harness.ts')
  const { app, page } = await launchM20({ directory, workspace, profile }, { runtimeRoot: runtime,
    windowTimeoutMs: 70000, ...(lane === 'internal' && !dry ? {
      oauthModel: model, oauthEffort: 'high', oauthNativeConcurrency: 'owner'
    } : {}) })
  try {
    const instance = await app.evaluate(({ app }) => ({ profile: app.getPath('userData'), version: app.getVersion() }))
    assert(same(instance.profile, profile), 'wrong-profile')
    if (!resume || !await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: '展台便笺.txt', exact: true }).isVisible())
      await chooseM20Workspace(app, page, workspace)
    await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: '展台便笺.txt', exact: true }).waitFor()
    const active = await channel(app, page, lane, model, workspace)
    if (resume) {
      assert(active.ids.workspaceId === prior.workspaceId && active.ids.conversationId === prior.conversationId, 'different-conversation')
      if (lane === 'acp') assert(active.info.nativeSessionId === json(path.join(base, 'channel.json')).nativeSessionId,
        'different-native-session')
      const original = await page.evaluate(async ({ ids, runId, lane }) => {
        const api = window.desktopAPI.execution, run = lane === 'internal' && await api.run(runId)
        const history = await api.conversation(ids.workspaceId, ids.conversationId)
        const user = history.messages.filter(m => m.role === 'user')
        return (lane === 'acp' || run?.status === 'stopped') && user.length === 1 ? user[0].text : ''
      }, { ids: active.ids, runId: prior.runId, lane })
      assert(normalize(original) === normalize(read(target('brief/r1.txt'))), 'history-mismatch')
    }
    write(path.join(base, resume ? 'continued-channel.json' : check ? 'channel-check.json' : 'channel.json'), { at: now(), lane, dry, appVersion: instance.version, ...active.ids, ...active.info }, 'w')
    if (check) { console.log('Ready, no turn submitted', lane, model, active.client); return }
    const context = { app, page, workspace, lane, model, dry, directory, channel: active, base }
    for (const n of resume ? [2] : [1, 2]) await turn(context, n)
  } catch (error) {
    // Report failed selectors, never serialize renderer state, settings, text or stacks in a live run.
    if (dry) console.error(error)
    write(path.join(base, resume ? 'continue-failure.json' : 'driver-failure.json'), { at: now(), code: safeCode(error),
      line: error?.stack?.match(/drive\.cjs:(\d+):\d+/)?.[1] }, 'w')
    throw error
  } finally {
    await closeM20(app)
  }
}

async function main() {
  const [mode, name, lane, runtime] = process.argv.slice(2)
  if (mode === '--dry' && name && !lane) {
    assert(process.env.AI_SCRATCH, 'scratch-required')
    const run = path.join(fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'exercise-')), 'case')
    const prepared = spawnSync(process.execPath, [target('prepare.cjs'), run], { stdio: 'inherit', windowsHide: true })
    assert(prepared.status === 0, 'prepare')
    const operator = path.join(run, 'operator.json')
    write(operator, { ...json(operator), actualModel: 'offline-fixture', dry: true }, 'w')
    console.log('OFFLINE ONLY', run)
    await require('./dry-peer.cjs').meter(run, path.resolve(name))
    await drive(run, 'acp', path.resolve(name), true)
    console.log('Dry run complete. Synthetic UI and transport events are not model evidence.')
    return
  }
  assert(['--live','--check','--continue'].includes(mode) && name && runtime && ['internal','acp'].includes(lane) && process.argv.length === 6, 'usage')
  const run = path.resolve(name)
  const operator = json(path.join(run, 'operator.json'))
  verify(operator)
  assert(!operator.dry && operator.actualModel && operator.actualModel !== 'offline-fixture', 'live-operator')
  await drive(run, lane, path.resolve(runtime), false, mode === '--check', mode === '--continue')
}
module.exports = { environment, channel }
if (require.main === module) main().catch(error => { console.error('Stopped', safeCode(error)); process.exitCode = 1 })
