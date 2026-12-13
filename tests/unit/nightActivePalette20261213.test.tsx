import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { afterEach, expect, it, vi } from 'vitest'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import * as sessions from '../../src/renderer/document/editorSession'
import { emptyDocumentResources } from '../../src/shared/document/resources'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([['文字颜色', '红色'], ['高亮颜色', '浅蓝']])('shows the selected text’s current %s on the full Flow toolbar', (label, color) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const factory = vi.spyOn(sessions, 'createLayoutEditor')
  const change = vi.fn(() => true)
  render(<SharedDocumentEditor document={{ content: { blocks: [{ id: 'p', type: 'paragraph', content: { inlines: [
    { type: 'text', text: '正文' },
    { type: 'text', text: '重点', style: { color: '#ef4444', highlightColor: '#bfdbfe' } },
  ] } }] }, resources: emptyDocumentResources() }} revision="0" target="flow"
    onDraft={() => {}} onChange={change} onUndo={() => {}} onRedo={() => {}} />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof sessions.createLayoutEditor>
  act(() => {
    editor.setInputActive(true)
    const { doc, tr } = editor.view.state
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, 3, 5)))
  })
  const toolbar = within(screen.getByRole('toolbar', { name: '正文工具' }))
  fireEvent.click(toolbar.getByRole('button', { name: label }))
  const palette = within(screen.getByRole('dialog', { name: label }))
  expect(palette.getByRole('radio', { name: color })).toHaveAttribute('aria-checked', 'true')
  if (label === '高亮颜色') expect(palette.getByRole('button', { name: '无高亮' })).toHaveAttribute('aria-pressed', 'false')
  expect(change).not.toHaveBeenCalled()
})
