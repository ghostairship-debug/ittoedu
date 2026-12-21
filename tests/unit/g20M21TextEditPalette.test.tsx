import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SharedDocumentEditor } from '@/renderer/document/SharedDocumentEditor'
import { emptyDocumentResources } from '@/shared/document/resources'
import { rememberRecentColor } from '@/renderer/editing/color/recentColors'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

it('M21 keeps the text colour and highlight palettes of text being edited apart: each shows its own recent colours', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  rememberRecentColor('color', '#123456')
  render(<SharedDocumentEditor document={{ resources: emptyDocumentResources(), content: { blocks: [
    { id: 'p', type: 'paragraph', content: { inlines: [{ type: 'text', text: '春风' }] } },
  ] } }} revision="1" target="file" onDraft={() => {}} onChange={() => true} onUndo={() => {}} onRedo={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '文字颜色' }))
  const colour = screen.getByRole('group', { name: '文字颜色' })
  expect(within(colour).getByRole('radiogroup', { name: '最近使用' })).toBeInTheDocument()
  fireEvent.click(within(colour).getByRole('button', { name: '更多颜色…' }))
  expect(within(colour).getByLabelText('自定义颜色')).toBeInTheDocument()
  // Switching to the highlight palette starts it fresh: no text colours as recent highlights, picker closed.
  const pickHighlight = screen.getByRole('button', { name: '高亮颜色' })
  fireEvent.pointerDown(pickHighlight)
  fireEvent.click(pickHighlight)
  expect(screen.queryByRole('dialog', { name: '文字颜色' })).toBeNull()
  const highlight = screen.getByRole('group', { name: '高亮颜色' })
  expect(within(highlight).queryByRole('radiogroup', { name: '最近使用' })).toBeNull()
  expect(within(highlight).queryByLabelText('自定义颜色')).toBeNull()
  expect(within(highlight).getByRole('button', { name: '无高亮' })).toBeInTheDocument()
})
