import { createRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as sessions from '../../src/renderer/document/editorSession'
import { SharedDocumentEditor, type SharedDocumentEditorHandle } from '../../src/renderer/document/SharedDocumentEditor'
import { emptyDocumentResources } from '../../src/shared/document/resources'
import type { MarkdownDocument } from '../../src/shared/document/markdown'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps the selected source and formula intact while waiting for the host and after rejection', async () => {
  const factory = vi.spyOn(sessions, 'createLayoutEditor')
  const formula = { type: 'math' as const, formulaId: 'force', latex: 'F', accessibleText: '浮力', style: { fontSize: 31, color: '#123456' } }
  const original: MarkdownDocument = { resources: emptyDocumentResources(), content: { blocks: [
    { id: 'p', type: 'paragraph', content: { inlines: [{ type: 'text', text: '原文' }] } },
    { id: 'q', type: 'paragraph', content: { inlines: [formula] } },
  ] } }
  const before = structuredClone(original)
  const ref = createRef<SharedDocumentEditorHandle>()
  let reject!: (reason: Error) => void
  const pending = new Promise<boolean>((_, fail) => { reject = fail })
  const change = vi.fn((_doc: MarkdownDocument) => pending), draft = vi.fn()
  render(<SharedDocumentEditor ref={ref} document={original} revision="doc:0" target="file"
    onChange={change} onDraft={draft} onUndo={() => {}} onRedo={() => {}} />)
  const { view } = factory.mock.results.at(-1)!.value as ReturnType<typeof sessions.createLayoutEditor>
  const textHit = { blockId: 'p', text: '原文', offset: 1 }
  await act(async () => expect(ref.current!.focusAtClientPoint({ x: 60, y: 70, textHit })).toBe(true))
  expect(view.state.selection.from).toBe(2)
  expect(change).not.toHaveBeenCalled()
  const composing = vi.spyOn(view, 'composing', 'get').mockReturnValue(true)
  expect(ref.current!.focusAtClientPoint({ x: 80, y: 70, textHit })).toBe(false)
  composing.mockRestore()
  await act(async () => view.dispatch(view.state.tr.insertText('新', 1)))
  expect(change).toHaveBeenCalledTimes(1)
  expect(change.mock.calls[0][0].content.blocks).toMatchObject([
    { content: { inlines: [{ type: 'text', text: '新原文' }] } }, { content: { inlines: [formula] } },
  ])
  await act(async () => reject(new Error('目标已改变')))
  expect(draft.mock.calls.at(-1)![1][0].message).toBe('目标已改变')
  expect(await ref.current!.drain()).toMatchObject({ ready: false })
  expect(view.state.doc.textContent).toBe('新原文')
  expect(change).toHaveBeenCalledTimes(1)
  expect(original).toEqual(before)
})
