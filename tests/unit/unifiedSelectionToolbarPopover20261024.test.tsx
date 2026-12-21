import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as editorSession from '../../src/renderer/document/editorSession'
import { SharedDocumentEditor, type SharedDocumentEditorHandle } from '../../src/renderer/document/SharedDocumentEditor'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import { SelectionQuickBar } from '../../src/renderer/editing/quickbar/SelectionQuickBar'
import { emptyDocumentResources } from '../../src/shared/document/resources'

const geometry = ['getClientRects', 'getBoundingClientRect'] as const
const descriptors = geometry.map(key => Object.getOwnPropertyDescriptor(Range.prototype, key))
beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
})

afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  geometry.forEach((key, index) => { if (descriptors[index]) Object.defineProperty(Range.prototype, key, descriptors[index]!); else Reflect.deleteProperty(Range.prototype, key) })
})

it('Escape cancels an open formula and Apply preserves the changed formula through a pending and rejected commit', async () => {
  const initial = { content: { blocks: [{ id: 'block', type: 'formula' as const, formulaId: 'formula', latex: 'x+1', accessibleText: 'x 加一' }] },
    resources: emptyDocumentResources() }
  const factory = vi.spyOn(editorSession, 'createLayoutEditor')
  const handle = createRef<SharedDocumentEditorHandle>()
  let reject!: (error: Error) => void
  const pending = new Promise<boolean>((_resolve, fail) => { reject = fail })
  const commit = vi.fn(() => pending), draft = vi.fn()
  render(<SharedDocumentEditor ref={handle} document={initial} revision="1" contentScope="formula"
    onDraft={draft} onChange={commit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof editorSession.createLayoutEditor>
  const formula = () => fromEditorDocument(editor.view.state.doc).blocks[0]
  const edit = () => {
    fireEvent.click(screen.getByRole('button', { name: '编辑公式' }))
    return screen.getByRole('textbox', { name: '公式 LaTeX' })
  }
  const cancelled = edit()
  fireEvent.change(cancelled, { target: { value: 'x+2' } })
  fireEvent.keyDown(cancelled, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: '公式 LaTeX' })).toBeNull()
  expect(commit).not.toHaveBeenCalled()
  expect(formula()).toMatchObject({ formulaId: 'formula', latex: 'x+1' })
  const applied = edit()
  expect(applied).toHaveValue('x+1')
  fireEvent.change(applied, { target: { value: 'y^2' } })
  await act(async () => { fireEvent.keyDown(applied, { key: 'Enter' }) })
  expect(commit).toHaveBeenCalledOnce()
  expect(formula()).toMatchObject({ formulaId: 'formula', latex: 'y^2' })
  await act(async () => { reject(new Error('写入暂时失败')) })
  expect(draft.mock.calls.at(-1)![1][0].message).toBe('写入暂时失败')
  expect(await handle.current!.drain()).toMatchObject({ ready: false })
  expect(formula()).toMatchObject({ formulaId: 'formula', latex: 'y^2' })
  expect(commit).toHaveBeenCalledOnce()
  expect(edit()).toHaveValue('y^2')
})

it('a PM toolbar portaled into the current quick bar opens its palette and formats only its real text range', async () => {
  const initial = { content: { blocks: [{ id: 'body', type: 'paragraph' as const,
    content: { inlines: [{ type: 'text' as const, text: 'Alpha beta gamma' }] } }] }, resources: emptyDocumentResources() }
  const host = createRef<HTMLDivElement>()
  render(<SelectionQuickBar anchor={{ left: 100, top: 100, width: 300, height: 100 }}
    bounds={{ left: 0, top: 0, right: 1000, bottom: 700 }} label="文字编辑工具"><div ref={host} /></SelectionQuickBar>)
  const factory = vi.spyOn(editorSession, 'createLayoutEditor')
  const update = vi.fn(() => true), complete = vi.fn()
  render(<SharedDocumentEditor document={initial} revision="1" contentScope="inline-text" toolbarHost={host.current}
    onChange={update} onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} onCompleteEditing={complete} />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof editorSession.createLayoutEditor>
  act(() => {
    editor.view.focus()
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 1, 6)))
  })
  const toolbar = screen.getByRole('toolbar', { name: '文字编辑工具' })
  expect(toolbar).toContainElement(screen.getByRole('button', { name: '文字颜色' }))
  fireEvent.click(screen.getByRole('button', { name: '文字颜色' }))
  expect(screen.getByRole('radiogroup', { name: '常用色' })).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: '红色' })) })
  await waitFor(() => expect(update).toHaveBeenCalledOnce())
  const changed = fromEditorDocument(editor.view.state.doc).blocks[0]
  expect(changed.type === 'paragraph' && changed.content.inlines).toEqual([
    { type: 'text', text: 'Alpha', style: { color: '#ef4444' } }, { type: 'text', text: ' beta gamma' },
  ])
  expect(screen.queryByRole('radiogroup', { name: '常用色' })).toBeNull()
  expect(screen.getAllByRole('toolbar')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '高亮' }))
  expect(screen.getByRole('radiogroup', { name: '高亮色' })).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('radiogroup', { name: '高亮色' })).toBeNull()
  expect(complete).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '完成编辑' }))
  expect(complete).toHaveBeenCalledOnce()
})
