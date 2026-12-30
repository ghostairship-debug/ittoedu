// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { freezeTrial, precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { chartSettings, figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', sheet = 'Scores'
const trial = { id: 'test', path, sheet, input: 'B2', outputs: ['C2'], minimum: 20, maximum: 21 }

async function sortedScores(page?: string) {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Input', 'Output'], ['Tom', 12, 14], ['May', 21, 23]] }] })
  const h = await glxOfficeSession({ [path]: bytes, ...(page && { [page]: '<p>试算</p>' }) }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2', 'C2', 'B3', 'C3'], ...(page && { pages: [page] }) }],
  })
  await h.edit(path, [
    { type: 'sortRange', sheet, range: 'A1:C3', column: 2, direction: 'desc', header: true },
    { sheet, cell: 'C2', value: { formula: 'B2+2' } },
  ])
  return h
}

it('restores the selected sorted record when the readings and trial share only one page', async () => {
  const file = 'trial.html'
  const h = await sortedScores(file)
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [{ ...trial, pages: [file] }] } })
  const sheets = await precomputeWorkbook(await h.save(), workbook)
  expect(workbookScript(sheets)).toBe('')
  const reader = Function('window', workbookScript(sheets, file) + 'return window.workbook')({}).sheet(sheet)
  expect(reader.initial).toBe(21)
  expect(reader.original).toBe(21)
  expect(reader.trial({ [reader.input]: 20 })).toEqual({ C3: 22 })
  expect(reader.restore()).toEqual({ B3: 21, C3: 23 })
}, 20000)

it('keeps the global reading when a chart reuses its script key for another cell', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 12], ['May', 21]] }] })
  const h = await glxOfficeSession({ [path]: bytes }, { links: [], publicCells: [{ path, sheet, cells: ['B2'] }] })
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, figureDefaults([['B2']], false))
  const run = (args: object) => operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, ...args })
  await run({ type: 'sources', changes: placed.sources, operations: placed.operations })
  const bindings = h.snapshot().bindings, file = placed.sources[0].path
  const row = bindings.publicCells!.find(item => item.pages?.includes(file))!
  // The chart keeps its HTML key when the source is changed in the binding dialog.
  row.cells = ['B3']
  row.aliases = { B3: 'B2' }
  await run({ type: 'bindings', bindings })
  const saved = await h.save()
  const config = chartSettings(saved.files[file] as string)!.value
  const sheets = await precomputeWorkbook(saved, workbook)
  const reader = Function('window', workbookScript(sheets, file) + 'return window.workbook')({})
  const chart = reader.sheet(config.sheet, config.occurrence, config.figureId)
  expect(chart.cell('B2')).toBe(21)
  expect(chart.addresses.B2).toBe('B3')
  expect(reader.sheet(sheet).cell('B2')).toBe(12)
  expect(sheets.pages!.get(file)!.get(path)![0].placement.cells).toEqual({ B2: 12, B3: 21 })
  await compileDelivery(saved, { workbook })
}, 20000)

it('restores only the published cells of a trial when a chart shares keys with a global range', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score', 'Result'], ['Tom', 2, 4], ['May', 37, { formula: 'B3+5' }]] }] })
  const h = await glxOfficeSession({ [path]: bytes, 'chart.html': '<main>Chart</main>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['B2', 'C2'] },
      { path, sheet, cells: ['B3', 'C3'], figureId: 'chart', aliases: { B3: 'B2', C3: 'C2' } },
    ],
  })
  const config = { ...trial, input: 'B3', outputs: ['C3'], minimum: 36, maximum: 37 }
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [config] } })
  const saved = await h.save()
  const api = async () => Function('window', workbookScript(await precomputeWorkbook(saved, workbook)) + 'return window.workbook')({})
  const reader = await api()
  expect(reader.sheet(sheet).cell('B2')).toBe(2)
  expect(reader.sheet(sheet, 0, 'chart').cell('B2')).toBe(37)
  for (const figure of [undefined, 'chart']) {
    const view = reader.sheet(sheet, 0, figure)
    expect(view.original).toBe(37)
    expect(view.initial).toBe(37)
    expect(view.trial({ B2: 36 })).toEqual({ C2: 41 })
    expect(view.restore()).toEqual({ B2: 37, C2: 42 })
  }
  const frozen = await freezeTrial(saved, path, config.id, workbook)
  expect(frozen.cells).toEqual({ B2: 37, C2: 42 })
  saved.bindings.publicCells![1].pages = ['chart.html']
  const other = (await api()).sheet(sheet)
  expect(other.original).toBeUndefined()
  expect(other.restore()).toEqual({})
}, 20000)

async function insertTrial(h: Awaited<ReturnType<typeof sortedScores>>) {
  const project = h.snapshot()
  const placed = figurePlacement(project, 'start', undefined, path, sheet,
    { ...figureDefaults([['B2', 'C2']], false), trial: true }, project.bindings.trials![0])
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'sources', changes: placed.sources, operations: placed.operations })
  return { saved: await h.save(), file: placed.sources[0].path, id: placed.ids[0] }
}

it('keeps a manually configured trial and its later chart on the selected record after sorting', async () => {
  const h = await sortedScores()
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const manual = h.snapshot()
  const { saved, file, id } = await insertTrial(h)
  const [input, output] = chartSettings(saved.files[file] as string)!.value.grid[0]
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  await page.setContent((await compileDelivery(saved, { workbook })).html)
  const frame = page.frameLocator('[data-block="' + id + '"] iframe')
  const slider = frame.getByRole('slider')
  const display = () => Promise.all([frame.locator('.chart-tools span').textContent(),
    frame.locator('#reading-' + input).textContent(), frame.locator('#reading-' + output).textContent()])
  expect(await display()).toEqual(['B2 = 21', 'B2 21', 'C2 23'])
  await slider.press('Home')
  expect(await display()).toEqual(['B2 = 20', 'B2 20', 'C2 22'])
  await frame.getByRole('button', { name: '恢复实报' }).press('Enter')
  expect(await display()).toEqual(['B2 = 21', 'B2 21', 'C2 23'])
  expect(manual.bindings.trials).toEqual([{ ...trial, aliases: { B2: 'B3', C2: 'C3' } }])
}, 45000)

it('repairs a saved trial without script keys on insertion while keeping the original global readings', async () => {
  const h = await sortedScores()
  const legacy = await glxOfficeSession({ [path]: h.bytes(path) }, { ...h.snapshot().bindings, trials: [trial] })
  const { saved, file } = await insertTrial(legacy)
  const readings = await precomputeWorkbook(saved, workbook)
  const global = readings.get(path)![0]
  expect(global.cells).toEqual({ B2: 12, C2: 14, B3: 21, C3: 23 })
  expect(global.series?.input).toBe('B3')
  expect(global.series?.columns.C3[0]).toBe(22)
  expect(readings.pages!.get(file)!.get(path)![0].series).toEqual(global.series)
  expect(saved.bindings.trials).toEqual([{ ...trial, aliases: { B2: 'B3', C2: 'C3' } }])
}, 45000)
