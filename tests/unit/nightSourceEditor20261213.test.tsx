import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlainTextDocumentEditor } from '../../src/renderer/documentFiles/PlainTextDocumentEditor'
import { applyEditorChanges, editorOffset, editorText, reconcileEditorText, sourceOffset } from '../../src/renderer/documentFiles/plainTextSourceMapping'

afterEach(cleanup)

it('keeps both line breaks after deleting the only word between CR and LF, then inserts at the visible caret', () => {
  const source = '前\r删\n后'
  const deleted = EditorState.create({ doc: source }).update({ changes: { from: 2, to: 3 } })
  const raw = applyEditorChanges(source, deleted.changes)
  expect(editorText(raw)).toBe(deleted.newDoc.toString())
  expect(reconcileEditorText(source, deleted.newDoc.toString())).toBe(raw)
  const typed = deleted.state.update({ changes: { from: 3, insert: '新' } })
  expect(editorText(applyEditorChanges(raw, typed.changes))).toBe('前\n\n新后')
})

it.each([
  ['前\r删\n后', 3, '\n新'],
  ['前\r删\r删\n后', 5, '新\n'],
] as const)('keeps the visible line count when inserting a line against a different separator in %j', (source, to, insert) => {
  const edit = EditorState.create({ doc: source }).update({ changes: { from: 2, to, insert } })
  expect(editorText(applyEditorChanges(source, edit.changes))).toBe(edit.newDoc.toString())
})

it('maps visible UTF-16 positions through consecutive and mixed separators in both directions', () => {
  const source = '\ufeff🐬\r\n\r\n中\n\r尾\r\n'
  const text = editorText(source)
  for (let pos = 0; pos <= text.length; pos++) {
    const raw = sourceOffset(source, pos)
    expect(editorText(source.slice(0, raw))).toBe(text.slice(0, pos))
    expect(editorOffset(source, raw)).toBe(pos)
  }
})

it('reports the final source caret after replacing a selection with IME, without exposing partial input', async () => {
  const onDraft = vi.fn(), onSelectionRange = vi.fn()
  const ui = render(<PlainTextDocumentEditor source={'首行\r\n原词末尾'} revision={3} onDraft={onDraft} onSelectionRange={onSelectionRange} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const view = EditorView.findFromDOM(ui.getByRole('textbox'))!
  act(() => view.dispatch({ selection: { anchor: 3, head: 5 } }))
  expect(onSelectionRange).toHaveBeenLastCalledWith({ revision: 3, from: 4, to: 6 })
  fireEvent.compositionStart(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 3, to: 5, insert: 'xin' }, selection: { anchor: 6 } }))
  expect(onSelectionRange).toHaveBeenCalledOnce()
  fireEvent.compositionEnd(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 3, to: 6, insert: '新' }, selection: { anchor: 4 } }))
  await act(async () => {})
  expect(onDraft.mock.calls).toEqual([['首行\r\n新末尾']])
  expect(onSelectionRange).toHaveBeenLastCalledWith({ revision: 3, from: 5, to: 5 })
})

it('updates raw selection offsets after an external line-ending-only change without writing a draft', () => {
  const props = { onDraft: vi.fn(), onSelectionRange: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const ui = render(<PlainTextDocumentEditor {...props} source={'甲\n乙'} revision={1} />)
  const view = EditorView.findFromDOM(ui.getByRole('textbox'))!
  act(() => view.dispatch({ selection: { anchor: 2, head: 3 } }))
  ui.rerender(<PlainTextDocumentEditor {...props} source={'甲\r\n乙'} revision={2} />)
  expect(props.onSelectionRange).toHaveBeenLastCalledWith({ revision: 2, from: 3, to: 4 })
  expect(props.onDraft).not.toHaveBeenCalled()
})
