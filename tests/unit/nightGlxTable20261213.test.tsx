// @vitest-environment node
import { CellSelection } from 'prosemirror-tables'
import { EditorState } from 'prosemirror-state'
import { expect, it } from 'vitest'
import { toEditorDocument } from '../../src/renderer/document/documentAdapter'
import { changeDocumentTableFromEditorState } from '../../src/renderer/document/documentTableEditorPort'
import { changeDocumentTable } from '../../src/renderer/document/documentTableCommands'
import { plainDocumentText } from '../../src/shared/document/content'
import { programSession } from '../helpers/glxProgramSession'
import { htmlTable, readTable, tableSource } from '../helpers/markdownTable'

it('merges only the selected body row under a separate header and saves the edited Markdown in GLX', async () => {
  const table = htmlTable('<tr><th>题目</th><th>答案</th></tr><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁</td></tr>')
  const source = tableSource(table)
  const h = await programSession({ 'index.html': '<p>表格</p>', 'table.md': source })
  const doc = toEditorDocument({ blocks: [table] })
  const cells: number[] = []
  doc.descendants((node, pos) => { if (node.type.name === 'table_cell') cells.push(pos) })
  const state = EditorState.create({ doc, selection: CellSelection.create(doc, cells[0], cells[1]) })
  const changed = changeDocumentTableFromEditorState(state, 'merge-cells').blocks[0]
  if (changed.type !== 'table') throw new Error('Expected table')
  await h.file('patch', { path: 'table.md', oldText: source, newText: tableSource(changed) })
  expect(h.owner.read().undoDepth).toBe(1)
  const saved = await h.save()
  const result = readTable(String(saved.files['table.md']))
  expect(result.merges).toEqual([{ rowIds: [table.rows[0]!.id], columnIds: table.columns.map(column => column.id) }])
  expect(result.columns.map(column => plainDocumentText(result.rows[0]!.cells[column.id]))).toEqual(['甲\n乙', ''])
  expect(result.rows[1]).toEqual(table.rows[1])
  expect(result.columns).toEqual(table.columns)
  expect((await h.history('undo')).files['table.md']).toBe(source)
})

it('joins only populated rich cells and keeps their formatting and formula after splitting', () => {
  const table = htmlTable('<tr><td></td><td></td></tr><tr><td></td><td></td></tr>')
  const [a, b] = table.columns
  const bold = { type: 'text' as const, text: '已知', style: { bold: true } }
  const math = { type: 'math' as const, formulaId: 'x', latex: 'x^2', accessibleText: 'x平方' }
  table.rows[0].cells[a.id] = { inlines: [bold] }
  table.rows[1].cells[b.id] = { inlines: [math] }
  const anchor = { rowId: table.rows[0].id, columnId: a.id }
  const head = { rowId: table.rows[1].id, columnId: b.id }
  const merged = changeDocumentTable(table, { anchor, head }, 'merge-cells')
  const split = changeDocumentTable(merged, { anchor, head: anchor }, 'split-cell')
  const contents = split.rows.flatMap(row => split.columns.map(column => row.cells[column.id]))
  expect(contents.map(plainDocumentText)).toEqual(['已知\nx平方', '', '', ''])
  expect(contents[0]!.inlines).toEqual([bold, { type: 'text', text: '\n' }, math])
})
