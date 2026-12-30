// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, openReadings, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', sheet = 'Scores', page = 'scores.html'
const sort = { type: 'sortRange', sheet, range: 'A1:B3', column: 2, direction: 'desc', header: true }

async function scores() {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 85], ['May', 98]] }] })
  const html = '<span id="tom">85</span><output></output><script>' +
    'const s = window.workbook.sheet("Scores");' +
    'document.querySelector("output").textContent = [s.cell("B2"), s.trial({B2:86}).B2, s.restore().B2].join("/")</script>'
  return glxOfficeSession({ [path]: bytes, [page]: html }, {
    links: [{ id: 'tom', from: { path, sheet, field: 'B2' }, to: { path: page, field: 'tom' } }],
    publicCells: [{ path, sheet, cells: ['B2'] }],
    trials: [{ path, sheet, id: 'trial', input: 'B2', minimum: 85, maximum: 86, outputs: ['B2'] }],
  })
}

it('keeps the same student for a sort alone and a sort with styling through save, reopen and offline delivery', async () => {
  const h = await scores()
  await h.edit(path, [sort])
  expect(h.snapshot().bindings.links[0].from.field).toBe('B3')
  expect((await openReadings(h.snapshot())).sheet(sheet).cell('B2')).toBe(85)
  await h.history('undo')
  const { call } = await h.gateway()
  await call(path)
  await call(path, { edits: [sort, { type: 'rangeStyle', sheet, range: 'A1:B1', style: { bold: true } }] })
  const { inspection } = await h.read(path)
  if (inspection?.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(inspection.sheets[0].cells.map(cell => cell.value)).toEqual(['Student', 'Score', 'May', 98, 'Tom', 85])
  const saved = await h.save()
  expect(saved.bindings.links[0].from.field).toBe('B3')
  expect(saved.bindings.publicCells?.[0]).toMatchObject({ cells: ['B3'], aliases: { B3: 'B2' } })
  expect(saved.bindings.trials?.[0]).toMatchObject({ input: 'B3', outputs: ['B3'], aliases: { B3: 'B2' } })
  const { html } = await compileDelivery(projectDelivery(saved, { programPath: page }), { workbook })
  const file = join(h.root, 'delivery.html')
  await writeFile(file, html)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const reader = await browser.newPage({ offline: true })
  await reader.goto(pathToFileURL(file).href)
  expect(await reader.locator('#tom').textContent()).toBe('85')
  expect(await reader.locator('output').textContent()).toBe('85/86/85')
}, 30000)

it('tracks sort permutations across a replacement and later structural edits in execution order', async () => {
  const h = await scores()
  await h.edit(path, [
    { ...sort, direction: 'asc' }, sort,
    { type: 'replaceText', sheets: [sheet], oldText: 'Student', text: 'Name' },
    { type: 'insertRows', sheet, index: 2, count: 1 },
    { type: 'sheetRename', sheet, name: 'Final' },
  ])
  const project = h.snapshot()
  expect(project.bindings.workbookMoves?.[0].edits.map(edit => edit.type)).toEqual(['rowPermutation', 'insertRows', 'sheetRename'])
  expect(project.bindings.links[0].from).toMatchObject({ sheet: 'Final', field: 'B4' })
  expect((await openReadings(project)).sheet(sheet).cell('B2')).toBe(85)
}, 20000)
