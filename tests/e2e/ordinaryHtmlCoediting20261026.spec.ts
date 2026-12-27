import { _electron as electron, chromium, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { BACKGROUND_E2E_ENV } from '../../src/main/windowVisibility'
import { closeM23 } from './helpers/g20M23Harness'
import { chooseM20Workspace, m20Row } from './helpers/g20M20Harness'
import { submitHtmlDraft } from './helpers/submitHtmlDraft'

const root = resolve(__dirname, '../..')
const HUMAN_TEXT = '本周已完成接口联调，人工补充：先邀请三位同事试用。'
const AI_TEXT = `${HUMAN_TEXT}试用反馈统一记录在周五复盘中。`
const HUMAN_FOLLOWUP = '负责人：林一；人工复核时间：周四下午。'
const originalFollowup = '负责人：林一。'
const defaultTargetPrefix = '当前默认语义目标 target='
const defaultTargetSeparator = ' 的内容与属性（数据）：\n'

const source = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>项目推进简报</title>
<style>body{margin:0;padding:36px;background:#eef2f6;color:#182b43;font:20px/1.7 sans-serif}main{box-sizing:border-box;max-width:860px;margin:auto;background:white;padding:34px 42px;border-radius:14px}h1{font-size:32px;margin:0 0 22px}p{margin:18px 0}.meta{color:#52657c;font-size:16px}img{width:100%;height:52px;object-fit:contain}button{font:inherit;padding:7px 14px}footer{margin-top:26px;border-top:1px solid #cad4df;padding-top:15px;color:#61748a}</style>
</head><body><main><div class="meta">TEAM UPDATE · 2026-10-26</div><h1 id="title">项目推进简报</h1>
<p id="handoff">本周已完成接口联调，下一步安排试用。</p>
<p id="untouched">预算上限 12,000 元；发布日期 11 月 3 日。</p>
<img id="chart" alt="三阶段工作计划" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='720' height='52' viewBox='0 0 720 52'%3E%3Crect width='210' height='48' rx='8' fill='%232c7a70'/%3E%3Crect x='250' width='210' height='48' rx='8' fill='%235480ad'/%3E%3Crect x='500' width='210' height='48' rx='8' fill='%23c9d5e2'/%3E%3C/svg%3E">
<p id="followup">${originalFollowup}</p><p><a id="reference" href="#footer">查看说明</a></p>
<button id="verify" onclick="document.getElementById('verification').textContent='已核对三项';">核对事项</button><output id="verification">尚未核对</output>
<footer id="footer">仅用于团队内部沟通。保留这段原始说明及其样式。</footer></main></body></html>`

type CapturedRequest = { toolNames: string[]; target: string | null; targetContext: string | null; seenHumanText: boolean }

/** A deterministic provider supplies calls; the application's real Engine, Gateway and document writers execute them. */
async function localProvider(direct?: { instruction: string; html: string }) {
  const requests: CapturedRequest[] = [], calls: Array<{ name: string; args: unknown }> = [], errors: string[] = []
  let currentReadVerified = false
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fixture-office-coedit' }] })); return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error(`Unexpected provider route ${request.method} ${request.url}`)
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>
      tools?: Array<{ function: { name: string } }>
    }
    // Current AI cards send contentOutput, whose handle is in this real Engine
    // system message; the ordinary-chat frozen-reference array is a different path.
    const context = [...body.messages].reverse().find(message => message.role === 'system'
      && typeof message.content === 'string' && message.content.startsWith(defaultTargetPrefix))?.content
    const boundary = typeof context === 'string' ? context.indexOf(defaultTargetSeparator, defaultTargetPrefix.length) : -1
    const parsed: unknown = typeof context === 'string' && boundary >= 0 ? JSON.parse(context.slice(defaultTargetPrefix.length, boundary)) : null
    const target = typeof parsed === 'string' && parsed ? parsed : null
    const names = body.tools?.map(tool => tool.function.name) ?? []
    const messages = JSON.stringify(body.messages)
    requests.push({ toolNames: names, target, targetContext: typeof context === 'string' ? context : null,
      seenHumanText: messages.includes(direct?.instruction ?? HUMAN_TEXT) })
    const finish = (content: string) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.end(`data: ${JSON.stringify({ id: 'office-coedit', model: 'fixture-office-coedit', choices: [{ index: 0,
        delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
    }
    if (direct) {
      if (requests.length !== 1) throw new Error('Expected a single webpage response')
      if (!messages.includes('data:image/png;base64,') || !messages.includes('assets/left.png'))
        throw new Error('The direct request did not include the attached image and its page-relative path')
      return finish(direct.html)
    }
    if (!target) throw new Error('The actual AI card did not freeze its current HTML field')
    if (typeof context !== 'string' || !context.slice(boundary + defaultTargetSeparator.length).includes(HUMAN_TEXT))
      throw new Error('The default semantic target did not carry the current unsaved human text')
    const results = new Map(body.messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, message.content]))
    const send = (name: string, args: unknown, id: string) => {
      if (!names.includes(modelToolWireName(name))) throw new Error(`Production tools do not expose ${name}`)
      calls.push({ name, args })
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.end(`data: ${JSON.stringify({ id: 'office-coedit', model: 'fixture-office-coedit', choices: [{ index: 0, delta: {
        role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: modelToolWireName(name), arguments: JSON.stringify(args) } }],
      }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`)
    }
    if (!names.includes(modelToolWireName('text.replace')) && !results.has('office-load')) {
      send('tools.load', { families: ['content'] }, 'office-load'); return
    }
    if (!results.has('office-read')) { send('read', { target, limit: 100 }, 'office-read'); return }
    const readContent = results.get('office-read')
    const read = (typeof readContent === 'string' ? JSON.parse(readContent) : readContent) as {
      kind?: string; data?: { text?: string; target?: string; truncated?: boolean }
    }
    if (read?.kind !== 'read' || read.data?.text !== HUMAN_TEXT || read.data.truncated)
      throw new Error(`AI read did not receive exactly the current unsaved human field: ${JSON.stringify(read)}`)
    currentReadVerified = true
    if (!results.has('office-replace')) { send('text.replace', { target: read.data.target ?? target, content: AI_TEXT }, 'office-replace'); return }
    const result = results.get('office-replace')
    if (typeof result !== 'string' || !result.includes('document-operation')) throw new Error(`Expected a real document-operation receipt, got ${JSON.stringify(result)}`)
    finish('已在当前人工稿上完成局部修改。')
  })().catch(error => {
    errors.push(error instanceof Error ? error.stack ?? error.message : String(error))
    if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: String(error) } }))
  }) })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Provider did not bind')
  return { endpoint: `http://127.0.0.1:${address.port}/v1`, requests, calls, errors,
    currentReadVerified: () => currentReadVerified,
    close: async () => { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())) } }
}

