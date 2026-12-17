// @vitest-environment node
import { expect, it } from 'vitest'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { embeddedOfficeRequestSchema, type EmbeddedOfficeFieldEdit } from '../../src/shared/workbench/embeddedOffice'
import type { OfficeTableTarget } from '../../src/shared/workbench/officeFields'

it.each(['docx', 'pptx'] as const)('previews and writes only available internal %s table fields, retaining the original external link', async format => {
  const rows = [['班级', '人数', '实报'], ['甲', '原关联', ''], ['乙', '保留', '待填']]
  const original = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'table', rows }] }
    : { format, operation: 'create', slides: [{ title: '报名', table: { rows } }] })
  const doc = inspectOfficeContent(original.bytes, format)
  const target: OfficeTableTarget = doc.format === 'pptx'
    ? { format: 'pptx', part: doc.slides[0].part, shapeId: doc.slides[0].shapes.find(s => s.kind === 'table')!.shapeId, row: 1, column: 1 }
    : { format: 'docx', table: 0, row: 1, column: 1 }
  const paragraphId = inspectOfficeFields(original.bytes).paragraphs.find(p => p.text === '原关联')!.id
  const linked = applyOfficeFields(original.bytes, { type: 'bind', paragraphId, start: 0, text: '原关联', value: '20',
    source: { path: '其他.xlsx', sheet: '统计', cell: 'B1', mode: 'manual' } })
  const request = (bytes: Uint8Array, fieldEdit?: EmbeddedOfficeFieldEdit) => embeddedOffice(
    embeddedOfficeRequestSchema.parse({ id: 'notice', format, bytes, fieldEdit }))
  const edit: EmbeddedOfficeFieldEdit = { type: 'bindRange', target, rows: [
    [{ cell: 'A1', value: '11' }, { cell: 'B1', value: '18' }, { cell: 'C1', value: '越界' }],
    [{ cell: 'A2', reason: '来源空白' }, { cell: 'B2', value: '23' }, { cell: 'C2', value: '越界' }],
  ] }
  const preview = await request(linked.bytes, { ...edit, preview: true })
  expect(preview.fieldInfo!.fields).toEqual(linked.inspection.fields)
  expect(preview.fieldInfo!.range!.map(item => item.reason ?? item.before)).toEqual([
    expect.stringContaining('已有关联'), '', expect.stringContaining('超出'), '来源空白', '待填', expect.stringContaining('超出'),
  ])
  expect(preview.fieldInfo!.range!.some(item => item.fieldId)).toBe(false)
  const committed = await request(preview.bytes, edit)
  const accepted = committed.fieldInfo!.range!.filter(item => item.fieldId)
  expect(accepted.map(item => item.cell)).toEqual(['B1', 'B2'])
  expect(inspectOfficeFields(committed.bytes).fields).toEqual(linked.inspection.fields)
  const reopened = await request(committed.bytes)
  const internal = reopened.fieldInfo!.fields.filter(f => !f.source)
  expect(internal.map(field => field.id)).toEqual(accepted.map(item => item.fieldId))
  expect(internal.map(field => field.lastValue)).toEqual(['18', '23'])
  if (format === 'pptx') expect(internal[1].tableCell).toEqual({ row: 2, column: 2 })
  const refreshed = await request(reopened.bytes, { type: 'refresh', values: { [internal[1].id]: '24' } })
  const output = refreshed.inspection
  const table = output.format === 'docx' ? output.tables[0] : output.slides[0].shapes.find(s => s.kind === 'table')!.cells
  expect(table).toEqual([rows[0], ['甲', '20', '18'], ['乙', '保留', '24']])
})
