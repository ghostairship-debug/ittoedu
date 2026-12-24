// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { exportWorkflowImage, imageLayout } from '../../src/main/workbench/mediaFiles/workflowImageExport'

const source = { width: 40, height: 40 }
const image = () => sharp({ create: { ...source, channels: 4, background: '#40302080' } }).png().toBuffer()

it('derives a missing edge from the crop and respects the no-enlargement request', () => {
  expect(imageLayout({ crop: [5, 0, 25, 30], size: [12, null] }, source)).toMatchObject({ width: 12, height: 14 })
  expect(imageLayout({ size: [null, 24] }, { width: 6, height: 8 })).toMatchObject({ width: 18, height: 24 })
  expect(imageLayout({ size: [null, 24], noEnlarge: true }, { width: 6, height: 8 })).toMatchObject({ width: 6, height: 8 })
})

it('keeps straight-alpha colors after resizing and blends a requested matte only once', async () => {
  const data = await image()
  for (const background of [undefined, '#ffffff']) {
    const result = await exportWorkflowImage(data, source, 'tile.png', { size: [20, 20], background })
    const pixels = await sharp(result).ensureAlpha().raw().toBuffer()
    const expected = background ? [159, 151, 143, 255] : [64, 48, 32, 128]
    expected.forEach((value, i) => expect(Math.abs(pixels[i] - value)).toBeLessThanOrEqual(2))
  }
})

it('refuses impossible geometry or size budgets without changing dimensions or format', async () => {
  expect(() => imageLayout({ crop: [30, 0, 11, 35] }, source)).toThrow('裁切')
  expect(() => imageLayout({ fit: 'cover', size: [50, 20], noEnlarge: true }, source)).toThrow('不放大')
  await expect(exportWorkflowImage(await image(), source, 'badge.webp', { maxKB: 0.01 })).rejects.toThrow('大小限制')
})
