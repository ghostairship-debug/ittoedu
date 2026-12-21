import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chooseM20Workspace, closeM20 } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })

// A local stdio peer in the OpenCode slot. The second turn stays open while the current Agent is reselected.
function localPeer(directory: string) {
  const audit = join(directory, 'peer.jsonl')
  const release = join(directory, 'release')
  const entry = join(directory, process.platform === 'win32' ? 'opencode.cmd' : 'opencode')
  const program = join(directory, 'peer.mjs')
  writeFileSync(program, String.raw`
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0) }
const sessionId = 'queue-' + process.pid
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }))
let turn = 0, pending
createInterface({ input: process.stdin }).on('line', async line => {
  const { method, id } = JSON.parse(line)
  const reply = result => send({ id, result })
  appendFileSync(${JSON.stringify(audit)}, JSON.stringify({ method, sessionId }) + '\n')
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } } })
  if (method === 'session/new') return reply({ sessionId, configOptions: [] })
  if (method === 'session/cancel') {
    if (pending != null) send({ id: pending, result: { stopReason: 'cancelled' } })
    pending = undefined
    return
  }
  if (method !== 'session/prompt') { if (id != null) reply({}); return }
  pending = id
  const chunk = text => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  if (++turn === 2) {
    chunk('本地外接正在处理')
    while (pending === id && !existsSync(${JSON.stringify(release)})) await wait(30)
    if (pending !== id) return
  }
  chunk('外接回执' + turn)
  reply({ stopReason: 'end_turn' })
  pending = undefined
})
`)
  const command = '"' + process.execPath + '" "' + program + '"'
  writeFileSync(entry, process.platform === 'win32' ? '@echo off\r\n' + command + ' %*\r\n' : '#!/bin/sh\nexec ' + command + ' "$@"\n', { mode: 0o755 })
  return { entry, finish: () => writeFileSync(release, ''), log: () => existsSync(audit)
    ? readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string; sessionId: string }) : [] }
}

