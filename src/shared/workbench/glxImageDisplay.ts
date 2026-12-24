import { z } from 'zod'
import { originalImageExtension } from '../document/fileResourceMime'
import { escapeHtmlAttribute } from '../html/htmlSourceEscaping'
import { mediaFileOperationSchema } from './mediaFiles'

export const isGlxImage = (path: string) => path.includes('.') && (!!originalImageExtension(path) || /\.(?:avif|ico)$/i.test(path))

const ratio = z.number().min(0).max(1)
const strength = z.number().min(0).max(3)
const crop = z.strictObject({ left: ratio, right: ratio, top: ratio, bottom: ratio })
  .refine(value => value.left + value.right < 1 && value.top + value.bottom < 1, '请保留可见图片范围')
const filters = z.strictObject({
  brightness: strength, contrast: strength, saturation: strength,
  grayscale: ratio.optional(), blur: z.number().min(0).max(30).optional(),
  feather: ratio.optional(), featherShape: z.enum(['rectangle', 'ellipse']).optional(),
})
const neutral: z.infer<typeof filters> = { brightness: 1, contrast: 1, saturation: 1 }
const safeArea = z.strictObject({
  label: z.string(), x: ratio, y: ratio, width: ratio.min(.01), height: ratio.min(.01),
}).refine(area => area.x + area.width <= 1 && area.y + area.height <= 1, '安全区不能超出图片范围')
const controls = z.strictObject({
  fit: z.enum(['contain', 'cover', 'stretch']), rotation: z.number().int().multipleOf(90),
  flipX: z.boolean(), flipY: z.boolean(), opacity: ratio, cornerRadius: z.number().nonnegative(),
  alt: z.string(), focusX: ratio, focusY: ratio,
  safeAreas: z.array(safeArea).max(16),
}).partial()

/** Presentation belongs to one canvas block. All source files, including animation frames, stay untouched. */
export const glxImageDisplaySchema = controls.extend({ crop: crop.optional(), filters: filters.optional() })
export type GlxImageDisplay = z.infer<typeof glxImageDisplaySchema>
export const glxImageChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pixels'), operations: z.array(mediaFileOperationSchema).min(1) }),
  z.strictObject({ kind: z.literal('display'), patch: controls.extend({ filters: filters.partial().optional() }) }),
  z.strictObject({ kind: z.literal('crop'), crop }),
  z.strictObject({ kind: z.literal('replace'), filename: z.string().min(1), mimeType: z.string().min(1), bytes: z.instanceof(Uint8Array) }),
])
export type GlxImageChange = z.infer<typeof glxImageChangeSchema>
export const uncut = { left: 0, top: 0, right: 0, bottom: 0 }
export function imageAppearance(value?: GlxImageDisplay) {
  return { fit: 'contain' as const, rotation: 0, flipX: false, flipY: false, opacity: 1, cornerRadius: 0,
    filters: neutral, crop: uncut, ...value }
}

// Apply the fade at the visible frame, including after crop, rotation or replacement.
function featherMask({ w, h }: { w: number; h: number }, { feather, featherShape }: z.infer<typeof filters>):
  { maskImage?: string; maskComposite?: 'intersect' } {
  if (!feather) return {}
  const fade = feather * 50
  if (featherShape === 'ellipse')
    return { maskImage: `radial-gradient(ellipse 50% 50% at center, black ${100 - fade}%, transparent 100%)` }
  const edge = (axis: string, size: number) => {
    const amount = fade * Math.min(w, h) / size
    return `linear-gradient(to ${axis}, transparent, black ${amount}%, black ${100 - amount}%, transparent)`
  }
  return { maskImage: edge('right', w) + ',' + edge('bottom', h), maskComposite: 'intersect' }
}

