import { expect, test, type Page } from '@playwright/test'
import { randomInt } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { action, filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, docState, editText, openLiveCanvas, writeCanvas } from './helpers/glxLiveCanvas'
import { sendLive } from './helpers/glxLiveSend'
import { closeM20, launchM20 } from './helpers/g20M20Harness'

const dir = process.env.GLX_PIXEL_LIVE_RECEIPT
test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('真实模型读取框选图片中的随机编号，只更新另一页涂选的同名标签', async ({}, info) => {
  test.skip(!dir || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  if (!dir) return
  test.setTimeout(510_000)
  mkdirSync(dir)
  const fixture = filesFixture(info), name = '领取单.glx', file = join(fixture.workspace, name)
  // No matching text node, alt, asset name or hint in the request. The answer only exists in the bitmap.
  const code = String(randomInt(100000, 1000000))
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="180">' +
    '<rect width="640" height="180" fill="#fff"/><text x="320" y="138" text-anchor="middle" font-family="Arial" font-size="128" font-weight="bold" fill="#113c56">' + code + '</text></svg>')).png().toBuffer()
  const style = '<!doctype html><meta charset="utf-8"><style>body{background:#ecf5f3;color:#143934;text-align:center;font:36px sans-serif;margin:110px 0}h1{font-size:56px}img{margin:50px auto}section{display:flex;justify-content:center;gap:60px;margin:90px auto}span{padding:24px 72px;background:white;font-size:64px;border-radius:14px}p{color:#39705e}</style>'
  await writeCanvas(file, [
    { id: 'p1', title: '取件凭证', source: style + '<h1>取件凭证</h1><img src="ticket.png" alt="条码下方的编号">' },
    { id: 'p2', title: '领取登记', source: style + '<h1>领取登记</h1><section><span id="east">待填写</span><span id="west">待填写</span></section><p id="memo">原备注</p>' },
  ], [], { 'ticket.png': png })
  const result = { prompt: '读出①截图中的六位数字，用它替换②涂选的“待填写”。另一个同名标签、备注和其他所有内容原样保留。请直接修改并保存。', marks: { start: Date.now() }, status: '' }
  const b = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
  const turn = (page: Page, id: string) => page.locator('.glx-rail-page[data-page-id="' + id + '"]:visible').click()
  const shot = (page: Page, step: string) => page.screenshot({ path: join(dir, step + '.png'), animations: 'disabled' })
  const check = async (page: Page, after: boolean) => {
    await turn(page, 'p2')
    const view = canvasFrame(page).contentFrame()
    await expect(view.locator('span')).toHaveText(['待填写', after ? code : '待填写'])
    await expect(view.locator('#memo')).toHaveText('手改保留 73')
    await expect(view.locator('h1')).toHaveText('领取登记')
  }
  const mark = async (page: Page, selector: string, brush: boolean) => {
    const frame = canvasFrame(page)
    const target = frame.contentFrame().locator(selector)
    await expect(target).toBeVisible()
    if (!brush) await expect.poll(() => target.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(640)
    await b(page, '选区').click()
    await b(page, brush ? '自由涂抹' : '自由框选').click()
    const box = (await frame.boundingBox())!
    const r = await target.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return [rect.x / innerWidth, rect.y / innerHeight, rect.width / innerWidth, rect.height / innerHeight]
    })
    const x = box.x + box.width * r[0], y = box.y + box.height * r[1], w = r[2] * box.width, h = r[3] * box.height
    if (brush) await page.getByLabel('笔宽', { exact: true }).press('End')
    await page.mouse.move(x + w * (brush ? .29 : 0), y + h * (brush ? .5 : 0))
    await page.mouse.down()
    await page.mouse.move(x + w * (brush ? .71 : 1), y + h * (brush ? .5 : 1), { steps: 7 })
    await page.mouse.up()
    await shot(page, brush ? 'brush' : 'rectangle')
    await b(page, '引用截图').click()
    await expect(page.getByRole('dialog', { name: 'AI 选区' })).toHaveCount(0)
    const thumbs = page.locator('.region-draft__thumb img')
    await expect(thumbs).toHaveCount(brush ? 2 : 1)
    await expect.poll(() => thumbs.last().evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(20)
  }
  const desktop = await launchM20(fixture, { oauthEffort: 'high', oauthModel: 'gpt-6-luna', windowTimeoutMs: 60_000 })
  const { app, page } = desktop
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    await openLiveCanvas(desktop, fixture.workspace, name)
    await turn(page, 'p2')
    await editText(canvasFrame(page), '#memo', '原备注', '手改保留 73')
    expect((await docState(page, file)).dirty).toBe(true)
    await turn(page, 'p1')
    await mark(page, 'img', false)
    await turn(page, 'p2')
    await mark(page, '#west', true)
    await shot(page, 'references')
    await sendLive(app, page, dir, result)
    expect(result.status).toBe('completed')
    const first = JSON.parse(readFileSync(join(dir, 'wire.jsonl'), 'utf8').split('\n')[0])
    expect(first.parts.reduce((n: number, p: { images?: number }) => n + (p.images ?? 0), 0)).toBeGreaterThanOrEqual(2)
    const close = b(page, '收起对话')
    if (await close.isVisible()) await close.click()
    await shot(page, 'result')
    await check(page, true)
    await action(page, '撤销').click()
    await check(page, false)
    await shot(page, 'undo')
    await action(page, '重做').click()
    await check(page, true)
    if ((await docState(page, file)).dirty) await save(page)
    expect((await docState(page, file)).dirty).toBe(false)
  } finally { await closeM20(app) }
  await withFiles({ ...fixture, profile: info.outputPath('cold') }, async reopened => {
    await openFile(reopened, file)
    await check(reopened.page, true)
    await shot(reopened.page, 'reopened')
  })
  writeFileSync(join(dir, 'verified.json'), JSON.stringify({ prompt: result.prompt, code, selected: code, unselected: '待填写', handEdit: '手改保留 73', undo: true, redo: true, reopened: true }, null, 2))
})
