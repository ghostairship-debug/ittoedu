// @vitest-environment node
import sharp from 'sharp'
import { beforeAll, expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { compressPortableImage, PORTABLE_IMAGE_COMPRESS_MIN_BYTES, transcodeGeneratedImage } from '../../src/main/workbench/images/imageTranscode'

const width = 384, height = 320
let opaque: Buffer, translucent: Buffer

beforeAll(async () => {
  // Fixed noise over a gradient. Both PNGs carry alpha, only one uses it.
  const pixels = Buffer.alloc(width * height * 4)
  let seed = 17
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels[i] = seed >>> 24
    pixels[i + 1] = seed >>> 16
    pixels[i + 2] = i / pixels.length * 255
    pixels[i + 3] = 255
  }
  const png = () => sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  opaque = await png()
  for (let i = 3; i < pixels.length / 2; i += 4) pixels[i] = 128
  translucent = await png()
  for (const image of [opaque, translucent]) expect(image.length).toBeGreaterThan(120 * 1024)
})

it('transcodes generated images to the requested format and leaves a matching image alone', async () => {
  expect((await transcodeGeneratedImage(opaque, 'image/png', 'png')).bytes).toBe(opaque)
  for (const format of ['jpeg', 'webp'] as const) {
    const result = await transcodeGeneratedImage(translucent, 'image/png', format)
    expect(result.mimeType).toBe('image/' + format)
    expect(await sharp(result.bytes).metadata()).toMatchObject({ format, width, height, hasAlpha: format === 'webp' })
    const png = await transcodeGeneratedImage(result.bytes, result.mimeType, 'png')
    expect(png.mimeType).toBe('image/png')
    expect(await sharp(png.bytes).metadata()).toMatchObject({ format: 'png', width, height })
  }
})

it('compresses large PNGs and preserves real translucency', async () => {
  for (const bytes of [opaque, translucent]) {
    const result = await compressPortableImage(bytes, 'image/png')
    expect(result.mediaType).toBe('image/webp')
    expect(result.bytes.byteLength).toBeLessThan(bytes.length * 0.85)
    const image = sharp(result.bytes)
    expect(await image.metadata()).toMatchObject({ format: 'webp', width, height })
    const alpha = await image.ensureAlpha().extractChannel('alpha').raw().toBuffer()
    expect(alpha[0]).toBe(bytes === opaque ? 255 : 128)
    expect(alpha.at(-1)).toBe(255)
  }
})

it('keeps small, unsupported, unreadable and already compact inputs intact', async () => {
  const small = await sharp(opaque).resize(32).png().toBuffer()
  expect(small.length).toBeLessThan(PORTABLE_IMAGE_COMPRESS_MIN_BYTES)
  const compact = await sharp(opaque).resize(768).webp({ quality: 45 }).toBuffer()
  expect(compact.length).toBeGreaterThanOrEqual(PORTABLE_IMAGE_COMPRESS_MIN_BYTES)
  for (const [bytes, mediaType] of [[small, 'image/png'], [opaque, 'image/gif'],
    [Buffer.alloc(PORTABLE_IMAGE_COMPRESS_MIN_BYTES), 'image/jpeg'], [compact, 'image/webp']] as const) {
    const result = await compressPortableImage(bytes, mediaType)
    expect(result.mediaType).toBe(mediaType)
    expect(result.bytes).toBe(bytes)
  }
})

it.each(['relative', 'inline'])('embeds a smaller WebP only in the default offline reader (%s PNG)', async kind => {
  const filename = 'index.html'
  const original = 'data:image/png;base64,' + opaque.toString('base64')
  const text = '<!doctype html><img src="' + (kind === 'inline' ? original : 'photo.png') + '">'
  const siblingFiles = new Map([['photo.png', opaque]])
  const closure = extractHtmlResources({ html: text, siblingFiles, portableData: true })
  const document = { filename, text, closure }
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const html = decode(await preparePortableHtml(document))
  const data = /<img[^>]*src="data:image\/webp;base64,([^"]+)"/.exec(html)
  expect(data).toBeTruthy()
  const embedded = Buffer.from(data![1], 'base64')
  expect(embedded.length).toBeLessThan(opaque.length * 0.85)
  expect(await sharp(embedded).metadata()).toMatchObject({ format: 'webp', width, height })
  expect(closure.resources[0].mediaType).toBe('image/png')
  const uncompressed = await preparePortableHtml(document, [], { readerProfile: 'uncompressed' })
  const sealed = await preparePortableHtml({ filename, text, bytes: Buffer.from(text), siblingFiles })
  for (const page of [uncompressed, sealed]) expect(decode(page).includes(original)).toBe(true)
})
