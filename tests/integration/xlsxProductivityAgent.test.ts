// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { bindOfficeCardEdit } from '../../src/main/workbench/execution/officeCardScope'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { mergeOfficeContent } from '../../src/main/workbench/office/officeDraftMerge'
import { findXlsxMatches, type SheetEdit } from '../../src/shared/workbench/xlsxProductivity'

const summary = { type: 'crossSummary', sheet: '明细', range: 'A1:C5', groupColumn: 1, splitColumn: 2, valueColumn: 3, method: 'sum' } as const
const replace = { type: 'replaceText' as const, sheets: 'all' as const, oldText: 'a.[', text: '=$&', exact: true }
const edit = (bytes: Uint8Array, ...edits: SheetEdit[]) => applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits })
function read(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'xlsx')
  if (result.format !== 'xlsx') throw new Error('Expected XLSX')
  return result.sheets.map(sheet => ({ name: sheet.name, cells: Object.fromEntries(sheet.cells.map(cell => [cell.cell, cell])) }))
}
async function source() {
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: '明细', rows: [['区域', '类别', '金额', '备注'], ['A.[', '甲', 10, '旧备注'], ['a.[', '乙', 4], ['A.[', '甲', 77], ['南', '甲', 6]] },
    { name: '交叉汇总', rows: [['a.[', 'A.[', 'a.[副本', 12]] },
  ] })
  return (await edit(book.bytes, { type: 'rowHidden', sheet: '明细', row: 4, hidden: true },
    { type: 'columnHidden', sheet: '交叉汇总', column: 2, hidden: true })).bytes
}

it('applies agent workbook operations as one undoable draft, merges a manual note and reopens the saved workbook', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xlsx-agent-'))
  try {
    const filename = path.join(root, 'book.xlsx')
    await fs.writeFile(filename, await source())
    const host = new DocumentHostService(path.join(root, 'owner'))
    const office = new OfficeFileService(host), agent = new AgentFileService(host)
    const binding = await office.bindWorking(filename, true)
    const context = { runId: 'xlsx-agent', workspaceRoot: root, permission: 'workspace' as const }
    const scoped = await agent.executeOffice({ ...context, runId: 'read-only', permission: 'read-only' }, 'office.inspect', {
      path: 'book.xlsx', find: { text: 'a.[', sheets: ['交叉汇总'], areas: ['B1:D1'] },
    }, 'search')
    expect(scoped.data).toMatchObject({ writable: false, matches: [{ sheet: '交叉汇总', cell: 'C1', text: 'a.[副本', replaceable: true }] })
    const found = await agent.executeOffice(context, 'office.inspect', { path: 'book.xlsx', find: { text: replace.oldText, exact: true } }, 'read')
    expect(found.data).not.toHaveProperty('inspection')
    expect(found.data).toMatchObject({ binding: { fileVersion: binding.fileVersion }, matches: [
      { sheet: '明细', cell: 'A2', text: 'A.[', replaceable: true },
      { sheet: '明细', cell: 'A3', text: 'a.[', replaceable: true },
      { sheet: '交叉汇总', cell: 'A1', text: 'a.[', replaceable: true },
    ] })
    await office.edit(binding, { format: 'xlsx', operation: 'edit', edits: [{ sheet: '明细', cell: 'D2', value: '人工备注' }] }, { actor: 'human' })
    const outcome = await agent.executeOffice(context, 'office.edit', {
      path: 'book.xlsx', content: { format: 'xlsx', edits: [replace, summary] },
    }, 'replace-and-report')
    expect(outcome.data).toMatchObject({ applied: true, saved: false, status: 'draft' })
    expect(read(await fs.readFile(filename))).toHaveLength(2)
    const undone = await office.moveHistory(await office.bindWorking(filename), 'undo')
    const before = read(await office.readWorking(undone.binding))
    expect(before).toHaveLength(2)
    expect(before[0].cells).toMatchObject({ A2: { value: 'A.[' }, D2: { value: '人工备注' } })
    const redone = await office.moveHistory(undone.binding, 'redo')
    await office.saveWorking(redone.binding)
    const [data, old, report] = read(await fs.readFile(filename))
    expect(data.cells).toMatchObject({ A2: { value: '=$&' }, A3: { value: '=$&' }, A4: { value: 'A.[' }, D2: { value: '人工备注' } })
    expect(old.cells).toMatchObject({ A1: { value: '=$&' }, B1: { value: 'A.[' }, C1: { value: 'a.[副本' }, D1: { value: 12 } })
    expect(report.name).toBe('交叉汇总 2')
    expect(report.cells).toMatchObject({ A1: { value: '区域', style: { bold: true } }, B1: { value: '甲' }, C1: { value: '乙' },
      A2: { value: '=$&' }, B2: { value: 10 }, C2: { value: 4 }, A3: { value: '南' }, B3: { value: 6 } })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('detects concurrent changes to visible summary values or replacement targets while ignoring hidden rows', async () => {
  const original = await source(), proposed = await edit(original, summary)
  const changed = await edit(original, { sheet: '明细', cell: 'C2', value: 88 })
  await expect(mergeOfficeContent(original, proposed, changed.bytes)).rejects.toThrow(/明细!A1:C5.*汇总结果/)
  const hidden = await edit(original, { sheet: '明细', cell: 'C4', value: 88 })
  const merged = read((await mergeOfficeContent(original, proposed, hidden.bytes)).bytes)
  expect(merged[0].cells.C4.value).toBe(88)
  expect(merged[2].cells.B2.value).toBe(10)
  const revealed = await edit(original, { type: 'rowHidden', sheet: '明细', row: 4, hidden: false })
  const replacement = await edit(original, replace)
  await expect(mergeOfficeContent(original, replacement, revealed.bytes)).rejects.toThrow('替换目标')
  const reordered = await edit(original, { type: 'sheetMove', sheet: '交叉汇总', index: 0 })
  const after = read((await mergeOfficeContent(original, replacement, reordered.bytes)).bytes)
  expect(after[0]).toMatchObject({ name: '交叉汇总', cells: { A1: { value: '=$&' } } })
})

it('respects disjoint card areas and rejects writes outside the selected sheet or into a new sheet', async () => {
  const target = { path: 'book.xlsx', bindingVersion: 1, fileVersion: 'original',
    selection: { format: 'xlsx' as const, sheet: '明细', ranges: ['A2', 'A5'] } }
  const scoped = { ...replace, sheets: ['明细'], areas: ['A2', 'A5'] }
  const bind = (input: SheetEdit) => bindOfficeCardEdit(target, { name: 'office.edit', input: {
    path: target.path, onlySelection: true, content: { format: 'xlsx', edits: [input] },
  } })
  expect(() => bind(scoped)).not.toThrow()
  expect(() => bind({ ...scoped, areas: ['A2:A5'] })).toThrow('超出')
  expect(() => bind({ ...scoped, sheets: 'all' })).toThrow('超出')
  expect(() => bind(summary)).toThrow('超出')
  const updated = await edit(await source(), scoped)
  expect(read(updated.bytes)[0].cells).toMatchObject({ A2: { value: '=$&' }, A3: { value: 'a.[' } })
})

it('uses recalculated formulas after preceding writes and never replaces formula results as text', async () => {
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
    name: '明细', rows: [['区域', '类别', '金额', '基数'], [{ formula: '"A.["' }, '甲', { formula: 'D2*2' }, 2]],
  }] })
  const result = await edit(book.bytes, { sheet: '明细', cell: 'D2', value: 17 }, replace, summary)
  const [data, report] = read(result.bytes)
  expect(data.cells.A2).toMatchObject({ value: 'A.[', formula: '"A.["' })
  expect(report.cells).toMatchObject({ A2: { value: 'A.[' }, B2: { value: 34 } })
})

