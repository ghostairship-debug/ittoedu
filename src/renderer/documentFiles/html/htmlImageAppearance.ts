import type { ImagePatch, ImageView } from '../../editing/image/ImageEditPanel'
import type { HtmlTargetReport } from './htmlPreviewController'
import { imageStyles, uncut } from '../../../shared/workbench/glxImageDisplay'

const numeric = (value: string | undefined, fallback = 0) => {
  const parsed = parseFloat(value ?? '')
  return Number.isFinite(parsed) ? parsed : fallback
}

function color(value: string, fallback: string) {
  const [, r, g, b, a] = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([.\d]+))?\)/) ?? []
  return { color: r ? '#' + [r, g, b].map(v => Number(v).toString(16).padStart(2, '0')).join('')
    : value.match(/#[\da-f]{6}/i)?.[0] ?? fallback, opacity: numeric(a, 1) }
}

const filterNames = { brightness: 'brightness', contrast: 'contrast', saturation: 'saturate', grayscale: 'grayscale', blur: 'blur' }
const filterPattern = (name: string) => new RegExp('\\b' + name + '\\(([.\\d]+)(px|%)?\\)')
function readFilter(css: string, key: keyof typeof filterNames, fallback = 1) {
  const match = css.match(filterPattern(filterNames[key]))
  return match ? Number(match[1]) / (match[2] === '%' ? 100 : 1) : fallback
}

function cropEdges(css: string, width: number, height: number) {
  const values = css.match(/^inset\(([^)]+)\)$/)?.[1]?.split(/\s+/)
  if (!values || values.some(v => !/^[.\d]+(?:px|%)?$/.test(v))) return uncut
  const [t = '0', r = t, b = t, l = r] = values
  const unit = (v: string, size: number) => numeric(v) / (v.endsWith('%') ? 100 : size)
  const edges = { left: unit(l, width), right: unit(r, width), top: unit(t, height), bottom: unit(b, height) }
  return edges.left + edges.right < 1 && edges.top + edges.bottom < 1 ? edges : uncut
}

export function cropStyle(crop: typeof uncut) {
  return { 'clip-path': 'inset(' + [crop.top, crop.right, crop.bottom, crop.left].map(v => Number((v * 100).toFixed(4)) + '%').join(' ') + ')' }
}

// CSS insets are measured before reflection. The on-screen handles always use
// visual left/top. This mapping is its own inverse on apply.
export function reflectCrop(crop: typeof uncut, image: ImageView) {
  const { left, right, top, bottom } = crop
  return { left: image.flipX ? right : left, right: image.flipX ? left : right,
    top: image.flipY ? bottom : top, bottom: image.flipY ? top : bottom }
}

/** Edit the picture's outer box. Individual CSS transforms preserve an authored
 * transform, and a change to one control never restyles the SVG's children. */
export function htmlImageAppearance(report: HtmlTargetReport) {
  const css = report.imageStyle ?? {}
  const tag = report.domPath.at(-1)?.name
  const background = !!css['background-image'] && css['background-image'] !== 'none' && tag !== 'img' && tag !== 'svg' && tag !== 'video'
  const controls = imageControls({ rotate: report.live?.rotate ?? 'none', scale: report.live?.scale ?? 'none', ...css },
    report.rect.width, report.rect.height, background)
  if (report.interactionFrame && report.visualFrame) {
    const { scale: [sx, sy] } = report.visualFrame
    controls.image.width *= Math.abs(sx)
    controls.image.height *= Math.abs(sy)
  }
  return { ...controls, canFit: background || report.attributeName === 'src' || tag === 'canvas' }
}

