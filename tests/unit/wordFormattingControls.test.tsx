import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DOMParser as ProseMirrorDOMParser } from 'prosemirror-model'
import { EditorState } from 'prosemirror-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WordTextControls } from '../../src/renderer/documentFiles/office/WordFormattingControls'
import { WordImageControls } from '../../src/renderer/documentFiles/office/WordImageControls'
import { wordEditorSchema, wordTransactionEdits } from '../../src/renderer/documentFiles/office/wordEditorModel'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe('Word formatting and file-input cancellation boundaries', () => {
  it.each(['"Times New Roman"', '"Times New Roman", serif'])('pastes a CSS font name into OOXML owner edits without including its CSS quotes: %s', family => {
    const html = document.createElement('div'), paragraph = document.createElement('p'), span = document.createElement('span')
    span.style.fontFamily = family; span.textContent = 'Pasted text'; paragraph.appendChild(span); html.appendChild(paragraph)
    const pasted = ProseMirrorDOMParser.fromSchema(wordEditorSchema).parse(html)
    const state = EditorState.create({ doc: wordEditorSchema.nodes.doc.create(null, wordEditorSchema.nodes.paragraph.create(null, wordEditorSchema.text('Before'))) })
    const edits = wordTransactionEdits(state.tr.replaceWith(1, 7, pasted.firstChild!.content))
    expect(edits).toMatchObject([{ type: 'replaceRange', paragraphs: [{ runs: [{ text: 'Pasted text', style: { fontFamily: 'Times New Roman' } }] }] }])
  })

  it('Escape discards the number-field draft and a later blur cannot submit the cancelled value', () => {
    const onApply = vi.fn(); render(<WordTextControls style={{ fontSize: 11 }} disabled={false} onApply={onApply} />)
    const input = screen.getByRole('spinbutton', { name: '字号（磅）' })
    fireEvent.focus(input); fireEvent.change(input, { target: { value: '24' } }); fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue(11); fireEvent.blur(input); expect(onApply).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '15.5' } }); fireEvent.blur(input); expect(onApply).toHaveBeenCalledExactlyOnceWith({ fontSize: 15.5 })
  })

  it('does not call an old insertion owner after image decoding finishes on an unmounted editor', async () => {
    let resolveBytes!: (bytes: ArrayBuffer) => void
    const file = new File([new Uint8Array([1, 2, 3])], 'late.png', { type: 'image/png' })
    Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { resolveBytes = resolve }) })
    vi.stubGlobal('Image', class {
      naturalWidth = 80; naturalHeight = 40; onload?: () => void
      set src(_value: string) { queueMicrotask(() => this.onload?.()) }
    })
    const onInsert = vi.fn(async () => {}), onError = vi.fn()
    const view = render(<WordImageControls images={[]} selectedImage={null} busy={false} onSelect={vi.fn()} onInsert={onInsert} onResize={vi.fn(async () => true)} onError={onError} />)
    fireEvent.change(screen.getByLabelText('插入图片文件'), { target: { files: [file] } }); view.unmount()
    await act(async () => { resolveBytes(new Uint8Array([1, 2, 3]).buffer); await Promise.resolve(); await Promise.resolve() })
    expect(onInsert).not.toHaveBeenCalled(); expect(onError).not.toHaveBeenCalled()
  })
})