it('excludes hidden and veryHidden imported worksheets from search, replacement and summary sources', async () => {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  for (const state of ['visible', 'hidden', 'veryHidden'] as const) {
    const sheet = workbook.addWorksheet(state, { state })
    sheet.addRows([['地区', '类别', '金额'], ['a.[', '甲', 8]])
  }
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
  const inspection = inspectOfficeContent(bytes, 'xlsx')
  if (inspection.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(inspection.sheets.map(sheet => sheet.state)).toEqual([undefined, 'hidden', 'veryHidden'])
  expect(findXlsxMatches(inspection.sheets, { text: replace.oldText })).toEqual([
    { sheet: 'visible', cell: 'A2', text: 'a.[', replaceable: true },
  ])
  const result = await edit(bytes, replace)
  expect(read(result.bytes).map(sheet => sheet.cells.A2.value)).toEqual(['=$&', 'a.[', 'a.['])
  for (const sheet of ['hidden', 'veryHidden'])
    await expect(edit(bytes, { ...summary, sheet })).rejects.toThrow('可见工作表')
  await expect(edit(bytes, { type: 'columnHidden', sheet: 'visible', column: 3, hidden: true },
    { ...summary, sheet: 'visible' })).rejects.toThrow('汇总列')
})

it('recalculates stale external formula caches before a standalone summary takes its snapshot', async () => {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Main').addRows([['地区', '金额'], ['南', { formula: '1+1', result: 900 }]])
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
  expect(read(bytes)[0].cells.B2.value).toBe(900)
  const result = await edit(bytes, { type: 'crossSummary', sheet: 'Main', range: 'A1:B2', groupColumn: 1, valueColumn: 2, method: 'sum' })
  expect(result.calculation?.status).toBe('complete')
  const [source, report] = read(result.bytes)
  expect(source.cells.B2).toMatchObject({ formula: '1+1', value: 2 })
  expect(report.cells.B2.value).toBe(2)
})
