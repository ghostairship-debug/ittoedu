// @vitest-environment node
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFieldsOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { OfficeFieldEdit, OfficeTableTarget } from '../../src/shared/workbench/officeFields'

const source = { path: '数据/报名.xlsx', sheet: '汇总', mode: 'live' } as const
const values = [['年级', '人数', '比例'], ['初一', '25', '50%'], ['初二', '30', '60%']]
function range(target: OfficeTableTarget): Extract<OfficeFieldEdit, { type: 'bindRange' }> {
  return { type: 'bindRange', target, source, preview: false, adoptedVersion: 'v1',
    rows: values.map((row, r) => row.map((value, c) => ({ cell: 'ABC'[c] + (r + 1), value }))) }
}

it('keeps Word grid positions when skipping merged cells, multiple paragraphs, missing readings and overflows', async () => {
  const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'table', rows: [['合并', '', '标签'], ['保留', '第二行\n内容', '']] },
    { type: 'paragraph', text: '正文不变' },
  ] })
  const merged = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 0, columnCount: 2 },
  ] })
  const edit = range({ format: 'docx', table: 0, row: 0, column: 0 })
  edit.rows[1][0] = { cell: 'A2', reason: '来源隐藏' }
  const preview = applyOfficeFields(merged.bytes, { ...edit, preview: true })
  expect(preview.changed).toBe(false)
  expect(preview.inspection.fields).toHaveLength(0)
  expect(preview.range!.some(cell => cell.fieldId)).toBe(false)
  expect(preview.range!.map(cell => cell.reason)).toEqual([
    expect.stringContaining('合并'), expect.stringContaining('合并'), undefined,
    '来源隐藏', expect.stringContaining('多'), undefined,
    expect.stringContaining('超出'), expect.stringContaining('超出'), expect.stringContaining('超出'),
  ])
  const applied = applyOfficeFields(merged.bytes, edit)
  expect(applied.range!.filter(cell => cell.fieldId).map(cell => cell.cell)).toEqual(['C1', 'C2'])
  expect(inspectOfficeFields(applied.bytes).fields).toMatchObject([
    { source: { cell: 'C1' }, value: '比例' }, { source: { cell: 'C2' }, value: '50%' },
  ])
  const word = inspectOfficeContent(applied.bytes, 'docx')
  if (word.format !== 'docx') throw new Error('Expected Word')
  expect(word.tables[0][1]).toEqual(['保留', '第二行\n内容', '50%'])
  expect(word.paragraphs.at(-1)!.text).toBe('正文不变')
})

it('binds a 3×3 PowerPoint range from a selected interior cell through the worker and refreshes independent fields', async () => {
  const deck = new PptxGenJS()
  deck.addSlide().addTable([[{ text: '其他页' }]])
  deck.addSlide().addTable([['保留', '', '', ''], ['标题', '旧值', '', '比例'], ['甲', '', '', ''], ['乙', '', '', '']]
    .map(row => row.map(text => ({ text }))))
  const original = await deck.write({ outputType: 'uint8array' })
  if (!(original instanceof Uint8Array)) throw new Error('Expected PPTX')
  const ppt = inspectOfficeContent(original, 'pptx')
  if (ppt.format !== 'pptx') throw new Error('Expected PPTX')
  const { part, shapes } = ppt.slides[1], shapeId = shapes[0].shapeId
  const edit = range({ format: 'pptx', part, shapeId, row: 1, column: 1 })
  const preview = await applyOfficeFieldsOffThread(original, { ...edit, preview: true })
  expect(preview.changed).toBe(false)
  expect(preview.range![0]).toEqual({ row: 1, column: 1, before: '旧值', cell: 'A1', value: '年级' })
  expect(preview.range!.at(-1)).toEqual({ row: 3, column: 3, before: '', cell: 'C3', value: '60%' })
  const result = await applyOfficeFieldsOffThread(original, edit)
  const fields = inspectOfficeFields(result.bytes).fields
  expect(fields).toHaveLength(9)
  expect(fields.map(field => field.id)).toEqual(result.range!.map(cell => cell.fieldId))
  expect(fields.map(field => field.value)).toEqual(values.flat())
  expect(fields[4]).toMatchObject({ source: { ...source, cell: 'B2' }, adoptedVersion: 'v1', conflict: false })
  const current = inspectOfficeContent(result.bytes, 'pptx')
  if (current.format !== 'pptx') throw new Error('Expected PPTX')
  const manual = await applyOfficeContent(result.bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'tableCell', slide: 1, part, partVersion: current.slides[1].partVersion, shapeId, row: 2, column: 2, text: '人工确认' },
  ] })
  const retry = applyOfficeFields(manual.bytes, edit)
  expect(retry.changed).toBe(false)
  expect(retry.range![0].reason).toContain('已有关联')
  expect(retry.range![4]).toMatchObject({ before: '人工确认', reason: expect.stringContaining('手动') })
  const refreshed = applyOfficeFields(manual.bytes, { type: 'refresh', values: { [fields[4].id]: '27', [fields[8].id]: '61%' } })
  expect(refreshed.conflicts).toEqual([fields[4].id])
  const reopened = inspectOfficeContent(refreshed.bytes, 'pptx')
  if (reopened.format !== 'pptx') throw new Error('Expected PPTX')
  expect(reopened.slides[0].shapes[0].cells).toEqual([['其他页']])
  expect(reopened.slides[1].shapes[0].cells).toEqual([
    ['保留', '', '', ''], ['标题', '年级', '人数', '比例'], ['甲', '初一', '人工确认', '50%'], ['乙', '初二', '30', '61%'],
  ])
})
