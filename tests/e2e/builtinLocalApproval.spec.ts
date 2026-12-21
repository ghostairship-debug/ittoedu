import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { chooseM20Workspace, closeM20, m20OpenFile } from './helpers/g20M20Harness'

test('a folded conversation exposes the built-in local command and accepts a denial while editing', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'LocalToolRunner prepares commands on Windows only')
  const directory = mkdtempSync(join(process.env.AI_SCRATCH || tmpdir(), 'approval-'))
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'notes.txt'), '核对数字 42')
  // Discovery and preview require a sandbox file. No command should start, even if approval breaks.
  writeFileSync(join(directory, 'codex.exe'), '')
  const command = { command: process.execPath, sources: ['notes.txt'], args: ['-e',
    'console.log(require("node:fs").readFileSync("notes.txt","utf8").includes("42")) // ' + 'read-only '.repeat(460)] }
  let showFile!: () => void
  const opened = new Promise<void>(resolve => { showFile = resolve })
  let turn = 0, receipt: unknown, names: string[] = []
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'fixture-chat' }] }))
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') return response.writeHead(404).end()
    let raw = ''
    request.setEncoding('utf8')
    for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)
    const reply = (delta: object, finish_reason: string) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end('data: ' + JSON.stringify({ id: 'local-' + turn, model: 'fixture-chat',
        choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason }] }) + '\n\ndata: [DONE]\n\n')
    }
    const call = (id: string, name: string, input: object) => reply({ tool_calls: [{ index: 0, id, type: 'function',
      function: { name: modelToolWireName(name), arguments: JSON.stringify(input) } }] }, 'tool_calls')
    if (++turn === 1) {
      names = body.tools.map((tool: { function: { name: string } }) => tool.function.name)
      await opened
      return call('check', 'local.run', command)
    }
    const result = body.messages.find((message: { tool_call_id?: string }) => message.tool_call_id === 'check')
    if (result) receipt = JSON.parse(result.content)
    reply({ content: '已收到工具结果。' }, 'stop')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No local fixture address')
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && /^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE)$/i.test(entry[0])))
  Object.assign(env, { Path: directory, USERPROFILE: directory, HOME: directory, CODEX_HOME: join(directory, 'codex'),
    APPDATA: join(directory, 'roaming'), LOCALAPPDATA: join(directory, 'local'), TEMP: directory, TMP: directory,
    VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' })
  const app = await electron.launch({ cwd: resolve('.'), args: [resolve('.'), '--user-data-dir=' + profile], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  try {
    expect(resolve(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(profile)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 720) })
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
    await page.getByRole('button', { name: /^权限：/ }).click()
    const levels = page.getByRole('menu', { name: '权限模式', exact: true })
    await expect(levels.getByRole('menuitemradio')).toHaveCount(4)
    await expect(levels.getByRole('group', { name: /原生权限模式|Agent 工作模式/ })).toHaveCount(0)
    const workspaceMode = levels.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ })
    await expect(workspaceMode).toContainText(/本地命令.*询问/)
    await workspaceMode.click()
    const events = await page.evaluateHandle(() => {
      const marks: { runId: string; itemId: string; status: string; time: number }[] = []
      const stop = window.desktopAPI.execution!.subscribe(({ type, runId, itemId, data, time }) => {
        if (type === 'tool' && data.toolName === 'local.run' && (data.status === 'approval' || data.status === 'denied'))
          marks.push({ runId, itemId, status: data.status, time })
      })
      return () => { stop(); return marks }
    })
    await page.getByLabel('给果铃AI发消息', { exact: true }).fill('请用本地工具只读核对 notes.txt 中的数字。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(() => turn).toBe(1)
    expect(names).toContain(modelToolWireName('local.run'))
    expect(names).not.toContain(modelToolWireName('tools.load'))
    await m20OpenFile(page, 'notes.txt', 'text')
    const folded = page.getByRole('button', { name: '展开对话', exact: true })
    await expect(folded).toBeVisible()
    showFile()
    const card = page.getByRole('region', { name: '工具执行请求', exact: true })
    await expect(card.getByText(/果铃内置 AI 请求运行本地命令/)).toBeInViewport()
    await expect(folded).toBeVisible()
    await expect(card.getByText(/运行本地命令 node\.exe/i)).toBeInViewport()
    const commandView = card.getByLabel('执行内容')
    await expect(commandView).toContainText('notes.txt')
    await expect(commandView).not.toContainText('__task_target_context')
    await expect(commandView.locator('code')).toHaveText(command.args)
    await expect(card.getByLabel('原始执行信息')).toBeHidden()
    await expect(card.getByRole('button')).toHaveText(['允许', '拒绝'])
    for (const button of await card.getByRole('button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
      await expect.poll(() => button.evaluate(element => {
        const box = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      })).toBe(true)
    }
    expect(turn).toBe(1)
    await page.screenshot({ path: info.outputPath('pending.png') })
    await card.getByText('工作目录和完整执行信息').click()
    await expect(card.getByLabel('原始执行信息')).toContainText('__task_target_context')
    await card.getByRole('button', { name: '拒绝', exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => receipt).toMatchObject({ kind: 'error', code: 'user-denied', message: expect.stringContaining('本地命令') })
    const marks = await events.evaluate(read => read())
    expect(marks.map(item => item.status)).toEqual(['approval', 'denied'])
    expect(marks[1]).toMatchObject({ runId: marks[0]!.runId, itemId: marks[0]!.itemId })
    expect(readFileSync(join(workspace, 'notes.txt'), 'utf8')).toBe('核对数字 42')
    writeFileSync(info.outputPath('timing.json'), JSON.stringify({ marks, waitMs: marks[1]!.time - marks[0]!.time }, null, 2))
  } catch (error) {
    console.log({ turn, receipt, visible: (await page.locator('body').innerText()).slice(-1200) })
    await page.screenshot({ path: info.outputPath('failure.png') })
    throw error
  } finally {
    showFile()
    server.closeAllConnections()
    server.close()
    await closeM20(app)
  }
})