async function launch(profile: string) {
  const app = await electron.launch({ cwd: root, args: [process.env.GUOLING_P1_APP_PATH || '.', `--user-data-dir=${profile}`],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', [BACKGROUND_E2E_ENV]: '1' } })
  const page = await app.firstWindow(); page.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000))
  return { app, page }
}

async function configureLocalProvider(page: Page, endpoint: string) {
  await page.getByRole('button', { name: '连接模型', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '模型与连接', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByText('连接详情', { exact: true }).click()
  await dialog.getByLabel('供应商标识', { exact: true }).fill('fixture-office-coedit')
  await dialog.getByLabel('账号标识', { exact: true }).fill('local-only-no-paid-model')
  await dialog.getByLabel('API 地址', { exact: true }).fill(endpoint)
  await dialog.getByLabel('API Key', { exact: true }).fill('fixture-only-no-real-account')
  await dialog.getByLabel('计费来源', { exact: true }).selectOption('unknown')
  await dialog.getByRole('button', { name: '保存连接', exact: true }).click()
  await expect(dialog.getByRole('status').filter({ hasText: '连接设置已保存' })).toBeVisible()
  const settings = await page.evaluate(() => window.desktopAPI.executionSettings!.read())
  const connection = settings.connections.find(entry => entry.connection.provider === 'fixture-office-coedit')
  if (!connection?.hasCredential) throw new Error('The local-only provider configuration was not saved')
  await dialog.getByLabel('主力模型连接', { exact: true }).selectOption(connection.connection.id)
  const model = dialog.getByLabel('主力模型', { exact: true })
  await expect.poll(() => model.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
    .toContain('fixture-office-coedit')
  await model.selectOption('fixture-office-coedit')
  await dialog.getByRole('button', { name: '保存模型角色', exact: true }).click()
  await expect(dialog.getByRole('status').filter({ hasText: '模型角色已保存' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭模型连接设置', exact: true }).click()
}

async function snapshot(page: Page, filename: string) {
  const documents = await page.evaluate(() => window.desktopAPI.documents!.list())
  const listed = documents.find(entry => entry.binding.kind === 'file' && entry.binding.path.toLowerCase() === filename.toLowerCase())
  if (!listed) throw new Error('The office HTML has no actual DocumentSession')
  return page.evaluate(id => window.desktopAPI.documents!.read(id), listed.documentId)
}

async function openHtmlFile(app: ElectronApplication, page: Page, workspace: string, name: string) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, workspace)
  await page.getByRole('region', { name: '资源管理器', exact: true }).getByRole('button', { name: '打开文件夹', exact: true }).click()
  await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name, exact: true }).dblclick()
  const iframe = page.locator('iframe[title="HTML 预览"]')
  await expect(iframe).toHaveCount(1)
  // LessonDocumentEditor is a labelled <section>, so its region role is implicit.
  const region = page.locator('section.lesson-document-editor--html').filter({ has: iframe })
  await expect(region).toBeVisible()
  return { region, preview: page.frameLocator('iframe[title="HTML 预览"]') }
}

async function preparePreviewInput(app: ElectronApplication) {
  // Submit the hidden Windows OOPIF hit-test surface before trusted mouse input.
  await app.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
  })
}