export function imageControls(css: Record<string, string>, w: number, h: number, background = false) {
  const angle = css.rotate || 'none'
  const scale = css.scale || 'none'
  const [x = 1, y = x, z] = scale === 'none' ? [] : scale.split(/\s+/).map(Number)
  const position = background ? 'background-position' : 'object-position'
  const fit = background ? 'background-size' : 'object-fit'
  const [horizontal, vertical] = (css[position] ?? '').split(/\s+/)
  const focus = (value?: string) => value?.endsWith('%') ? parseFloat(value) / 100 : .5
  const width = numeric(css.width) || w
  const height = numeric(css.height) || h
  const radius = css['border-top-left-radius'] ?? ''
  const filter = css.filter && css.filter !== 'none' ? css.filter : ''
  const mask = css['mask-image'] ?? ''
  const ellipse = mask.startsWith('radial-gradient')
  const edges = [...mask.matchAll(/(?:black|rgb\(0,\s*0,\s*0\))\s+([.\d]+)%/g)].map(v => Number(v[1]))
  const feather = ellipse && edges.length ? 100 - edges[0]! : edges.length === 4 ? Math.max(edges[0]!, edges[2]!) : 0
  const border = { width: numeric(css['outline-width']), color: color(css['outline-color'] ?? '', '#285b54').color }
  const shadowCss = css['box-shadow'] ?? ''
  const [dx = 0, dy = 4, blur = 12] = [...shadowCss.matchAll(/(-?[.\d]+)px/g)].map(v => Number(v[1]))
  const shadow = { x: dx, y: dy, blur, ...color(shadowCss, '#172b38') }
  if (!shadowCss || shadowCss === 'none') shadow.opacity = 0
  const borderStyle = (change: Partial<typeof border>) => {
    const { width, color } = { ...border, ...change }
    return { outline: width ? width + 'px solid ' + color : 'none', 'outline-offset': -width + 'px' }
  }
  const shadowStyle = (change: Partial<typeof shadow>) => {
    const { x, y, blur, color, opacity } = { ...shadow, ...change }
    return { 'box-shadow': opacity ? [x + 'px', y + 'px', blur + 'px', color + Math.round(opacity * 255).toString(16).padStart(2, '0')].join(' ') : 'none' }
  }
  const image: ImageView = {
    width, height,
    fit: css[fit] === 'cover' ? 'cover' : ['fill', '100% 100%'].includes(css[fit]!) ? 'stretch' : 'contain',
    focusX: focus(horizontal), focusY: focus(vertical),
    rotation: parseFloat(angle) || 0, flipX: x < 0, flipY: y < 0,
    cornerRadius: (parseFloat(radius) || 0) * (radius.endsWith('%') ? Math.min(width, height) / 100 : 1),
    opacity: css.opacity ? Number(css.opacity) : 1,
    filters: { brightness: readFilter(filter, 'brightness'), contrast: readFilter(filter, 'contrast'),
      saturation: readFilter(filter, 'saturation'), grayscale: readFilter(filter, 'grayscale', 0), blur: readFilter(filter, 'blur', 0),
      featherShape: ellipse ? 'ellipse' : 'rectangle', feather: Math.min(1, Math.max(0, feather / 50)) },
  }
  const style = (change: ImagePatch) => {
    const patch: Record<string, string> = {}
    if (change.rotation !== undefined) patch.rotate = change.rotation + 'deg'
    if (change.flipX !== undefined || change.flipY !== undefined) {
      const sx = (change.flipX ?? image.flipX) ? -Math.abs(x) : Math.abs(x)
      const sy = (change.flipY ?? image.flipY) ? -Math.abs(y) : Math.abs(y)
      patch.scale = [sx, sy, ...(z === undefined ? [] : [z])].join(' ')
    }
    if (change.fit) patch[fit] = change.fit === 'stretch' ? background ? '100% 100%' : 'fill' : change.fit
    if (change.focusX !== undefined || change.focusY !== undefined)
      patch[position] = [(change.focusX ?? image.focusX!) * 100 + '%', (change.focusY ?? image.focusY!) * 100 + '%'].join(' ')
    if (change.opacity !== undefined) patch.opacity = String(change.opacity)
    if (change.cornerRadius !== undefined) patch['border-radius'] = change.cornerRadius + 'px'
    // Keep authored filters and their order when changing just one slider.
    if (change.filters) {
      let next = filter
      for (const key of Object.keys(filterNames) as (keyof typeof filterNames)[]) {
        const value = change.filters[key]
        if (value === undefined) continue
        const name = filterNames[key], pattern = filterPattern(name)
        const fn = name + '(' + value + (key === 'blur' ? 'px' : '') + ')'
        next = pattern.test(next) ? next.replace(pattern, fn) : (next + ' ' + fn).trim()
      }
      if (filter !== next) patch.filter = next
      if (change.filters.feather !== undefined || change.filters.featherShape) {
        const { clip } = imageStyles({ w: width, h: height }, { filters: { ...image.filters!, ...change.filters } })
        patch['mask-image'] = clip.maskImage ?? 'none'
        patch['mask-composite'] = clip.maskComposite ?? 'add'
      }
    }
    return patch
  }
  return {
    image, style, border, shadow, borderStyle, shadowStyle, crop: cropEdges(css['clip-path'] ?? '', width, height),
    reset: {
      ...Object.fromEntries([fit, position, 'width', 'height', 'rotate', 'opacity', 'border-radius',
        'clip-path', 'filter', 'mask-image', 'mask-composite', 'outline', 'outline-offset', 'box-shadow'].map(key => [key, null])),
      // The group resize and image flip share CSS scale. Clear only the reflection.
      ...(image.flipX || image.flipY ? style({ flipX: false, flipY: false }) : {}),
    },
    canRotate: angle === 'none' || /^[-+.\de]+deg$/i.test(angle),
  }
}
