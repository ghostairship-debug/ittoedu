import { z } from 'zod'
import { maxEditedImagePixels } from '../../../shared/workbench/mediaFiles'
import { getImageDecoder } from '../imageDecoder'

const pixel = z.int().positive()
export const imageExportSpec = z.strictObject({
  size: z.union([z.tuple([pixel, pixel.nullable()]), z.tuple([z.null(), pixel])]).optional(),
  crop: z.tuple([z.int().nonnegative(), z.int().nonnegative(), pixel, pixel]).optional(),
  fit: z.enum(['cover', 'contain', 'inside']).optional(),
  noEnlarge: z.boolean().optional(),
  background: z.string().regex(/^#[\da-f]{6}$/i).optional(),
  maxKB: z.number().positive().optional(),
})
type ExportSpec = z.infer<typeof imageExportSpec>

export function imageLayout(spec: ExportSpec, source: { width: number; height: number }) {
  const [left, top, width, height] = spec.crop ?? [0, 0, source.width, source.height]
  if (left + width > source.width || top + height > source.height)
    throw new Error('裁切区域超出当前图片范围。')
  const [w, h] = spec.size ?? [width, height]
  const region = { left, top, width, height }
  const fit = w === null || h === null ? 'inside' : spec.fit ?? 'contain'
  const sx = (w ?? Infinity) / width, sy = (h ?? Infinity) / height
  if (fit === 'cover' && spec.noEnlarge && Math.max(sx, sy) > 1)
    throw new Error('原图无法在不放大的前提下铺满目标尺寸。')
  const scale = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy, spec.noEnlarge ? 1 : Infinity)
  const resized = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
  const output = fit === 'inside' || w === null || h === null ? resized : { width: w, height: h }
  if (output.width * output.height > maxEditedImagePixels) throw new Error('导出图片超过 6400 万像素，请缩小尺寸。')
  return { region, resized, fit, ...output }
}

/** Scale and place the original once. Quality trials always use those same
 * pixels, so transcoding to a byte budget never compounds lossy compression. */
export async function exportWorkflowImage(bytes: Uint8Array, source: { width: number; height: number },
  name: string, spec: ExportSpec, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const sharp = getImageDecoder()
  const { region, resized, fit, width, height } = imageLayout(spec, source)
  let image = sharp(bytes).autoOrient()
  if (spec.crop) image = image.extract(region)
  if (fit === 'cover') image = image.resize(width, height, { fit, position: 'centre' })
  else {
    if (resized.width !== region.width || resized.height !== region.height)
      image = image.resize(resized.width, resized.height, { fit: 'fill' })
    const x = width - resized.width, y = height - resized.height
    if (x || y) image = image.extend({ left: Math.floor(x / 2), right: Math.ceil(x / 2),
      top: Math.floor(y / 2), bottom: Math.ceil(y / 2), background: '#00000000' })
  }
  const jpeg = /\.jpe?g$/i.test(name), png = /\.png$/i.test(name)
  const pixels = await image.ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  if (pixels.info.width !== width || pixels.info.height !== height) throw new Error('图片尺寸与导出要求不符。')
  const limit = spec.maxKB === undefined ? Infinity : Math.floor(spec.maxKB * 1024)
  const encode = (quality: number) => {
    signal?.throwIfAborted()
    // raw() has already undone alpha premultiplication after resize. The
    // output flag records a past operation, not the state of the buffer.
    const pipeline = sharp(pixels.data, { raw: { width, height, channels: pixels.info.channels } })
    if (spec.background || jpeg) pipeline.flatten({ background: spec.background ?? '#ffffff' })
    if (png) return pipeline.png({ compressionLevel: spec.maxKB ? 9 : 6 }).toBuffer()
    return jpeg ? pipeline.jpeg({ quality }).toBuffer() : pipeline.webp({ quality }).toBuffer()
  }
  let result = await encode(90)
  if (result.length <= limit) return result
  if (!png) {
    let low = 1, high = 89
    while (low <= high) {
      const q = Math.floor((low + high) / 2)
      const trial = await encode(q)
      if (trial.length <= limit) { result = trial; low = q + 1 }
      else high = q - 1
    }
  }
  if (result.length > limit) throw new Error(name + ' 无法在保持指定尺寸和格式的同时满足文件大小限制。')
  return result
}
