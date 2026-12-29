import type { ImagePatch, ImageView } from '../../editing/image/ImageEditPanel'
import type { HtmlTargetReport } from './htmlPreviewController'

/** Edit the picture's outer box. Individual CSS transforms preserve an authored
 * transform, and a change to one control never restyles the SVG's children. */
export function htmlImageAppearance(report: HtmlTargetReport) {
  const css = report.imageStyle ?? {}
  const angle = css.rotate || report.live?.rotate || 'none'
  const scale = css.scale || report.live?.scale || 'none'
  const [x = 1, y = x, z] = scale === 'none' ? [] : scale.split(/\s+/).map(Number)
  const [horizontal, vertical] = (css['object-position'] ?? '').split(/\s+/)
  const focus = (value?: string) => value?.endsWith('%') ? parseFloat(value) / 100 : .5
  const width = parseFloat(css.width) || report.rect.width
  const height = parseFloat(css.height) || report.rect.height
  const radius = css['border-top-left-radius'] ?? ''
  const image: ImageView = {
    width, height,
    fit: css['object-fit'] === 'cover' ? 'cover' : css['object-fit'] === 'fill' ? 'stretch' : 'contain',
    focusX: focus(horizontal), focusY: focus(vertical),
    rotation: parseFloat(angle) || 0, flipX: x < 0, flipY: y < 0,
    cornerRadius: (parseFloat(radius) || 0) * (radius.endsWith('%') ? Math.min(width, height) / 100 : 1),
    opacity: css.opacity ? Number(css.opacity) : 1,
  }
  const style = (change: ImagePatch) => {
    const patch: Record<string, string> = {}
    if (change.rotation !== undefined) patch.rotate = change.rotation + 'deg'
    if (change.flipX !== undefined || change.flipY !== undefined) {
      const sx = (change.flipX ?? image.flipX) ? -Math.abs(x) : Math.abs(x)
      const sy = (change.flipY ?? image.flipY) ? -Math.abs(y) : Math.abs(y)
      patch.scale = [sx, sy, ...(z === undefined ? [] : [z])].join(' ')
    }
    if (change.fit) patch['object-fit'] = change.fit === 'stretch' ? 'fill' : change.fit
    if (change.focusX !== undefined || change.focusY !== undefined)
      patch['object-position'] = [(change.focusX ?? image.focusX!) * 100 + '%', (change.focusY ?? image.focusY!) * 100 + '%'].join(' ')
    if (change.opacity !== undefined) patch.opacity = String(change.opacity)
    if (change.cornerRadius !== undefined) patch['border-radius'] = change.cornerRadius + 'px'
    return patch
  }
  return {
    image, style,
    canRotate: angle === 'none' || /^[-+.\de]+deg$/i.test(angle),
    canFit: report.attributeName === 'src' || report.domPath.at(-1)?.name === 'canvas',
  }
}
