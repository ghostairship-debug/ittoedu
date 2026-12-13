import { getImageDecoder } from './imageDecoder'

export const PREVIEW_SIZE = 480
export const PREVIEW_MAX_BYTES = 20 * 1024 * 1024

/** A small model-facing thumbnail. The source owner keeps the original. */
export async function imageThumbnail(bytes: Uint8Array) {
  const sharp = getImageDecoder()
  const { data, info } = await sharp(bytes, { failOn: 'error' }).rotate()
    .resize({ width: PREVIEW_SIZE, height: PREVIEW_SIZE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 78 }).toBuffer({ resolveWithObject: true })
  return { bytes: new Uint8Array(data), width: info.width, height: info.height }
}
