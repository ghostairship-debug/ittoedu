import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import { emptyDocumentResources } from '../../src/shared/document/resources'

const probe = vi.hoisted(() => ({ view: null as EditorView | null }))
vi.mock('../../src/renderer/document/editorSession', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/renderer/document/editorSession')>()
  return { ...actual, createLayoutEditor: (...args: Parameters<typeof actual.createLayoutEditor>) => {
    const editor = actual.createLayoutEditor(...args)
    // jsdom provides no painted caret geometry. The real PM document, selection,
    // React event chain and commit callback remain active.
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
    probe.view = editor.view
    return editor
  } }
})
const geometry = ['getClientRects', 'getBoundingClientRect'] as const
const descriptors = geometry.map(key => Object.getOwnPropertyDescriptor(Range.prototype, key))
beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); probe.view = null
  geometry.forEach((key, index) => {
    if (descriptors[index]) Object.defineProperty(Range.prototype, key, descriptors[index]!)
    else Reflect.deleteProperty(Range.prototype, key)
  })
})

it.each([{ key: 'Escape', keyCode: 27, which: 27 }, { key: 'Enter', keyCode: 13, which: 13, ctrlKey: true }])('native professional completion $key reaches its original owner with browser keyCode', async key => {
  const completed = vi.fn()
  const math = { type: 'math' as const, formulaId: 'kept-math', latex: 'x^2', accessibleText: 'x squared' }
  const ui = render(<div onKeyDown={event => {
    if (!event.nativeEvent.isComposing && !event.defaultPrevented &&
        (event.key === 'Escape' || event.key === 'Enter' && event.ctrlKey)) completed()
  }}>
    <SharedDocumentEditor document={{ content: { blocks: [{ id: 'cell', type: 'paragraph', content: { inlines: [
      { type: 'text', text: 'Alpha', style: { bold: true } }, math,
    ] } }] }, resources: emptyDocumentResources() }} revision="cell:1" contentScope="inline-text"
      onDraft={() => {}} onChange={() => true} onUndo={() => {}} onRedo={() => {}} />
  </div>)
  const view = probe.view!
  await act(async () => { view.dispatch(view.state.tr.insertText(' edited', view.state.doc.content.size - 1)) })
  await act(async () => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 4))) })
  const body = ui.container.querySelector<HTMLElement>('.ProseMirror')!
  expect(view.state.selection.empty).toBe(false)
  await act(async () => { fireEvent.keyDown(body, { key: 'Escape', keyCode: 27, which: 27, isComposing: true }) })
  expect(completed).not.toHaveBeenCalled()
  await act(async () => { fireEvent.keyDown(body, key) })
  await waitFor(() => expect(completed).toHaveBeenCalledOnce())
  expect(fromEditorDocument(view.state.doc).blocks[0]).toMatchObject({
    content: { inlines: [{ type: 'text', text: 'Alpha', style: { bold: true } }, math, { type: 'text', text: ' edited' }] },
  })
})

it('document scope keeps Escape for its own contextual tools', async () => {
  const outer = vi.fn()
  const ui = render(<div onKeyDown={event => { if (event.key === 'Escape') outer(event.defaultPrevented) }}>
    <SharedDocumentEditor document={{ content: { blocks: [{ id: 'paragraph', type: 'paragraph', content: { inlines: [{ type: 'text', text: 'document text' }] } }] }, resources: emptyDocumentResources() }}
      revision="doc:1" onDraft={() => {}} onChange={() => true} onUndo={() => {}} onRedo={() => {}} />
  </div>)
  await act(async () => { const view = probe.view!; view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5))) })
  await act(async () => { fireEvent.keyDown(ui.getByRole('textbox', { name: '正文编辑' }), { key: 'Escape', keyCode: 27, which: 27 }) })
  expect(outer).toHaveBeenCalledWith(true)
})
