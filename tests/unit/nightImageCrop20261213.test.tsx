import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxImageCrop } from '../../src/renderer/glx/GlxImageCrop'

afterEach(cleanup)

function openCrop() {
  const onApply = vi.fn(), onCancel = vi.fn()
  // The middle half of a 400 × 100 picture is visible at 50% zoom.
  const { unmount } = render(<GlxImageCrop anchor={new DOMRect(40, 30, 100, 50)}
    crop={{ left: .25, top: 0, right: .25, bottom: 0 }}
    renderWhole={(width, height) => <img alt="" width={width} height={height} />}
    onApply={onApply} onCancel={onCancel} />)
  const dialog = screen.getByRole('dialog', { name: '裁剪图片' })
  const right = screen.getByRole('slider', { name: '裁剪右边' })
  right.setPointerCapture = vi.fn()
  const pointer = (type: string, clientX: number, pointerId = 1, target = right) => {
    fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY: 55 }), { pointerId }))
  }
  return { onApply, onCancel, pointer, right, dialog, unmount, box: screen.getByTestId('image-crop-box') }
}

it('uses the current crop ratio for numeric edge changes and keyboard nudges', () => {
  const { box, right, onApply } = openCrop()
  fireEvent.click(screen.getByRole('button', { name: '锁定比例' }))
  fireEvent.change(screen.getByLabelText('裁剪左边百分比'), { target: { value: '35' } })
  expect(parseFloat(box.style.width)).toBeCloseTo(80)
  expect(parseFloat(box.style.height)).toBeCloseTo(40)
  fireEvent.keyDown(right, { key: 'ArrowLeft', shiftKey: true })
  expect(parseFloat(box.style.width)).toBeCloseTo(70)
  expect(parseFloat(box.style.height)).toBeCloseTo(35)
  expect(onApply).not.toHaveBeenCalled()
})

it('honours Enter on the focused crop action instead of always accepting the crop', async () => {
  const user = userEvent.setup()
  const { onApply, onCancel, box, dialog } = openCrop()
  expect(dialog).toHaveFocus()
  expect(box).toHaveStyle({ left: '40px', top: '30px', width: '100px', height: '50px' })
  await user.tab()
  await user.tab()
  expect(screen.getByRole('button', { name: '显示整张图' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onApply).not.toHaveBeenCalled()
  expect(box).toHaveStyle({ left: '-10px', width: '200px' })
  await user.tab()
  expect(screen.getByRole('button', { name: '取消' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onApply).not.toHaveBeenCalled()
})

it('returns Enter to the crop after dragging a handle but keeps toolbar focus on a simple press', async () => {
  const user = userEvent.setup()
  const { onApply, pointer, box, dialog } = openCrop()
  await user.tab()
  await user.tab()
  await user.keyboard('{Enter}')
  const whole = screen.getByRole('button', { name: '显示整张图' })
  pointer('pointerdown', 190)
  pointer('pointerup', 190)
  expect(whole).toHaveFocus()
  pointer('pointerdown', 190)
  pointer('pointermove', 170)
  pointer('pointerup', 170)
  expect(dialog).toHaveFocus()
  expect(box).toHaveStyle({ left: '-10px', top: '30px', width: '180px', height: '50px' })
  expect(onApply).not.toHaveBeenCalled()
  await user.keyboard('{Enter}')
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 0, right: .1, bottom: 0 })
})

it('keeps the drag active when a second contact touches outside the handle', () => {
  const { pointer, onApply, onCancel, box } = openCrop()
  pointer('pointerdown', 140)
  pointer('pointermove', 130)
  pointer('pointerdown', 240, 2, screen.getByTestId('image-crop-backdrop'))
  pointer('pointercancel', 240, 2)
  pointer('pointermove', 120)
  expect(onCancel).not.toHaveBeenCalled()
  expect(onApply).not.toHaveBeenCalled()
  expect(box.style.width).toBe('80px')
})

it('uses the last release position at half scale when Enter accepts the crop', async () => {
  const user = userEvent.setup()
  const { pointer, onApply, box } = openCrop()
  pointer('pointerdown', 140)
  pointer('pointermove', 130)
  pointer('pointerup', 120)
  pointer('pointermove', 90)
  expect(box).toHaveStyle({ left: '40px', top: '30px', width: '80px', height: '50px' })
  expect(onApply).not.toHaveBeenCalled()
  await user.keyboard('{Enter}')
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ left: .25, top: 0, right: .35, bottom: 0 })
})

it.each(['lostpointercapture', 'pointercancel'])('stops moving the handle after %s', event => {
  const { pointer, box, right } = openCrop()
  pointer('pointerdown', 140)
  expect(right.setPointerCapture).toHaveBeenCalledWith(1)
  pointer('pointermove', 130)
  pointer(event, 130)
  pointer('pointermove', 100)
  expect(box.style.width).toBe('90px')
})

it('nudges the right edge by keyboard, keeps one percent visible and restores focus after Escape', async () => {
  const user = userEvent.setup()
  render(<button autoFocus>裁剪</button>)
  const launcher = screen.getByRole('button', { name: '裁剪' })
  const { right, box, onApply, onCancel, unmount } = openCrop()
  right.focus()
  await user.keyboard('{ArrowLeft}')
  expect(parseFloat(box.style.width)).toBeCloseTo(99)
  await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
  expect(parseFloat(box.style.width)).toBeCloseTo(109)
  await user.keyboard('{End}{ArrowLeft}')
  expect(parseFloat(box.style.width)).toBeCloseTo(2)
  await user.keyboard('{Home}')
  expect(box).toHaveStyle({ left: '40px', width: '150px' })
  await user.keyboard('{Escape}')
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onApply).not.toHaveBeenCalled()
  unmount()
  expect(launcher).toHaveFocus()
})
