import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { shiftFormulaReferences } from '../../src/main/workbench/office/xlsxFormulaReferences'
import { fillRange, rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'

async function namedWorkbook() {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[1, { formula: 'SUM($A1:YTD1)' }], [2], [3], [4]] },
    { name: 'Summary', rows: [[{ formula: 'SUM(Data!$A$1:YTD1)' }]] },
  ] })
  const pkg = new OfficePackage(initial.bytes), xml = pkg.xml(pkg.main())
  const names = children(xml.documentElement, NS.sheet, 'definedNames')[0] ?? xml.createElementNS(NS.sheet, 'definedNames')
  xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null)
  const name = xml.createElementNS(NS.sheet, 'definedName')
  name.setAttribute('name', 'YTD1')
  name.textContent = 'Data!$A$4'
  names.appendChild(name)
  pkg.write(pkg.main())
  return pkg.save()
}

it('copies a mixed range in a workbook without freezing its relative cell endpoint', async () => {
  const result = await applyOfficeContent(await namedWorkbook(), { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'B1', targetSheet: 'Data', targetCell: 'B2', sourceVersion: 'original' },
  ] })
  const view = inspectOfficeContent(result.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(view.sheets[0].cells.filter(cell => cell.formula)).toMatchObject([
    { cell: 'B1', formula: 'SUM($A1:YTD1)', value: 10 }, { cell: 'B2', formula: 'SUM($A2:YTD1)', value: 9 },
  ])
})

it('moves addresses and the name definition on insertion without changing the name itself', async () => {
  const result = await applyOfficeContent(await namedWorkbook(), { format: 'xlsx', operation: 'edit', edits: [
    { type: 'insertRows', sheet: 'Data', index: 1, count: 1 },
  ] })
  const view = inspectOfficeContent(result.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  const pkg = new OfficePackage(result.bytes)
  const names = children(pkg.xml(pkg.main()).documentElement, NS.sheet, 'definedNames')[0]
  expect(children(names, NS.sheet, 'definedName')[0].textContent).toBe('Data!$A$5')
  expect(view.sheets[0].cells.find(cell => cell.formula)).toMatchObject({ formula: 'SUM($A2:YTD1)', value: 10 })
  expect(view.sheets[1].cells[0]).toMatchObject({ formula: 'SUM(Data!$A$2:YTD1)', value: 10 })
})

it('fills the cell on either side of a name while preserving spacing, strings and valid whole-column ranges', () => {
  const formula = `SUM(YTD1 : A$1, 'Other Sheet'!$A1:YTD1, A1048577:B1, C:$F)&"YTD1:A1"`
  expect(fillRange(rangeBetween('D2', 'E2'), 'right', () => ({ formula }))).toEqual([
    { cell: 'E2', value: { formula: `SUM(YTD1 : B$1, 'Other Sheet'!$A1:YTD1, A1048577:C1, D:$F)&"YTD1:A1"` } },
  ])
})

it('keeps regular range contraction separate from deleting the only cell operand of a name range', () => {
  const change = { sheet: 'Data', axis: 'row', index: 1, count: 1, deleting: true } as const
  expect(shiftFormulaReferences('SUM(A1:A3,A1:YTD1,YTD1:A2,Other!A1:YTD1)', 'Data', change))
    .toBe('SUM(A1:A2,#REF!:YTD1,YTD1:A1,Other!A1:YTD1)')
  expect(shiftFormulaReferences("SUM('Data'!$A$2:YTD1,Data!A1:A3,YTD1:A2)", 'Other', change))
    .toBe("SUM('Data'!$A$1:YTD1,Data!A1:A2,YTD1:A2)")
})
