// @vitest-environment node
import { copyFile, mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { previewOfficeCopy } from '../../src/main/workbench/independentCourseCopy'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { authorizeWorkspaceFilesRoot } from '../../src/main/workbench/workspaceFilesDesktopService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { officePlacement, officeSlidePages, selectedSlides } from '../../src/renderer/glx/glxOfficePlacement'
import { changeTable, sourceTable } from '../../src/renderer/glx/glxTable'
import { independentTablePlacement } from '../../src/renderer/glx/glxTablePlacement'
import { glxOfficeReader } from '../fixtures/glxOfficeReader'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => profile.path, getAppPath: () => profile.path },
  dialog: {}, shell: {} }))

const edition = 'docs/creative-production/editions/2026-12-13/'
const book = '雾港夜报·值班算台.xlsx', slideFile = '雾港夜报·少了17班准点船.pptx', seats = '雾港夜报·听证席.docx'
const boxOffice = 'docs/creative-production/works/light-boundary/production/票房联动/'
const sales = '票房数据.xlsx', report = '晚场简报.docx', summary = '票房快报.pptx'
let browser: Browser, office: Awaited<ReturnType<typeof glxOfficeReader>>
beforeAll(async () => {
  browser = await launchTestChromium()
  office = await glxOfficeReader(browser)
}, 30_000)
afterAll(async () => { await browser?.close() })

async function offline(data: ProjectData) {
  const page = await browser.newPage({ offline: true })
  onTestFinished(async () => { await page.close() })
  page.setDefaultTimeout(5000)
  const { html } = await compileDelivery(data, { workbook, renderOffice: office.renderOffice })
  await page.setContent(html)
  const slot = (id: string) => page.locator('[data-block="' + id + '"]')
  const content = (id: string) => slot(id).frameLocator('iframe')
  const go = (id: string) => page.evaluate(id => Reflect.get(window, 'reader').go(id), id)
  return { page, slot, content, go }
}

async function workingCopy(files: Record<string, Uint8Array | string>, original?: string) {
  const h = await glxOfficeSession(files)
  if (original) {
    const source = modelToProjectData(await readGlxModel(original))
    source.manifest.projectId = h.snapshot().manifest.projectId
    Object.assign(source.files, files)
    await h.session.commit(source, h.session.revision)
  }
  const run = (command: object) => operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, ...command })
  const apply = (operations: object[]) => run({ type: 'project', operations })
  const place = (plan: { operations: object[]; sources: object[] }) => run({ type: 'sources',
    operations: plan.operations, changes: plan.sources })
  return { ...h, run, apply, place }
}

