import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlainTextDocumentEditor, type PlainTextDocumentEditorHandle } from '../../src/renderer/documentFiles/PlainTextDocumentEditor'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('commits an IME candidate near the end of a long source without serializing the entire editor document', async () => {
  const source = '\ufeff' + ('a'.repeat(78) + '\r\n').repeat(25_000) + '正文'
  const elapsed: number[] = []
  let started = 0, draft = '', fullReads = 0
  const onDraft = (value: string) => { elapsed.push(performance.now() - started); draft = value }
  const ui = render(<PlainTextDocumentEditor filename="notes.txt" source={source} revision={1} onDraft={onDraft} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const view = EditorView.findFromDOM(ui.getByRole('textbox'))!
  for (let i = 0; i < 7; i++) {
    const from = view.state.doc.length
    fireEvent.compositionStart(view.contentDOM)
    act(() => {
      view.dispatch({ changes: { from, insert: 'zhong' } })
      view.dispatch({ changes: { from, to: from + 5, insert: '中' }, selection: { anchor: from + 1 } })
    })
    const join = vi.spyOn(view.state.doc, 'toString')
    await act(async () => {
      started = performance.now()
      fireEvent.compositionEnd(view.contentDOM)
    })
    fullReads += join.mock.calls.length
    join.mockRestore()
  }
  expect(elapsed).toHaveLength(7)
  expect(draft).toBe(source + '中'.repeat(7))
  console.info('IME commit to draft', { chars: source.length, medianMs: elapsed.sort((a, b) => a - b)[3], fullReads })
  expect(fullReads).toBe(0)
})

it('does not rewrite mixed line endings when composition is cancelled after losing focus', async () => {
  const source = '甲\r\n乙\n丙\r丁', onDraft = vi.fn(), ref = createRef<PlainTextDocumentEditorHandle>()
  const ui = render(<PlainTextDocumentEditor ref={ref} source={source} revision={1} onDraft={onDraft} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const view = EditorView.findFromDOM(ui.getByRole('textbox'))!
  fireEvent.compositionStart(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 1, to: 6, insert: 'pin' } }))
  fireEvent.blur(view.contentDOM)
  expect(ref.current!.flush().ready).toBe(false)
  fireEvent.compositionEnd(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 1, to: 4, insert: '\n乙\n丙\n' } }))
  await act(async () => {})
  expect(ref.current!.flush()).toEqual({ ready: true, source })
  expect(onDraft).not.toHaveBeenCalled()
})

it('keeps the final replacement through a tab switch and accepts an undo and the next edit', async () => {
  const source = '甲\r\n原文\n尾', edited = '甲\r\n新文\n尾', onDraft = vi.fn()
  const ref = createRef<PlainTextDocumentEditorHandle>()
  const editor = (active: boolean, value: string, revision: number) => <PlainTextDocumentEditor ref={ref}
    filename="lesson.html" active={active} source={value} revision={revision} onDraft={onDraft} onUndo={vi.fn()} onRedo={vi.fn()} />
  const ui = render(editor(true, source, 1))
  const view = EditorView.findFromDOM(ui.getByRole('textbox'))!
  fireEvent.compositionStart(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 2, to: 3, insert: 'xin' } }))
  ui.rerender(editor(false, source, 1))
  fireEvent.compositionEnd(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 2, to: 5, insert: '新' } }))
  await act(async () => {})
  expect(onDraft.mock.calls).toEqual([[edited]])
  ui.rerender(editor(true, edited, 2))
  ui.rerender(editor(true, source, 3))
  expect(ref.current!.flush()).toEqual({ ready: true, source })
  expect(view.state.doc.toString()).toBe('甲\n原文\n尾')
  act(() => view.dispatch({ changes: { from: 6, insert: '。' } }))
  expect(onDraft.mock.calls).toEqual([[edited], [source + '。']])
})
