import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { openM23Html } from './helpers/g20M23Harness'

const model = 'fixture-html-reply'
const original = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>原文件</title><body><h1>原文件保持不变</h1></body></html>'
const first = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>按钮甲</title></head>
<body><h1>按钮甲</h1><button onclick="this.nextElementSibling.textContent='甲已确认'">确认甲</button> <output>待确认</output></body></html>`
const second = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>按钮乙</title></head>
<body><h1>按钮乙</h1><button onclick="this.nextElementSibling.textContent='乙已确认'">确认乙</button> <output>待确认</output></body></html>`
const reply = ['两个独立的按钮测试页。', '```html', first, '```', '', '```html', second, '```'].join('\n')

test('ordinary chat opens only the selected HTML reply as a focused, interactive draft', async ({}, info) => {
  test.setTimeout(90_000)
  const workspace = info.outputPath('workspace'), filename = join(workspace, '原文件.html')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(filename, original)

  // Only the provider is simulated. Chat, transcript, document creation and preview run in Electron.
  let requests = 0
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: model }] }))
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    requests++
    const event = { id: 'reply-fixture', model, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n')
  })
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1'
    await page.evaluate(async ({ endpoint, model }) => {
      const settings = window.desktopAPI.executionSettings!
      const saved = await settings.saveConnection({ apiKey: 'fixture-only', connection: {
        provider: model, protocol: 'openai-chat', baseURL: endpoint, accountId: 'local-html-reply',
        authKind: 'api-key', billing: { kind: 'unknown' },
      } })
      const { profile } = await settings.read()
      await settings.saveProfile({ expectedRevision: profile.revision, roles: {
        ...profile.roles, conversation: { connectionId: saved.connection.id, model },
      } })
    }, { endpoint, model })

    await chooseM20Workspace(app, page, workspace)
    const source = await openM23Html(page, '原文件.html')
    const assistant = page.getByRole('region', { name: '创作助手', exact: true })
    const composer = assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
    await composer.fill('请在普通回复中给出甲、乙两份按钮测试代码，保持原文件不变。')
    await assistant.getByRole('button', { name: '发送', exact: true }).click()

    const actions = assistant.locator('.execution-reply__actions').filter({ hasText: '作为网页打开' })
    const choice = actions.getByRole('button', { name: '作为网页打开 · 按钮甲', exact: true })
    await expect(choice).toBeEnabled({ timeout: 25_000 })
    await expect(actions.getByRole('button', { name: '作为网页打开 · 按钮乙', exact: true })).toBeEnabled()
    await expect(actions.getByRole('button', { name: '复制内容', exact: true })).toBeVisible()
    await expect(actions.getByRole('button', { name: /^作为网页打开/ })).toHaveCount(2)
    await expect(source).toBeVisible()
    const list = () => page.evaluate(() => window.desktopAPI.documents!.list())
    const before = await list()
    expect(before).toMatchObject([{ binding: { kind: 'file' }, model: { source: original }, dirty: false }])
    expect(requests).toBe(1)
    await choice.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('chat-html-choices.png'), scale: 'css' })

    await choice.click()
    const active = page.locator('.workspace-document-tabs').getByRole('tab', { selected: true })
    await expect(active).toHaveAccessibleName(/^未命名\.html/)
    const editor = page.locator('section.lesson-document-editor--html:visible')
    const preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await expect(preview.getByRole('heading', { name: '按钮甲', exact: true })).toBeVisible()
    await expect(preview.getByRole('button')).toHaveCount(1)
    await expect(preview.locator('output')).toHaveText('待确认')
    // Submit the hit-test surface of the hidden Windows preview before issuing real pointer input.
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    const confirm = preview.getByRole('button', { name: '确认甲', exact: true })
    await confirm.click()
    await expect(preview.locator('output')).toHaveText('甲已确认')
    await expect(confirm).toBeFocused()
    await page.screenshot({ path: info.outputPath('chat-html-opened.png'), scale: 'css' })

    const after = await list()
    expect(after).toHaveLength(2)
    expect(after.find(doc => doc.documentId === before[0].documentId)).toMatchObject({
      binding: { kind: 'file' }, revision: before[0].revision, model: { source: original }, dirty: false,
    })
    expect(after.find(doc => doc.binding.kind === 'untitled')).toMatchObject({
      model: { source: first }, dirty: true, undoDepth: 1,
    })
    expect(readFileSync(filename, 'utf8')).toBe(original)
    expect(requests).toBe(1)
  } catch (error) {
    await page.screenshot({ path: info.outputPath('chat-html-failure.png'), scale: 'css' }).catch(() => {})
    throw error
  } finally {
    await closeM20(app)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
