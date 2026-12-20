import type { DesignBoard, DesignLayer } from './designBoard'
import { canvasTextLines } from './canvasText'

export async function decodeDesignImage(blob: Blob): Promise<HTMLImageElement> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(blob.type)) throw new Error('支持 PNG、JPEG、WebP 和 AVIF 图片。')
  const src = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = src
    await image.decode()
    return image
  } finally { URL.revokeObjectURL(src) }
}

/** A number is a height that fits the remaining lines without moving the first one off its anchor. */
export type TextOverflow = number | 'manual' | 'corner'

/** Fit a short overhang only when wrapping would put the next baseline
 * outside the frame. Leave explicit breaks, long text and true multiline
 * frames to the normal line breaker and its existing height controls. */
export function designTextLines(ctx: CanvasRenderingContext2D, layer: DesignLayer) {
  const { text, width, height, fontSize } = layer
  if (height < fontSize * (.65 + 1.25) && !/[\r\n]/.test(text)) {
    const metrics = ctx.measureText(text)
    const excess = metrics.width - width
    if (excess > 0 && excess <= Math.min(width * .1, fontSize / 2) &&
      fontSize * .65 + metrics.actualBoundingBoxDescent <= height) {
      return { lines: [text], fitted: true }
    }
  }
  return { lines: canvasTextLines(ctx, text, width), fitted: false }
}

function drawText(ctx: CanvasRenderingContext2D, layer: DesignLayer, boardHeight: number): TextOverflow | undefined {
  const { width, fontSize, align } = layer
  ctx.font = `${layer.bold ? 700 : 400} ${fontSize}px system-ui, sans-serif`
  ctx.textAlign = align; ctx.textBaseline = 'middle'
  const left = align === 'left' ? 0 : align === 'right' ? width : width / 2
  let y = fontSize * .65
  const room = layer.rotation || layer.flipY || layer.y < 0 ? 0 : boardHeight - layer.y
  const radius = Math.min(layer.radius, width / 2, layer.height / 2)
  let nearCorner = false
  let overflow: TextOverflow | undefined
  const { lines, fitted } = designTextLines(ctx, layer)
  for (const line of lines) {
    const visible = y <= layer.height + fontSize
    if (line.trim()) {
      // Stop measuring once neither drawing nor a one-click fit is possible.
      if (!visible && (overflow === 'manual' || y > room + fontSize)) return 'manual'
      const metrics = ctx.measureText(line)
      const bottom = y + metrics.actualBoundingBoxDescent
      if (radius && !nearCorner) {
        // roundRect clips against a quarter circle. The ink bounds can touch
        // that arc even when all lines fit the rectangular layer.
        const scale = fitted ? width / metrics.width : 1
        const dx = Math.min(left - metrics.actualBoundingBoxLeft * scale, width - left - metrics.actualBoundingBoxRight * scale)
        const dy = Math.min(y - metrics.actualBoundingBoxAscent, layer.height - bottom)
        nearCorner = dx < radius && dy < radius && (radius - dx) ** 2 + (radius - dy) ** 2 > radius ** 2
      }
      if (overflow !== 'manual' && !fitted && (metrics.width > width || bottom > layer.height)) {
        const height = Math.ceil(Math.max(bottom, y + fontSize * .6))
        overflow = metrics.width > width || height > room ? 'manual' : height
      }
      if (fitted) ctx.fillText(line, left, y, width)
      else if (visible) ctx.fillText(line, left, y)
    }
    y += fontSize * 1.25
  }
  return overflow ?? (nearCorner ? 'corner' : undefined)
}

export function renderDesign(canvas: HTMLCanvasElement, board: DesignBoard, images: Map<Blob, HTMLImageElement>, scale: number, exporting = false) {
  const width = Math.max(1, Math.round(board.width * scale)), height = Math.max(1, Math.round(board.height * scale))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布绘制不可用。')
  ctx.setTransform(width / board.width, 0, 0, height / board.height, 0, 0)
  ctx.clearRect(0, 0, board.width, board.height)
  if (!board.transparent) { ctx.fillStyle = board.background; ctx.fillRect(0, 0, board.width, board.height) }
  const clippedText = new Map<string, TextOverflow>()
  for (const layer of board.layers) {
    if (layer.hidden) continue
    const { width: w, height: h } = layer
    ctx.save()
    try {
      ctx.translate(layer.x + w / 2, layer.y + h / 2)
      ctx.rotate(layer.rotation * Math.PI / 180)
      if (layer.flip || layer.flipY) ctx.scale(layer.flip ? -1 : 1, layer.flipY ? -1 : 1)
      ctx.globalCompositeOperation = layer.blend ?? 'source-over'
      ctx.translate(-w / 2, -h / 2)
      ctx.globalAlpha = layer.opacity
      ctx.beginPath()
      if (layer.type === 'ellipse') ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
      else ctx.roundRect(0, 0, w, h, layer.radius)
      ctx.clip()
      ctx.fillStyle = layer.color
      if (layer.type === 'text') {
        const overflow = drawText(ctx, layer, board.height)
        if (overflow !== undefined) clippedText.set(layer.id, overflow)
      }
      else if (layer.image) {
        const image = images.get(layer.image)
        if (!image) { if (exporting) throw new Error('图片尚未就绪，未导出不完整的画布。'); continue }
        const ratio = (layer.fit === 'cover' ? Math.max : Math.min)(w / image.naturalWidth, h / image.naturalHeight)
        const iw = layer.fit === 'fill' ? w : image.naturalWidth * ratio, ih = layer.fit === 'fill' ? h : image.naturalHeight * ratio
        ctx.drawImage(image, (w - iw) / 2, (h - ih) / 2, iw, ih)
      } else {
        if (layer.gradient) {
          const radians = (layer.gradientAngle ?? 45) * Math.PI / 180
          const c = Math.cos(radians), s = Math.sin(radians)
          const length = (w * Math.abs(c) + h * Math.abs(s)) / 2
          const gradient = ctx.createLinearGradient(w/2 - c * length, h/2 - s * length, w/2 + c * length, h/2 + s * length)
          gradient.addColorStop(0, layer.color); gradient.addColorStop(1, layer.gradient)
          ctx.fillStyle = gradient
        }
        ctx.fill()
      }
      if (layer.borderWidth) {
        ctx.lineWidth = 2 * layer.borderWidth
        ctx.strokeStyle = layer.border ?? '#182e30'
        ctx.stroke()
      }
    } finally { ctx.restore() }
  }
  return clippedText
}

/** Snapshot visible layers at document resolution, never the zoomed editor or its selection. */
export async function designPng(board: DesignBoard, images?: Map<Blob, HTMLImageElement>, signal?: AbortSignal) {
  const decoded = images ?? new Map<Blob, HTMLImageElement>()
  if (!images) {
    for (const layer of board.layers) {
      signal?.throwIfAborted()
      if (!layer.hidden && layer.image && !decoded.has(layer.image))
        decoded.set(layer.image, await decodeDesignImage(layer.image))
    }
    await document.fonts.ready
  }
  signal?.throwIfAborted()
  const output = document.createElement('canvas')
  try {
    renderDesign(output, board, decoded, 1, true)
    const blob = await new Promise<Blob>((resolve, reject) => output.toBlob(result => result ? resolve(result) : reject(new Error('PNG 编码失败。')), 'image/png'))
    signal?.throwIfAborted()
    return new File([blob], (board.name.slice(0, 110) || '画布').replace(/[\\/:*?"<>|]/g, '_') + '.png', { type: 'image/png' })
  } finally { output.width = output.height = 0 }
}
