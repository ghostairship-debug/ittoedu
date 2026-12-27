import { expect, test, type ElectronApplication, type Locator, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { glx, tickets } from '../helpers/ticketProject'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeM20, launchM20, m20Snapshot } from './helpers/g20M20Harness'
import { createTicketProject, type TicketLayout } from './helpers/ticketAuthor'
import { continueTickets } from './helpers/ticketAssistant'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const original = (page: Page, path: string) => page.locator('.glx-surface-block iframe.glx-frame[title="' + path + '"]')
const controls = (page: Page) => page.locator('.glx-actions')
const waitForProject = (page: Page) => expect(controls(page)).toBeVisible({ timeout: 20_000 })
const password = 'ticket-fixture-2026'

function workspace(info: TestInfo) {
  const folder = info.outputPath('files')
  mkdirSync(folder, { recursive: true })
  return folder
}

async function desktop<T>(info: TestInfo, run: string, file: string, body: (page: Page, app: ElectronApplication) => Promise<T>, locked = false) {
  const directory = info.outputPath(run)
  mkdirSync(directory, { recursive: true })
  const { app, page } = await launchM20({ directory, workspace: workspace(info), profile: join(directory, 'profile') },
    { runtimeRoot: process.env.GLX_TEST_APP || process.env.GUOLING_E2E_RUNTIME_ROOT })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    if (run !== 'author') {
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, file)
      await page.getByRole('button', { name: '打开文件', exact: true }).click()
    }
    if (locked) {
      await page.getByPlaceholder('输入工程口令').fill(password)
      await page.getByRole('dialog').getByRole('button', { name: '打开', exact: true }).click()
    }
    if (run !== 'author') await waitForProject(page)
    const result = await body(page, app)
    expect(errors).toEqual([])
    return result
  } catch (error) {
    console.log(run, await page.locator('body').innerText({ timeout: 1200 }).catch(() => ''), errors)
    for (const frame of page.frames().slice(1)) {
      const content = await frame.locator('body').innerText({ timeout: 350 }).catch(() => '')
      console.log(frame.url().slice(0, 90), content.slice(0, 160))
    }
    throw error
  } finally { await closeM20(app) }
}

async function save(page: Page) {
  await controls(page).getByRole('button', { name: '保存', exact: true }).click()
  await expect(controls(page).getByRole('button', { name: '已保存', exact: true })).toBeVisible()
}

async function deliver(page: Page, app: ElectronApplication, file: string, locked = false) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await controls(page).getByRole('button', { name: '交付', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '交付中心' })
  if (locked) {
    await dialog.getByLabel('可编辑工程').check()
    await dialog.getByLabel('口令保护').check()
    await dialog.getByLabel('设置口令').fill(password)
    await dialog.getByLabel('确认口令').fill(password)
  } else {
    await dialog.getByRole('radio', { name: '读者网页', exact: true }).check()
    await dialog.getByLabel('增强档').check()
    await dialog.getByLabel('限制文本选择和复制').check()
  }
  await dialog.getByRole('button', { name: locked ? '另存工程' : '导出网页' }).click()
  await expect(dialog.getByRole('status')).toContainText(file, { timeout: 40000 })
  if (!locked) await expect(dialog.getByRole('status')).not.toContainText('回退安全档')
  await dialog.getByRole('button', { name: '完成' }).click()
}

async function checkCopyProtection(target: Locator) {
  await expect(target).toBeVisible()
  expect(await target.evaluate(node => {
    const event = new Event('copy', { bubbles: true, cancelable: true })
    node.dispatchEvent(event)
    return [event.defaultPrevented, getComputedStyle(node.ownerDocument.documentElement).userSelect]
  })).toEqual([true, 'none'])
}