it('H02 H05 · separates three live spreadsheet views from an editable independent table after save and offline delivery', async () => {
  const h = await workingCopy({ [book]: await readFile(edition + book) })
  const sheet = '分线底账', range = 'A5:D8'
  const { inspection } = await h.read(book)
  if (inspection?.format !== 'xlsx') throw new Error('缺少值班算台')
  const views = officePlacement(h.snapshot(), book, 'start', undefined, undefined, [
    { format: 'xlsx', sheet, range }, { format: 'xlsx', sheet, range: 'C6:D7' },
    { format: 'xlsx', sheet: '调度桌', range: 'C5:E5' }], 'add')
  const cells = [5, 6, 7, 8].flatMap(row => [...'ABCD'].map(column => column + row))
  await h.apply([...views.operations, { op: 'workbook.publish', path: book, sheet, cells },
    { op: 'workbook.publish', path: book, sheet: '调度桌', cells: ['C5','D5','E5'] }])
  const [wide, narrow, other] = views.ids
  const original = h.snapshot().canvas.blocks.find(b => b.id === narrow)!
  await h.apply(officePlacement(h.snapshot(), book, 'start', undefined, original, [
    { format: 'xlsx', sheet, range: 'C6:D6' }], 'replace').operations)
  const { window } = new JSDOM()
  vi.stubGlobal('DOMParser', window.DOMParser)
  vi.stubGlobal('document', window.document)
  onTestFinished(() => { vi.unstubAllGlobals(); window.close() })
  const plan = independentTablePlacement(h.snapshot(), 'start', undefined, inspection, { format: 'xlsx', sheet, range })
  await h.place(plan)
  const path = plan.sources[0].path
  const step = (name: string, index = 0) => ({ name, index, id: '', className: '' })
  const { table, serialize } = sourceTable(h.snapshot().files[path] as string, [step('html'), step('body', 1), step('table')])
  const first = table.rows[0].cells[0]
  changeTable(table, first, '向右合并')
  changeTable(table, first, '拆分单元格')
  changeTable(table, first, '右侧插列')
  changeTable(table, first, '下方插行')
  changeTable(table, table.rows[1].cells[0], '删除行')
  first.style.fontWeight = '700'
  first.textContent = '月份'
  await h.run({ type: 'source', path, source: serialize() })
  await h.edit(book, [{ sheet, cell: 'C6', value: 181 }])
  const saved = await h.save()
  expect(Object.keys(saved.files).filter(k => k.endsWith('.xlsx'))).toEqual([book])
  const { slot, content } = await offline(saved)
  expect(await slot(wide).locator('td[title=C6]').textContent()).toBe('181')
  expect(await slot(wide).locator('td[title=C7]').textContent()).toBe('40')
  expect(await slot(narrow).locator('td').allTextContents()).toEqual(['181','200'])
  expect(await slot(other).locator('td[title=C5]').textContent()).toBe('140')
  const copy = content(plan.ids[0]).locator('table')
  expect(await copy.locator('tr').count()).toBe(4)
  expect(await copy.locator('tr').first().locator('td').count()).toBe(5)
  expect(await copy.locator('tr').first().locator('td').first().evaluate(td => [td.textContent, getComputedStyle(td).fontWeight])).toEqual(['月份','700'])
  expect(await copy.textContent()).toContain('180')
}, 45_000)

it('H03 H04 · interleaves the real slides with the matching HTML production and keeps references through reordering', async () => {
  const h = await workingCopy({ [slideFile]: await readFile(edition + slideFile), [seats]: await readFile(edition + seats) },
    'creative-reference/samples/雾港夜报·闭版前二十分钟.glx')
  const { inspection } = await h.read(slideFile)
  if (inspection?.format !== 'pptx') throw new Error('缺少演示文稿')
  const deck = officeSlidePages(h.snapshot(), slideFile, 'start', inspection, selectedSlides('1-11', inspection.slides))
  await h.place(deck)
  const third = h.snapshot().deck.pages[3].id
  const words = officePlacement(h.snapshot(), seats, 'start', undefined, undefined, [
    { format: 'docx', firstParagraph: 2, lastParagraph: 3 }, { format: 'docx', firstParagraph: 4, lastParagraph: 5 }], 'add')
  await h.apply([...words.operations, { op: 'page.move', pageId: third, index: 0 }])
  const slide = inspection.slides[2], shape = slide.shapes.find(s => s.text === '码头来电')!
  const target = { slide: slide.index, part: slide.part, partVersion: slide.partVersion, shapeId: shape.shapeId }
  await h.edit(slideFile, [{ ...target, type: 'transform', x: shape.frame!.x + 7, rotation: 6 },
    { ...target, text: '码头快讯' }])
  const saved = await h.save()
  expect(saved.deck.pages.map(page => page.id).slice(0, 2)).toEqual([third, 'start'])
  const slides = saved.canvas.blocks.filter(b => b.path === slideFile)
  expect(slides).toHaveLength(11)
  expect(slides.every(b => b.shared)).toBe(true)
  const data = inspectOfficeContent(saved.files[slideFile] as Uint8Array, 'pptx')
  if (data.format !== 'pptx') throw new Error('幻灯片丢失')
  expect(data.slides[2].shapes.find(s => s.shapeId === shape.shapeId)?.frame?.rotation).toBe(6)
  const { content, go } = await offline(projectDelivery(saved, { pageIds: [third, 'start', saved.deck.pages[2].id] }))
  const frame = content(slides.find(b => b.pageId === third)!.id).locator('svg')
  expect(await frame.textContent()).toContain('码头快讯')
  expect(await frame.textContent()).not.toContain('夜班编辑会')
  await go('start')
  const [first, second] = words.ids
  expect(await content(first).locator('body').innerText()).toContain('21:40')
  expect(await content(first).locator('body').innerText()).not.toContain('21:43')
  expect(await content(second).locator('body').innerText()).toContain('21:43')
  expect(await content(second).locator('body').innerText()).not.toContain('21:40')
  await go(saved.deck.pages[2].id)
  expect(await content(slides[0].id).locator('svg').textContent()).toContain('夜班编辑会')
}, 60_000)

