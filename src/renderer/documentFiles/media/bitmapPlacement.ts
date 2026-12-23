import type { ProjectData } from '../../../core/v2/guolingProject'
import { blockScale } from '../../../shared/workbench/glxBlockDisplay'
import { imageAppearance, imageStyles } from '../../../shared/workbench/glxImageDisplay'
import { intersection, mediaMaskRectangles, regionMask, selectionBounds, type Box, type Mark, type Point, type Size } from '../../workbench/regions/regionGeometry'

type Placement = ProjectData['canvas']['blocks'][number]
const whole = { x: 0, y: 0, width: 1, height: 1 }

function bounds(points: Point[]): Box {
  const x = points.map(p => p.x), y = points.map(p => p.y)
  const left = Math.min(...x), top = Math.min(...y)
  return { x: left, y: top, width: Math.max(...x) - left, height: Math.max(...y) - top }
}
function corners({ x, y, width, height }: Box) {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

/** The media toolbar operates on the original raster. Fit, crop and rotations
 * only transform this view; they are never baked into the bitmap on commit. */
export function bitmapPlacement(block: Placement, source: Size) {
  const spec = imageAppearance(block.image), scale = blockScale(block)
  const w = scale?.width ?? block.frame.w, h = scale?.height ?? block.frame.h
  const { image } = imageStyles({ w, h }, spec)
  const boxWidth = parseFloat(image.width) * w / 100, boxHeight = parseFloat(image.height) * h / 100
  const fit = (spec.fit === 'cover' ? Math.max : Math.min)(boxWidth / source.width, boxHeight / source.height)
  const dw = spec.fit === 'stretch' ? boxWidth : source.width * fit
  const dh = spec.fit === 'stretch' ? boxHeight : source.height * fit
  const left = -boxWidth / 2 + (boxWidth - dw) * (spec.focusX ?? .5)
  const top = -boxHeight / 2 + (boxHeight - dh) * (spec.focusY ?? .5)
  const angle = (block.rotation ?? 0) * Math.PI / 180, rotation = spec.rotation * Math.PI / 180
  const fw = block.frame.w, fh = block.frame.h
  const width = Math.abs(Math.cos(angle)) * fw + Math.abs(Math.sin(angle)) * fh
  const height = Math.abs(Math.sin(angle)) * fw + Math.abs(Math.cos(angle)) * fh
  const fromFrame = (point: Point) => {
    const x = (point.x - parseFloat(image.left) / 100) * w * (spec.flipX ? -1 : 1)
    const y = (point.y - parseFloat(image.top) / 100) * h * (spec.flipY ? -1 : 1)
    return { x: (x * Math.cos(rotation) + y * Math.sin(rotation) - left) / dw,
      y: (y * Math.cos(rotation) - x * Math.sin(rotation) - top) / dh }
  }
  // The image itself only supports quarter turns. fromFrame undoes that
  // transform, while toImage first removes the arbitrary outer block angle.
  const aperture = corners(whole).map(fromFrame)
  const visible = intersection(bounds(aperture), whole)
  function traceFrame(ctx: CanvasRenderingContext2D) {
    // Trace in the same logical units as CSS border-radius, before a stretch
    // or a flip turns the rounded corners into ellipses in the source.
    const [origin, right, , bottom] = aperture
    ctx.save()
    ctx.transform((right.x - origin.x) / w, (right.y - origin.y) / w,
      (bottom.x - origin.x) / h, (bottom.y - origin.y) / h, origin.x, origin.y)
    ctx.beginPath()
    ctx.roundRect(0, 0, w, h, Math.min(spec.cornerRadius, w / 2, h / 2))
    ctx.restore()
  }
  const toImage = (point: Point) => {
    const x = (point.x - .5) * width, y = (point.y - .5) * height
    return fromFrame({ x: .5 + (x * Math.cos(angle) + y * Math.sin(angle)) / fw,
      y: .5 + (y * Math.cos(angle) - x * Math.sin(angle)) / fh })
  }
  const appearance = { opacity: spec.opacity, filter: image.filter }
  const frame = { position: 'absolute', overflow: 'hidden', width: fw / width * 100 + '%', height: fh / height * 100 + '%',
    borderRadius: spec.cornerRadius / w * 100 + '% / ' + spec.cornerRadius / h * 100 + '%',
    left: '50%', top: '50%', transform: 'translate(-50%, -50%) rotate(' + (block.rotation ?? 0) + 'deg)' } as const
  const xScale = fw / w, yScale = fh / h
  // A CSS matrix maps source axes to the frame, including nonuniform display scaling.
  const a = Math.cos(rotation) * (spec.flipX ? -1 : 1), b = Math.sin(rotation) * (spec.flipY ? -1 : 1)
  const c = -Math.sin(rotation) * (spec.flipX ? -1 : 1), d = Math.cos(rotation) * (spec.flipY ? -1 : 1)
  const raster = { position: 'absolute', width: dw / w * 100 + '%', height: dh / h * 100 + '%',
    left: parseFloat(image.left) + (a * left + c * top) / w * 100 + '%',
    top: parseFloat(image.top) + (b * left + d * top) / h * 100 + '%',
    transformOrigin: '0 0', transform: 'matrix(' + [a, b * yScale / xScale, c * xScale / yScale, d, 0, 0].join(',') + ')' } as const
  function unproject(rectangles: Box[]) {
    if (!visible || !rectangles.length) return []
    const quads = rectangles.map(box => corners(box).map(toImage))
    if (!spec.cornerRadius && (block.rotation ?? 0) % 90 === 0)
      return quads.flatMap(q => intersection(bounds(q), visible) ?? [])
    // A rotated strip is a polygon, not its bounding box. Paint in original
    // coordinates so gaps and excluded corners cannot become selected.
    const canvas = document.createElement('canvas')
    canvas.width = source.width; canvas.height = source.height
    const ctx = canvas.getContext('2d')!
    ctx.scale(source.width, source.height)
    traceFrame(ctx)
    ctx.clip()
    for (const q of quads) {
      ctx.beginPath()
      for (const p of q) ctx.lineTo(p.x, p.y)
      ctx.closePath(); ctx.fill()
    }
    const crop = { x: 0, y: 0, width: source.width, height: source.height }
    return mediaMaskRectangles({ crop, rgba: ctx.getImageData(0, 0, source.width, source.height).data }, toPixels(visible, source), crop)
  }
  return { width, height, frame, raster, appearance, visible, toImage, unproject,
    roundedFrame: spec.cornerRadius ? traceFrame : undefined }
}

function toPixels(rect: Box, { width, height }: Size) {
  return { x: rect.x * width, y: rect.y * height, width: rect.width * width, height: rect.height * height }
}

export function paintedBitmapRuns(points: Point[], strokeWidth: number, size: Size, placement?: ReturnType<typeof bitmapPlacement>) {
  const { width, height } = size
  const visible = placement ? placement.visible : whole
  if (!visible) return []
  const marks: Mark[] = [{ mode: 'brush', size: strokeWidth * Math.min(width, height),
    points: points.map(p => ({ x: p.x * width, y: p.y * height })) }]
  const crop = selectionBounds(marks, size)
  if (!crop) return []
  const { canvasContext: ctx, mask } = regionMask(marks, crop)
  if (placement?.roundedFrame) {
    ctx.scale(width, height)
    placement.roundedFrame(ctx)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.fill()
    mask.rgba = ctx.getImageData(0, 0, crop.width, crop.height).data
  }
  return mediaMaskRectangles(mask, toPixels(visible, size), { x: 0, y: 0, width, height })
}