async function reader(file: string, run: (page: Page) => Promise<void>) {
  expect(readFileSync(file, 'utf8')).not.toMatch(/A2\*C2|A2\/B2|A1\*29|unpublished-cell|hidden-cost-data|HiddenCosts|domTextOverrides|source-guoling\.|\.guoling\//)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(file).href)
    await run(page)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}

async function hit(frame: Locator, selector: string) {
  const at = await frame.contentFrame().locator(selector).evaluate(node => {
    const rect = node.getBoundingClientRect()
    return { x: (rect.x + rect.width / 2) / innerWidth, y: (rect.y + rect.height / 2) / innerHeight }
  })
  const bounds = (await frame.boundingBox())!
  return { x: bounds.x + at.x * bounds.width, y: bounds.y + at.y * bounds.height }
}

async function checkCanvas(page: Page, { book, doc, ppt, dashboard, boardId, price }: TicketLayout, sold: number, copies = true) {
  const copy = book.replace(/\.xlsx$/, '-copy.xlsx')
  await expect(page.locator('.glx-surface-block')).toHaveCount(copies ? 6 : 4)
  for (const path of [book, doc, ppt, dashboard]) await expect(original(page, path).first()).toBeInViewport()
  const books = original(page, book)
  await expect(books).toHaveCount(copies ? 2 : 1)
  for (const frame of await books.all()) await expect(frame.contentFrame().locator('[data-cell="A2"]')).toHaveText(String(sold))
  if (copies) await expect(original(page, copy).contentFrame().locator('[data-cell="A2"]')).toHaveText('135')
  // Original reports show 136 tickets while the supplied Excel starts with 135.
  const reportRevenue = (sold === 135 ? 136 : sold) * price
  for (const path of [doc, ppt]) {
    const body = original(page, path).contentFrame().locator('body')
    await expect.poll(async () => (await body.textContent())?.replace(/[\s,，]/g, '')).toContain(String(reportRevenue))
  }
  const seats = original(page, dashboard).contentFrame()
  const count = '已售 ' + sold + ' / 200 张'
  // A paused HTML program keeps its live state until the author accepts a changed workbook dependency.
  const reload = page.locator('.glx-surface-block[data-block-id="' + boardId + '"]').getByRole('button', { name: '重载此处' })
  await expect.poll(async () => await reload.isVisible() || await seats.locator('#sub').filter({ hasText: count }).isVisible()).toBe(true)
  if (await reload.isVisible()) await reload.click({ timeout: 10000 })
  await expect(seats.locator('#sub')).toContainText(count)
  await expect(seats.locator('#mainValue')).toHaveText(sold / 2 + '%')
}

async function changeTickets(page: Page, layout: TicketLayout, before: number, after: number) {
  const point = await hit(original(page, layout.book).first(), '[data-cell="A2"]')
  await page.mouse.dblclick(point.x, point.y)
  const editor = page.getByRole('region', { name: '原件编辑' })
  const input = editor.getByLabel('单元格内容或公式')
  await expect(input).toHaveValue(String(before))
  await input.fill(String(after))
  await editor.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByRole('dialog', { name: '选择修改范围' }).getByRole('button', { name: '修改全部 2 处' }).click()
  await expect(editor).toHaveCount(0)
  await checkCanvas(page, layout, after)
}

function checkRevenue(value: Locator, amount: number, timeout?: number) {
  return expect.poll(async () => (await value.textContent())?.replace(/[\s,，]/g, ''), { timeout }).toContain(String(amount))
}

async function moveAndAlign(page: Page, { dashboard, price }: TicketLayout) {
  const canvas = (await page.locator('.glx-surface-page').boundingBox())!
  const scale = canvas.width / 1280
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx * scale, y + dy * scale, { steps: 6 })
    await page.mouse.up()
  }
  const tools = page.getByRole('group', { name: '画布工具' })
  const board = original(page, dashboard)
  // Start on the canvas gutter so the marquee belongs to the canvas, independently of the page HTML frame.
  await drag(canvas.x - 8, canvas.y + 350 * scale, 1265, 330)
  const selected = page.locator('.glx-surface-block[data-selected=true]')
  await expect(selected).toHaveCount(2)
  await tools.getByLabel('组合', { exact: true }).click()
  await expect(tools.getByLabel('取消组合')).toBeEnabled()
  await page.mouse.click(canvas.x - 8, canvas.y + 80 * scale)
  await expect(selected).toHaveCount(0)
  // Select the presentation, return to its group, then drag the frame, leaving HTML controls alone.
  await page.mouse.click(canvas.x + 200 * scale, canvas.y + 500 * scale)
  await expect(selected).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(selected).toHaveCount(2)
  const group = (await page.locator('.glx-surface-selection').boundingBox())!
  await drag(group.x + group.width / 4, group.y, 16, -55)
  const positions = () => selected.evaluateAll(items => items.map(element => {
    const { top, left } = (element as HTMLElement).style
    return [parseFloat(left), parseFloat(top)]
  }))
  await expect.poll(positions).toEqual([[expect.closeTo(62, -1), expect.closeTo(340, -1)], [expect.closeTo(593, -1), expect.closeTo(340, -1)]])
  await expect(tools.getByLabel('右对齐')).toBeEnabled()
  await tools.getByLabel('右对齐').click()
  await expect.poll(positions).toEqual([[92, expect.closeTo(340, -1)], [623, expect.closeTo(340, -1)]])
  const switchTab = async (selector: string) => {
    // Electron can lag the canvas resize when a trial starts or resumes. Wait for the real tab before clicking once.
    const tab = board.contentFrame().locator(selector)
    await expect.poll(async () => {
      const point = await hit(board, selector)
      await page.mouse.move(point.x, point.y)
      return tab.evaluate(el => el.matches(':hover'))
    }).toBe(true)
    await page.mouse.down()
    await page.mouse.up()
  }
  await controls(page).getByRole('button', { name: '试运行', exact: true }).click()
  await switchTab('#income')
  await checkRevenue(board.contentFrame().locator('#mainValue'), 135 * price)
  await controls(page).getByRole('button', { name: '返回编辑' }).click()
  // Pausing retains the authored tab. Switch it back before checking the occupancy data.
  await checkRevenue(board.contentFrame().locator('#mainValue'), 135 * price)
  await controls(page).getByRole('button', { name: '继续运行', exact: true }).click()
  await switchTab('#tickets')
  await expect(board.contentFrame().locator('#mainValue')).toHaveText('67.5%')
  await controls(page).getByRole('button', { name: '返回编辑' }).click()
}

