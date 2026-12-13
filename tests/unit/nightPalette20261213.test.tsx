import { cleanup, fireEvent, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { PaletteButton } from '../../src/renderer/editing/color/PaletteButton'
import { ColorSwatchPanel } from '../../src/renderer/editing/color/ColorSwatchPanel'

afterEach(cleanup)

it('dismisses the palette before Escape reaches the document editor and leaves composition alone', async () => {
  const user = userEvent.setup(), finish = vi.fn(), pick = vi.fn()
  const ui = render(<section onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) { finish(); event.stopPropagation() }
  }}>
    <PaletteButton label="文字颜色" text="颜色" onPick={pick}/>
    <textarea/>
  </section>)
  const editor = ui.getByRole('textbox')
  editor.focus()
  await user.click(ui.getByRole('button', { name: '文字颜色' }))
  expect(editor).toHaveFocus()
  fireEvent.keyDown(editor, { key: 'Escape', isComposing: true })
  expect(ui.getByRole('dialog')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(ui.queryByRole('dialog')).toBeNull()
  expect(finish).not.toHaveBeenCalled()
  expect(pick).not.toHaveBeenCalled()
  expect(editor).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(finish).toHaveBeenCalledOnce()
})

it('enters the selected swatch by keyboard and returns to the toolbar when cancelled', async () => {
  const user = userEvent.setup(), pick = vi.fn()
  const ui = render(<PaletteButton label="文字颜色" text="颜色" value="#3B82F6" onPick={pick}/>)
  const trigger = ui.getByRole('button', { name: '文字颜色' })
  trigger.focus()
  await user.keyboard('{Enter}')
  expect(ui.getByRole('radio', { name: '蓝色' })).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(trigger).toHaveFocus()
  expect(pick).not.toHaveBeenCalled()
})

it('passes keyboard focus to the custom picker without treating mixed highlighting as black', async () => {
  const user = userEvent.setup()
  const ui = render(<ColorSwatchPanel label="高亮颜色" variant="highlight" value="mixed" onPick={vi.fn()}/>)
  expect(ui.getByRole('button', { name: '无高亮' })).toHaveAttribute('aria-pressed', 'false')
  ui.getByRole('button', { name: '更多颜色…' }).focus()
  await user.keyboard('{Enter}')
  const custom = ui.getByLabelText('自定义颜色')
  expect(custom).toHaveValue('#fff3a3')
  expect(custom).toHaveFocus()
})
