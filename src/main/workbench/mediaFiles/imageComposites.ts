import { imageDerivativeTraits } from '../../../shared/imageDerivative'
import { getImageDecoder } from '../imageDecoder'
import type { MediaFileOperation } from '../../../shared/workbench/mediaFiles'

type Placement = Extract<MediaFileOperation, { type: 'image.place' }>
type Mosaic = Extract<MediaFileOperation, { type: 'image.mosaic' | 'image.mosaic-region' }>

// A normalized drag can decode 29px as 28.999999999999996px. Snap only
// roundoff at integer boundaries, keeping genuinely partial pixels covered.
export function pixelBounds(width: number, height: number, x0: number, y0: number, x1: number, y1: number) {
  const snap = (value: number, size: number) =>
    Math.abs(value - Math.round(value)) <= 2 * Number.EPSILON * size ? Math.round(value) : value
  const left = Math.max(0, Math.min(width - 1, Math.floor(snap(x0, width))))
  const top = Math.max(0, Math.min(height - 1, Math.floor(snap(y0, height))))
  return { left, top, width: Math.max(1, Math.min(width, Math.ceil(snap(x1, width))) - left),
    height: Math.max(1, Math.min(height, Math.ceil(snap(y1, height))) - top) }
}

export async function placeImage(op: Placement, box: { width: number; height: number; left: number; top: number }) {
  const { width, height, left, top } = box
  // Never resolve a new path or decode markup as an overlay. Bytes belong to the draft.
  const head = Buffer.from(op.bytes.buffer, op.bytes.byteOffset, Math.min(op.bytes.byteLength, 12))
  if (!(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    && head.toString('hex', 0, 8) !== '89504e470d0a1a0a'
    && !(head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP')
    && head.toString('ascii', 4, 8) !== 'ftyp') throw new Error('请选择 PNG、JPEG、WebP 或 AVIF 静态图片。')
  const sharp = getImageDecoder()
  const image = sharp(op.bytes, { limitInputPixels: 40_000_000 })
  const info = await image.metadata()
  const mime = info.format === 'png' ? 'image/png' : info.format === 'webp' ? 'image/webp' : 'application/octet-stream'
  if (!['png', 'jpeg', 'webp'].includes(info.format ?? '') && !(info.format === 'heif' && info.compression === 'av1')
    || (info.pages ?? 1) !== 1
    || (info.format === 'png' || info.format === 'webp') && imageDerivativeTraits(op.bytes, mime).animated) throw new Error('叠加图片需为单帧 PNG、JPEG、WebP 或 AVIF。')
  const rendered = image.autoOrient().resize(width, height, { fit: op.fit, background: '#00000000' }).ensureAlpha()
  if (op.opacity < 1) rendered.composite([{ input: { create: { width, height, channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: op.opacity } } }, blend: 'dest-in' }])
  return { input: await rendered.png().toBuffer(), left, top }
}

/** Downsample only the affected patch, then clip to the pen or the selected mask. */
export async function mosaicPatch(working: Buffer, width: number, height: number, op: Mosaic) {
  const sharp = getImageDecoder()
  const stroke = op.type === 'image.mosaic' ? Math.max(1, op.strokeWidth * Math.min(width, height)) : 0, radius = stroke / 2
  let x0 = width, x1 = 0, y0 = height, y1 = 0
  if (op.type === 'image.mosaic-region') for (const rect of op.rectangles) {
    x0 = Math.min(x0, rect.x * width); x1 = Math.max(x1, (rect.x + rect.width) * width)
    y0 = Math.min(y0, rect.y * height); y1 = Math.max(y1, (rect.y + rect.height) * height)
  }
  else for (const { x, y } of op.points) {
    x0 = Math.min(x0, x * width - radius); x1 = Math.max(x1, x * width + radius)
    y0 = Math.min(y0, y * height - radius); y1 = Math.max(y1, y * height + radius)
  }
  const { left, top, width: w, height: h } = pixelBounds(width, height, x0, y0, x1, y1)
  const mini = await sharp(working).extract({ left, top, width: w, height: h })
    .resize(Math.max(1, Math.round(w / op.block)), Math.max(1, Math.round(h / op.block)), { fit: 'fill' }).png().toBuffer()
  let shape: string
  if (op.type === 'image.mosaic-region') {
    const path = op.rectangles.map(rect =>
      `M${rect.x * width - left},${rect.y * height - top}h${rect.width * width}v${rect.height * height}h-${rect.width * width}Z`).join('')
    shape = `<path d="${path}" shape-rendering="crispEdges" fill="white"/>`
  } else {
    const points = op.points.map(({ x, y }) => `${(x * width - left).toFixed(2)},${(y * height - top).toFixed(2)}`).join(' ')
    const dot = op.points[0]!
    shape = `<polyline points="${points}" fill="none" stroke="white" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${dot.x * width - left}" cy="${dot.y * height - top}" r="${radius}" fill="white"/>`
  }
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${shape}</svg>`)
  const [origRaw, mosaicRaw, maskRaw] = await Promise.all([
    sharp(working).extract({ left, top, width: w, height: h }).ensureAlpha().raw().toBuffer(),
    sharp(mini).resize(w, h, { fit: 'fill', kernel: 'nearest' }).ensureAlpha().raw().toBuffer(),
    sharp(mask).ensureAlpha().raw().toBuffer(),
  ])
  // Perform one coverage-weighted straight-alpha replacement so opaque edges
  // stay opaque (255) and semi-transparent fills preserve their alpha (~128).
  const blended = Buffer.allocUnsafe(w * h * 4)
  for (let i = 0; i < w * h * 4; i += 4) {
    const cover = maskRaw[i + 3]! / 255
    const oa = origRaw[i + 3]! / 255
    const ma = mosaicRaw[i + 3]! / 255
    const outA = ma * cover + oa * (1 - cover)
    if (outA <= 0) {
      blended[i] = 0; blended[i + 1] = 0; blended[i + 2] = 0; blended[i + 3] = 0
    } else {
      const mWeight = ma * cover
      const oWeight = oa * (1 - cover)
      blended[i] = Math.round((mosaicRaw[i]! * mWeight + origRaw[i]! * oWeight) / outA)
      blended[i + 1] = Math.round((mosaicRaw[i + 1]! * mWeight + origRaw[i + 1]! * oWeight) / outA)
      blended[i + 2] = Math.round((mosaicRaw[i + 2]! * mWeight + origRaw[i + 2]! * oWeight) / outA)
      blended[i + 3] = Math.round(outA * 255)
    }
  }
  const clearRect = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
  const input = await sharp(blended, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
  return [{ input: clearRect, left, top, blend: 'dest-out' as const }, { input, left, top, blend: 'over' as const }]
}
