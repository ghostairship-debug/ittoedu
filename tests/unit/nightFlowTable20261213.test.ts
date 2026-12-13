import { EditorState, TextSelection, type Selection } from 'prosemirror-state'
import { CellSelection, tableEditing } from 'prosemirror-tables'
import { expect, it, vi } from 'vitest'
import { fromEditorDocument, toEditorDocument } from '../../src/renderer/document/documentAdapter'
import type { DocumentTableCommand } from '../../src/renderer/document/documentTableCommands'
import { changeDocumentTableFromEditorState, resolveDocumentTableEditorTarget } from '../../src/renderer/document/documentTableEditorPort'
import { restoreDocumentTableSelection } from '../../src/renderer/document/documentTableSelectionRestore'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import type { FlowTableBlock } from '../../src/shared/courseProjectTypes'
import { emptyDocumentResources } from '../../src/shared/document/resources'

const text = (value: string) => ({ inlines: [{ type: 'text' as const, text: value }] })
const table: FlowTableBlock = {
  id: 't', type: 'table', columns: [{ id: 'a', header: text('甲') }, { id: 'b', header: text('乙') }],
  rows: [{ id: 'r1', cells: { a: text('一'), b: text('原有内容') } }, { id: 'r2', cells: { a: text('二'), b: text('😀ABC') } }],
}
const doc = toEditorDocument({ blocks: [table] })
function at(key: string) {
  let pos = -1
  doc.descendants((node, offset) => { if (node.type.spec.tableRole && node.firstChild?.attrs.key === key) pos = offset })
  if (pos < 0) throw new Error(key)
  return pos
}
const body = at('cell:["r2","b"]'), header = at('column:b')

function tableTransaction(state: EditorState, command: DocumentTableCommand) {
  const target = resolveDocumentTableEditorTarget(state)!
  const next = changeDocumentTableFromEditorState(state, command, () => 'new')
  const tr = state.tr.replaceWith(0, state.doc.content.size, toEditorDocument(next).content)
  return restoreDocumentTableSelection(tr, { ...target, previousTable: table, wasCellSelection: state.selection instanceof CellSelection }, next)
}

function apply(selection: Selection, command: DocumentTableCommand) {
  const state = EditorState.create({ doc, selection, plugins: [tableEditing()] })
  return state.apply(tableTransaction(state, command))
}

it('keeps the caret and backward text selection in the same cell when rows or columns shift', () => {
  const start = body + 2
  const caret = apply(TextSelection.create(doc, start + 3), 'insert-row-above')
  expect.soft(caret.apply(caret.tr.insertText('!')).selection.$from.parent.textContent).toBe('😀A!BC')
  const range = apply(TextSelection.create(doc, start + 4, start + 2), 'insert-column-left')
  expect.soft([range.selection.$anchor.parentOffset, range.selection.$head.parentOffset]).toEqual([4, 2])
  const edited = fromEditorDocument(range.apply(range.tr.insertText('!')).doc).blocks[0] as FlowTableBlock
  expect(edited.rows[1]!.cells.b).toEqual(text('😀!C'))
})

it('does not transfer text selection to another row on deletion', () => {
  const result = apply(TextSelection.create(doc, body + 4, body + 6), 'delete-row')
  expect(result.selection.empty).toBe(true)
  expect(result.selection.$head.parent.textContent).toBe('原有内容')
  expect(result.selection.$head.parentOffset).toBe(0)
})

it.each([[header, body], [body, header]])('keeps the selected column from %i to %i across header and body', (anchor, head) => {
  const result = apply(CellSelection.create(doc, anchor, head), 'insert-column-left')
  const edited = fromEditorDocument(result.doc).blocks[0] as FlowTableBlock
  expect(edited.columns.map(column => column.id)).toEqual(['a', 'col-new', 'b'])
  expect(result.selection).toBeInstanceOf(CellSelection)
  expect(resolveDocumentTableEditorTarget(result)?.anchor?.kind).toBe(anchor === header ? 'header' : 'cell')
})

it.each([
  ['delete-column', header, body],
  ['delete-column', body, header],
  ['delete-row', body, body],
] as const)('does not transfer a deleted selection to neighboring cells after %s from %i to %i', (command, anchor, head) => {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = createLayoutEditor(host, {
    document: { content: { blocks: [table] }, resources: emptyDocumentResources() }, revision: '1',
    presentation: 'flow', change: vi.fn(), diagnostic: vi.fn(), undo: vi.fn(), redo: vi.fn(),
  })
  try {
    editor.setInputActive(true)
    const { view } = editor
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, anchor, head)))
    view.dispatch(tableTransaction(view.state, command))
    const before = fromEditorDocument(view.state.doc)
    expect.soft(view.state.selection).toBeInstanceOf(TextSelection)
    expect.soft(view.state.selection.empty).toBe(true)
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    expect(fromEditorDocument(view.state.doc)).toEqual(before)
  } finally { editor.destroy(); host.remove() }
})
