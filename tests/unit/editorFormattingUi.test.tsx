import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectFontAvailability } from '../../src/renderer/ui/properties/PropertyControls'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import * as sessions from '../../src/renderer/document/editorSession'
import { fromEditorDocument, toEditorDocument } from '../../src/renderer/document/documentAdapter'
import { emptyDocumentResources } from '../../src/shared/document/resources'
import type { DocumentContent } from '../../src/shared/document/content'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('serializes explicit false rich-style overrides without inheriting a base emphasis', () => {
  const content: DocumentContent = { blocks: [{
    id: 'p', type: 'paragraph', content: { inlines: [
      { type: 'text', text: 'A', style: { bold: true, italic: true, underline: true } },
      { type: 'text', text: 'B', style: { bold: false, italic: false, underline: false } },
    ] },
  }] }
  expect(fromEditorDocument(toEditorDocument(content))).toEqual(content)
})

it('formats only the selected text when the toolbar is pressed and keeps the selection across a resize', async () => {
  const factory = vi.spyOn(sessions, 'createLayoutEditor')
  const content: DocumentContent = { blocks: [{
    id: 'p', type: 'paragraph', content: { inlines: [{ type: 'text', text: 'ABCD' }] },
  }] }
  const onChange = vi.fn(() => true)
  const ui = render(<SharedDocumentEditor document={{ content, resources: emptyDocumentResources() }} revision="1" target="file"
    onChange={onChange} onDraft={() => {}} onUndo={() => {}} onRedo={() => {}} />)
  const { view } = factory.mock.results.at(-1)!.value as ReturnType<typeof sessions.createLayoutEditor>
  await act(async () => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 4)))
    view.focus()
  })
  fireEvent.resize(window)
  const bold = ui.getByRole('button', { name: '粗体' })
  expect(fireEvent.mouseDown(bold)).toBe(false)
  expect(view.state.selection).toMatchObject({ from: 2, to: 4 })
  fireEvent.click(bold)
  expect(fromEditorDocument(view.state.doc).blocks[0]).toMatchObject({ content: { inlines: [
    { text: 'A' }, { text: 'BC', style: { bold: true } }, { text: 'D' },
  ] } })
  expect(onChange).toHaveBeenCalledTimes(1)
})

describe('font family availability', () => {
  it('reports system-font availability through document.fonts', () => {
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        check: vi.fn((font: string) => font.includes('KaiTi')),
      },
    })
    try {
      expect(detectFontAvailability('KaiTi')).toBe('available')
      expect(detectFontAvailability('Arial')).toBe('unavailable')
      expect(detectFontAvailability('sans-serif')).toBe('available')
    } finally {
      if (originalFonts) {
        Object.defineProperty(document, 'fonts', originalFonts)
      } else {
        Reflect.deleteProperty(document, 'fonts')
      }
    }
  })

})