export function imageStyles(frame: { w: number; h: number }, value: GlxImageDisplay) {
  const { fit, rotation, flipX, flipY, opacity, cornerRadius, filters, crop, focusX = .5, focusY = .5 } = imageAppearance(value)
  const width = frame.w / (1 - crop.left - crop.right), height = frame.h / (1 - crop.top - crop.bottom)
  const sideways = rotation % 180 !== 0
  return {
    clip: { position: 'relative', display: 'block', overflow: 'hidden', width: '100%', height: '100%', opacity,
      borderRadius: cornerRadius + 'px', ...featherMask(frame, filters) },
    image: {
      position: 'absolute', display: 'block', objectFit: fit === 'stretch' ? 'fill' : fit,
      objectPosition: `${focusX * 100}% ${focusY * 100}%`,
      width: (sideways ? height : width) * 100 / frame.w + '%',
      height: (sideways ? width : height) * 100 / frame.h + '%',
      left: (0.5 - crop.left) * width * 100 / frame.w + '%',
      top: (0.5 - crop.top) * height * 100 / frame.h + '%',
      transform: `translate(-50%,-50%) scale(${flipX ? -1 : 1},${flipY ? -1 : 1}) rotate(${rotation}deg)`,
      filter: `brightness(${filters.brightness}) contrast(${filters.contrast}) saturate(${filters.saturation})`
        + (filters.grayscale ? ` grayscale(${filters.grayscale})` : '')
        + (filters.blur ? ` blur(${filters.blur}px)` : ''),
    },
  } as const
}

/** Inverse of object-fit / object-position for the original bitmap and transparent hit testing. */
export function imageRaster(frame: { w: number; h: number }, spec: ReturnType<typeof imageAppearance>,
  source: { width: number; height: number }) {
  const { clip, image } = imageStyles(frame, spec)
  const w = parseFloat(image.width) * frame.w / 100, h = parseFloat(image.height) * frame.h / 100
  const fit = (spec.fit === 'cover' ? Math.max : Math.min)(w / source.width, h / source.height)
  const dw = spec.fit === 'stretch' ? w : source.width * fit
  const dh = spec.fit === 'stretch' ? h : source.height * fit
  const left = -w / 2 + (w - dw) * (spec.focusX ?? .5)
  const top = -h / 2 + (h - dh) * (spec.focusY ?? .5)
  const ellipse = !!spec.filters.feather && spec.filters.featherShape === 'ellipse'
  return { clip, image, dw, dh, left, top, ellipse }
}

export type ImageRegion = { ratio: number; left: number; top: number; width: number; height: number; outlet: { id: string }; label?: string }

/** Only generated properties reach HTML. Never accept an arbitrary style attribute. */
export function renderGlxImage(escapedSource: string, block?: { frame: { w: number; h: number }; image?: GlxImageDisplay },
  regions: ImageRegion[] = []) {
  if (!block || !block.image && !regions.length) return '<img alt="" src="' + escapedSource + '">'
  const spec = imageAppearance(glxImageDisplaySchema.parse(block.image ?? {}))
  const { clip, image } = imageStyles(block.frame, spec)
  const css = (style: Record<string, string | number>) => Object.entries(style)
    .map(([name, value]) => name.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + ':' + value).join(';')
  const alt = escapeHtmlAttribute(spec.alt ?? '', '"')
  let overlay = ''
  if (regions.length) {
    const buttons = regions.map(region => {
      const raster = imageRaster(block.frame, spec, { width: region.ratio, height: 1 })
      const w = parseFloat(image.width) * block.frame.w / 100, h = parseFloat(image.height) * block.frame.h / 100
      const style = css({ position: 'absolute', left: (50 + (raster.left + region.left * raster.dw) / w * 100) + '%',
        top: (50 + (raster.top + region.top * raster.dh) / h * 100) + '%',
        width: region.width * raster.dw / w * 100 + '%', height: region.height * raster.dh / h * 100 + '%',
        padding: 0, border: 0, background: 'transparent', cursor: 'pointer', pointerEvents: 'auto' })
      return '<button type="button" aria-label="' + escapeHtmlAttribute(region.label || region.outlet.id, '"') +
        '" data-svg-outlet="' + escapeHtmlAttribute(JSON.stringify(region.outlet), '"') + '" style="' + style + '"></button>'
    }).join('')
    overlay = '<div style="' + css({ ...image, filter: 'none', overflow: 'hidden', pointerEvents: 'none' }) + '">' + buttons + '</div>'
  }
  return '<div style="' + css(clip) + '"><img alt="' + alt + '" src="' + escapedSource + '" style="' + css(image) + '">' + overlay + '</div>'
}
