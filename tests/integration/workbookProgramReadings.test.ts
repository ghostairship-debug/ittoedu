// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { applyLinkagePlan, planEmbeddedWorkbookEdit, planProgramWorkbook, planWorkbookUnbinding } from '../../src/core/office/linkage'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { compileDelivery } from '../../src/core/delivery'
import { glxOfficeSession, openReadings, workbook as adapter } from '../helpers/glxOfficeSession'
import { linkedWorkbook, program, reading } from '../helpers/workbookLinkage'

const sheet = '活动', path = 'originals/报名.xlsx'

async function workbook(place: string, trial = false) {
  const book = new ExcelJS.Workbook(), table = book.addWorksheet(sheet)
  table.addRow(['集合地点', place, 4, { formula: 'C1*2', result: -1 }, '隐藏名单'])
  table.getColumn('E').hidden = true
  if (trial) table.getCell('C1').dataValidation = { type: 'whole', operator: 'between', formulae: [1, 5] }
  return new Uint8Array(await book.xlsx.writeBuffer())
}

it('detaches only the chosen workbook, rejects ambiguous names and restores live readings on rebind', async () => {
  const { model, assetId } = await linkedWorkbook(await workbook('北门'), { sheet }, ['B1'], 'A1:D2')
  await expect(planProgramWorkbook(model, program, { name: '同名.xlsx', bytes: await workbook('码头') },
    'reader', { sheet }, ['B1'], run, true)).rejects.toThrow('重名表')
  const route = new ExcelJS.Workbook()
  route.addWorksheet('路线').getCell('B1').value = '码头'
  const both = applyLinkagePlan(model, await planProgramWorkbook(model, program,
    { name: '行程.xlsx', bytes: new Uint8Array(await route.xlsx.writeBuffer()) },
    'reader', { sheet: '路线' }, ['B1'], run, true)).snapshot
  const other = both.placements.reader.programs![1].assetId
  const frozen = applyLinkagePlan(both, planWorkbookUnbinding(both, program, 'grid', 'reader')).snapshot
  expect(frozen.placements.reader.programs).toHaveLength(1)
  const edited = applyLinkagePlan(frozen, (await planEmbeddedWorkbookEdit(frozen, { assetId: other }, {
    format: 'xlsx', edits: [{ sheet: '路线', cell: 'B1', value: '书亭' }],
  }, run)).edits).snapshot
  expect(JSON.parse(reading(edited).values).cells.B1).toBe('书亭')
  expect(JSON.parse(edited.placements.reader.workbookSnapshot!).cells.B1).toBe('北门')
  const rebound = applyLinkagePlan(edited, await planProgramWorkbook(edited, program, { assetId },
    'reader', { sheet }, ['D1'], run, true)).snapshot
  expect(rebound.placements.reader.workbookSnapshot).toBeUndefined()
  expect(JSON.parse(rebound.placements.reader.programs!.find(item => item.assetId === assetId)!.values).cells).toEqual({ D1: 8 })
})

it('publishes only declared readings, recalculates formulas and escapes text after GLX reopen', async () => {
  const scope = await glxOfficeSession({ [path]: await workbook('北门</script>') }, {
    links: [], publicCells: [{ path, sheet, cells: ['B1', 'C1', 'D1', 'B2'] }],
  })
  const saved = await scope.save()
  const web = await openReadings(saved), source = web.sheet(sheet)
  expect(source.cell('B1')).toBe('北门</script>')
  expect(source.cell('D1')).toBe(8)
  expect(source.cell('B2')).toBeNull()
  expect(() => source.cell('E1')).toThrow('未开放')
  const { html } = await compileDelivery(saved, { workbook: adapter })
  expect(html).not.toMatch(/隐藏名单|北门<\/script>/i)
  const script = /<script>([^]*?)<\/script>/.exec(html)![1]
  const page: { workbook?: typeof web } = {}
  Function('window', script)(page)
  expect(page.workbook?.sheet(sheet).cell('B1')).toBe('北门</script>')
})

it('keeps two visible sheets apart through rename and row insertion without leaking hidden names', async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet(sheet).getCell('B2').value = 52
  const hall = book.addWorksheet('Hall West')
  hall.getCell('B2').value = 106
  hall.getCell('D2').value = '内部数据'
  hall.getColumn('D').hidden = true
  const scope = await glxOfficeSession({ [path]: new Uint8Array(await book.xlsx.writeBuffer()) }, {
    links: [], publicCells: [sheet, 'Hall West'].map(name => ({ path, sheet: name, cells: ['B2'] })),
  })
  await scope.edit(path, [{ type: 'sheetRename', sheet: 'Hall West', name: '展厅' }])
  await scope.edit(path, [{ type: 'insertRows', sheet: '展厅', index: 2, count: 1 },
    { sheet: '展厅', cell: 'B2', value: 11 }, { sheet: '展厅', cell: 'B3', value: 108 }, { sheet, cell: 'B2', value: 53 }])
  const saved = await scope.save()
  expect(saved.bindings.publicCells?.[1]).toMatchObject({ sheet: '展厅', cells: ['B3'] })
  const web = await openReadings(saved)
  expect(web.sheet('Hall West').cell('$b$2')).toBe(108)
  expect(web.sheet(sheet).cell('B2')).toBe(53)
  expect(web.js).not.toContain('内部数据')
})

