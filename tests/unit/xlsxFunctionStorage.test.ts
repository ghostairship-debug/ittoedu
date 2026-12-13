import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'

function stored(bytes: Uint8Array) {
  const sheet = new OfficePackage(bytes).xml('xl/worksheets/sheet1.xml')
  return descendants(sheet, NS.sheet, 'f').map(node => node.textContent)
}

it('saves Excel-compatible rank calls on create and edit, including a dependent tied-rank result', async () => {
  const sheet = '成绩'
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: sheet, rows: [[19, { formula: '=rank.eq (A2,$A$1:$A$4,0)' }, { formula: 'IF(B1<=2,"晋级","止步")' }], [18], [18], [17]] },
  ] })
  expect(stored(created.bytes)).toEqual(['_xlfn.RANK.EQ(A2,$A$1:$A$4,0)', 'IF(B1<=2,"晋级","止步")'])
  const view = inspectOfficeContent(created.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(view.sheets[0].cells.find(cell => cell.cell === 'B1')).toMatchObject({ formula: 'RANK.EQ(A2,$A$1:$A$4,0)', value: 2 })
  expect(view.sheets[0].cells.find(cell => cell.cell === 'C1')?.value).toBe('晋级')
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { sheet, cell: 'B1', value: { formula: 'IFERROR(RANK.EQ(A4,$A$1:$A$4,0),0)' } },
  ] })
  expect(stored(edited.bytes)[0]).toBe('IFERROR(_xlfn.RANK.EQ(A4,$A$1:$A$4,0),0)')
  expect(edited.calculation?.values.map(cell => cell.value)).toEqual([4, '止步'])
})

it('encodes only real future-function calls and preserves existing prefixes and unrelated names', async () => {
  const bytes = await createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[
    { formula: 'IFNA(_xlfn.XLOOKUP (2,A1:A3,B1:B3),"RANK.EQ(""XLOOKUP("")")' },
    { formula: "SORT(FILTER('A''RANK.EQ('!A1:A3,B1:B3))" },
    { formula: 'WORKDAY.INTL(A1,1)+RANK(A1,A1:A3)+Tool.RANK.EQ(A1)+SUM(T[My RANK.EQ(])+A1 (B1)' },
  ]] }] })
  expect(stored(bytes)).toEqual([
    '_xlfn.IFNA(_xlfn.XLOOKUP(2,A1:A3,B1:B3),"RANK.EQ(""XLOOKUP("")")',
    "_xlfn._xlws.SORT(_xlfn._xlws.FILTER('A''RANK.EQ('!A1:A3,B1:B3))",
    'WORKDAY.INTL(A1,1)+RANK(A1,A1:A3)+Tool.RANK.EQ(A1)+SUM(T[My RANK.EQ(])+A1 (B1)',
  ])
})
