// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { chartSettings, figureDefaults, figurePlacement, workbookGrid } from '../../src/renderer/glx/glxDataFigure'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

it('inserts a chart from the chosen workbook when another book already exposes the same sheet name', async () => {
  const path = 'a.xlsx', other = 'b.xlsx', sheet = 'Scores'
  const a = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: 'Other', rows: [[1]] }, { name: sheet, rows: [[85]] }] })
  const b = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [[98]] }] })
  const h = await glxOfficeSession({ [path]: a.bytes, [other]: b.bytes }, { links: [], publicCells: [
    { path, sheet: 'Other', cells: ['A1'] }, { path: other, sheet, cells: ['A1'] },
  ] })
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, figureDefaults([['A1']], false))
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'sources', changes: placed.sources, operations: placed.operations })
  const file = placed.sources[0].path
  const hit = { readingIds: ['reading-A1'], path: [] } as unknown as EditorHit
  expect(bindingAtPoint(h.snapshot(), file, hit)).toMatchObject({ sourcePath: path, sheet, range: 'A1' })
})

it('keeps the chart source when an earlier workbook publishes a same-named sheet later', async () => {
  const sheet = 'Scores', first = 'first.xlsx', chosen = 'chosen.xlsx'
  const a = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: 'Other', rows: [[1]] }, { name: sheet, rows: [[85]] }] })
  const b = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [[98]] }] })
  const h = await glxOfficeSession({ [first]: a.bytes, [chosen]: b.bytes }, { links: [], publicCells: [
    { path: first, sheet: 'Other', cells: ['A1'] }, { path: chosen, sheet, cells: ['A1'] },
  ] })
  const placed = figurePlacement(h.snapshot(), 'start', undefined, chosen, sheet, figureDefaults([['A1']], false))
  const run = (args: object) => operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, ...args })
  await run({ type: 'sources', changes: placed.sources, operations: placed.operations })
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path: first, sheet, cells: ['A1'] })
  await run({ type: 'bindings', bindings })
  const saved = await h.save(), file = placed.sources[0].path
  const config = chartSettings(saved.files[file] as string)!.value
  const js = workbookScript(await precomputeWorkbook(saved, workbook), file)
  const reader = Function('window', js + 'return window.workbook')({})
  expect(reader.sheet(sheet).cell('A1')).toBe(85)
  expect(reader.sheet(config.sheet, config.occurrence, config.figureId).cell('A1')).toBe(98)
  expect(js).not.toContain(chosen)
  const hit = { readingIds: ['reading-A1'], path: [] } as unknown as EditorHit
  const origin = bindingAtPoint(saved, file, hit)
  expect(origin).toMatchObject({ sourcePath: chosen, sheet, range: 'A1' })
  expect(saved.bindings.publicCells![origin!.index!].figureId).toBe(config.figureId)
})

it('inserts a chart from the selected cells after sorting without changing earlier public readings', async () => {
  const path = 'scores.xlsx', sheet = 'Scores'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 85], ['May', 98]] }] })
  const h = await glxOfficeSession({ [path]: bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['A2', 'B2', 'B3'] }],
  })
  await h.edit(path, [
    { type: 'sortRange', sheet, range: 'A1:B3', column: 2, direction: 'desc', header: true },
    { type: 'rangeStyle', sheet, range: 'A1:B1', style: { bold: true } },
  ])
  const { inspection } = await h.read(path)
  if (inspection?.format !== 'xlsx') throw new Error('Expected XLSX')
  const { grid, header } = workbookGrid(inspection.sheets[0], 'A2:B3')
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, { ...figureDefaults(grid, header), trial: true },
    { id: 'check', path, sheet, input: 'B3', outputs: ['B2'], minimum: 85, maximum: 86 })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'sources', changes: placed.sources, operations: placed.operations })
  const saved = await h.save()
  const file = placed.sources[0].path
  const config = chartSettings(saved.files[file] as string)!.value
  const readings = await precomputeWorkbook(saved, workbook)
  expect(readings.get(path)![0].cells).toEqual({ A2: 'Tom', B2: 85, B3: 98 })
  const chart = readings.pages!.get(file)!.get(path)![0]
  expect(config.grid.map(row => row.map(key => chart.cells[key]))).toEqual([['May', 98], ['Tom', 85]])
  expect(chart.series?.input).toBe(config.grid[1][1])
  expect(chart.series?.columns[config.grid[0][1]]).toEqual([98, 98])
  const hit = { readingIds: ['reading-' + config.grid[0][0]], path: [] } as unknown as EditorHit
  expect(bindingAtPoint(saved, file, hit)).toMatchObject({ sourcePath: path, sheet, range: 'A2' })
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  await page.setContent((await compileDelivery(saved, { workbook })).html)
  const frame = page.frameLocator('[data-block="' + placed.ids[0] + '"] iframe')
  const slider = frame.getByRole('slider')
  const label = frame.locator('.chart-tools span')
  expect(await label.textContent()).toBe('B3 = 85')
  expect(await slider.getAttribute('aria-label')).toBe('试算 B3')
  expect(await label.getAttribute('aria-describedby')).toBe('reading-B2')
  await slider.press('End')
  expect(await label.textContent()).toBe('B3 = 86')
  expect(await frame.locator('#reading-B2').textContent()).toBe('B3 86')
  expect(await frame.locator('#reading-B3').textContent()).toBe('B2 98')
  await frame.getByRole('button', { name: '恢复实报' }).click()
  expect(await label.textContent()).toBe('B3 = 85')

  await h.edit(path, [{ type: 'sortRange', sheet, range: 'A1:B3', column: 2, direction: 'asc', header: true }])
  await page.setContent((await compileDelivery(h.snapshot(), { workbook })).html)
  expect(await label.textContent()).toBe('B2 = 85')
}, 45000)