async function openOffice(app: ElectronApplication, page: Page, workspace: string) {
  const { region, preview } = await openHtmlFile(app, page, workspace, 'office-brief.html')
  await expect(preview.locator('#title')).toHaveText('项目推进简报')
  await preparePreviewInput(app)
  return { region, preview }
}

async function humanText(page: Page, target: import('@playwright/test').Locator, text: string) {
  await target.dblclick()
  const input = page.getByRole('textbox', { name: '编辑此处文字', exact: true })
  await expect(input).toBeVisible(); await input.fill(text); await input.press('Escape')
  await expect(input).toHaveCount(0); await expect(target).toHaveText(text)
}

test('running HTML edits ordinary text on double click and keeps program controls live', async ({}, info) => {
  const workspace = info.outputPath('workspace'), name = '分支.html', filename = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>第一幕</title></head>
    <body><h1 style="width:fit-content">第一幕</h1>
    <button onclick="document.querySelector('output').textContent++"><span>继续</span></button>
    <div id="custom" style="width:fit-content"><span>双击加分</span></div><output>0</output>
    <script>
      const increment = () => document.querySelector('output').textContent++
      document.body.addEventListener('click', () => {})
      document.querySelector('h1').addEventListener('click', increment)
      document.querySelector('h1').removeEventListener('click', increment)
      document.querySelector('#custom').addEventListener('dblclick', increment, { once: true })
    </script>
    </body></html>`
  writeFileSync(filename, html)
  const { app, page } = await launch(info.outputPath('profile'))
  try {
    await chooseM20Workspace(app, page, workspace)
    await m20Row(page, name).dblclick()
    const editor = page.locator('section.lesson-document-editor--html:visible')
    const preview = editor.frameLocator('iframe[title="HTML 预览"]')
    const editMode = editor.getByRole('button', { name: '编辑', exact: true })
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await expect(editMode).toBeEnabled()
    await preparePreviewInput(app)
    const frame = editor.locator('iframe[title="HTML 预览"]')
    const originalBox = await frame.boundingBox()
    await preview.locator('h1').dblclick()
    await input.fill('第二幕')
    expect(await frame.boundingBox()).toEqual(originalBox)
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(preview.locator('h1')).toHaveText('第二幕')
    await expect(editMode).toHaveAttribute('aria-pressed', 'false')
    expect((await snapshot(page, filename)).model).toMatchObject({ source: html.replace('>第一幕</h1>', '>第二幕</h1>') })
    const label = preview.locator('button span')
    await label.dblclick()
    await expect(preview.locator('output')).toHaveText('2')
    await editor.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(preview.locator('h1')).toHaveText('第一幕')
    await preview.locator('#custom span').dblclick()
    await expect(preview.locator('output')).toHaveText('3')
    await expect(input).toHaveCount(0)
    await humanText(page, preview.locator('#custom span'), '加分已用完')
    await editMode.click()
    await expect(editor.getByRole('button', { name: '完成编辑', exact: true })).toBeEnabled()
    expect(await frame.boundingBox()).toEqual(originalBox)
    await humanText(page, label, '下一步')
    await expect(preview.locator('output')).toHaveText('3')
  } finally { await closeM23(app) }
})

test('P1 ordinary HTML keeps a human–Agent–human edit chain, history, cold reopen and standalone delivery', async ({}, info) => {
  test.setTimeout(180_000)
  if (process.platform !== 'win32') throw new Error('P1 must run on the actual Windows Electron host; a skipped run is not evidence')
  const base = join(root, 'output/product-execution-20261026/p1-coediting'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const filename = join(workspace, 'office-brief.html'); writeFileSync(filename, source, 'utf8')
  const provider = await localProvider(), started = performance.now(), steps: Array<{ stage: string; elapsedMs: number }> = []
  const facts: Record<string, unknown> = { status: 'running', carrier: 'complete Electron + current HTML Pane + real Engine/Gateway; deterministic local provider',
    paidModel: false, directory, filename, steps, providerRequests: provider.requests, providerCalls: provider.calls, providerErrors: provider.errors }
  const pageErrors: string[] = []
  let stage = 'launch', app: ElectronApplication | undefined, page: Page | undefined
  const mark = (name: string) => { stage = name; steps.push({ stage, elapsedMs: Math.round(performance.now() - started) }) }
  try {
    ;({ app, page } = await launch(join(directory, 'profile-author')))
    page.on('pageerror', error => pageErrors.push(error.message))
    await configureLocalProvider(page, provider.endpoint)
    const { region, preview } = await openOffice(app, page, workspace)
    const initial = await snapshot(page, filename); facts.initial = { documentId: initial.documentId, revision: initial.revision, undoDepth: initial.undoDepth }
    const image = await preview.locator('#chart').getAttribute('src')
    const footer = await preview.locator('#footer').evaluate(element => ({ text: element.textContent, color: getComputedStyle(element).color }))
    mark('human-text-and-format')
    await region.getByRole('toolbar', { name: 'HTML 分页', exact: true }).getByRole('button', { name: '编辑', exact: true }).click()
    await humanText(page, preview.locator('#handoff'), HUMAN_TEXT)
    await expect.poll(async () => (await snapshot(page!, filename)).undoDepth).toBe(1)
    await preview.locator('#handoff').click(); await page.getByLabel('HTML 对象选框').waitFor()
    await page.keyboard.press('Control+B')
    await expect.poll(() => preview.locator('#handoff').evaluate(element => getComputedStyle(element).fontWeight)).toBe('700')
    await expect.poll(async () => (await snapshot(page!, filename)).undoDepth).toBe(2)
    expect(readFileSync(filename, 'utf8')).toBe(source)
    mark('agent-current-field')
    await page.getByRole('button', { name: 'AI 修改', exact: true }).click()
    const card = page.getByRole('dialog', { name: /^AI 修改：/ }).last(); await expect(card).toBeVisible()
    await card.getByRole('textbox', { name: 'AI 修改要求', exact: true }).fill('先读取当前已有人工作出的修改，再追加“试用反馈统一记录在周五复盘中。”。保留人工内容、加粗及其他段落。')
    await card.getByRole('button', { name: '发送', exact: true }).click()
    await expect(card.locator('.element-ai-card__state').last()).toHaveText('已完成', { timeout: 45_000 })
    await expect(preview.locator('#handoff')).toHaveText(AI_TEXT)
    expect(provider.currentReadVerified()).toBe(true)
    expect(provider.calls.filter(call => call.name === 'text.replace')).toHaveLength(1)
    await expect.poll(async () => (await snapshot(page!, filename)).undoDepth).toBe(3)
    await card.getByRole('button', { name: '关闭 AI 卡', exact: true }).click()
    mark('human-continues')
    await humanText(page, preview.locator('#followup'), HUMAN_FOLLOWUP)
    await expect.poll(async () => (await snapshot(page!, filename)).undoDepth).toBe(4)
    await expect(preview.locator('#untouched')).toHaveText('预算上限 12,000 元；发布日期 11 月 3 日。')
    expect(await preview.locator('#chart').getAttribute('src')).toBe(image)
    expect(await preview.locator('#footer').evaluate(element => ({ text: element.textContent, color: getComputedStyle(element).color }))).toEqual(footer)
    await expect(preview.locator('#reference')).toHaveAttribute('href', '#footer')
    mark('history-crosses-human-and-agent')
    await preview.locator('#followup').click(); await page.getByLabel('HTML 对象选框').waitFor()
    await page.keyboard.press('Control+Z'); await expect(preview.locator('#followup')).toHaveText(originalFollowup)
    await expect(preview.locator('#handoff')).toHaveText(AI_TEXT)
    await page.keyboard.press('Control+Z'); await expect(preview.locator('#handoff')).toHaveText(HUMAN_TEXT)
    await expect.poll(() => preview.locator('#handoff').evaluate(element => getComputedStyle(element).fontWeight)).toBe('700')
    await page.keyboard.press('Control+Y'); await expect(preview.locator('#handoff')).toHaveText(AI_TEXT)
    await page.keyboard.press('Control+Shift+Z'); await expect(preview.locator('#followup')).toHaveText(HUMAN_FOLLOWUP)
    await expect.poll(async () => (await snapshot(page!, filename)).undoDepth).toBe(4)
    await page.screenshot({ path: join(directory, 'coediting-before-save.png'), fullPage: true })
    expect(readFileSync(filename, 'utf8')).toBe(source)
    mark('explicit-save')
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await snapshot(page!, filename)).dirty).toBe(false)
    const saved = await snapshot(page, filename)
    if (saved.model.kind !== 'text') throw new Error('HTML changed document kind')
    const savedSource = saved.model.source
    expect(readFileSync(filename, 'utf8')).toBe(savedSource)
    expect(savedSource).not.toMatch(/courseware-preview:\/\/|html-preview-agent/)
    facts.saved = { documentId: saved.documentId, revision: saved.revision, undoDepth: saved.undoDepth,
      bytes: Buffer.byteLength(savedSource), sha256: createHash('sha256').update(savedSource).digest('hex') }
    await closeM23(app); app = undefined; page = undefined
    mark('independent-process-cold-open')
    ;({ app, page } = await launch(join(directory, 'profile-cold')))
    page.on('pageerror', error => pageErrors.push(error.message))
    const coldUI = await openOffice(app, page, workspace), cold = await snapshot(page, filename)
    expect(cold.documentId).not.toBe(saved.documentId); expect(cold.dirty).toBe(false)
    expect(cold.model.kind === 'text' ? cold.model.source : null).toBe(savedSource)
    await expect(coldUI.preview.locator('#handoff')).toHaveText(AI_TEXT)
    await expect(coldUI.preview.locator('#followup')).toHaveText(HUMAN_FOLLOWUP)
    await expect.poll(() => coldUI.preview.locator('#handoff').evaluate(element => getComputedStyle(element).fontWeight)).toBe('700')
    expect(await coldUI.preview.locator('#chart').getAttribute('src')).toBe(image)
    await expect(coldUI.preview.locator('#untouched')).toHaveText('预算上限 12,000 元；发布日期 11 月 3 日。')
    await page.screenshot({ path: join(directory, 'independent-cold-open.png'), fullPage: true })
    facts.cold = { documentId: cold.documentId, revision: cold.revision, undoDepth: cold.undoDepth, dirty: cold.dirty,
      sourceExact: true, separateProfile: true, separateProcess: true }
    await closeM23(app); app = undefined; page = undefined
    mark('standalone-saved-html-delivery')
    const browser = await chromium.launch({ headless: true })
    try {
      const standalone = await browser.newPage({ viewport: { width: 1100, height: 850 } })
      const standaloneErrors: string[] = []; standalone.on('pageerror', error => standaloneErrors.push(error.message))
      await standalone.route(/^https?:\/\//, route => route.abort('blockedbyclient'))
      await standalone.goto(pathToFileURL(filename).href)
      await expect(standalone.locator('#handoff')).toHaveText(AI_TEXT)
      await expect(standalone.locator('#followup')).toHaveText(HUMAN_FOLLOWUP)
      await expect.poll(() => standalone.locator('#handoff').evaluate(element => getComputedStyle(element).fontWeight)).toBe('700')
      await expect.poll(() => standalone.locator('#chart').evaluate(element => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0)).toBe(true)
      await expect(standalone.locator('#untouched')).toHaveText('预算上限 12,000 元；发布日期 11 月 3 日。')
      await standalone.getByRole('button', { name: '核对事项', exact: true }).click()
      await expect(standalone.locator('#verification')).toHaveText('已核对三项')
      await standalone.screenshot({ path: join(directory, 'standalone-html.png'), fullPage: true })
      expect(standaloneErrors).toEqual([])
      facts.delivery = { carrier: 'saved source HTML opened directly in an independent Chromium process', networkBlocked: true,
        contentAndFormat: true, imageLoaded: true, originalInteraction: true, pageErrors: standaloneErrors }
    } finally { await browser.close() }
    expect(provider.errors).toEqual([]); expect(pageErrors).toEqual([])
    mark('completed'); facts.status = 'passed'
  } catch (error) {
    facts.status = 'failed'; facts.failedStage = stage; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    if (page) {
      await page.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined)
      facts.body = await page.locator('body').innerText().catch(() => 'unavailable')
      facts.current = await snapshot(page, filename).then(current => ({ documentId: current.documentId, revision: current.revision,
        undoDepth: current.undoDepth, dirty: current.dirty })).catch(() => null)
    }
    throw error
  } finally {
    if (app) await closeM23(app)
    await provider.close()
    facts.pageErrors = pageErrors; facts.elapsedMs = Math.round(performance.now() - started)
    const evidence = join(directory, 'evidence.json'); writeFileSync(evidence, JSON.stringify(facts, null, 2), 'utf8')
    await info.attach('P1 continuous office coediting evidence', { path: evidence, contentType: 'application/json' })
  }
})

const draftHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>位置练习</title></head>
<body style="margin:32px;font:22px sans-serif">
<p id="prompt" style="width:fit-content">观察蓝色标记。</p>
<svg width="400" height="160" viewBox="0 0 200 80" style="display:block">
  <g id="marker" transform="translate(20 15)">
    <rect id="tile" width="40" height="24" fill="#186bba"/>
    <circle cx="50" cy="12" r="6" fill="#3599cc"/>
  </g>
</svg>
<button onclick="document.querySelector('output').textContent='已确认'">确认位置</button>
<output>待确认</output></body></html>`

// Observe both children relative to the SVG, independent of the workspace's canvas zoom.
async function markerOffsets(preview: FrameLocator) {
  return preview.locator('#marker > *').evaluateAll(children => children.map(child => {
    const svg = child.closest('svg')!.getBoundingClientRect(), box = child.getBoundingClientRect()
    return [Math.round(box.left - svg.left), Math.round(box.top - svg.top)]
  }))
}

test('untitled HTML supports source input, preview editing, SVG group drag, undo, first save and cold reopen', async ({}, info) => {
  test.setTimeout(90_000)
  const workspace = info.outputPath('workspace'), name = '位置练习.html', filename = join(workspace, name)
  mkdirSync(workspace, { recursive: true })
  const revised = '观察右移后的蓝色标记。'
  const { app, page } = await launch(info.outputPath('profile-author'))
  let moved: number[][]
  try {
    await page.getByRole('region', { name: '没有打开的文件' }).getByRole('button', { name: '新建 HTML 网页', exact: true }).click()
    const region = page.locator('section.lesson-document-editor--html')
    const frame = region.locator('iframe[title="HTML 预览"]'), preview = frame.contentFrame()
    const input = region.getByLabel('纯文本编辑', { exact: true })
    await expect(input).toBeFocused()
    const draft = await page.evaluate(async () => (await window.desktopAPI.documents!.list()).find(entry =>
      entry.binding.kind === 'untitled' && entry.model.kind === 'text' && /\.html$/i.test(entry.binding.suggestedName)))
    if (!draft) throw new Error('Expected an untitled HTML document before choosing any folder or file')
    const button = (name: string) => region.getByRole('button', { name, exact: true })
    await button('预览').click()
    await expect(frame).toBeVisible()
    await button('开始编写网页').click()
    await expect(input).toBeFocused()
    await page.keyboard.insertText(draftHtml)
    await button('预览').click()
    await expect(preview.locator('#prompt')).toHaveText('观察蓝色标记。')
    await button('编辑').click()
    await preparePreviewInput(app)
    await humanText(page, preview.locator('#prompt'), revised)
    await button('完成编辑').click()

    await button('拾取元素').click()
    const picker = region.getByLabel('从预览拾取元素')
    await expect(picker).toBeVisible()
    const before = await markerOffsets(preview)
    expect(before).toHaveLength(2)
    // The picker receives pointer events over the iframe. Drag the rectangle in screen coordinates.
    const point = await preview.locator('#tile').evaluate(tile => {
      const box = tile.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    const canvas = await frame.evaluate(element => {
      const box = element.getBoundingClientRect()
      return { left: box.left, top: box.top, scale: box.width / element.clientWidth }
    })
    const x = canvas.left + point.x * canvas.scale, y = canvas.top + point.y * canvas.scale
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 80 * canvas.scale, y + 32 * canvas.scale, { steps: 8 })
    await page.mouse.up()
    await expect(picker).toBeHidden()
    // With a 2:1 viewBox, a screen delta must move both shapes once, preserving the existing translation.
    await expect(async () => {
      const offsets = await markerOffsets(preview)
      expect(offsets).toHaveLength(2)
      offsets.forEach(([left, top], index) => {
        expect(Math.abs(left - before[index][0] - 80)).toBeLessThan(3)
        expect(Math.abs(top - before[index][1] - 32)).toBeLessThan(3)
      })
    }).toPass({ timeout: 10_000 })
    moved = await markerOffsets(preview)
    await button('撤销').click()
    await expect.poll(() => markerOffsets(preview)).toEqual(before)
    await expect(preview.locator('#prompt')).toHaveText(revised)
    await button('重做').click()
    await expect.poll(() => markerOffsets(preview)).toEqual(moved)
    await expect(region.locator('.lesson-document-status:visible')).toHaveText('未保存')

    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, filename)
    await button('保存').click()
    await expect(region.locator('.lesson-document-status:visible')).toHaveText('已保存')
    const saved = await snapshot(page, filename)
    expect(saved.documentId).toBe(draft.documentId)
    expect(readFileSync(filename, 'utf8')).toContain(revised)
  } finally { await closeM23(app) }

  const cold = await launch(info.outputPath('profile-cold'))
  try {
    const { preview } = await openHtmlFile(cold.app, cold.page, workspace, name)
    await expect(preview.locator('#prompt')).toHaveText(revised)
    expect(await markerOffsets(preview)).toEqual(moved)
    await expect(preview.locator('output')).toHaveText('待确认')
    await preparePreviewInput(cold.app)
    await preview.getByRole('button', { name: '确认位置', exact: true }).click()
    await expect(preview.locator('output')).toHaveText('已确认')
  } finally { await closeM23(cold.app) }
})

test('Direct HTML submission opens one illustrated draft automatically and exports a working offline file', async ({}, info) => {
  test.setTimeout(90_000)
  const instruction = '用附图做一个确认页，点击确认后显示已确认。'
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>确认页</title></head>
    <body style="padding:32px"><h1>确认页</h1><img alt="附图" width="80" src="assets/left.png">
    <button onclick="document.querySelector('output').textContent='已确认'">确认</button>
    <output>待确认</output></body></html>`
  const delivery = info.outputPath('delivery'), filename = join(delivery, '确认页.html')
  mkdirSync(delivery, { recursive: true })
  const { app, page } = await launch(info.outputPath('profile'))
  const provider = await localProvider({ instruction, html })
  let movedX: number
  const imageOffset = (view: FrameLocator | Page) => view.locator('img').evaluate(image =>
    image.getBoundingClientRect().left - document.querySelector('h1')!.getBoundingClientRect().left)
  async function verifyPage(view: FrameLocator | Page) {
    await expect(view.getByRole('heading', { name: '确认页' })).toBeVisible()
    const image = view.getByRole('img', { name: '附图' })
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(8)
    await expect(view.locator('output')).toHaveText('待确认')
    await view.getByRole('button', { name: '确认', exact: true }).click()
    await expect(view.locator('output')).toHaveText('已确认')
  }
  try {
    await configureLocalProvider(page, provider.endpoint)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, join(root, 'tests/fixtures/backgroundComplexPaint20261017/left.png'))
    await page.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitem', { name: '添加附件（图片或文档）' }).click()
    await expect(page.getByRole('button', { name: '移除附件 left.png' })).toBeVisible()
    const composer = page.getByLabel('给果铃AI发消息', { exact: true })
    await composer.fill(instruction)
    await expect(page.getByRole('button', { name: '生成网页', exact: true })).toHaveCount(0)
    await submitHtmlDraft(composer, null)

    // No "open draft" or tab click: the generated document must take focus by itself.
    const editor = page.locator('section.lesson-document-editor--html')
    const frame = editor.locator('iframe[title="HTML 预览"]')
    await expect(frame).toBeVisible({ timeout: 20_000 })
    await expect(editor.getByRole('button', { name: '编辑', exact: true })).toBeEnabled()
    await preparePreviewInput(app)
    const preview = frame.contentFrame()
    await verifyPage(preview)
    expect(await page.evaluate(() => window.desktopAPI.documents!.list())).toMatchObject([
      { binding: { kind: 'untitled' }, dirty: true, undoDepth: 1 },
    ])

    // A regular image drag is saved against its original relative resource, which export will inline.
    await editor.getByRole('button', { name: '编辑', exact: true }).click()
    const image = preview.getByRole('img', { name: '附图' })
    const initialX = await imageOffset(preview)
    await image.hover()
    const box = await image.boundingBox()
    if (!box) throw new Error('Expected a visible draggable image')
    await page.mouse.down()
    await expect(editor.getByLabel('HTML 对象选框')).toBeVisible()
    await page.mouse.move(box.x + box.width / 2 + 220, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(async () => (await window.desktopAPI.documents!.list())[0]?.undoDepth)).toBe(2)
    await editor.getByRole('button', { name: '完成编辑', exact: true }).click()
    movedX = await imageOffset(preview)
    expect(movedX).toBeGreaterThan(initialX + 100)
    await editor.screenshot({ path: info.outputPath('moved-preview.png') })
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, filename)
    await editor.getByRole('button', { name: '导出离线网页', exact: true }).click()
    await expect(editor.getByRole('status').filter({ hasText: '确认页.html' })).toBeVisible()
    expect(readdirSync(delivery)).toEqual(['确认页.html'])
    expect(await page.evaluate(() => window.desktopAPI.documents!.list())).toMatchObject([
      { binding: { kind: 'untitled' }, dirty: true, undoDepth: 2 },
    ])
    expect(provider.errors).toEqual([])
    expect(provider.requests).toMatchObject([{ toolNames: [], seenHumanText: true }])
  } catch (error) {
    await info.attach('Webpage generation failure', { body: await page.screenshot(), contentType: 'image/png' })
    throw error
  } finally {
    await closeM23(app)
    await provider.close()
  }
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const standalone = await browser.newPage({ offline: true })
    await standalone.goto(pathToFileURL(filename).href)
    await expect(standalone.locator('img')).toHaveAttribute('src', /^data:image\/png/)
    await verifyPage(standalone)
    await expect.poll(() => imageOffset(standalone)).toBeCloseTo(movedX, 0)
    await standalone.screenshot({ path: info.outputPath('moved-offline.png') })
    await info.attach('Image offset from heading in CSS pixels', {
      body: JSON.stringify({ preview: movedX, offline: await imageOffset(standalone) }), contentType: 'application/json',
    })
  } finally { await browser.close() }
})
