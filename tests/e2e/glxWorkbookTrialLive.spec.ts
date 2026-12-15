import { chromium, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Workbook } from 'exceljs'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { parseTableData } from '../../src/components/table/data'
import { chartDataSchema } from '../../src/components/chart/data'
import { chooseM20Workspace, closeM20, launchM20, m20OpenFile, m20Row } from './helpers/g20M20Harness'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const book = '报名.xlsx', filename = '报名率与成行线.glx', label = '乙班已报名人数'
async function workbook(path: string) {
  const input = new Workbook()
  await input.xlsx.readFile(path)
  const sheet = input.getWorksheet('原表')!
  return Object.fromEntries(['B2', 'C2', 'B3', 'C3', 'F1', 'I1', 'I2', 'I3', 'I4'].map(id => [id, sheet.getCell(id).value]))
}

function controls(page: Page) {
  const slide = page.locator('.course-editor-frame:visible')
  const rail = slide.getByRole('complementary', { name: '编辑面板' })
  const stage = slide.getByTestId('canvas-stage')
  const cells = stage.locator('[data-table-cell-id]')
  const table = rail.getByTestId('table-properties')
  const chart = rail.getByTestId('chart-properties')
  const prop = async () => {
    const tab = rail.getByRole('tab', { name: '属性', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
  }
  const elements = async () => {
    const tab = rail.getByRole('tab', { name: '元素', exact: true })
    if (await tab.getAttribute('aria-expanded') !== 'true') await tab.click()
    await rail.getByRole('tab', { name: '常用', exact: true }).click()
  }
  async function field(name: string, value: string | number, panel: Locator = rail) {
    const input = panel.getByLabel(name, { exact: true })
    await input.fill(String(value))
    await input.press('Enter')
    await input.blur()
    await expect(input).toHaveValue(String(value))
  }
  async function place(x: number, y: number, width: number, height?: number) {
    await field('宽', width)
    if (height) await field('高', height)
    await field('X', x)
    await field('Y', y)
  }
  async function note(text: string, x: number, y: number, w: number, size: number) {
    await elements()
    await rail.getByTestId('add-text').click()
    await prop()
    const input = rail.getByLabel('文字内容', { exact: true })
    await input.fill(text)
    await input.blur()
    await expect(input).toHaveValue(text)
    await field('字号', size)
    await place(x, y, w)
  }
  async function selectTable() {
    const box = await cells.nth(2).boundingBox()
    if (!box) throw Error('Table is not on the canvas')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await prop()
    await expect(table).toBeVisible()
  }
  const check = async (next = false) => {
    await expect(cells).toHaveText(['班级', next ? '成行' : '暂缓', '甲班', '90.0%', '乙班', next ? '60.0%' : '57.5%', '合计', next ? '70.0%' : '68.3%'])
    await expect(stage.locator('[data-chart-data-label]')).toHaveText(['90', next ? '60' : '57.5', next ? '70' : '68.3'])
    await expect(stage.getByText(next ? '成行' : '暂缓', { exact: true }).filter({ visible: true }).last()).toBeVisible()
  }
  return { slide, stage, rail, table, chart, cells, prop, elements, field, place, note, selectTable, check }
}

test('bind the original workbook via the native table UI and test its offline reader', async () => {
  test.skip(!process.env.GLX_TRIAL_RECEIPT || !process.env.GLX_WORKBOOK)
  test.setTimeout(210_000)
  const original = process.env.GLX_WORKBOOK!, directory = process.env.GLX_TRIAL_RECEIPT!
  const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(directory)
  mkdirSync(workspace)
  const copy = join(workspace, book), file = join(workspace, filename), output = join(directory, 'offline.html')
  const before = await workbook(original)
  expect(before.C3).toBe(23)
  copyFileSync(original, copy)
  // Start with the empty factory document. Every object and link below comes from the desktop UI.
  writeFileSync(file, createCourseProjectV10Archive({ project: createBlankCourseProjectV10('报名率与成行线'), resources: { assets: {}, components: {} } }))
  const marks: Record<string, number> = {}
  const facts: any = { original, before, copy, file, output, marks, scope: 'Native authoring UI, no AI, fresh blank factory GLX, browser offline simulation' }
  const save = () => writeFileSync(join(directory, 'evidence.json'), JSON.stringify(facts, null, 2))
  const mark = (key: string) => { marks[key] = Date.now(); facts.last = key; save() }
  const fixture = { directory, workspace, profile }
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  let app: ElectronApplication | undefined, page: Page | undefined
  async function open(cold: boolean) {
    const host = await launchM20(fixture, { windowTimeoutMs: 45000 })
    app = host.app; page = host.page
    if (!await m20Row(page, book).isVisible()) await chooseM20Workspace(app, page, workspace)
    const hide = page.getByRole('button', { name: '收起对话', exact: true })
    if (await hide.isVisible()) await hide.click()
    await m20Row(page, book).dblclick()
    const grid = page.locator('.office-sheet-editor')
    const cell = (ref: string) => grid.getByRole('textbox', { name: '原表!' + ref, exact: true })
    await expect(cell('C3')).toHaveValue('23')
    if (!cold) {
      await cell('H1').click()
      await cell('I4').click({ modifiers: ['Shift'] })
      await expect(grid.locator('.office-xlsx-selection-status')).toHaveAttribute('title', 'H1:I4')
    }
    mark(cold ? 'coldOpen' : 'selected')
    await m20OpenFile(page, filename, 'course')
    const view = controls(page)
    if (cold) await expect(view.cells.nth(2)).toBeVisible()
    mark(cold ? 'coldVisible' : 'opened')
    return { ...host, ...view }
  }
  try {
    mark('started')
    const a = await open(false)
    facts.authorPid = a.app.process().pid
    await a.elements()
    await a.rail.getByRole('combobox', { name: /工程试算/ }).selectOption('C3')
    mark('insert')
    await a.rail.getByRole('button', { name: '从 Excel 选区插入表格' }).click()
    await expect(a.cells).toHaveCount(8, { timeout: 45000 })
    mark('inserted')
    await a.prop()
    await expect(a.table).toContainText('原表!H1:I4')
    await a.table.getByRole('checkbox', { name: '允许读者试算' }).check()
    await a.field('读者看到的输入名称', label, a.table)
    await a.place(75, 205, 460, 285)
    await a.field('字号', 23, a.table)
    await a.table.getByLabel('水平对齐', { exact: true }).selectOption('center')
    mark('table')
    await a.table.getByRole('button', { name: '生成柱图' }).click()
    await expect(a.chart).toBeVisible()
    await a.place(602, 170, 598, 365)
    await a.field('图表标题', '报名率（%）', a.chart)
    await a.field('字号', 24, a.chart)
    await a.chart.getByLabel('条形方向').selectOption('horizontal')
    await a.chart.getByLabel('显示图例').press('Space')
    mark('chart')
    for (const row of [4, 1]) {
      await a.selectTable()
      await a.table.getByLabel('单元格 第 ' + row + ' 行，第 2 列', { exact: true }).focus()
      await a.table.getByRole('button', { name: '生成读数' }).click()
      await expect(a.rail.locator('.readonly-value').filter({ hasText: row === 4 ? '68.3%' : '暂缓' })).toBeVisible()
      await a.place(row === 4 ? 710 : 1000, 62, 200)
      await a.field('字号', 40)
      mark('readout' + row)
    }
    await a.note('还差一个人吗？', 67, 50, 570, 49)
    await a.note('甲班 18 / 20 人　乙班 23 / 40 人　实报 41 / 60 人', 72, 136, 645, 22)
    await a.note('两个班人数不同，不能平均两个百分比。报名总人数除以 60，达到 70% 就成行。', 72, 578, 1140, 25)
    await a.note('改动乙班人数可试算，恢复 23 即回到实报。', 72, 630, 1140, 21)
    mark('notes')
    await a.selectTable()
    await a.check()
    const trial = a.table.getByRole('combobox', { name: /试算输入 C3/ })
    mark('authorChange')
    await trial.selectOption('24')
    await a.check(true)
    mark('author24')
    await a.page.screenshot({ path: join(directory, 'author24.png'), scale: 'css' })
    await a.table.getByRole('button', { name: '恢复原值 23' }).click()
    await a.check()
    mark('author23')
    await a.slide.getByRole('button', { name: '保存', exact: true }).click()
    await expect(a.slide.locator('.workspace-document-status')).toHaveAttribute('data-save-state', 'saved')
    mark('saved')
    const archive = () => openCourseProjectV10Archive(new Uint8Array(readFileSync(file))).project
    const project = archive()
    const nodes = Object.values(project.instances)
    const table = nodes.find(instance => instance.definitionId === 'guoling.table')!
    const chart = nodes.find(instance => instance.tableLink?.kind === 'chart')!
    const readings = nodes.filter(instance => instance.tableLink?.kind === 'readout')
    const data = parseTableData(table.data), graph = chartDataSchema.parse(chart.data)
    facts.saved = { table: table.id, trial: data.trial, chart: chart.id, graph, readouts: readings.map(r => ({ id:r.id, source:r.tableLink })) }
    expect(data.trial).toMatchObject({ input: 'C3', original: 23, value: 23, readerLabel: label, minimum: 0, maximum: 40 })
    expect(graph.style).toMatchObject({ fontSize: 24, barDirection:'horizontal', showLegend: false })
    expect(readings).toHaveLength(2)
    expect(JSON.stringify(project)).not.toContain(book)
    await closeM20(a.app); app = undefined
    mark('restart')
    const b = await open(true)
    facts.coldPid = b.app.process().pid
    expect(facts.coldPid).not.toBe(facts.authorPid)
    await b.check()
    await b.selectTable()
    await expect(b.table).toContainText('原表!H1:I4')
    await expect(b.table.getByRole('checkbox', { name:'允许读者试算' })).toBeChecked()
    await b.page.screenshot({ path: join(directory, 'cold.png'), scale: 'css' })
    await b.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled:false, filePath }) }, output)
    mark('export')
    await b.slide.getByTestId('export-menu-trigger').click()
    await b.slide.getByTestId('export-single-html').click()
    const dialog = b.page.getByRole('alertdialog', { name: /单 HTML 导出预检/ })
    await expect.poll(async () => existsSync(output) || await dialog.isVisible(), { timeout: 30000 }).toBeTruthy()
    if (await dialog.isVisible()) {
      facts.preflight = await dialog.innerText()
      await dialog.getByRole('button', { name:'继续导出', exact:true }).click()
    }
    await expect.poll(() => existsSync(output) && statSync(output).size > 0, { timeout: 50000 }).toBeTruthy()
    mark('exported')
    await closeM20(b.app); app = undefined
    expect(archive()).toEqual(project)
  } catch (error) {
    facts.failure = String(error).slice(0,1400)
    save()
    await page?.screenshot({ path: join(directory, 'failure.png'), timeout: 3000, scale: 'css' }).catch(()=>{})
    throw error
  } finally { if (app) await closeM20(app) }
})

