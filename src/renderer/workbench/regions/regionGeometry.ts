import { maxRegionImageSide } from '../../../shared/workbench/visualRegion'

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Box extends Point, Size {}
export type Mark = { mode: 'rectangle'; start: Point; end: Point } | { mode: 'brush'; size: number; points: Point[]; erase?: boolean }

export function intersection(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  if (width > 0 && height > 0) return { x, y, width, height }
}

export function rectangle(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export function selectionBounds(marks: readonly Mark[], viewport: Size) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const mark of marks) {
    if (mark.mode === 'brush' && mark.erase) continue
    const radius = mark.mode === 'brush' ? mark.size / 2 : 0
    for (const point of mark.mode === 'brush' ? mark.points : [mark.start, mark.end]) {
      left = Math.min(left, point.x - radius); right = Math.max(right, point.x + radius)
      top = Math.min(top, point.y - radius); bottom = Math.max(bottom, point.y + radius)
    }
  }
  if (!Number.isFinite(left)) return
  return intersection({ x: 0, y: 0, ...viewport }, rectangle(
    { x: Math.floor(left), y: Math.floor(top) }, { x: Math.ceil(right), y: Math.ceil(bottom) }))
}

/** Crop and DOM hits share this mask. Nothing in the gap between strokes is selected. */
function paintMask(ctx: CanvasRenderingContext2D, marks: readonly Mark[]) {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'
  for (const mark of marks) {
    ctx.globalCompositeOperation = mark.mode === 'brush' && mark.erase ? 'destination-out' : 'source-over'
    if (mark.mode === 'rectangle') {
      const { x, y, width, height } = rectangle(mark.start, mark.end)
      ctx.fillRect(x, y, width, height)
    } else if (mark.points.length) {
      const [point] = mark.points
      ctx.beginPath()
      if (mark.points.length === 1) {
        ctx.arc(point.x, point.y, mark.size / 2, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.lineWidth = mark.size
        ctx.moveTo(point.x, point.y)
        for (let i = 1; i < mark.points.length; ++i) ctx.lineTo(mark.points[i].x, mark.points[i].y)
        ctx.stroke()
      }
    }
  }
}

export interface Mask { crop: Box; rgba: Uint8ClampedArray }

// Pixel centres in frozen viewport coordinates, including under fractional layout/zoom.
function maskLimits(crop: Box, target: Box) {
  const left = Math.max(0, Math.ceil(target.x - crop.x - 0.5)), top = Math.max(0, Math.ceil(target.y - crop.y - 0.5))
  const right = Math.min(crop.width, Math.ceil(target.x + target.width - crop.x - 0.5))
  const bottom = Math.min(crop.height, Math.ceil(target.y + target.height - crop.y - 0.5))
  return { left, top, right, bottom }
}

export function maskBounds(mask: Mask, target: Box): Box | undefined {
  const { crop, rgba } = mask
  const { left, top, right, bottom } = maskLimits(crop, target)
  if (left >= right || top >= bottom) return
  let minX = right, maxX = left - 1, minY = bottom, maxY = top - 1
  for (let y = top; y < bottom; y++) {
    const start = y * crop.width
    let first = left, last = right - 1
    while (first <= last && !rgba[4 * (start + first) + 3]) ++first
    if (first > last) continue
    while (last > first && !rgba[4 * (start + last) + 3]) --last
    minX = Math.min(minX, first); maxX = Math.max(maxX, last)
    minY = Math.min(minY, y); maxY = y
  }
  if (maxX < minX) return
  return intersection(target, { x: minX + crop.x, y: minY + crop.y, width: maxX - minX + 1, height: maxY - minY + 1 })
}

/** Preserve every painted run, merging matching rows. The viewport clip limits what
 * can be changed, but coordinates remain relative to the entire (possibly zoomed) page. */
export function mediaMaskRectangles({ crop, rgba }: Mask, visible: Box, page: Box): Box[] {
  const { left, top, right, bottom } = maskLimits(crop, visible)
  const runs: Box[] = []
  let previous = new Map<number, Box>()
  for (let y = top; y < bottom; y++) {
    const row = y * crop.width, current = new Map<number, Box>()
    let x = left
    while (x < right) {
      if (!rgba[(row + x) * 4 + 3]) { x++; continue }
      const start = x++
      while (x < right && rgba[(row + x) * 4 + 3]) x++
      let run = previous.get(start)
      if (run && run.width === x - start) run.height++
      else {
        run = { x: crop.x + start, y: crop.y + y, width: x - start, height: 1 }
        runs.push(run)
      }
      current.set(start, run)
    }
    previous = current
  }
  return runs.map(run => {
    const box = intersection(run, visible)!
    return { x: (box.x - page.x) / page.width, y: (box.y - page.y) / page.height,
      width: Math.min(1, box.width / page.width), height: Math.min(1, box.height / page.height) }
  })
}

/** At most one actual selected pixel per tile, nearest to centre. Never probe the rectangular gaps. */
export function maskSamples(mask: Mask, target: Box, grid = 7): Point[] {
  const { crop, rgba } = mask, clip = intersection(crop, target)
  if (!clip) return []
  const points: Point[] = [], distances: number[] = []
  for (let y = Math.max(0, Math.ceil(clip.y - crop.y - 0.5)); y < clip.y + clip.height - crop.y - 0.5; y++) {
    for (let x = Math.max(0, Math.ceil(clip.x - crop.x - 0.5)); x < clip.x + clip.width - crop.x - 0.5; x++) {
      if (!rgba[4 * (y * crop.width + x) + 3]) continue
      const px = crop.x + x + 0.5, py = crop.y + y + 0.5
      const gx: number = (px - clip.x) * grid / clip.width, gy: number = (py - clip.y) * grid / clip.height
      const index = Math.floor(gy) * grid + Math.floor(gx)
      const d = (gx % 1 - 0.5) ** 2 + (gy % 1 - 0.5) ** 2
      if (distances[index] === undefined || d < distances[index]) {
        distances[index] = d; points[index] = { x: px, y: py }
      }
    }
  }
  return points.filter(Boolean)
}

function context(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('此设备无法生成选区图像。')
  return ctx
}

export function regionMask(marks: readonly Mark[], crop: Box) {
  const mask = context(crop.width, crop.height)
  mask.translate(-crop.x, -crop.y)
  paintMask(mask, marks)
  return { canvasContext: mask, mask: { crop, rgba: mask.getImageData(0, 0, crop.width, crop.height).data } }
}

/** Erasing can shrink an edge or empty the whole selection. Compute it once when the stroke ends. */
export function paintedBounds(marks: readonly Mark[], viewport: Size) {
  const crop = selectionBounds(marks, viewport)
  if (!crop || !marks.some(mark => mark.mode === 'brush' && mark.erase)) return crop
  return maskBounds(regionMask(marks, crop).mask, crop)
}

/** Source-in discards pixels outside the painted selection before any attachment is created. */
export async function cropRegion(image: HTMLImageElement, viewport: Size, marks: readonly Mark[], crop: Box) {
  const { canvasContext, mask } = regionMask(marks, crop)
  const scale = Math.min(image.naturalWidth / viewport.width, image.naturalHeight / viewport.height, maxRegionImageSide / Math.max(crop.width, crop.height))
  const output = scale === 1 ? canvasContext : context(Math.max(1, Math.round(crop.width * scale)), Math.max(1, Math.round(crop.height * scale)))
  if (output !== canvasContext) {
    output.scale(output.canvas.width / crop.width, output.canvas.height / crop.height)
    output.translate(-crop.x, -crop.y)
    paintMask(output, marks)
  }
  output.globalCompositeOperation = 'source-in'
  output.drawImage(image, 0, 0, viewport.width, viewport.height)
  const blob = await new Promise<Blob>((resolve, reject) => output.canvas.toBlob(value => value ? resolve(value) : reject(new Error('生成选区图片失败。')), 'image/png'))
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mask }
}
