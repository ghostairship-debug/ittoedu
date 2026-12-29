import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageEditControls } from '../../src/renderer/editing/image/ImageEditPanel'
import { cropStyle, imageControls, reflectCrop } from '../../src/renderer/documentFiles/html/htmlImageAppearance'

afterEach(cleanup)

it('连续拖动只预览，松手合并一次调色并保留原有滤镜', () => {
  const { image, style } = imageControls({ filter: 'sepia(0.4) brightness(80%)' }, 400, 200)
  const commit = vi.fn(), preview = vi.fn()
  render(<ImageEditControls image={image} patch={change => commit(style(change))}
    preview={change => preview(change && style(change))} close={() => {}} />)
  const slider = screen.getByLabelText('亮度（%）滑块')
  expect(slider).toHaveValue('80')
  fireEvent.change(slider, { target: { value: '85' } })
  fireEvent.change(slider, { target: { value: '115' } })
  expect(preview).toHaveBeenLastCalledWith({ filter: 'sepia(0.4) brightness(1.15)' })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.pointerUp(slider)
  fireEvent.blur(slider)
  expect(preview).toHaveBeenLastCalledWith(null)
  expect(commit).toHaveBeenCalledExactlyOnceWith({ filter: 'sepia(0.4) brightness(1.15)' })
})

it('反射后裁剪按屏幕方向操作，边框和羽化保持图片和热区的原始尺寸', () => {
  const { image, style, crop, borderStyle, reset } = imageControls({ scale: '-1.5 2', 'clip-path': 'inset(5% 12% 0% 8%)' }, 400, 200)
  expect(reset).toMatchObject({ scale: '1.5 2' })
  expect(imageControls({ scale: '1.5 2' }, 400, 200).reset).not.toHaveProperty('scale')
  const visible = reflectCrop(crop, image)
  expect(visible).toMatchObject({ left: .12, right: .08 })
  expect(cropStyle(reflectCrop({ ...visible, left: .25 }, image))).toEqual({ 'clip-path': 'inset(5% 25% 0% 8%)' })
  expect(borderStyle({ width: 4, color: '#303030' })).toEqual({ outline: '4px solid #303030', 'outline-offset': '-4px' })
  const patch = style({ filters: { feather: .4 } })
  expect(patch['mask-composite']).toBe('intersect')
  expect(imageControls(patch, 400, 200).image.filters?.feather).toBeCloseTo(.4)
})
