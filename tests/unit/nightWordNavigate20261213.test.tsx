import { act, cleanup, render, screen } from '@testing-library/react'
import { CellSelection } from 'prosemirror-tables'
import { afterEach, expect, it, vi } from 'vitest'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('counts all and only the selected Word cells for a rectangular selection in either direction', () => {
  const rows = [['甲', 'A😀', '多余'], ['丙', 'D E', '干扰'], ['行', '尾', '末']]
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'C:/table.docx', bindingVersion: 1, fileVersion: 'initial' }, bytes: new Uint8Array(),
    history: { undoDepth: 0, redoDepth: 0, entries: [] },
    inspection: { format: 'docx', tables: [rows], paragraphs: rows.flat().map((text, index) => ({ index, text, editable: true })),
      body: [{ type: 'table', index: 0, simple: true, paragraphs: rows.flat().map((_, i) => i),
        rows: rows.map((row, i) => row.map((_, j) => [i * 3 + j])) }] },
  }
  const create = wordKernel.createWordEditor, onEdit = vi.fn()
  let editor!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    editor = create(...args)
    editor.view.setProps({ handleScrollToSelection: () => true })
    return editor
  })
  render(<DocxFileEditor name="table.docx" snapshot={snapshot} onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const { view } = editor, cells: number[] = []
  view.state.doc.descendants((node, pos) => { if (node.type.name === 'table_cell') cells.push(pos) })
  for (const [anchor, head] of [[0, 4], [4, 0]]) {
    act(() => { view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[anchor], cells[head]))) })
    expect(screen.getByLabelText('正文字符统计')).toHaveTextContent('已选 6 / 13 字符 · 9 段')
  }
  expect(onEdit).not.toHaveBeenCalled()
})
