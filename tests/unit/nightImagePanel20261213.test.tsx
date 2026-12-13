import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createImageNode } from '../../src/core/tools/nativeNodeFactories'
import { ImageEditControls, ImageEditPanel } from '../../src/renderer/editing/image/ImageEditPanel'

const image = {
  ...createImageNode({ id: 'pic', assetId: 'source', cornerRadius: 12.3456, opacity: 0.7 }),
  filters: { brightness: 3.5, contrast: 1.4, saturation: 1.2, grayscale: 0, blur: 0 },
}
const openAdjustments = () => fireEvent.click(screen.getByText('调整'))

afterEach(cleanup)

it('does not round or clamp untouched picture properties when tabbing through fields and replacing a source', () => {
  const patch = vi.fn(), replace = vi.fn()
  render(<ImageEditControls image={image} patch={patch} replace={replace} close={vi.fn()} />)
  openAdjustments()
  const radius = screen.getByLabelText('圆角（px）')
  expect(radius).toHaveValue(12.35)
  radius.focus()
  screen.getByLabelText('亮度（%）').focus()
  const button = screen.getByRole('button', { name: '替换图片' })
  button.focus()
  fireEvent.click(button)
  expect(replace).toHaveBeenCalledOnce()
  expect(patch).not.toHaveBeenCalled()
})

it('does not write the old value back after a focused but unedited property is updated', () => {
  const patch = vi.fn(), close = vi.fn()
  const { rerender } = render(<ImageEditControls image={image} patch={patch} close={close} />)
  openAdjustments()
  const opacity = screen.getByLabelText('不透明度（%）')
  opacity.focus()
  rerender(<ImageEditControls image={{ ...image, opacity: 0.2 }} patch={patch} close={close} />)
  opacity.blur()
  expect(patch).not.toHaveBeenCalled()
  expect(opacity).toHaveValue(20)
})

it('commits only the edited filter once on Enter', () => {
  const patch = vi.fn()
  render(<ImageEditControls image={image} patch={patch} close={vi.fn()} />)
  openAdjustments()
  const input = screen.getByLabelText('对比度（%）')
  input.focus()
  fireEvent.change(input, { target: { value: '125' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(patch).toHaveBeenCalledExactlyOnceWith({ filters: { contrast: 1.25 } })
})

it('discards an uncommitted field on Escape when restoring the previous focus', () => {
  const patch = vi.fn()
  function Owner() {
    const [open, setOpen] = useState(false)
    const close = () => setOpen(false)
    return <>
      <button onClick={() => setOpen(true)}>打开</button>
      {open && <ImageEditPanel anchor={null} bounds={null} close={close}>
        <ImageEditControls image={image} patch={patch} close={close} />
      </ImageEditPanel>}
    </>
  }
  render(<Owner />)
  const opener = screen.getByText('打开')
  opener.focus()
  fireEvent.click(opener)
  openAdjustments()
  const input = screen.getByLabelText('对比度（%）')
  input.focus()
  fireEvent.change(input, { target: { value: '185' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(opener).toHaveFocus()
  expect(patch).not.toHaveBeenCalled()
})
