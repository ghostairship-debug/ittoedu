import { expect, test, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { visualRegionSchema } from '../../src/shared/workbench/visualRegion'
import { action, filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { sendLive } from './helpers/glxLiveSend'
import { canvasFrame, docState, editText, openLiveCanvas, writeCanvas } from './helpers/glxLiveCanvas'
import { configureSelectionModel } from './helpers/g20SelectionHarness'

const pages = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id, i) => ({
  id, title: '页面 ' + (i + 1),
  source: '<!doctype html><meta charset="utf-8"><style>body{margin:80px;font:32px sans-serif}</style>' + (
    id === 'p2' ? '<h1 id="title" style="color:#235E65;font-weight:700">本期趋势</h1>' :
    id === 'p5' ? '<div id="card" style="background:#faf4eb;padding:40px"><span id="legend" style="color:#806052;font-weight:400">本期趋势</span></div><p id="note">原备注</p>' :
    '<p>保留页序</p>'),
}))
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const assistant = (page: Page) => page.getByRole('region', { name: '创作助手', exact: true })
const message = (page: Page) => assistant(page).getByLabel('给果铃AI发消息', { exact: true })
const chip = (page: Page) => assistant(page).locator('.region-draft__chip')
const turn = (page: Page, id: string) => page.locator('.glx-rail-page[data-page-id="' + id + '"]:visible').click()

async function mark(page: Page, selector: string, brush: boolean) {
  const owner = canvasFrame(page)
  const target = owner.contentFrame().locator(selector)
  await expect(target).toHaveText('本期趋势')
  await assistant(page).getByRole('button', { name: '选区', exact: true }).click()
  await button(page, brush ? '自由涂抹' : '自由框选').click()
  const bounds = (await owner.boundingBox())!
  const local = await target.evaluate(el => {
    const r = document.createRange()
    r.selectNodeContents(el)
    const b = r.getBoundingClientRect()
    return { left: b.left / innerWidth, top: b.top / innerHeight, w: b.width / innerWidth, h: b.height / innerHeight }
  })
  const x = bounds.x + local.left * bounds.width, y = bounds.y + local.top * bounds.height
  const w = local.w * bounds.width, h = local.h * bounds.height
  async function stroke(a: number, b: number, c: number, d: number) {
    await page.mouse.move(x + a * w, y + b * h)
    await page.mouse.down()
    await page.mouse.move(x + c * w, y + d * h, { steps: 2 })
    await page.mouse.up()
  }
  if (brush) {
    await page.getByLabel('笔宽', { exact: true }).press('Home')
    await stroke(.06, .45, .27, .45)
    await stroke(.73, .45, .94, .45)
    await stroke(.47, .45, .53, .45)
    await button(page, '擦除').click()
    await stroke(.37, .45, .63, .45)
  } else {
    await stroke(.01, .08, .99, .92)
  }
  await button(page, '引用截图').click()
  await expect(page.getByRole('dialog', { name: 'AI 选区' })).toHaveCount(0)
  await expect(message(page)).toBeFocused()
  await expect(chip(page).last().locator('.region-draft__thumb')).toBeEnabled()
  await expect(chip(page).last().getByAltText('选中画面')).toBeVisible()
}

type Part = { type: string; text?: string; image_url?: { url: string } }
async function verifyPair(parts: Part[], prompt: string, historical = false) {
  expect(parts.filter(p => p.text === prompt)).toHaveLength(1)
  const images = parts.map((part, i) => part.image_url ? i : -1).filter(i => i >= 0)
  expect(images).toHaveLength(2)
  for (const [n, i] of images.entries()) {
    const label = parts[i - 1].text!
    expect(label).toContain(n ? '②' : '①')
    if (!n && historical) expect(label).toContain('历史截图')
    const region = visualRegionSchema.parse(JSON.parse(label.split('\n').at(-1)!))
    expect(region).toMatchObject({ number: n + 1, surfaceId: n ? 'p5' : 'p2', pageName: n ? '页面 5' : '页面 2' })
    expect(region.revision).toBeDefined()
    expect(region.candidates).toContainEqual(expect.objectContaining({ role: 'hit', text: '本期趋势',
      style: { color: n ? 'rgb(128, 96, 82)' : 'rgb(35, 94, 101)', fontWeight: n ? '400' : '700' } }))
    const png = Buffer.from(parts[i].image_url!.url.split(',')[1], 'base64')
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(info.width).toBeGreaterThan(10)
    if (n) {
      const alpha = (x: number) => data[(Math.floor(info.height / 2) * info.width + Math.floor(x * info.width)) * 4 + 3]
      expect([alpha(.15), alpha(.5), alpha(.85)]).toEqual([255, 0, 255])
    }
  }
}

