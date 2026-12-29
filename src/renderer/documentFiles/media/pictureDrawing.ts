import { imageDerivativeTraits } from '../../../shared/imageDerivative'
import { pictureLayerSvg, type PictureLayer, type PictureLayers } from '../../../shared/html/pictureLayers'
import { maxEditedImagePixels, type MediaFileOperation, type MediaRectangle } from '../../../shared/workbench/mediaFiles'
import { mediaMaskRectangles, regionMask, selectionBounds, type Mark, type Point, type Size } from '../../workbench/regions/regionGeometry'

export const drawingNames = { text: '文字', ink: '画笔', rect: '矩形', ellipse: '椭圆', arrow: '箭头' }
export type Expansion = { top: number; bottom: number; left: number; right: number }

export function expandDrawing(board: PictureLayers, operation: Extract<MediaFileOperation, { type: 'image.expand' }>) {
  const width = board.width + operation.left + operation.right
  const height = board.height + operation.top + operation.bottom
  const sx = board.width / width, sy = board.height / height
  const expansion = { left: operation.left / width, top: operation.top / height, right: operation.right / width, bottom: operation.bottom / height }
  const items = board.items.map(layer => ({ ...layer,
    x: layer.x * sx + expansion.left, y: layer.y * sy + expansion.top,
    width: layer.width * sx, height: layer.height * sy, strokeWidth: layer.strokeWidth * sy,
    ...(layer.fontSize && { fontSize: layer.fontSize * sy }),
  }))
  return { board: { width, height, items }, expansion }
}

export function strokeLayer(layer: PictureLayer, points: Point[], size: Size): PictureLayer {
  const { width, height } = size
  let x = width, y = height, right = 0, bottom = 0
  for (const point of points) {
    x = Math.min(x, point.x); y = Math.min(y, point.y)
    right = Math.max(right, point.x); bottom = Math.max(bottom, point.y)
  }
  const w = Math.max(1, right - x), h = Math.max(1, bottom - y)
  return { ...layer, x: x / width, y: y / height, width: w / width, height: h / height,
    ...(layer.kind === 'ink' || layer.kind === 'arrow' ? {
      points: points.map(p => ({ x: (p.x - x) / w, y: (p.y - y) / h })),
    } : {}) }
}

export function textBounds(layer: PictureLayer, size: Size): PictureLayer {
  const ctx = document.createElement('canvas').getContext('2d')!
  const pixels = (layer.fontSize ?? .055) * size.height
  ctx.font = (layer.bold ? 'bold ' : '') + pixels + 'px sans-serif'
  const lines = (layer.text ?? '').split(/\r?\n/)
  const width = lines.reduce((n, line) => Math.max(n, ctx.measureText(line).width), pixels)
  return { ...layer, width: width / size.width, height: lines.length * pixels * 1.2 / size.height }
}

export function raster(size: Size) {
  if (size.width * size.height > maxEditedImagePixels) throw new Error('图片超过 6400 万像素，请缩小原图。')
  const canvas = document.createElement('canvas')
  canvas.width = size.width; canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法创建图片画布。')
  return context
}

async function png(ctx: CanvasRenderingContext2D) {
  const blob = await new Promise<Blob | null>(resolve => ctx.canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('未能生成图片。')
  return new Uint8Array(await blob.arrayBuffer())
}

export async function sourceKind(src: string) {
  const mime = /^data:([^;,]+)/.exec(src)?.[1]?.toLowerCase()
  if (mime === 'image/svg+xml') return 'SVG'
  if (mime === 'image/gif') return '动画'
  if (mime === 'image/jpeg') return '位图'
  let type: string, bytes: Uint8Array
  if (src.startsWith('blob:')) {
    const blob = await (await fetch(src)).blob()
    type = blob.type; bytes = new Uint8Array(await blob.arrayBuffer())
  } else if (mime && src.slice(0, src.indexOf(',')).endsWith(';base64')) {
    const decoded = atob(src.slice(src.indexOf(',') + 1))
    bytes = new Uint8Array(decoded.length)
    for (let i = 0; i < decoded.length; ++i) bytes[i] = decoded.charCodeAt(i)
    type = mime
  } else return '原图'
  if (type === 'image/svg+xml') return 'SVG'
  if (!['image/png', 'image/webp', 'image/jpeg', 'image/gif'].includes(type)) return '原图'
  return imageDerivativeTraits(bytes, type).animated ? '动画' : '位图'
}

function selectedPixels(marks: Mark[], size: Size) {
  const bounds = selectionBounds(marks, size)
  if (!bounds) throw new Error('请先框选或涂抹要修改的范围。')
  const { mask } = regionMask(marks, bounds)
  const box = { x: 0, y: 0, width: size.width, height: size.height }
  const runs = mediaMaskRectangles(mask, box, box)
  if (!runs.length) throw new Error('选区已擦除，请重新选择。')
  return runs
}

function baseCanvas(image: HTMLImageElement, size: Size) {
  const ctx = raster(size)
  ctx.drawImage(image, 0, 0, size.width, size.height)
  return ctx
}

export async function pictureSnapshot(image: HTMLImageElement, board: PictureLayers, marks: Mark[], baseOnly = false, runs?: MediaRectangle[]) {
  const { width, height } = board
  const ctx = baseCanvas(image, board)
  if (!baseOnly && board.items.length) {
    const overlay = new Image()
    const artwork = board.items.map(layer => pictureLayerSvg(layer, width, height)).join('')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' + artwork + '</svg>'
    overlay.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await overlay.decode()
    ctx.drawImage(overlay, 0, 0)
  }
  let mask: Uint8Array | undefined
  if (marks.length || runs?.length) {
    const matte = raster(board)
    matte.fillStyle = '#000'; matte.fillRect(0, 0, width, height)
    matte.fillStyle = '#fff'
    for (const r of runs ?? selectedPixels(marks, board)) matte.fillRect(
      Math.round(r.x * width), Math.round(r.y * height), Math.round(r.width * width), Math.round(r.height * height))
    mask = await png(matte)
  }
  return { image: await png(ctx), mask, width, height }
}

// Keep overlays out of the bitmap pass. The native decoder applies each
// operation to a lossless working image, never to the page or original file.
export async function picturePixels(image: HTMLImageElement, board: PictureLayers,
  operation: MediaFileOperation, local: boolean, marks: Mark[]) {
  const runs = local ? selectedPixels(marks, board) : []
  if (local && (operation.type === 'image.mosaic-region' || operation.type === 'image.adjust' || operation.type === 'image.recolor'))
    operation = { ...operation, rectangles: runs }
  const ctx = baseCanvas(image, board)
  const { content } = await window.desktopAPI.mediaFiles!({
    type: 'media-file.preview-image', binding: { path: 'picture.png', fileVersion: 'draft', bindingVersion: 1 },
    operations: [operation], bytes: await png(ctx),
  })
  if (content.kind !== 'image') throw new Error('未能读取处理后的图片。')
  const { width, height, bytes } = content
  const result = operation.type === 'image.expand' ? expandDrawing(board, operation) :
    { board: { ...board, width, height }, expansion: undefined }
  return { ...result, image: { name: '图片.png', mimeType: 'image/png', bytes } }
}
