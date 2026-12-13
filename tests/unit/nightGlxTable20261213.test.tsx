// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TABLE_DEFINITION } from '../../src/components/table/adapters'
import { createTableContentData } from '../../src/components/table/content'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { editTableData } from '../../src/components/table/edit'
import { TableComponentEditor } from '../../src/components/table/editor'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform'
import { plainDocumentText } from '../../src/shared/document/content'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'

afterEach(cleanup)

it('merges the selected body row when a separate column header precedes it', async () => {
  const table = createTableContentData({ rows: [['甲', '乙'], ['丙', '丁']] })
  table.columns[0]!.header = { inlines: [{ type: 'text', text: '题目' }] }
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'merge', revision: 0, title: '表格',
    definitions: { [TABLE_DEFINITION.id]: TABLE_DEFINITION },
    instances: { table: { id: 'table', definitionId: TABLE_DEFINITION.id, data: table } },
    surfaces: [{ id: 'flow', kind: 'flow', title: '表格', childIds: ['table'] }], global: { underlay: [], overlay: [] }, assets: {} })
  const onEdit = vi.fn((_edit: ComponentEdit) => {})
  const ui = render(<TableComponentEditor instanceId="table" data={table} onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  fireEvent.click(ui.getByLabelText('选择单元格 2,1'))
  fireEvent.click(ui.getByLabelText('选择单元格 2,2'), { shiftKey: true })
  await act(async () => { fireEvent.click(ui.getByText('合并所选区域')) })
  expect(onEdit).toHaveBeenCalledTimes(1)
  const changed = applyComponentOperation(project, captureComponentOperation(project, [onEdit.mock.calls[0]![0]]))
  const opened = openCourseProjectV10Archive(createCourseProjectV10Archive({ project: changed, resources: { assets: {}, components: {} } }))
  const result = parseTableData(opened.project.instances.table!.data)
  expect(result.merges).toEqual([{ rowIds: [table.rows[0]!.id], columnIds: table.columns.map(column => column.id) }])
  expect(result.rows[0]!.cells.map(cell => cell.text)).toEqual(['甲\n乙', ''])
  expect(result.rows[1]).toEqual(table.rows[1])
  expect(result.columns).toEqual(table.columns)
})

it('joins only populated rich cells and keeps their formatting and formula after splitting', () => {
  const table = createTableContentData({ rows: [['', ''], ['', '']] })
  const bold = { type: 'text' as const, text: '已知', style: { bold: true } }
  const math = { type: 'math' as const, formulaId: 'eq', latex: 'x^2', accessibleText: 'x平方' }
  const first = table.rows[0]!.cells[0]!, last = table.rows[1]!.cells[1]!
  table.rows[0]!.cells[0] = { id: first.id, columnId: first.columnId, content: { inlines: [bold] } }
  table.rows[1]!.cells[1] = { id: last.id, columnId: last.columnId, content: { inlines: [math] } }
  const merged = editTableData(table, { kind: 'merge', region: {
    rowIds: table.rows.map(row => row.id), columnIds: table.columns.map(column => column.id),
  } })
  const split = editTableData(merged, { kind: 'split', rowId: table.rows[0]!.id, columnId: first.columnId })
  const contents = split.rows.flatMap(row => row.cells.map(tableCellContent))
  expect(contents.map(plainDocumentText)).toEqual(['已知\nx平方', '', '', ''])
  expect(contents[0]!.inlines).toEqual([bold, { type: 'text', text: '\n' }, math])
})