it('H09 H10 · gives two pages different readings, keeps a frozen table and follows HTML and SVG expressions without replay', async () => {
  const chart = '班次.html', ticket = '门票.html', sheet = '晚场', routes = '分线底账'
  const h = await workingCopy({ [book]: await readFile(edition + book), [sales]: await readFile(boxOffice + sales),
    [chart]: `<svg width="230" height="30"><rect id="band" height="24"/></svg>
      <output id="income"></output><output id="joint"></output>
      <script>
        const route = workbook.sheet("分线底账"), sales = window.workbook.sheet("晚场")
        const mark = document.querySelector("#band"), total = sales.cell("C4")
        mark.setAttribute("width", route.cell("$C$6"))
        document.getElementById("income").textContent = "实收 " + total.toFixed(0) + " 元"
        document.getElementById("joint").textContent = sales.cell("A2") + route.cell("C6")
      </script>`,
    [ticket]: `<div id="sales"></div><script>
      document.querySelector("#sales").style.width = workbook.sheet("晚场").cell("B2") + "px"
    </script>` })
  const live = officePlacement(h.snapshot(), sales, 'start', undefined, undefined, [
    { format: 'xlsx', sheet, range: 'A2' }], 'add')
  await h.apply([...live.operations, ...[chart, ticket].map((path, i) => ({ op: 'block.place', block: { path, id: 'report' + i,
    pageId: 'start', frame: { x: 0, y: 160 * i, w: 480, h: 140, z: i + 1 } } })),
    { op: 'workbook.publish', path: sales, sheet, cells: ['A2'] },
    { op: 'workbook.publish', path: sales, sheet, cells: ['C4'], pages: [chart] },
    { op: 'workbook.publish', path: sales, sheet, cells: ['B2'], pages: [ticket] },
    { op: 'workbook.publish', path: book, sheet: routes, cells: ['C6'], pages: [chart] },
    { op: 'workbook.publish', path: book, sheet: routes, cells: ['D6'], pages: [ticket] }])
  const bindings = h.snapshot().bindings
  bindings.publicCells!.pop()
  bindings.trials = [{ id: 'tickets', path: sales, sheet, input: 'A2', outputs: ['C4'], minimum: 135, maximum: 137, pages: [chart] }]
  await h.run({ type: 'bindings', bindings })
  const reverse = (path: string, id: string, name: string) => bindingAtPoint(h.snapshot(), path,
    { path: [{ id, name, index: 0, className: '' }] } as EditorHit)
  expect(reverse(chart, 'income', 'output')).toMatchObject({ sourcePath: sales, sheet, range: 'C4' })
  expect(reverse(chart, 'band', 'rect')).toMatchObject({ sourcePath: book, sheet: routes, range: 'C6' })
  expect(reverse(ticket, 'sales', 'div')).toMatchObject({ sourcePath: sales, sheet, range: 'B2' })
  expect(reverse(chart, 'joint', 'output')).toBeUndefined()
  const { data } = await executeGlxOffice(h.session, 'office.inspect', { path: sales, freezeWorkbook: true }, { nativeEditor: true })
  await h.run({ type: 'bindings', bindings: { ...bindings, ...data.frozenWorkbook } })
  await h.edit(sales, [{ sheet, cell: 'A2', value: 140 }])
  await h.edit(book, [{ sheet: routes, cell: 'C6', value: 181 }])
  const saved = await h.save()
  const { slot, content } = await offline(saved)
  expect(await slot(live.ids[0]).locator('td[title=A2]').textContent()).toBe('135')
  const first = content('report0'), second = content('report1')
  expect(await first.locator('rect').getAttribute('width')).toBe('181')
  expect(await first.locator('#income').innerText()).toBe('实收 10800 元')
  expect(await second.locator('#sales').evaluate(mark => mark.style.width)).toBe('200px')
  expect(await first.locator('body').evaluate(() => Reflect.get(window, 'workbook').sheet('晚场').trial({ A2: 137 }).C4)).toBe(10960)
  expect(await second.locator('body').evaluate(() => typeof Reflect.get(window, 'workbook').sheet('晚场').trial)).toBe('undefined')
  await expect(first.locator('body').evaluate(() => Reflect.get(window, 'workbook').sheet('晚场').cell('B2'))).rejects.toThrow('未开放')
  await expect(second.locator('body').evaluate(() => Reflect.get(window, 'workbook').sheet('分线底账').cell('D6'))).rejects.toThrow('未开放')
}, 45_000)

