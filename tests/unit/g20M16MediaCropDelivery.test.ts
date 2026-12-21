// @vitest-environment node
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { prepareGlxImageDisplay } from '../../src/core/v2/glxImage'
import { prepareImageResource } from '../../src/main/workbench/admittedImageResource'
import { encodeImageTransformPng } from '../../src/shared/imageTransform'
import { uncut } from '../../src/shared/workbench/glxImageDisplay'

const png = encodeImageTransformPng({ width: 8, height: 4, data: new Uint8Array(8 * 4 * 4) })
const crop = { left: .125, top: .25, right: .25, bottom: 0 }
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" fill="red"/></svg>'

async function deliver(extension: 'png' | 'webp' | 'svg', bytes: Uint8Array, edges?: typeof crop) {
  const path = 'files/original.' + extension
  const photo = { pageId: 'start', id: 'photo', path, shared: true, frame: { x: 0, y: 0, w: 560, h: 280, z: 1 } }
  const model = createGlxModel({ title: '图片交付', files: {
    [path]: bytes,
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [photo], cameras: [], states: [] })),
  } })
  const edited = edges ? prepareGlxImageDisplay(model, { pageId: photo.pageId, blockId: photo.id },
    { kind: 'crop', crop: edges }) : model
  const project = modelToProjectData(edited)
  const result = await compileDelivery(project)
  const block = JSDOM.fragment(result.html).querySelector<HTMLElement>('[data-block="photo"]')!
  const image = block.querySelector('img')!
  const mime = extension === 'svg' ? 'image/svg+xml' : 'image/' + extension
  expect(image.getAttribute('src')).toBe('data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64'))
  return { block, image, photo: project.canvas.blocks[0] }
}

async function source(extension: 'webp' | 'svg') {
  return extension === 'webp'
    ? sharp({ create: { width: 12, height: 6, channels: 4, background: '#ff0000' } }).webp().toBuffer()
    : Buffer.from(svg)
}

describe('M16 GLX image crop delivery', () => {
  it('clips the original PNG at the authored edges and delivers its 5:3 visible frame', async () => {
    const { photo, block, image } = await deliver('png', png, crop)
    expect(photo).toMatchObject({ image: { crop }, frame: { x: 70, y: 70, w: 350, h: 210 } })
    expect(block.style).toMatchObject({ left: '70px', top: '70px', width: '350px', height: '210px' })
    expect(image.parentElement!.style.overflow).toBe('hidden')
    expect(image.style.position).toBe('absolute')
    expect(image.style.width).toBe('160%')
    expect(image.style.left).toBe('60%')
    expect(image.style.transform).toMatch(/translate\(-50%,\s*-50%\)/)
    expect(parseFloat(image.style.top)).toBeCloseTo(100 / 3)
    expect(parseFloat(image.style.height)).toBeCloseTo(400 / 3)
  })

  it.each(['webp', 'svg'] as const)('embeds a cropped %s with its original content', async extension => {
    const { block, image } = await deliver(extension, await source(extension), crop)
    expect(parseFloat(block.style.width) / parseFloat(block.style.height)).toBeCloseTo(5 / 3)
    expect(image.parentElement!.style.overflow).toBe('hidden')
  })

  it.each(['utf-16le', 'utf-16be'] as const)('preserves the BOM and crop for a %s SVG', async encoding => {
    const bytes = Buffer.from('\uFEFF<?xml version="1.0" encoding="UTF-16"?>' + svg, 'utf16le')
    if (encoding === 'utf-16be') bytes.swap16()
    const { block, image } = await deliver('svg', bytes, crop)
    expect(parseFloat(block.style.width) / parseFloat(block.style.height)).toBeCloseTo(5 / 3)
    expect(image.style.width).toBe('160%')
  })

  it.each(['webp', 'svg'] as const)('keeps the full %s when all crop edges are zero', async extension => {
    const { block, image } = await deliver(extension, await source(extension), uncut)
    expect(block.style).toMatchObject({ left: '0px', top: '0px', width: '560px', height: '280px' })
    expect(image.style).toMatchObject({ width: '100%', height: '100%', left: '50%', top: '50%' })
  })

  it('keeps the simple image element and extent when no edits were made', async () => {
    const { block, image } = await deliver('png', png)
    expect(image.parentElement).toBe(block)
    expect(block.style).toMatchObject({ width: '560px', height: '280px' })
  })

  it('rejects unreadable image dimensions before accepting an original for editing', async () => {
    await expect(prepareImageResource({ filename: 'broken.png', mimeType: 'image/png',
      bytes: new Uint8Array([1, 2, 3]) }, () => 'photo')).rejects.toThrow(/unsupported image format/i)
  })
})


