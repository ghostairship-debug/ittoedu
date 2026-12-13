// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { planXlsxAutoFill } from '../../src/renderer/documentFiles/office/xlsxAutoFill'
import { rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'

function cellsOf(bytes: Uint8Array) {
  const book = inspectOfficeContent(bytes, 'xlsx')
  if (book.format !== 'xlsx') throw new Error('Expected XLSX')
  return new Map(book.sheets[0].cells.map(cell => [cell.cell, cell]))
}

it('continues numeric drag fill after resetting the source format to General', async () => {
  const sheet = 'Data'
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [[1], [3]] }] })
  const reset = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeStyle', sheet, range: 'A1:A2', style: { numberFormat: '0.00' } },
    { type: 'rangeStyle', sheet, range: 'A1:A2', style: { numberFormat: 'General' } },
  ] })
  const cells = cellsOf(reset.bytes)
  const plan = planXlsxAutoFill(rangeBetween('A1', 'A4'), 'down', ref => cells.get(ref)!, rangeBetween('A1', 'A2'))
  const saved = await applyOfficeContent(reset.bytes, { format: 'xlsx', operation: 'edit',
    edits: plan.edits.map(edit => ({ sheet, ...edit })) })
  const reopened = cellsOf(saved.bytes)
  expect(['A1', 'A2', 'A3', 'A4'].map(ref => reopened.get(ref)?.value)).toEqual([1, 3, 5, 7])
})