it('opens a real worksheet range as a live chart, reverses the origin, trials and restores the reported value offline', async () => {
  const path = '营收.xlsx', sheet = '本周'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['件数','收入'], [4, { formula: 'A2*3' }]] }] })
  const h = await glxOfficeSession({ [path]: bytes })
  const { inspection } = await h.read(path)
  if (inspection?.format !== 'xlsx') throw new Error('需要 Excel')
  const { grid, header } = workbookGrid(inspection.sheets[0], 'A1:B2')
  const value = { ...figureDefaults(grid, header), trial: true, threshold: '10' }
  const trial = { id: 'trial', sheet, path, input: 'A2', outputs: ['B2'], minimum: 1, maximum: 5, initial: 2 }
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, value, trial)
  const run = (args: object) => operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, ...args })
  await run({ type: 'sources', changes: placed.sources, operations: placed.operations })
  const graph = placed.ids[0], file = placed.sources[0].path
  const hit = { readingIds: ['reading-B2'], path: [] } as unknown as EditorHit
  expect(bindingAtPoint(h.snapshot(), file, hit)).toMatchObject({ mode: 'publicCells', sourcePath: path, sheet, range: 'B2' })
  const saved = await h.save()
  const code = (await compileDelivery(saved, { workbook })).html
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  await page.setContent(code)
  const chart = page.frameLocator('[data-block="' + graph + '"] iframe')
  expect(await chart.locator('svg text[aria-describedby=reading-B2]').textContent()).toBe('6')
  expect(await chart.locator('output').textContent()).toBe('尚未达到目标')
  await chart.getByRole('slider').press('End')
  expect(await chart.locator('svg text[aria-describedby=reading-B2]').textContent()).toBe('15')
  expect(await chart.locator('output').textContent()).toBe('达到目标')
  await chart.getByRole('button', { name: '恢复实报' }).click()
  expect(await chart.locator('svg text[aria-describedby=reading-B2]').textContent()).toBe('12')

  await run({ type: 'project', operations: [{ op: 'block.place', block: { id: 'book', path, pageId: 'start',
    frame: { x: 0, y: 0, w: 420, h: 250, z: 1 } } }] })
  const duplicate = (copies: string[]) => run({ type: 'project', operations: [{ op: 'block.copy',
    copies: copies.map(blockId => ({ blockId, newBlockId: blockId + '-' + copies.length })) }] })
  await duplicate([graph])
  await duplicate([graph, 'book'])
  const copy = (id: string) => h.snapshot().canvas.blocks.find(b => b.id === id)!.path
  const detached = copy(graph + '-1'), linked = copy(graph + '-2'), cloned = copy('book-2')
  expect(cloned).not.toBe(path)
  await h.edit(path, [{ sheet, cell: 'A2', value: 5 }])
  await h.edit(cloned, [{ sheet, cell: 'A2', value: 7 }])
  const readings = await precomputeWorkbook(h.snapshot(), workbook)
  const get = (path: string) => [...readings.pages!.get(path)!.values()][0][0]
  expect(get(detached).cells.B2).toBe(12)
  expect(get(detached).series?.columns.B2).toEqual([3, 6, 9, 12, 15])
  expect(get(file).cells.B2).toBe(15)
  expect(get(linked).cells.B2).toBe(21)
  const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
  await run({ type: 'bindings', bindings: { ...h.snapshot().bindings, ...data.frozenWorkbook } })
  await h.edit(path, [{ sheet, cell: 'A2', value: 1 }])
  const fixed = await precomputeWorkbook(await h.save('固定.glx'), workbook)
  expect(fixed.pages!.get(file)!.get(path)![0].cells.B2).toBe(15)
  expect(fixed.pages!.get(linked)!.get(cloned)![0].cells.B2).toBe(21)
}, 45000)
