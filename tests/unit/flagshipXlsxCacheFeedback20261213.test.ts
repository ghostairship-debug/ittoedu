// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

function inspect(bytes: Uint8Array) {
  const inspection = inspectOfficeContent(bytes, 'xlsx')
  if (inspection.format !== 'xlsx') throw new Error('Expected XLSX')
  return inspection
}

it('reports cached Excel errors across formatting edits and clears the feedback after a formula repair', async () => {
  const sheet = '值班算台'
  const created = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{
    name: sheet, rows: [['=2*3', { formula: 'A1+1' }, { formula: 'B1+1' }]],
  }] })
  expect(created.calculation?.status).toBe('complete')
  expect(created.diagnostics).toEqual([])
  const initial = inspect(created.bytes)
  expect(initial.sheets[0].cells[0]).toMatchObject({ value: '=2*3' })
  expect(initial.sheets[0].cells[0].formula).toBeUndefined()
  expect(initial.diagnostics).toEqual([{ code: 'formula-cache-errors', message: expect.stringMatching(/2 .*值班算台!B1 #VALUE!.*值班算台!C1 #VALUE!/) }])

  const formatted = await applyOfficeContent(created.bytes, { operation: 'edit', format: 'xlsx',
    edits: [{ type: 'columnWidth', sheet, column: 1, width: 20 }] })
  expect(formatted.calculation).toBeUndefined()
  expect(inspect(formatted.bytes).diagnostics).toEqual(initial.diagnostics)
  const repaired = await applyOfficeContent(formatted.bytes, { operation: 'edit', format: 'xlsx',
    edits: [{ sheet, cell: 'A1', value: { formula: '2*3' } }] })
  const final = inspect(repaired.bytes)
  expect(final.sheets[0].cells.map(cell => cell.value)).toEqual([6, 7, 8])
  expect(final.diagnostics).toBeUndefined()
})

it('keeps a bounded error summary ahead of a large sheet and excludes text and non-formula errors', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('原表')
  sheet.addRow(['#VALUE!', { formula: '"#VALUE!"', result: '#VALUE!' }, { error: '#VALUE!' }])
  for (let i = 0; i < 100; i++) sheet.addRow(['数据'.repeat(60)])
  sheet.addRow(Array.from({ length: 4 }, () => ({ formula: '1/0', result: { error: '#DIV/0!' } })))
  const inspection = inspect(new Uint8Array(await workbook.xlsx.writeBuffer()))
  expect(inspection.diagnostics).toEqual([{ code: 'formula-cache-errors', message: expect.stringMatching(/4 .*原表!A102 #DIV\/0!/) }])
  expect(inspection.diagnostics![0].message).not.toContain('D102')
  const result = modelToolResult('office.inspect', { kind: 'read', data: { path: '原表.xlsx', inspection, writable: true } })
  expect(result).toMatchObject({ modelDelivery: { complete: false }, data: { inspection: { diagnostics: inspection.diagnostics } } })
})
