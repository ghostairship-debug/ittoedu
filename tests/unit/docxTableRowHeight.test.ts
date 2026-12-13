// @vitest-environment node
import { expect, it } from 'vitest'
import { officeEditContentSchema } from '../../src/shared/workbench/officeFiles'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

function inspectTable(bytes: Uint8Array) {
  const inspection = inspectOfficeContent(bytes, 'docx')
  if (inspection.format !== 'docx' || inspection.body?.[0].type !== 'table') throw new Error('Expected Word table')
  return { table: inspection.body[0], text: inspection.tables }
}

it('changes one row minimum and restores automatic height without altering the text, adjacent fixed row or column sizing', async () => {
  const created = await applyOfficeContent(undefined, { operation: 'create', format: 'docx', page: {}, blocks: [{
    type: 'table', rows: [['演员', '依据'], ['小鹿', ''], ['狐狸', '']], minRowHeightsMm: [0, 37, 37],
  }] })
  const initial = await applyOfficeContent(created.bytes, { operation: 'edit', format: 'docx', edits: [
    { type: 'tableCellStyle', table: 0, row: 2, column: 0, height: 20, heightRule: 'exact' },
  ] })
  const before = inspectTable(initial.bytes)
  expect(before.table.minRowHeightsMm![1]).toBeCloseTo(37, 1)
  const resize = (bytes: Uint8Array, minHeightMm: number) => {
    const request = officeEditContentSchema.parse({ format: 'docx', edits: [{ type: 'tableRowHeight', table: 0, row: 1, minHeightMm }] })
    return applyOfficeContent(bytes, { ...request, operation: 'edit' })
  }
  const edited = await resize(initial.bytes, 17), after = inspectTable(edited.bytes)
  expect(after.table.minRowHeightsMm).toEqual([0, 17, null])
  expect(after.table.cellProperties![1][1]).toMatchObject({ heightRule: 'atLeast', height: 17 })
  expect(after.table.cellProperties![2]).toEqual(before.table.cellProperties![2])
  expect(after.table.columnSizing).toEqual(before.table.columnSizing)
  const reset = inspectTable((await resize(edited.bytes, 0)).bytes)
  expect(reset.table.minRowHeightsMm).toEqual([0, 0, null])
  expect(reset.table.cellProperties![1][0].heightRule).toBeUndefined()
  expect(reset.text).toEqual(before.text)
})
