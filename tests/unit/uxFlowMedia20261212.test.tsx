import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createImageData } from '@/components/image/data'
import { FlowMediaCropEditor } from '@/renderer/ui/flow/FlowMediaCropEditor'

afterEach(cleanup)

it('hides discarded source pixels in the contain margins as the Flow crop sliders move', () => {
  const imageData = createImageData('photo', '双色图')
  const instance = { id: 'photo', definitionId: 'guoling.image', data: imageData }
  const onConfirm = vi.fn()
  render(<FlowMediaCropEditor instance={instance} imageData={imageData} url="asset://photo" onConfirm={onConfirm} onCancel={vi.fn()} />)
  const preview = screen.getByAltText('双色图')
  Object.defineProperties(preview, { naturalWidth: { value: 240 }, naturalHeight: { value: 120 } })
  fireEvent.load(preview)

  fireEvent.change(screen.getByLabelText('左裁剪'), { target: { value: '0.5' } })
  expect(preview.style.clipPath).toBe('inset(0% 0% 0% 50%)')
  fireEvent.change(screen.getByLabelText('上裁剪'), { target: { value: '0.25' } })
  expect(preview.style.clipPath).toBe('inset(25% 0% 0% 50%)')
  expect(onConfirm).not.toHaveBeenCalled()
})
