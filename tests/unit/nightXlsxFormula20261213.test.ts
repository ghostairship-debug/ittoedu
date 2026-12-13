import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { shiftFormulaReferences } from '../../src/main/workbench/office/xlsxFormulaReferences'
import { fillRange, rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'

it('keeps a sheet label intact when it qualifies a name or a deleted cell', () => {
  const change = { sheet: '汇总', axis: 'column', index: 1, count: 1, deleting: false } as const
  expect(shiftFormulaReferences("'A1 预算'!Total+'A1 预算'!#REF!+A1", '汇总', change))
    .toBe("'A1 预算'!Total+'A1 预算'!#REF!+B1")
  expect(shiftFormulaReferences("A1+'OFFSET(A1)'!A1+LOG10", '汇总', change))
    .toBe("B1+'OFFSET(A1)'!A1+LOH10")
  expect(() => shiftFormulaReferences("'[Book.xlsx]A1 预算'!B2", '汇总', change)).toThrow('外部')
  expect(() => shiftFormulaReferences("SUM('Jan:Mar'!B2)", '汇总', change)).toThrow('三维')
  expect(() => shiftFormulaReferences("SUM('A1 预算'!A1,{1,2})", '汇总', change)).toThrow('数组')
})

it('rebases a quoted sheet reference containing braces without treating the label as an array', async () => {
  const sheet = '预算 {A1}'
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: sheet, rows: [[7], [13]] },
    { name: '汇总', rows: [[{ formula: `'${sheet}'!$A$2` }]] },
  ] })
  const result = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'deleteRows', sheet, index: 1, count: 1 },
  ] })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[1].cells[0]).toMatchObject({ formula: `'${sheet}'!$A$1`, value: 13 })
})

it('preserves a function separated from its arguments by whitespace', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[100, { formula: 'LOG10 (A1)' }]] },
  ] })
  const original = inspectOfficeContent(initial.bytes, 'xlsx')
  if (original.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(original.sheets[0].cells[1]).toMatchObject({ formula: 'LOG10 (A1)', value: 2 })
  const result = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'insertColumns', sheet: 'Data', index: 1, count: 1 },
  ] })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[0].cells[1]).toMatchObject({ formula: 'LOG10 (B1)', value: 2 })
})

it('copies a formula with a spaced function call and recalculates both cells on reopen', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[100, { formula: 'LOG10 (A1)' }], [1000]] },
  ] })
  const result = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'B1', targetSheet: 'Data', targetCell: 'B2', sourceVersion: 'original' },
  ] })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[0].cells.filter(cell => cell.formula)).toMatchObject([
    { cell: 'B1', formula: 'LOG10 (A1)', value: 2 }, { cell: 'B2', formula: 'LOG10 (A2)', value: 3 },
  ])
})

it('fills only genuine references in expressions with strings, quoted sheets and spaced whole columns', () => {
  const formula = `LOG10 (A1)+SUM('Lee''s "A1"'!A : $C)+$A1+LOG10&"A1"`
  expect(fillRange(rangeBetween('D1', 'E1'), 'right', () => ({ formula }))).toEqual([
    { cell: 'E1', value: { formula: `LOG10 (B1)+SUM('Lee''s "A1"'!B : $C)+$A1+LOH10&"A1"` } },
  ])
})

it.each(['copy', 'insert'])('keeps both endpoints of an intersection on %s and reopen', async operation => {
  const formula = 'SUM(A1:C2 (A1:A2,C1:C2))'
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[1, 2, 3, 4, { formula }], [5, 6, 7, 8]] },
  ] })
  const result = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    operation === 'copy'
      ? { type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'E1', targetSheet: 'Data', targetCell: 'F1', sourceVersion: 'original' }
      : { type: 'insertColumns', sheet: 'Data', index: 1, count: 1 },
  ] })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[0].cells.find(cell => cell.cell === 'F1')?.formula).toBe('SUM(B1:D2 (B1:B2,D1:D2))')
})

it('distinguishes a function call from a single-cell intersection', () => {
  const change = { sheet: 'Data', axis: 'column', index: 1, count: 1, deleting: false } as const
  expect(shiftFormulaReferences('log10 (A1)+SUM(A1 (A1:B2))+SUM($A1 (A1:B2))+SUM(Data!LOG10 (A1:B2))', 'Data', change))
    .toBe('log10 (B1)+SUM(B1 (B1:C2))+SUM($B1 (B1:C2))+SUM(Data!LOH10 (B1:C2))')
})
