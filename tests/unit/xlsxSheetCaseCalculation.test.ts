// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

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
