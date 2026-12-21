import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { chooseM20Workspace, closeM20 } from './helpers/g20M20Harness'

const title = 'Run MCP tool?'
const options = [
  { optionId: 'allow_once', kind: 'allow_once', name: 'Allow' },
  { optionId: 'allow_always', kind: 'allow_always', name: 'Always allow' },
  { optionId: 'allow_session', kind: 'allow_always', name: 'Allow for this session' },
  { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' },
]
const operation = { server: 'guoling', tool: 'tools.call', arguments: { name: 'file.read', input: { path: 'notes.txt' } } }

// Both executables are local fixtures. Only the adapter speaks ACP and it never calls an MCP server.
// Deliberately ask again even after a session choice. Remembering it belongs to the native Agent.
function codexFixture(directory: string) {
  const audit = join(directory, 'events.jsonl'), adapter = join(directory, 'adapter.mjs')
  writeFileSync(adapter, String.raw`
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
if (process.argv.includes('--version')) { console.log(process.argv.includes('--native') ? 'fixture 0.170.0' : 'fixture 2.16.1'); process.exit(0) }
if (process.argv.includes('--native')) throw new Error('Only a local version probe is supported')
const sessionId = 'fixture-' + process.pid
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }))
const update = update => send({ method: 'session/update', params: { sessionId, update } })
const log = event => appendFileSync(${JSON.stringify(audit)}, JSON.stringify({ ...event, at: Date.now() }) + '\n')
let prompt, next = 0
function ask() {
  const id = ++next, toolCallId = 'read-' + id, rawInput = ${JSON.stringify(operation)}
  log({ type: 'request', id, rawInput })
  update({ sessionUpdate: 'tool_call', status: 'pending', kind: 'execute', toolCallId, rawInput })
  send({ id, method: 'session/request_permission', params: { sessionId,
    toolCall: { title: ${JSON.stringify(title)}, toolCallId, kind: 'execute' }, options: ${JSON.stringify(options)} } })
}
createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, result } = JSON.parse(line)
  const reply = result => send({ id, result })
  if (method === 'initialize') return reply({ protocolVersion: 1, agentInfo: { name: '@agentclientprotocol/codex-acp', version: '2.16.1' },
    agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
    _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } })
  if (method === 'session/new') return reply({ sessionId, configOptions: [] })
  if (method === 'session/prompt') { prompt = id; ask(); return }
  if (method === 'session/cancel') return send({ id: prompt, result: { stopReason: 'cancelled' } })
  if (method) { if (id != null) reply({}); return }
  log({ type: 'reply', id, outcome: result?.outcome })
  if (id !== next) return
  if (next < 3) return ask()
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '本地审批回执已收齐' } })
  send({ id: prompt, result: { stopReason: 'end_turn' } })
})
`)
  const win = process.platform === 'win32'
  const shim = (name: string, command: string) => {
    const entry = join(directory, name + (win ? '.cmd' : ''))
    writeFileSync(entry, win ? '@echo off\r\n' + command + ' %*\r\n' : '#!/bin/sh\nexec ' + command + ' "$@"\n', { mode: 0o755 })
    return entry
  }
  const command = '"' + process.execPath + '" "' + adapter + '"'
  shim('codex-acp', command)
  const native = shim('codex', command + ' --native')
  type Event = { id: number; at: number; type: 'request' | 'reply'; rawInput?: typeof operation; outcome?: { outcome: string; optionId?: string } }
  const events = (): Event[] => existsSync(audit) ? readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  return { native, events }
}

test('Codex ACP receives the exact session, one-time and reject choices on repeated native requests', async ({}, info) => {
  const directory = mkdtempSync(join(process.env.AI_SCRATCH || tmpdir(), 'acp-permissions-'))
  const profile = join(directory, 'profile'), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'notes.txt'), '本地测试')
  const peer = codexFixture(directory)
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && /^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE)$/i.test(entry[0])))
  Object.assign(env, { PATH: env.SystemRoot ? directory + delimiter + join(env.SystemRoot, 'System32') : directory,
    CODEX_PATH: peer.native, CODEX_HOME: join(directory, 'codex-home'), HOME: directory, USERPROFILE: directory,
    APPDATA: join(directory, 'roaming'), LOCALAPPDATA: join(directory, 'local'), TEMP: directory, TMP: directory,
    VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' })
  const app = await electron.launch({ cwd: resolve('.'), args: [resolve('.'), '--user-data-dir=' + profile], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  try {
    expect(resolve(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(profile)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 720) })
    await chooseM20Workspace(app, page, workspace)
    const agent = page.getByRole('button', { name: '选择 Agent', exact: true })
    await agent.click()
    await page.getByRole('menuitemradio', { name: /^Codex/ }).click()
    await expect(page.getByRole('menu', { name: 'Agent 列表' })).toBeHidden()
    await expect(agent).toContainText('Codex')
    const card = page.getByRole('group', { name: title, exact: true })
    const clicks = await page.evaluateHandle(title => {
      const events: { at: number; label: string }[] = []
      document.addEventListener('click', event => {
        const button = event.target instanceof Element && event.target.closest('button')
        if (event.isTrusted && button && button.closest('[role="group"]')?.getAttribute('aria-label') === title)
          events.push({ at: Date.now(), label: button.innerText })
      }, true)
      return events
    }, title)
    await page.getByLabel('给果铃AI发消息', { exact: true }).fill('请核对 notes.txt。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const choices = [['允许本会话', 'allow_session'], ['允许一次', 'allow_once'], ['拒绝', 'cancel']]
    for (const [index, [label, optionId]] of choices.entries()) {
      const id = index + 1
      await expect.poll(() => peer.events().at(-1)).toMatchObject({ type: 'request', id, rawInput: operation })
      await expect(page.getByText('Codex 原生权限 · 待批准', { exact: true })).toBeInViewport()
      const activity = page.locator('.execution-timeline__activity')
      await expect(activity).toContainText('外部工具等待中')
      await expect(activity).not.toContainText('外部工具执行中')
      await expect(card).toBeInViewport()
      await expect(card.getByText('guoling · tools.call → file.read')).toBeInViewport()
      await expect(card.getByText('notes.txt', { exact: true })).toBeInViewport()
      await expect(card.getByText(/tools\.call.*其他内层工具和路径/)).toBeInViewport()
      await expect(card.getByRole('button', { name: /^始终允许/ })).toBeInViewport()
      const button = card.getByRole('button', { name: new RegExp('^' + label) })
      await expect(button).toBeInViewport({ ratio: 1 })
      if (!index) await page.screenshot({ path: info.outputPath('native.png'), scale: 'css' })
      expect(peer.events().filter(event => event.type === 'reply')).toHaveLength(index)
      await button.click()
      await expect.poll(() => peer.events().find(event => event.id === id && event.type === 'reply'))
        .toMatchObject({ outcome: { outcome: 'selected', optionId } })
    }
    await expect(card).toBeHidden()
    await expect(page.getByText('本地审批回执已收齐').last()).toBeVisible()
    const events = peer.events(), observed = await clicks.jsonValue()
    const requests = events.filter(event => event.type === 'request'), replies = events.filter(event => event.type === 'reply')
    expect(requests).toHaveLength(3)
    expect(replies).toHaveLength(3)
    expect(observed).toHaveLength(3)
    expect(readFileSync(join(workspace, 'notes.txt'), 'utf8')).toBe('本地测试')
    const rows = requests.map(({ id, at }, i) => {
      const click = observed[i], reply = replies[i]
      expect(click.at).toBeGreaterThanOrEqual(at)
      expect(click.at).toBeLessThanOrEqual(reply.at)
      return { id, label: click.label, optionId: reply.outcome?.optionId, toClickMs: click.at - at, roundTripMs: reply.at - at }
    })
    const repeats = requests.length - new Set(requests.map(event => JSON.stringify(event.rawInput))).size
    const report = { fixture: 'local Codex ACP peer, repeated calls, no native tool execution', operation, options,
      requests: requests.length, clicks: observed.length, repeats, rows }
    writeFileSync(info.outputPath('decisions.json'), JSON.stringify(report, null, 2))
    console.log(report)
  } catch (error) {
    console.log(peer.events(), (await page.locator('body').innerText()).slice(-1200))
    await page.screenshot({ path: info.outputPath('failure.png'), scale: 'css' })
    throw error
  } finally { await closeM20(app) }
})
