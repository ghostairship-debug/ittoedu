import { getImageDecoder } from '../imageDecoder'

export async function transcodeGeneratedImage(
  bytes: Uint8Array,
  mimeType: string,
  targetFormat: 'png' | 'jpeg' | 'webp',
): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }> {
  const target = `image/${targetFormat}` as const
  if (mimeType === target) return { bytes, mimeType: target }

  const image = getImageDecoder()(bytes)
  if (targetFormat === 'jpeg') image.flatten({ background: '#ffffff' }).jpeg({ quality: 88, mozjpeg: true })
  else if (targetFormat === 'webp') image.webp({ quality: 88 })
  else image.png({ compressionLevel: 9 })
  return { bytes: await image.toBuffer(), mimeType: target }
}

export const PORTABLE_IMAGE_COMPRESS_MIN_BYTES = 96 * 1024

export async function compressPortableImage(
  bytes: Uint8Array,
  mediaType: string,
): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const original = { bytes, mediaType }
  if (bytes.byteLength < PORTABLE_IMAGE_COMPRESS_MIN_BYTES ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) return original

  try {
    const image = getImageDecoder()(bytes)
    const metadata = await image.metadata()
    // A single-frame encode would discard the rest of an animated WebP.
    if (metadata.pages && metadata.pages > 1) return original
    const transparent = metadata.hasAlpha &&
      (await image.clone().extractChannel('alpha').raw().toBuffer()).some(alpha => alpha !== 255)
    const compressed = await image.autoOrient().webp(transparent ? { quality: 86, alphaQuality: 90 } : { quality: 82 }).toBuffer()
    return compressed.byteLength < bytes.byteLength * 0.85 ? { bytes: compressed, mediaType: 'image/webp' } : original
  } catch {
    return original
  }
}