for (const reverse of [false, true]) test('跨页框选与涂抹 · ' + (reverse ? '照②改①' : '照①改②'), async ({}, info) => {
  test.setTimeout(180_000)
  const fixture = filesFixture(info), name = '趋势.glx', file = join(fixture.workspace, name)
  await writeCanvas(file, pages)
  const requests: Part[][] = []
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] }))
      return
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return }
    let body = ''
    request.setEncoding('utf8')
    for await (const chunk of request) body += chunk
    const messages: { role: string; content: Part[] }[] = JSON.parse(body).messages
    const user = messages.findLast(m => m.role === 'user' && Array.isArray(m.content))
    if (user) requests.push(user.content)
    if (user && !reverse && requests.length === 1) {
      response.writeHead(400, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: '选区接收端拒收', type: 'invalid_request_error' } }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify({ id: 'local', model: 'fixture-selection',
      choices: [{ index: 0, delta: { role: 'assistant', content: '已收到两份画面。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('本地接收端未启动')
  try {
    await withFiles(fixture, async desktop => {
      const { page } = desktop
      await configureSelectionModel(page, 'http://127.0.0.1:' + address.port + '/v1')
      await openLiveCanvas(desktop, fixture.workspace, name)
      await turn(page, 'p5')
      await editText(canvasFrame(page), '#note', '原备注', '手改备注未存')
      const before = await docState(page, file)
      expect(before.dirty).toBe(true)
      await turn(page, 'p2')
      const compactBefore = await button(page, '展开对话').isVisible()
      await mark(page, '#title', false)
      await expect(chip(page)).toHaveAttribute('data-pinned', 'true')
      if (compactBefore) await expect(button(page, '展开对话')).toBeVisible()
      if (!reverse) {
        const thumb = chip(page).getByAltText('选中画面')
        await expect.poll(() => thumb.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(10)
        await page.screenshot({ path: info.outputPath('first-reference.png') })
        await thumb.click()
        const preview = page.getByRole('dialog', { name: '回看选区' })
        await expect(preview).toContainText('本期趋势')
        await expect(preview.getByAltText('选中画面')).toBeVisible()
        await page.screenshot({ path: info.outputPath('preview.png') })
        await preview.getByRole('button', { name: '关闭', exact: true }).click()
      }
      if (reverse) {
        await editText(canvasFrame(page), '#title', '本期趋势', '下一期趋势')
        await action(page, '编辑本页').click()
        const editor = page.getByRole('region', { name: '原件编辑' })
        const code = editor.getByLabel('原件源码')
        const source = await code.inputValue()
        expect(source).toContain('下一期趋势')
        await code.fill(source.replace(/<h1[^>]*>下一期趋势<\/h1>/, '<h1 id="replacement">本期趋势</h1>'))
        await editor.getByRole('button', { name: '返回画布' }).click()
        await expect(canvasFrame(page).contentFrame().locator('#replacement')).toHaveText('本期趋势')
        const review = chip(page).locator('.region-draft__thumb')
        await review.click()
        const dialog = page.getByRole('dialog', { name: '回看选区' })
        await expect(dialog.locator('img').first()).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
      }
      const afterHuman = reverse ? await docState(page, file) : before
      await turn(page, 'p5')
      await mark(page, '#legend', true)
      await expect(chip(page)).toHaveCount(2)
      if (!reverse) await page.screenshot({ path: info.outputPath('second-reference.png') })
      const prompt = reverse ? '照②改①，②不变' : '照①的颜色和字重改②，①不变'
      await message(page).fill(prompt)
      const send = assistant(page).getByRole('button', { name: '发送', exact: true })
      const compact = await button(page, '展开对话').isVisible()
      await send.click()
      await expect.poll(() => requests.length).toBe(1)
      if (compact) await expect(button(page, '展开对话')).toBeVisible()
      await verifyPair(requests[0], prompt, reverse)
      if (!reverse) {
        await expect(message(page)).toHaveValue(prompt)
        await expect(chip(page)).toHaveCount(2)
        await send.click()
        await expect.poll(() => requests.length).toBe(2)
        await verifyPair(requests[1], prompt)
      }
      await expect(chip(page)).toHaveCount(0)
      await expect(canvasFrame(page).contentFrame().locator('#note')).toHaveText('手改备注未存')
      expect(await docState(page, file)).toEqual(afterHuman)
      if (reverse) {
        await turn(page, 'p2')
        await expect(canvasFrame(page).contentFrame().locator('#replacement')).toHaveText('本期趋势')
      }
    })
  } finally { server.closeAllConnections(); server.close() }
})

// Explicit opt-in, subscription only. Use a different directory per request so an
// interrupted run can be inspected without replaying it during an ordinary retry.
if (process.env.GLX_REGION_LIVE_RECEIPT) test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test.describe('真实模型的独立改稿', () => {
  test('跨页照选区改样式，逐步撤销并冷开', async ({}, info) => {
    const dir = process.env.GLX_REGION_LIVE_RECEIPT, target = process.env.GLX_REGION_LIVE_TARGET
    test.skip(!dir || !target || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
    if (!dir || !target) return
    expect(['1', '2']).toContain(target)
    test.setTimeout(550_000)
    mkdirSync(dir)
    const fixture = filesFixture(info), name = '趋势.glx', file = join(fixture.workspace, name)
    await writeCanvas(file, pages)
    const reverse = target === '1'
    const prompt = reverse ? '照②的颜色和字重改①，②不变' : '照①的颜色和字重改②，①不变'
    const result = { prompt, marks: { start: Date.now() }, status: '' }
    const check = async (page: Page, changed: boolean) => {
      for (const id of ['p2', 'p5']) {
        await turn(page, id)
        const title = id === 'p2'
        const teal = changed ? !reverse : title
        const view = canvasFrame(page).contentFrame(), el = view.locator(title ? '#title' : '#legend')
        await expect(el).toHaveText('本期趋势')
        await expect(el).toHaveCSS('color', teal ? 'rgb(35, 94, 101)' : 'rgb(128, 96, 82)')
        await expect(el).toHaveCSS('font-weight', teal ? '700' : '400')
        if (!title) {
          await expect(view.locator('#card')).toHaveCSS('background-color', 'rgb(250, 244, 235)')
          await expect(view.locator('#note')).toHaveText('手改备注未存')
        }
      }
    }
    const desktop = await launchM20(fixture, { oauthEffort: 'high', oauthModel: 'gpt-6-luna', windowTimeoutMs: 60_000 })
    try {
      const { app, page } = desktop
      await openLiveCanvas(desktop, fixture.workspace, name)
      await turn(page, 'p5')
      await editText(canvasFrame(page), '#note', '原备注', '手改备注未存')
      expect((await docState(page, file)).dirty).toBe(true)
      await turn(page, 'p2')
      await mark(page, '#title', false)
      await turn(page, 'p5')
      await mark(page, '#legend', true)
      await expect(chip(page)).toHaveCount(2)
      await sendLive(app, page, dir, result)
      expect(result.status).toBe('completed')
      const collapse = button(page, '收起对话')
      if (await collapse.isVisible()) await collapse.click()
      await check(page, true)
      await action(page, '撤销').click()
      await check(page, false)
      await action(page, '重做').click()
      await check(page, true)
      if ((await docState(page, file)).dirty) await save(page)
    } finally { await closeM20(desktop.app) }
    await withFiles({ ...fixture, profile: info.outputPath('cold') }, async reopened => {
      await openFile(reopened, file)
      await check(reopened.page, true)
    })
  })
})