it('keeps independent trials alive and marks only unavailable readings with history and time', async () => {
  const { model, assetId } = await linkedWorkbook(await workbook('北门', true), { sheet }, ['C1', 'D1', 'B2'], 'A1:D2')
  model.placements.slider = { id: 'slider', html: '<main>试算</main>' }
  const runtime = { ...program, canBind: (id: string) => ['reader', 'slider'].includes(id) }
  let current = applyLinkagePlan(model, await planProgramWorkbook(model, runtime, { assetId },
    'slider', { sheet, input: 'C1', range: 'D1' }, [], run)).snapshot
  const binding = (id: string) => current.placements[id].programs![0]
  const at = binding('reader').calculatedAt?.D1
  expect(at).toMatch(/^\d{4}-/)
  const trialAt = binding('slider').calculatedAt?.trial
  async function update(cell: string, formula: string) {
    const plan = await planEmbeddedWorkbookEdit(current, 'grid', { format: 'xlsx', edits: [{ sheet, cell, value: { formula } }] }, run)
    current = applyLinkagePlan(current, plan.edits).snapshot
    return plan.snapshot
  }
  await update('K3', 'CELL("contents",C1)')
  expect(JSON.parse(binding('reader').values).cells.D1).toBe(8)
  expect(JSON.parse(binding('reader').values).cells.B2).toBeNull()
  expect(JSON.parse(binding('slider').values).columns.D1[2]).toBe('6')
  expect(binding('reader').calculatedAt?.D1).toBe(at)
  expect(binding('slider').calculatedAt?.trial).toBe(trialAt)
  const external = "'[1]Other sheet'!B3-C1"
  const failed = await update('D1', external)
  expect(failed.inspection.sheets[0].cells.find(cell => cell.cell === 'D1')).toMatchObject({ value: null, formula: external })
  expect(failed.diagnostics?.some(item => item.code === 'formula-reference-not-supported')).toBe(true)
  const report = JSON.parse(binding('reader').values)
  expect(report).toMatchObject({ pending: { D1: 8 }, cells: { C1: 4, B2: null } })
  expect(report.cells).not.toHaveProperty('D1')
  expect(report.error).toContain(at)
  const slider = JSON.parse(binding('slider').values)
  expect(slider).not.toHaveProperty('columns')
  expect(slider.lastTrial.columns.D1[3]).toBe('8')
  expect(slider.error).toContain(trialAt)
  expect(slider.error).toContain('试算待更新')
  expect(slider.error).toContain('历史结果不代表当前判断')
  expect(report.error).toContain('上次结果 8')
  expect(JSON.stringify([report, slider])).not.toContain('隐藏名单')
  expect(current.placements.slider.html).toBe(model.placements.slider.html)
  await update('D1', 'C1*3')
  expect(JSON.parse(binding('reader').values).cells.D1).toBe(12)
  expect(JSON.parse(binding('slider').values).columns.D1[2]).toBe('9')
  expect(binding('reader').calculatedAt?.D1).not.toBe(at)
}, 30000)

it('preserves a moved address and old value without making up time for a legacy reading', async () => {
  const { model } = await linkedWorkbook(await workbook('北门'), { sheet }, ['D1'], 'A1:D2')
  let current = model
  delete reading(current).calculatedAt
  current = applyLinkagePlan(current, (await planEmbeddedWorkbookEdit(current, 'grid', { format: 'xlsx', edits: [
    { type: 'insertRows', sheet, index: 1, count: 1 }, { sheet, cell: 'D2', value: { formula: '[1]Quota!A2' } },
  ] }, run)).edits).snapshot
  current = applyLinkagePlan(current, (await planEmbeddedWorkbookEdit(current, 'grid', { format: 'xlsx', edits: [
    { sheet, cell: 'B2', value: '南门' },
  ] }, run)).edits).snapshot
  const link = reading(current)
  const { error: notice } = JSON.parse(link.values)
  expect(notice).toMatch(/活动!D2（网页 活动!D1）\s*待更新/)
  expect(notice).toContain('上次结果 8，上次时间未记录')
  expect(link.calculatedAt).toBeUndefined()
}, 15000)
