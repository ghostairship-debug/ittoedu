// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'

it('resolves sheet names without case sensitivity and preserves formula text through recalculation and reopening', async () => {
  const formulas = [
    'IFERROR(SUM(Data!A1:A2),0)', 'IFERROR(SUM(data!A1:A2),0)', 'B1*2',
    "SUM('dAtA'!$A$1:$A$2)", 'data!A1', '"DATA!A1"',
  ]
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[5], [10]] },
    { name: 'Totals', rows: [formulas.map(formula => ({ formula }))] },
  ] })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: 'Data', cell: 'A1', value: 9 }] })
  const dir = await mkdtemp(join(tmpdir(), 'xlsx-sheet-case-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'totals.xlsx')
  await writeFile(file, edited.bytes)
  const reopened = inspectOfficeContent(await readFile(file), 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  const cells = reopened.sheets[1].cells
  expect(cells.map(cell => cell.formula)).toEqual(formulas)
  expect(cells.map(cell => cell.value)).toEqual([19, 19, 38, 19, 9, 'DATA!A1'])
  expect(created.calculation?.values.map(cell => cell.value)).toEqual([15, 15, 30, 15, 5, 'DATA!A1'])
}, 20000)

it('calculates quoted sheet names containing ! without changing address text or exposing temporary names', async () => {
  const address = "'Sales!Data'!A1"
  const literal = "'Sales\\Data'!A1"
  const formulas = [
    "IFERROR('Sales!Data'!A1,0)", "IFERROR('sales!data'!A1,0)", 'A1*2',
    `INDIRECT("${address}")`, 'INDIRECT(A2)', 'SHEET("Sales!Data")', 'FORMULATEXT(B1)',
    `"${literal}"`, `"${address}"`,
  ]
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Sales!Data', rows: [[5]] },
    { name: 'Totals', rows: [formulas.map(formula => ({ formula })), [address]] },
  ] })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: 'Sales!Data', cell: 'A1', value: 9 }] })
  const { snapshot } = await projectEmbeddedWorkbook({ id: 'totals', bytes: edited.bytes, delivery: true })
  const expected = [9, 9, 18, 9, 9, 1, '=' + formulas[1], literal, address]
  expect(edited.calculation?.values.map(cell => cell.value)).toEqual(expected)
  for (const workbook of [inspectOfficeContent(edited.bytes, 'xlsx'), snapshot.inspection]) {
    if (workbook.format !== 'xlsx') throw new Error('Expected XLSX')
    expect(workbook.sheets[0].name).toBe('Sales!Data')
    const row = workbook.sheets[1].cells.slice(0, formulas.length)
    expect(row.map(cell => cell.formula)).toEqual(formulas)
    expect(row.map(cell => cell.value)).toEqual(expected)
  }
}, 20000)

it.each(['Scores', 'Scores!Year'])('uses the actual sheet for computed names and reference counts (%s)', async name => {
  const range = "'" + name + "'!A1:A2"
  const formulas = [
    'IFERROR(SHEET(A2&""),0)', 'SHEET(TRIM(A2))', 'SHEET(A2)', 'SHEET()', 'SHEETS()',
    'IFERROR(SHEETS(' + range + '),0)', 'IFERROR(SUM(' + range + ')/SHEETS(' + range + '),0)',
    'SHEETS(A2)', 'IFERROR(SHEET("Absent"),0)', 'IFERROR(SHEETS(42),0)',
    'IFERROR(SHEETS(Absent!A1),0)', 'IFERROR(SHEET(Absent!A1),0)',
  ]
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name, rows: [[50], [51]] },
    { name: 'Totals', rows: [formulas.map(formula => ({ formula })), [name]] },
  ] })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: name, cell: 'A1', value: 51 }] })
  const { snapshot } = await projectEmbeddedWorkbook({ id: 'sheets', bytes: edited.bytes, delivery: true })
  expect(edited.diagnostics).toEqual([])
  for (const bytes of [edited.bytes, snapshot.bytes]) {
    const view = inspectOfficeContent(bytes, 'xlsx')
    if (view.format !== 'xlsx') throw new Error('Expected XLSX')
    const row = view.sheets[1].cells.slice(0, formulas.length)
    expect(row.map(cell => cell.formula)).toEqual(formulas)
    expect(row.map(cell => cell.value)).toEqual([1, 1, 2, 2, 2, 1, 102, 1, 0, 0, 0, 0])
  }
}, 20000)

it('resolves dynamic sheet addresses without borrowing the current sheet for unknown names', async () => {
  const formulas = ['INDIRECT(A2)', 'INDIRECT(A3)', 'IFERROR(INDIRECT(A4),0)', 'INDIRECT(A5)',
    'INDIRECT("A1")', 'INDIRECT(A6,FALSE)', 'INDIRECT(A7)']
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [[5]] },
    { name: 'Totals', rows: [[75, ...formulas.map(formula => ({ formula }))],
      ["'data'!A1"], ['DATA!A1'], ['Absent!A1'], ["'Absent'!A1"], ['data!R1C1'], ['Data!A1']] },
  ] })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: 'Data', cell: 'A1', value: 9 }] })
  const { snapshot } = await projectEmbeddedWorkbook({ id: 'indirect', bytes: edited.bytes, delivery: true })
  for (const bytes of [edited.bytes, snapshot.bytes]) {
    const view = inspectOfficeContent(bytes, 'xlsx')
    if (view.format !== 'xlsx') throw new Error('Expected XLSX')
    const row = view.sheets[1].cells.slice(1, formulas.length + 1)
    expect(row.map(cell => cell.formula)).toEqual(formulas)
    expect(row.map(cell => cell.value)).toEqual([9, 9, 0, '#REF!', 75, 9, 9])
  }
}, 20000)

it('does not turn an unsupported multi-sheet reference into a single sheet count', async () => {
  const formulas = ["IFERROR(SHEETS('Jan:Mar'!A1),0)", 'SHEETS(Jan:Mar!A1)', 'A1*3', 'SHEETS()']
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Jan', rows: [[1]] }, { name: 'Mar', rows: [[3]] },
    { name: 'Totals', rows: [formulas.map(formula => ({ formula }))] },
  ] })
  expect(created.calculation?.status).toBe('partial')
  expect(created.diagnostics.some(item => item.code === 'formula-reference-not-supported')).toBe(true)
  const view = inspectOfficeContent(created.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(view.sheets[2].cells.map(cell => cell.value)).toEqual([null, null, null, 3])
}, 20000)
