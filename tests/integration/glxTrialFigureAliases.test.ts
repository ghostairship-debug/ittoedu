// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { precomputeWorkbook } from '../../src/core/delivery/workbook'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { chartSettings, figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', sheet = 'Scores'
const trial = { id: 'test', path, sheet, input: 'B2', outputs: ['C2'], minimum: 20, maximum: 21 }

async function sortedScores() {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Input', 'Output'], ['Tom', 12, 14], ['May', 21, 23]] }] })
  const h = await glxOfficeSession({ [path]: bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2', 'C2', 'B3', 'C3'] }],
  })
  await h.edit(path, [
    { type: 'sortRange', sheet, range: 'A1:C3', column: 2, direction: 'desc', header: true },
    { sheet, cell: 'C2', value: { formula: 'B2+2' } },
  ])
  return h
}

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
