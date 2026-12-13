import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageCropOverlay } from '../../src/renderer/editing/crop/ImageCropOverlay'

afterEach(cleanup)

function openCrop() {
  const onCommit = vi.fn(), onCancel = vi.fn()
  render(<ImageCropOverlay screen={{ left: 40, top: 30, width: 100, height: 50 }}
    image={{ frame: { x: 20, y: 10, width: 200, height: 100 }, source: { width: 400, height: 100 },
      fit: 'stretch', cropX: .5, cropY: .5, flipX: false, flipY: false, crop: { left: .25, top: 0, right: .25, bottom: 0 } }}
    source={{ bytes: null, mimeType: 'image/png' }} onCommit={onCommit} onCancel={onCancel} />)
  const right = screen.getByRole('slider', { name: '裁剪右边' })
  Object.assign(right, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() })
  const pointer = (type: string, clientX: number, pointerId = 1, target = right) => {
    fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY: 55 }), { pointerId }))
  }
  return { onCommit, onCancel, pointer, box: screen.getByTestId('image-crop-box') }
}

it('honours Enter on the focused crop action instead of always accepting the crop', async () => {
  const user = userEvent.setup()
  const { onCommit, onCancel, box } = openCrop()
  await user.tab()
  await user.tab()
  expect(screen.getByRole('button', { name: '显示整张图' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onCommit).not.toHaveBeenCalled()
  expect(box.style.width).toBe('400px')
  await user.tab()
  expect(screen.getByRole('button', { name: '取消' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onCommit).not.toHaveBeenCalled()
})

it('returns Enter to the crop after dragging a handle but keeps toolbar focus on a simple press', async () => {
  const user = userEvent.setup()
  const { onCommit, pointer, box } = openCrop()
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
  expect(box.style.width).toBe('360px')
  await user.keyboard('{Enter}')
  expect(onCommit).toHaveBeenCalledWith({ frame: { x: -80, y: 10, width: 360, height: 100 },
    crop: { left: 0, top: 0, right: .1, bottom: 0 } })
})

it('keeps the drag active when a second contact touches outside the handle', () => {
  const { pointer, onCommit, box } = openCrop()
  pointer('pointerdown', 140)
  pointer('pointermove', 130)
  pointer('pointerdown', 15, 2, screen.getByTestId('image-crop-backdrop'))
  pointer('pointercancel', 15, 2)
  pointer('pointermove', 120)
  expect(onCommit).not.toHaveBeenCalled()
  expect(box.style.width).toBe('160px')
})

it('uses the last release position at half scale when Enter accepts the crop', () => {
  const { pointer, onCommit } = openCrop()
  pointer('pointerdown', 140)
  pointer('pointermove', 130)
  pointer('pointerup', 120)
  fireEvent.keyDown(window, { key: 'Enter' })
  expect(onCommit).toHaveBeenCalledTimes(1)
  expect(onCommit).toHaveBeenCalledWith({ frame: { x: 20, y: 10, width: 160, height: 100 },
    crop: { left: .25, top: 0, right: .35, bottom: 0 } })
})

it('stops moving the handle after losing pointer capture', () => {
  const { pointer, box } = openCrop()
  pointer('pointerdown', 140)
  pointer('pointermove', 130)
  pointer('lostpointercapture', 130)
  pointer('pointermove', 100)
  expect(box.style.width).toBe('180px')
})