it('H11 · adopts the five original box-office fields together, undoes and reopens with the original workbook removed', async () => {
  const h = await workingCopy({ [report]: await readFile(boxOffice + report), [summary]: await readFile(boxOffice + summary) })
  profile.path = join(h.root, 'profile')
  const directory = join(h.root, '剧场')
  await mkdir(join(directory, '票房联动'), { recursive: true })
  const external = join(directory, '票房联动', sales)
  await copyFile(boxOffice + sales, external)
  await authorizeWorkspaceFilesRoot(directory)
  await h.apply([report, summary].map((path, i) => ({ op: 'block.place', block: { path, id: 'piece' + i,
    pageId: 'start', frame: { x: i * 640, y: 0, w: 640, h: 540, z: i + 1 } } })))
  await h.save('剧场/交班.glx')
  const preview = await previewOfficeCopy(h.host, h.documentId, h.epoch, directory)
  expect(preview.skipped).toEqual([])
  expect(preview.groups.map(g => g.consumers.map(c => c.count).sort())).toEqual([[1], [2,2]])
  expect(preview.groups[1].refresh).toBe(true)
  expect(preview.groups[1].consumers.flatMap(row => row.locations).join(' ')).toMatch(/136.*135/)
  await h.run({ type: 'embed-office-links', directory, selected: preview.groups.map(group => group.id) })
  const embedded = h.snapshot()
  expect(embedded.bindings.links).toHaveLength(5)
  expect(inspectOfficeFields(embedded.files[report] as Uint8Array).paragraphs[2].text).toContain('135')
  const undone = await h.history('undo')
  expect(undone.bindings.links).toHaveLength(0)
  expect(inspectOfficeFields(undone.files[report] as Uint8Array).fields).toHaveLength(2)
  expect(inspectOfficeFields(undone.files[summary] as Uint8Array).fields).toHaveLength(3)
  await h.history('redo')
  await rename(external, external + '.off')
  const books = Object.keys(embedded.files).filter(name => name.endsWith('.xlsx'))
  expect(books).toHaveLength(1)
  const [internal] = books
  await h.edit(internal, [{ sheet: '晚场', cell: 'A2', value: 150 }])
  const saved = await h.save('剧场/带走.glx')
  expect(saved.bindings.links).toHaveLength(5)
  const { content } = await offline(saved)
  expect(await content('piece0').locator('body').innerText()).toContain('已售 150 张')
  expect(await content('piece1').locator('svg').textContent()).toContain('12000')
}, 45_000)