test('desktop follows up automatically after completion, queuing and reselecting the current Agent', async ({}, info) => {
  test.setTimeout(100_000)
  const directory = mkdtempSync(join(process.env.AI_SCRATCH || tmpdir(), 'desktop-queue-'))
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'local.txt'), '本地测试')
  const peer = localPeer(directory)
  const requests: string[] = []
  let release = () => {}
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'fixture-chat' }] }))
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') { response.writeHead(404).end(); return }
    let body = ''
    request.setEncoding('utf8')
    for await (const chunk of request) body += chunk
    const messages: { role: string; content: unknown }[] = JSON.parse(body).messages
    const n = requests.push(JSON.stringify(messages.filter(m => m.role === 'user')).match(/内置消息\d+/g)?.at(-1) ?? '')
    const event = (content: string, stop: boolean) => 'data: ' + JSON.stringify({ id: 'local-' + n, model: 'fixture-chat',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: stop ? 'stop' : null }] }) + '\n\n'
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (n === 3) {
      response.write(event('本地内置正在处理', false))
      await new Promise<void>(resolve => { release = resolve })
    }
    response.end(event('内置回执' + n, true) + 'data: [DONE]\n\n')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No local fixture address')
  const env = Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] =>
    typeof pair[1] === 'string' && !/API_KEY|TOKEN|SECRET|^(CODEX|CLAUDE|OPENAI|OPENCODE|ELECTRON_RUN_AS_NODE)/i.test(pair[0])))
  Object.assign(env, { OPENCODE_PATH: peer.entry, OPENCODE_CONFIG_CONTENT: '{}', CODEX_HOME: join(directory, 'codex'),
    VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' })
  const app = await electron.launch({ cwd: resolve('.'), args: [resolve('.'), '--user-data-dir=' + profile], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  try {
    expect(resolve(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(profile)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900) })
    await page.evaluate(async endpoint => {
      const settings = window.desktopAPI.executionSettings!
      const { connection } = await settings.saveConnection({ apiKey: 'fixture-only', connection: {
        provider: 'fixture', protocol: 'openai-chat', baseURL: endpoint, accountId: 'local', authKind: 'api-key', billing: { kind: 'unknown' },
      } })
      await settings.saveProfile({ expectedRevision: (await settings.read()).profile.revision, roles: {
        conversation: { connectionId: connection.id, model: 'fixture-chat' }, vision: null, imageGenerate: null, imageEdit: null,
      } })
    }, 'http://127.0.0.1:' + address.port + '/v1')
    await chooseM20Workspace(app, page, workspace)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const composer = page.getByLabel('给果铃AI发消息', { exact: true })
    const cards = page.getByRole('article', { name: '待处理消息' })
    const choose = async (name: RegExp) => {
      await button('选择 Agent').click()
      await page.getByRole('menuitemradio', { name }).click({ timeout: 5000 })
      await expect(page.getByRole('menu', { name: 'Agent 列表' })).toBeHidden()
    }
    const send = async (message: string, action = '发送') => {
      await composer.fill(message, { timeout: 7000 })
      await button(action).click({ timeout: 7000 })
    }
    const done = async (message: string) => {
      await expect(page.getByText(message, { exact: false }).last()).toBeVisible()
      await expect(button('发送')).toBeVisible()
      await expect(cards).toHaveCount(0)
    }
    await send('内置消息1')
    await done('内置回执1')
    await send('内置消息2')
    await done('内置回执2')
    await choose(/果铃内置/)
    await send('内置消息3')
    await expect(page.getByText('本地内置正在处理').last()).toBeVisible()
    await send('内置消息4', '加入队列')
    await expect(cards).toContainText('内置消息4')
    await choose(/果铃内置/)
    await page.screenshot({ path: info.outputPath('queued.png') })
    release()
    await done('内置回执4')
    await expect(page.getByText('内置回执3').last()).toBeVisible()
    await send('内置消息5')
    await done('内置回执5')
    await page.screenshot({ path: info.outputPath('continued.png') })

    await choose(/OpenCode/)
    await send('外接消息1')
    await done('外接回执1')
    await send('外接消息2')
    await expect(page.getByText('本地外接正在处理').last()).toBeVisible()
    await choose(/OpenCode/)
    peer.finish()
    await done('外接回执2')
    await send('外接消息3')
    await done('外接回执3')
    await page.screenshot({ path: info.outputPath('external.png') })
    await choose(/果铃内置/)
    await send('内置消息6')
    await done('内置回执6')
    await page.screenshot({ path: info.outputPath('returned.png') })
    const history = await page.evaluate(async root => {
      const api = window.desktopAPI.execution!
      const { workspace: { workspaceId } } = await api.workspace(root)
      const current = (await api.conversations(workspaceId)).find(item => item.runIndex.builtinRunIds.length)
      if (!current) throw new Error('Missing conversation')
      const { conversationId } = current
      const record = await api.conversation(workspaceId, conversationId)
      const submissions = await api.submissions({ workspaceId, conversationId })
      return { states: submissions.map(item => item.state),
        users: record?.messages.filter(item => item.role === 'user').map(item => item.text),
        replies: record?.messages.filter(item => item.role === 'assistant').map(item => item.text) }
    }, workspace)
    writeFileSync(info.outputPath('history.json'), JSON.stringify(history, null, 2))
    expect(history.states).toEqual(Array(6).fill('accepted'))
    expect(history.users).toEqual(['内置消息1', '内置消息2', '内置消息3', '内置消息4', '内置消息5', '外接消息1', '外接消息2', '外接消息3', '内置消息6'])
    expect(history.replies?.map(text => text.match(/(内置|外接)回执\d+/)?.[0])).toEqual(history.users!.map(text => text.replace('消息', '回执')))
    expect(requests).toEqual([1, 2, 3, 4, 5, 6].map(n => '内置消息' + n))
    const prompts = peer.log().filter(item => item.method === 'session/prompt')
    expect(prompts).toHaveLength(3)
    expect(new Set(prompts.map(item => item.sessionId)).size).toBe(1)
    expect(peer.log().some(item => item.method === 'session/cancel')).toBe(false)
    expect(peer.log().filter(item => item.method === 'session/close')).toHaveLength(1)
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(-1400))
    await page.screenshot({ path: info.outputPath('failed.png') })
    throw error
  } finally {
    release()
    peer.finish()
    writeFileSync(info.outputPath('traffic.json'), JSON.stringify({ requests, peer: peer.log() }, null, 2))
    server.closeAllConnections()
    server.close()
    await closeM20(app)
  }
})
