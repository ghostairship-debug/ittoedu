import { z } from 'zod'
import { escapeHtmlText } from './htmlSourceEscaping'

const scalar = z.number().finite()
const pictureLayerSchema = z.object({
  id: z.string().min(1), kind: z.enum(['text', 'rect', 'ellipse', 'ink', 'arrow']),
  x: scalar, y: scalar, width: scalar.nonnegative(), height: scalar.nonnegative(),
  color: z.string().regex(/^#[0-9a-f]{3,8}$/i), opacity: scalar.min(0).max(1), hidden: z.boolean().optional(),
  strokeWidth: scalar.nonnegative(), text: z.string().optional(), fontSize: scalar.nonnegative().optional(),
  points: z.array(z.object({ x: scalar, y: scalar })).optional(), fill: z.boolean().optional(), bold: z.boolean().optional(),
}).strict()

export const pictureLayersSchema = z.object({
  width: scalar.positive(), height: scalar.positive(), items: z.array(pictureLayerSchema),
}).strict()
export type PictureLayer = z.infer<typeof pictureLayerSchema>
export type PictureLayers = z.infer<typeof pictureLayersSchema>

/** Width and height are in the original image coordinate space. A stroke's
 * points are relative to its own box, preserving them on move and resize. */
export function pictureLayerSvg(layer: PictureLayer, width: number, height: number) {
  if (layer.hidden) return ''
  const x = layer.x * width, y = layer.y * height, w = layer.width * width, h = layer.height * height
  const stroke = layer.strokeWidth * height, color = layer.color
  if (layer.kind === 'text') {
    const size = (layer.fontSize ?? .055) * height
    const lines = (layer.text ?? '').split(/\r?\n/).map((line, index) =>
      `<tspan x="${x}" y="${y + size * (.9 + index * 1.2)}">${escapeHtmlText(line)}</tspan>`).join('')
    return `<text fill="${color}" opacity="${layer.opacity}" font-family="sans-serif" font-size="${size}" font-weight="${layer.bold ? 700 : 400}" xml:space="preserve">${lines}</text>`
  }
  const style = `opacity="${layer.opacity}" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" fill="${layer.fill ? color : 'none'}"`
  if (layer.kind === 'ellipse') return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${style}/>`
  if (layer.kind === 'rect') return `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${style}/>`
  const points = (layer.points ?? []).map(p => ({ x: x + w * p.x, y: y + h * p.y }))
  if (!points.length) return ''
  const end = points[points.length - 1]!, before = points[points.length - 2]
  let path = 'M' + points.map(p => p.x + ' ' + p.y).join('L')
  if (!before) path += 'l0 0'
  if (layer.kind === 'arrow' && before) {
    const a = Math.atan2(end.y - before.y, end.x - before.x)
    const length = Math.min(stroke * 4.5, Math.hypot(end.x - before.x, end.y - before.y) * .45)
    const branch = (r: number) => `M${end.x} ${end.y}l${-length * Math.cos(r)} ${-length * Math.sin(r)}`
    path += branch(a + .52) + branch(a - .52)
  }
  return `<path d="${path}" ${style}/>`
}

// The final filter is a native SVG composition, not a flattened copy of the
// source. It follows the element's clipping, transforms and event surface.
// Its metadata is the single editable model, including temporarily hidden marks.
const filterPattern = /url\("data:image\/svg\+xml,([^"]+)#gl-picture"\)/
export function cleanPictureFilter(value: string) {
  if (!value) return 'none'
  return value.includes('#gl-picture') ? value.replace(filterPattern, '').trim() || 'none' : value
}

function pictureData(value: string | undefined) {
  if (!value?.includes('#gl-picture')) return
  const encoded = value.match(filterPattern)?.[1]
  if (!encoded) return
  const data = decodeURIComponent(encoded).match(/<metadata>([^<]*)<\/metadata>/)?.[1]
  if (!data) return
  const stored: unknown = JSON.parse(decodeURIComponent(data))
  return z.object({ layers: pictureLayersSchema, frame:z.record(z.string(),z.string()) }).parse(stored)
}

export const readPictureLayers = (value?: string) => pictureData(value)?.layers
const layout = ['width','height','object-fit','object-position','background-size','background-position']
const encodedSvg = (xml: string) => 'data:image/svg+xml,' + encodeURIComponent(xml)
export function pictureFilter(layers: PictureLayers, css: Record<string, string>, base = 'none', overrides?:Record<string,string>) {
  const { width, height, items } = layers
  if (!items.length) return base
  const frame = Object.fromEntries(layout.map(name => [name,css[name] || '']))
  const current = overrides ? { ...frame, ...overrides } : frame
  const fit = current['object-fit'] || current['background-size']
  const position = (current['object-position'] || current['background-position'] || '50% 50%').split(' ')
  const fraction = (v: string) => v?.endsWith('%') ? parseFloat(v) / 100 : .5
  const size = (key:string) => parseFloat(current[key]?.endsWith('px') ? current[key] : frame[key])
  const w = size('width'), h = size('height')
  let sx = 1, sy = 1
  if (w && h && (fit === 'cover' || fit === 'contain')) {
    const ratio = fit === 'cover' ? Math.max(w / width, h / height) : Math.min(w / width, h / height)
    sx = ratio * width / w
    sy = ratio * height / h
  }
  const x = (1 - sx) * fraction(position[0]), y = (1 - sy) * fraction(position[1])
  const xmlns = 'xmlns="http://www.w3.org/2000/svg"'
  const art = encodedSvg(`<svg ${xmlns} viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    items.map(layer => pictureLayerSvg(layer, width, height)).join('') + '</svg>')
  const effect = encodedSvg(`<svg ${xmlns}><metadata>${encodeURIComponent(JSON.stringify({layers,frame}))}</metadata>` +
    '<filter id="gl-picture" x="0" y="0" width="1" height="1" primitiveUnits="objectBoundingBox" color-interpolation-filters="sRGB">' +
    `<feImage href="${art}" x="${x}" y="${y}" width="${sx}" height="${sy}" preserveAspectRatio="none"/>` +
    '<feComposite in2="SourceGraphic" operator="over"/></filter></svg>')
  return (base && base !== 'none' ? base + ' ' : '') + 'url("' + effect + '#gl-picture")'
}

/** A focus or fit edit changes where an original pixel appears in the box. */
export function repositionPictureLayers(style: Record<string,string>, patch: Record<string,string|null>) {
  if (!style.filter?.includes('#gl-picture') || !layout.some(key => key in patch)) return
  const stored = pictureData(style.filter)
  if (stored) style.filter = pictureFilter(stored.layers, stored.frame, cleanPictureFilter(style.filter), style)
}

/** Formatting the base picture must leave its independently editable marks. */
export function keepPictureFilter(previous: string, next?: string) {
  const effect = previous.match(filterPattern)?.[0]
  return effect ? (next && next !== 'none' ? next + ' ' : '') + effect : next
}