test('verify the exported workbook trial independently in an offline browser', async () => {
  test.skip(!process.env.GLX_TRIAL_RECEIPT || !process.env.GLX_WORKBOOK)
  const directory = process.env.GLX_TRIAL_RECEIPT!, original = process.env.GLX_WORKBOOK!
  const copy = join(directory, 'workspace', book), file = join(directory, 'workspace', filename), output = join(directory, 'offline.html')
  const evidence = JSON.parse(readFileSync(join(directory, 'evidence.json'), 'utf8'))
  const before = evidence.before
  const archive = () => openCourseProjectV10Archive(new Uint8Array(readFileSync(file))).project
  const project = archive(), readings = Object.values(project.instances).filter(r => r.tableLink?.kind === 'readout')
  const facts: any = { output, exportFileMs: statSync(output).mtimeMs - evidence.marks.export, started: Date.now() }
  const save = () => writeFileSync(join(directory, 'reader-evidence.json'), JSON.stringify(facts,null,2))
  try {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    try {
      const page = await browser.newPage({ viewport: { width:1366, height:768 }, offline:true })
      const issues: string[] = []
      page.on('pageerror', error => issues.push(error.message))
      page.on('request', request => { if (/^https?:/.test(request.url())) issues.push(request.url()) })
      const doc = page
      await doc.goto(pathToFileURL(output).href)
      const select = doc.getByRole('combobox', { name:label })
      await expect(select).toBeEnabled()
      const snapshots: any[] = []
      const observe = async (value: number) => {
        await expect(select).toHaveValue(String(value))
        const percent = ((18 + value) / 60 * 100).toFixed(1) + '%'
        const decision = value >= 24 ? '成行' : '暂缓'
        const cells = doc.locator('[data-table-cell-id]')
        await expect(cells).toHaveText(['班级', decision, '甲班', '90.0%', '乙班', (value / 40 * 100).toFixed(1) + '%', '合计', percent])
        const points = doc.locator('[data-chart-data-label]')
        await expect(points).toHaveText([90, value * 2.5, Number.parseFloat(percent)].map(String))
        const readouts = await Promise.all(readings.map(r => doc.locator('[data-compiled-node="' + r.id + '"]').innerText()))
        expect(readouts.sort()).toEqual([percent, decision].sort())
        snapshots.push({ value, cells: await cells.allTextContents(), labels: await points.allTextContents(), readouts })
      }
      await observe(23)
      for (const n of [24, 0, 40]) {
        await select.selectOption(String(n)); await observe(n)
        if (n === 24) await doc.screenshot({ path: join(directory, 'reader24.png') })
      }
      await doc.getByRole('button', { name:'恢复 23', exact:true }).click()
      await observe(23)
      await doc.screenshot({ path: join(directory, 'reader23.png') })
      facts.reader = { snapshots, issues }
      expect(issues).toEqual([])
    } finally { await browser.close() }
    expect(archive()).toEqual(project)
    expect(await workbook(original)).toEqual(before)
    expect(await workbook(copy)).toEqual(before)
    facts.unchanged = ['原工作簿及工作副本的输入和结果公式', '保存的 GLX 作者工程']
    facts.verified = Date.now()
  } catch (error) {
    facts.failure = String(error).slice(0,1400)
    throw error
  } finally { save() }
})
