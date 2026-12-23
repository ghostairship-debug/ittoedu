import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { imageAppearance } from '../../src/shared/workbench/glxImageDisplay'
import { ImageEditControls, ImageEditPanel } from '../../src/renderer/editing/image/ImageEditPanel'

const image = {
  ...imageAppearance({ cornerRadius: 12.3456, opacity: 0.7 }), width: 320, height: 200,
  filters: { brightness: 3.5, contrast: 1.4, saturation: 1.2, grayscale: 0, blur: 0 },
}
const openAdjustments = () => fireEvent.click(screen.getByText('调整'))

afterEach(cleanup)

it('edits arbitrary fit positions and individual non-destructive adjustments, keeping the nine presets', () => {
  const patch = vi.fn()
  const { rerender } = render(<ImageEditControls image={image} patch={patch} close={vi.fn()} />)
  const enter = (label: string, value: string) => {
    const field = screen.getByLabelText(label)
    field.focus()
    fireEvent.change(field, { target: { value } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  enter('框内位置 Y（%）', '63.5')
  expect(patch).toHaveBeenLastCalledWith({ focusY: .635 })
  rerender(<ImageEditControls image={{ ...image, fit: 'cover', focusY: .635 }} patch={patch} close={vi.fn()} />)
  expect(screen.getByLabelText('填充焦点')).toHaveDisplayValue('自定义')
  enter('填充焦点 X（%）', '37')
  expect(patch).toHaveBeenLastCalledWith({ focusX: .37 })
  fireEvent.change(screen.getByLabelText('填充焦点'), { target: { value: '1,1' } })
  expect(patch).toHaveBeenLastCalledWith({ focusX: 1, focusY: 1 })
  openAdjustments()
  enter('灰度（%）', '60')
  expect(patch).toHaveBeenLastCalledWith({ filters: { grayscale: .6 } })
  enter('模糊（px）', '3.5')
  expect(patch).toHaveBeenLastCalledWith({ filters: { blur: 3.5 } })
  enter('羽化强度（%）', '26')
  expect(patch).toHaveBeenLastCalledWith({ filters: { feather: .26 } })
})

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
