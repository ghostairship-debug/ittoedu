// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { imageThumbnail } from '../../src/main/workbench/imageThumbnail'

it('keeps opaque, translucent and fully transparent pixels together in a PNG thumbnail', async () => {
  const source = await sharp(Buffer.from([10, 20, 30, 255, 10, 20, 30, 96, 10, 20, 30, 0]),
    { raw: { width: 3, height: 1, channels: 4 } }).png().toBuffer()
  const preview = await imageThumbnail(source)
  expect(preview).toMatchObject({ mimeType: 'image/png', width: 3, height: 1 })
  const pixels = await sharp(preview.bytes).raw().toBuffer()
  expect([pixels[3], pixels[7], pixels[11]]).toEqual([255, 96, 0])
})

it('keeps a fully opaque photo compact even if its source has an alpha channel', async () => {
  const source = await sharp({ create: { width: 480, height: 960, channels: 4, background: '#336699ff' } }).png().toBuffer()
  const preview = await imageThumbnail(source)
  expect(preview.mimeType).toBe('image/jpeg')
  expect(await sharp(preview.bytes).metadata()).toMatchObject({ format: 'jpeg', width: 240, height: 480 })
})
