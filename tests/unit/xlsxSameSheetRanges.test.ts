// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

it('reopens repeated sheet qualifiers in formulas and names without clearing unrelated caches', async () => {
  const formulas = ['SUM(ReportRange)', 'B1*2', 'A1+A2', 'SUM(Data!A1:Data!A2)',
    "SUM(data!$A$1:'Data'!$A$2)", 'FORMULATEXT(E1)', 'SUM(A1:Totals!A2)', '"Data!A1:Data!A2"']
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[5], [2]] },
    { name: 'Totals', rows: [[51, ...formulas.map(formula => ({ formula }))], [52]] },
  ] })
  const pkg = new OfficePackage(created.bytes), xml = pkg.xml(pkg.main())
  const names = children(xml.documentElement, NS.sheet, 'definedNames')[0] ?? xml.createElementNS(NS.sheet, 'definedNames')
  xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null)
  const name = names.appendChild(xml.createElementNS(NS.sheet, 'definedName'))
  name.setAttribute('name', 'ReportRange')
  name.textContent = 'Data!$A$1:Data!$A$2'
  pkg.write(pkg.main())
  const edited = await applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: 'Data', cell: 'A1', value: 1 }] })
  expect(edited.diagnostics).toEqual([])
  const view = inspectOfficeContent(edited.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  const row = view.sheets[1].cells.slice(1, 1 + formulas.length)
  expect(row.map(cell => cell.formula)).toEqual(formulas)
  expect(row.map(cell => cell.value)).toEqual([3, 6, 103, 3, 3, '=SUM(Data!A1:Data!A2)', 103, 'Data!A1:Data!A2'])
}, 20000)

it('still leaves cross-sheet endpoints and 3-D sheet spans uncalculated alongside valid ranges', async () => {
  const formulas = ['SUM(Jan!A1:Jan!A2)', 'SUM(Jan!A1:Mar!A2)', "SUM('Jan'!A1:'Mar'!A2)",
    'IFERROR(SHEETS(Jan:Mar!A1),0)', "SHEETS('Jan:Mar'!A1)", 'B1*2', 'A1*2']
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Jan', rows: [[1], [2]] }, { name: 'Mar', rows: [[3], [4]] },
    { name: 'Totals', rows: [formulas.map(formula => ({ formula }))] },
  ] })
  expect(created.calculation?.status).toBe('partial')
  const view = inspectOfficeContent(created.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  const row = view.sheets[2].cells
  expect(row.map(cell => cell.formula)).toEqual(formulas)
  expect(row.map(cell => cell.value)).toEqual([3, null, null, null, null, null, 6])
}, 20000)
