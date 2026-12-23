import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { filesFixture, openFile, save, withFiles } from './helpers/glxDesktopFiles'
import { docState, preview, writeCanvas } from './helpers/glxLiveCanvas'

test.use({ video: 'off', trace: 'off' })

const source = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;font:28px sans-serif}main{width:100%;height:100vh;background:#eaf1ff}
  #marker{position:absolute;left:240px;top:150px;width:150px;height:80px;font:inherit}
  .pin{display:inline-block;width:26px;height:26px;background:gold;border-radius:50%;vertical-align:middle;margin-right:8px}
</style></head><body><main>
  <button id="marker"><span class="pin"></span><span class="label">月亮</span></button>
  <output id="counter">0</output><button id="reset">重置</button><p id="note">月亮</p>
</main><script>
const count = document.querySelector('#counter')
document.querySelector('#marker').onclick = () => { count.textContent = String(Number(count.textContent) + 1) }
document.querySelector('#reset').onclick = () => { count.textContent = '0' }
</script></body></html>`

async function content(frame: Locator, selector: string) {
  const item = frame.contentFrame().locator(selector)
  await expect(item).toBeVisible()
  return item.evaluate(el => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })
}

// Project the same authored point through both scaled editor and preview frames.
async function screen(frame: Locator, point: { x: number; y: number }) {
  const box = (await frame.boundingBox())!
  return { x: box.x + point.x * box.width / 1280, y: box.y + point.y * box.height / 720 }
}

// Wait for the compositor to route a real pointer move into the running child.
async function clickAt(page: Page, frame: Locator, point: { x: number; y: number }, target: string) {
  await expect.poll(async () => {
    const { x, y } = await screen(frame, point)
    await page.mouse.move(x - 2, y)
    await page.mouse.move(x, y)
    return frame.contentFrame().locator(target).evaluate(element => element.matches(':hover'))
  }).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
}

const action = (page: Page, name: string) => page.locator('.glx-actions').getByRole('button', { name, exact: true })
const sheet = (page: Page) => page.locator('.glx-page-session:not([hidden]) .glx-surface-page')
const surface = (page: Page) => sheet(page).locator(':scope > .glx-surface-original iframe.glx-frame')
const editor = (page: Page) => page.locator('.glx-source-editor')

async function editText(page: Page, before: string, after: string) {
  const frame = surface(page)
  const label = await content(frame, '.label')
  // After pausing the double click should again land on the editing surface.
  await expect.poll(async () => {
    const point = await screen(frame, label)
    await page.mouse.move(point.x - 2, point.y)
    await page.mouse.move(point.x, point.y)
    return sheet(page).evaluate((el, p) =>
      el.matches(':hover') && document.elementFromPoint(p.x, p.y) === el, point)
  }).toBe(true)
  const point = await screen(frame, label)
  await page.mouse.dblclick(point.x, point.y)
  const field = sheet(page).getByLabel('原位编辑文字', { exact: true })
  await expect(field).toHaveValue(before)
  await expect(field).toBeFocused()
  await expect(editor(page)).toHaveCount(0)
  await field.fill(after)
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await expect(frame.contentFrame().locator('.label')).toHaveText(after)
}

test('拖动按钮子图形后文字与命中区域一起移动，撤销、重做、保存和独立冷开保留交互', async ({}, info) => {
  test.setTimeout(150_000)
  const workspace = info.outputPath('files'), filename = join(workspace, '月亮.glx')
  await mkdir(workspace, { recursive: true })
  const pages = [{ id: 'start', path: 'index.html', title: '月亮' }, { id: 'end', path: 'end.html', title: '结束' }]
    .map(page => ({ ...page, width: 1280, height: 720 }))
  await writeFile(filename, await createGlxBytes(createGlxModel({ title: '月亮', files: {
    'index.html': Buffer.from(source), 'end.html': Buffer.from('<h1>结束</h1>'),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: ['start', 'end'] }] })),
  } })))
  const launch = async (name: string) => {
    const directory = info.outputPath(name)
    await mkdir(directory, { recursive: true })
    const { app, page } = await launchM20({ directory, workspace, profile: join(directory, 'profile') },
      { runtimeRoot: process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT })
    try {
      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      }, filename)
      await page.getByRole('button', { name: '打开作品', exact: true }).click()
      await page.getByRole('button', { name: '选择本地文件', exact: true }).click()
      await expect(page.locator('.glx-actions:visible')).toHaveCount(1)
      await expect(surface(page).contentFrame().locator('#marker')).toBeVisible()
      return { app, page }
    } catch (error) {
      await closeM20(app)
      throw error
    }
  }
  const author = await launch('author')
  const { page } = author
  const history = (name: string) => page.locator('.glx-actions').getByTitle(name, { exact: true }).click()
  let old: { x: number; y: number }, moved: typeof old
  try {
    old = await content(surface(page), '.pin')
    const oldLabel = await content(surface(page), '.label')
    await action(page, '编辑本页').click()
    const frame = editor(page).locator('iframe')
    const point = await screen(frame, await content(frame, '.pin'))
    const box = (await frame.boundingBox())!
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await expect(editor(page).locator('.glx-source-outline')).toBeVisible()
    await page.mouse.move(point.x + box.width / 4, point.y + box.height / 6, { steps: 12 })
    await page.mouse.up()
    await expect.poll(async () => (await content(frame, '.pin')).x).toBeGreaterThan(old.x + 300)
    moved = await content(frame, '.pin')
    const label = await content(frame, '.label')
    expect(Math.abs(moved.x - old.x - 320)).toBeLessThan(5)
    expect(Math.abs(moved.y - old.y - 120)).toBeLessThan(5)
    expect(label.x - oldLabel.x).toBeCloseTo(moved.x - old.x, 0)
    expect(label.y - oldLabel.y).toBeCloseTo(moved.y - old.y, 0)
    await editor(page).getByRole('button', { name: '返回画布' }).click()
    await history('撤销')
    await expect.poll(() => content(surface(page), '.pin')).toEqual(old)
    await history('重做')
    await expect.poll(() => content(surface(page), '.pin')).toEqual(moved)
    await editText(page, '月亮', '月标')
    await history('撤销')
    await expect(surface(page).contentFrame().locator('.label')).toHaveText('月亮')
    await history('重做')
    await expect(surface(page).contentFrame().locator('.label')).toHaveText('月标')
    await action(page, '保存').click()
    await expect(action(page, '已保存')).toBeVisible()
  } finally { await closeM20(author.app) }
  const saved = modelToProjectData(await readGlxModel(filename))
  expect(saved.files['index.html']).toContain('月标')
  expect(saved.files['index.html']).not.toMatch(/cw-text:|glx\.edit|domTextOverrides/)
  const cold = await launch('cold')
  try {
    const page = cold.page, frame = surface(page), body = frame.contentFrame()
    await expect(body.locator('.label')).toHaveText('月标')
    expect(await content(frame, '.pin')).toEqual(moved)
    await action(page, '试运行').click()
    await expect(action(page, '上一页')).toBeDisabled()
    await expect(body.locator('#counter')).toHaveText('0')
    await clickAt(page, frame, old, 'main')
    await expect(body.locator('#counter')).toHaveText('0')
    await clickAt(page, frame, moved, '.pin')
    await expect(body.locator('#counter')).toHaveText('1')
    await expect(body.locator('#note')).toHaveText('月亮')
    await clickAt(page, frame, await content(frame, '#reset'), '#reset')
    await expect(body.locator('#counter')).toHaveText('0')
    await action(page, '下一页').click()
    await expect(body.locator('h1')).toHaveText('结束')
    await expect(action(page, '下一页')).toBeDisabled()
    await action(page, '上一页').click()
    await expect(body.locator('#counter')).toHaveText('0')
    await action(page, '返回编辑').click()
    await expect(action(page, '已保存')).toBeVisible()
    await editText(page, '月标', '月光')
    await page.locator('.glx-actions').getByTitle('撤销', { exact: true }).click()
    await expect(body.locator('.label')).toHaveText('月标')
  } finally { await closeM20(cold.app) }
})

test('仿真内部拖动只生成可撤回示意，外框移动改原件，试运行手势交给程序', async ({}, info) => {
  const fixture = filesFixture(info), file = join(fixture.workspace, '仿真.glx')
  const html = `<!doctype html><style>body{margin:0}canvas{display:block;position:absolute;left:160px;top:130px;background:#d3f6f4}</style>
    <body><canvas id="simulation" width="520" height="310"></canvas><output>未运行</output>
    <script>
      const board=document.querySelector('canvas'), ctx=board.getContext('2d')
      ctx.fillStyle='navy'; ctx.fillRect(220,120,80,70)
      board.onpointerdown=()=>{board.onpointermove=()=>{document.querySelector('output').textContent='正在拖动'}}
      board.onpointerup=()=>{board.onpointermove=null}
    </script>`
  await writeCanvas(file, [{ id: 'start', title: '仿真', source: html }])
  await withFiles(fixture, async app => {
    await openFile(app, file)
    const { page } = app, frame = surface(page)
    const center = () => content(frame, '#simulation')
    const before = await center()
    const drag = async (from: typeof before, dx = 110, dy = 55, running = false) => {
      if (running) await expect.poll(async () => {
        const point = await screen(frame, from)
        await page.mouse.move(point.x - 2, point.y)
        await page.mouse.move(point.x, point.y)
        return frame.contentFrame().locator('#simulation').evaluate(element => element.matches(':hover'))
      }).toBe(true)
      const start = await screen(frame, from)
      const end = await screen(frame, { x: from.x + dx, y: from.y + dy })
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 8 })
      await page.mouse.up()
    }
    const clean = await docState(page, file)
    await drag(before)
    const instruction = page.getByRole('button', { name: '让 AI 移到这里' })
    await expect(instruction).toBeVisible()
    await expect(sheet(page).locator('.glx-program-arrow')).toBeVisible()
    await page.getByRole('button', { name: '取消移动示意' }).click()
    await expect(instruction).toHaveCount(0)
    expect(await center()).toEqual(before)
    expect(await docState(page, file)).toEqual(clean)
    await drag(before, 0, -85)
    await expect(instruction).toBeVisible()
    const arrow = sheet(page).locator('.glx-program-arrow svg')
    await expect(arrow).toHaveCSS('overflow', 'visible')
    expect(await arrow.locator('g').evaluate(g => (g as SVGGElement).getCTM()!.b)).toBeLessThan(-.95)
    await page.keyboard.press('Escape')
    await expect(instruction).toHaveCount(0)
    expect(await docState(page, file)).toEqual(clean)
    await drag(before, -110, 0)
    await expect(instruction).toBeVisible()
    await expect(arrow).toHaveCSS('overflow', 'visible')
    expect(await arrow.locator('g').evaluate(g => (g as SVGGElement).getCTM()!.a)).toBeLessThan(-.95)
    await instruction.click()
    const card = page.locator('.element-ai-card')
    await expect(card).toBeVisible()
    const label = await card.locator('strong[title]').first().getAttribute('title')
    expect(label).toContain('start.html · canvas#simulation')
    const points = [...label!.matchAll(/\((-?\d+), (-?\d+)\)/g)].map(m => [Number(m[1]), Number(m[2])])
    expect(points).toHaveLength(2)
    expect(Math.abs(points[1][0] - points[0][0] + 110)).toBeLessThan(4)
    expect(Math.abs(points[1][1] - points[0][1])).toBeLessThan(3)
    await card.getByRole('button', { name: /^(关闭|收起) AI 卡$/ }).click()
    expect(await docState(page, file)).toEqual(clean)
    await drag({ x: before.x - 257, y: before.y })
    await expect.poll(async () => (await center()).x).toBeGreaterThan(before.x + 100)
    await save(page)
    await preview(page)
    await drag(await center(), 110, 55, true)
    await expect(frame.contentFrame().locator('output')).toHaveText('正在拖动')
    await expect(instruction).toHaveCount(0)
    await preview(page, false)
    expect((await docState(page, file)).dirty).toBe(false)
  })
  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.files['start.html']).toMatch(/translate:\s*1\d\d/)
  expect(saved.files['start.html']).not.toContain('glx-program-arrow')
})
