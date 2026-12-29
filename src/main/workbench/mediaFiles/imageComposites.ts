import { imageDerivativeTraits } from '../../../shared/imageDerivative'
import { getImageDecoder } from '../imageDecoder'
import type { MediaFileOperation } from '../../../shared/workbench/mediaFiles'

type Placement = Extract<MediaFileOperation, { type: 'image.place' }>
type Mosaic = Extract<MediaFileOperation, { type: 'image.mosaic' | 'image.mosaic-region' }>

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
  let left = width, right = 0, top = height, bottom = 0
  if (op.type === 'image.mosaic-region') for (const rect of op.rectangles) {
    left = Math.min(left, rect.x * width); right = Math.max(right, (rect.x + rect.width) * width)
    top = Math.min(top, rect.y * height); bottom = Math.max(bottom, (rect.y + rect.height) * height)
  }
  else for (const { x, y } of op.points) {
    left = Math.min(left, x * width - radius); right = Math.max(right, x * width + radius)
    top = Math.min(top, y * height - radius); bottom = Math.max(bottom, y * height + radius)
  }
  left = Math.max(0, Math.floor(left)); top = Math.max(0, Math.floor(top))
  const w = Math.min(width, Math.ceil(right)) - left, h = Math.min(height, Math.ceil(bottom)) - top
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
  const input = await sharp(mini).resize(w, h, { fit: 'fill', kernel: 'nearest' }).ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
  // Cut out the masked area before placing the mosaic so semi-transparent
  // pixels replace the original alpha instead of compounding with source-over.
  return [{ input: mask, left, top, blend: 'dest-out' as const }, { input, left, top, blend: 'over' as const }]
}
