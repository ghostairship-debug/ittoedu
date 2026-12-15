import { getImageDecoder } from './imageDecoder'

export const PREVIEW_SIZE = 480
export const PREVIEW_MAX_BYTES = 20 * 1024 * 1024

function hasTransparency(pixels: Uint8Array, channels: number) {
  for (let i = channels - 1; i < pixels.length; i += channels) if (pixels[i] !== 255) return true
  return false
}

/** A small model-facing thumbnail. The source owner keeps the original. */
export async function imageThumbnail(bytes: Uint8Array) {
  const sharp = getImageDecoder()
  const { data, info } = await sharp(bytes, { failOn: 'error' }).rotate()
    .resize({ width: PREVIEW_SIZE, height: PREVIEW_SIZE, fit: 'inside', withoutEnlargement: true })
    .raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  // Check only the small raster. An opaque photo can still have an alpha channel.
  const transparent = info.hasAlpha && hasTransparency(data, channels)
  const thumbnail = sharp(data, { raw: { width, height, channels } })
  const encoded = await (transparent ? thumbnail.png() : thumbnail.jpeg({ quality: 78 })).toBuffer()
  return { bytes: new Uint8Array(encoded), mimeType: transparent ? 'image/png' : 'image/jpeg', width, height } as const
}