async function duplicateBooks(page: Page, { book }: TicketLayout) {
  const panel = page.getByLabel('画布检查器')
  await panel.getByRole('button').and(panel.getByTitle(book, { exact: true })).click()
  const selected = page.locator('.glx-surface-block[data-selected=true]')
  for (const [label, x] of [['共享引用', '36'], ['新增独立副本', '310']]) {
    await panel.getByRole('button', { name: label, exact: true }).click()
    await expect(page.locator('.glx-surface-block')).toHaveCount(x === '36' ? 5 : 6)
    await expect(panel.getByLabel('对象Y')).toHaveValue(x === '36' ? '170' : '42')
    for (const [axis, value] of [['X', x], ['Y', '18'], ['宽', '240'], ['高', '100']])
      await panel.getByLabel('对象' + axis).fill(value)
    await panel.getByLabel('应用位置和尺寸').click()
    await expect(selected).toHaveCSS('left', x + 'px')
  }
}

test('票房联动、共享与副本、单步撤销、未存稿助手续改、普通和口令工程冷开', async ({}, info) => {
  test.setTimeout(240_000)
  const folder = workspace(info), file = join(folder, glx), locked = join(folder, '口令.glx'), html = join(folder, '票房.html')
  const newReader = join(folder, '票房·再交付.html')
  const source = info.outputPath('fixture')
  const title = '星河剧场 · 已售 158 张'
  const diskTickets = async (book: string) => tickets((await readGlxModel(file)).resources.assets[book]).A2
  const layout = await desktop(info, 'author', file, async (page, app) => {
    // Wait for the first workspace mount before the fixture reloads it with its local assistant.
    await expect(page.getByLabel('切换工作空间', { exact: true })).toBeVisible({ timeout: 20_000 })
    const { title: updated, layout } = await test.step('人改后通过桌面助手读取未存 Excel，改目录和移动座位图，整步撤销重做', () => continueTickets(page, file, async () => {
      const layout = await test.step('从空白工程插入四份原件，排版、关联并首次保存', () => createTicketProject(page, app, file, source))
      await waitForProject(page)
      expect(await diskTickets(layout.book)).toBe(135)
      await checkCanvas(page, layout, 135, false)
      await test.step('框选 PPT 和座位图，组合移动右对齐后点击收入', () => moveAndAlign(page, layout))
      await test.step('添加共享 Excel 和独立副本', () => duplicateBooks(page, layout))
      await checkCanvas(page, layout, 135)
      await changeTickets(page, layout, 135, 160)
      await controls(page).getByTitle('撤销', { exact: true }).click()
      await checkCanvas(page, layout, 135)
      await changeTickets(page, layout, 135, 158)
      expect(await diskTickets(layout.book)).toBe(135)
      return layout
    }))
    expect(updated).toBe(title)
    await expect(page.locator('.glx-rail-page[aria-current="page"]')).toHaveAttribute('title', title)
    await checkCanvas(page, layout, 158)
    expect(await diskTickets(layout.book)).toBe(135)
    await save(page)
    expect(await diskTickets(layout.book)).toBe(158)
    await deliver(page, app, locked, true)
    await deliver(page, app, html)
    return layout
  })
  const verifyReader = (filename: string, sold: number) => reader(filename, async page => {
    await checkCopyProtection(page.locator('#toc summary'))
    await page.locator('#toc summary').click()
    await page.locator('#toc').getByRole('button', { name: title, exact: true }).click()
    const board = page.frameLocator('[data-block="' + layout.boardId + '"] iframe')
    await expect(board.locator('#mainValue')).toHaveText(sold / 2 + '%')
    await checkCopyProtection(board.locator('#income'))
    await board.locator('#income').click()
    await checkRevenue(board.locator('#mainValue'), sold * layout.price)
  })
  await verifyReader(html, 158)
  for (const [target, count] of [[file, 156], [locked, 152]] as const) {
    await desktop(info, 'cold-' + count, target, async (page, app) => {
      await expect(page.locator('.glx-rail-page[aria-current="page"]')).toHaveAttribute('title', title)
      await checkCanvas(page, layout, 158)
      await changeTickets(page, layout, 158, count)
      await save(page)
      expect(await m20Snapshot(page, target)).toMatchObject({ dirty: false, binding: { kind: 'file', path: target } })
      if (target === file) await deliver(page, app, newReader)
    }, target === locked)
  }
  await test.step('冷开再改后核对磁盘原件并断网操作再交付网页', async () => {
    expect(await diskTickets(layout.book)).toBe(156)
    await verifyReader(newReader, 156)
  })
})

