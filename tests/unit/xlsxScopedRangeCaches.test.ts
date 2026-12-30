// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

it('reopens scoped names and whole-axis references with their own calculated values and original spelling', async () => {
  const formulas = [
    'SUM(Totals!ReportRange)', 'SUM(ReportRange)', "SUM('totals'!reportrange)", 'A1*2',
    'ROWS(Data!1:Data!2)', 'COLUMNS(Data!A:Data!D)', "IFERROR(COLUMNS('Data'!$A:'Data'!$D),0)",
    'IFERROR(ROWS(Data!$1:Data!$2),0)', 'FORMULATEXT(A1)', 'FORMULATEXT(F1)', '"Totals!ReportRange"',
    'SUM(INDIRECT(A2))', 'SUM(INDIRECT("ReportRange"))', 'Totals!LocalTotal',
  ]
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[1], [2]] },
    { name: 'Totals', rows: [[51, { formula: 'SUM(ReportRange)' }, { formula: 'SUM(INDIRECT("ReportRange"))' }], [52]] },
    { name: 'Report', rows: [formulas.map(formula => ({ formula })), ['Totals!ReportRange']] },
  ] })
  const pkg = new OfficePackage(created.bytes), xml = pkg.xml(pkg.main())
  const names = children(xml.documentElement, NS.sheet, 'definedNames')[0] ?? xml.createElementNS(NS.sheet, 'definedNames')
  xml.documentElement.insertBefore(names, children(xml.documentElement, NS.sheet, 'calcPr')[0] ?? null)
  for (const tab of ['Data', 'Totals']) {
    const name = names.appendChild(xml.createElementNS(NS.sheet, 'definedName'))
    name.setAttribute('name', 'ReportRange')
    if (tab === 'Totals') name.setAttribute('localSheetId', '1')
    name.textContent = tab + '!$A$1:' + tab + '!$A$2'
  }
  const total = names.appendChild(xml.createElementNS(NS.sheet, 'definedName'))
  total.setAttribute('name', 'LocalTotal')
  total.setAttribute('localSheetId', '1')
  total.textContent = '$A$1+$A$2'
  pkg.write(pkg.main())
  const result = await applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: 'Totals', cell: 'A1', value: 50 }] })
  const view = inspectOfficeContent(result.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(result.diagnostics).toEqual([])
  expect(result.calculation?.status).toBe('complete')
  expect(view.sheets[1].cells.filter(c => c.formula).map(c => c.value)).toEqual([102, 102])
  const row = view.sheets[2].cells.filter(c => c.formula)
  expect(row.map(c => c.formula)).toEqual(formulas)
  expect(row.map(c => c.value)).toEqual([102, 3, 102, 204, 2, 4, 4, 2,
    '=SUM(Totals!ReportRange)', '=COLUMNS(Data!A:Data!D)', 'Totals!ReportRange', 102, 3, 102])
  const reopened = new OfficePackage(result.bytes)
  const saved = children(reopened.xml(reopened.main()).documentElement, NS.sheet, 'definedNames')[0]
  expect(children(saved, NS.sheet, 'definedName').map(name => name.textContent))
    .toEqual(['Data!$A$1:Data!$A$2', 'Totals!$A$1:Totals!$A$2', '$A$1+$A$2'])
}, 20000)