test('社区开放日：在工作台配置报名费用试算并断网点击交付网页', async ({}, info) => {
  test.setTimeout(120000)
  const folder = workspace(info), file = join(folder, '社区开放日.glx'), html = join(folder, '报名.html')
  // Same material as Stage 1e: a deliberately stale formula cache and private cells.
  const workbook = new Workbook(), sheet = workbook.addWorksheet('报名')
  sheet.getCell('A1').value = 2
  sheet.getCell('B1').value = { formula: 'A1*29+11', result: 99999 }
  sheet.getCell('C1').value = 'unpublished-cell'
  workbook.addWorksheet('HiddenCosts').getCell('A1').value = 'hidden-cost-data'
  const source = `<!doctype html><meta charset="utf-8"><title>社区开放日</title>
    <p>当前报名费 <output id="current"></output></p>
    <label>参加人数 <input type="number" id="count" step="any"></label>
    <button id="price">计算费用</button><output id="result"></output>
    <script>
      const byId = id => document.getElementById(id)
      function book() { return window.workbook.sheet('报名') }
      try { byId('current').textContent = book().cell('B1') } catch {}
      byId('price').onclick = () => {
        try { byId('result').textContent = book().trial({ A1: Number(byId('count').value) }).B1 }
        catch { byId('result').textContent = '超出范围' }
      }
    </script>`
  writeFileSync(file, await createGlxBytes(createGlxModel({ title: '社区开放日', files: {
    'index.html': Buffer.from(source), 'originals/day.xlsx': new Uint8Array(await workbook.xlsx.writeBuffer()),
  } })))
  await desktop(info, 'configure', file, async (page, app) => {
    await controls(page).getByRole('button', { name: '数据联动' }).click()
    const dialog = page.getByRole('dialog', { name: '原件联动' })
    await dialog.getByRole('button', { name: '公开单元格' }).click()
    await dialog.getByLabel('公开范围').fill('A1:B1')
    await dialog.getByRole('button', { name: '开放所选格' }).click()
    await expect(dialog.getByRole('status')).toContainText('已更新工程')
    await dialog.getByRole('button', { name: '离线试算' }).click()
    for (const [label, value] of [['数字输入格', 'A1'], ['结果单元格', 'B1'], ['最小整数', '1'], ['最大整数', '3'], ['试算值', '3']])
      await dialog.getByLabel(label).fill(value)
    await dialog.getByRole('button', { name: '试算一次' }).click()
    await expect(dialog.locator('.glx-bind-preview')).toContainText('→ 98')
    await dialog.getByRole('button', { name: '保存试算' }).click()
    await expect(dialog.getByRole('status')).toContainText('已更新工程')
    await dialog.getByLabel('关闭原件联动').click()
    await save(page)
    await deliver(page, app, html)
  })
  await reader(html, async page => {
    await checkCopyProtection(page.locator('#price'))
    await expect(page.locator('#current')).toHaveText('69')
    for (const [count, amount] of [['1', '40'], ['2', '69'], ['3', '98'], ['0', '超出范围'], ['1.5', '超出范围'], ['4', '超出范围']]) {
      await page.getByLabel('参加人数').fill(count)
      await page.getByRole('button', { name: '计算费用' }).click()
      await expect(page.locator('#result')).toHaveText(amount)
    }
    await expect(page.locator('#current')).toHaveText('69')
  })
})
