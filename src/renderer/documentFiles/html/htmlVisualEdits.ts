import type { HtmlPreviewTargetReport, HtmlSelectedObject, VisualFrame, VisualStyleEdit } from '../../../shared/html/preview/contracts'
import { descendantTarget, svgPaintChanges, type SvgPaintPatch } from '../../../shared/html/preview/svgPaint'
import { localTranslationCss } from '../../../shared/html/v2/dragHitSync'
import type { HtmlMultiChange } from './htmlMultiGeometry'

type Patch = VisualStyleEdit['patch']
const round = (n: number) => +n.toFixed(5)

/** Position is relative to the painted centre. CSS applies translate first
 * in parent axes, then rotates and scales around the element's own pivot. */
function transformFrame(frame: VisualFrame, move: Pick<HtmlMultiChange, 'dx' | 'dy' | 'scaleX' | 'scaleY' | 'rotation'>): VisualStyleEdit {
  const { dx, dy, scaleX, scaleY, rotation = 0 } = move
  const { target, inverse: [a,b,c,d], offset: [x,y], scale } = frame
  const angle = rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  const tx = round(dx*a + dy*c + x - (cos*x*scaleX - sin*y*scaleY))
  const ty = round(dx*b + dy*d + y - (sin*x*scaleX + cos*y*scaleY))
  const patch: Patch = {}
  if (target.display === 'inline') patch.display = 'inline-block'
  if (tx || ty) patch.translate = localTranslationCss(target.translate, tx, ty)
  if (scaleX !== 1 || scaleY !== 1) patch.scale = round(scale[0]*scaleX) + ' ' + round(scale[1]*scaleY)
  if (rotation) patch.rotate = round(frame.rotation + rotation) + 'deg'
  return { target, patch }
}

export function svgStyleEdits(object: Pick<HtmlSelectedObject,'target'|'svgPaint'>, change: SvgPaintPatch): VisualStyleEdit[] {
  const { target, svgPaint } = object
  if (!target || !svgPaint) return []
  return svgPaintChanges(svgPaint, change).map(({ suffix, patch }) => ({ target: descendantTarget(target, suffix), patch }))
}

export function multiStyleEdits(objects: HtmlSelectedObject[], changes: HtmlMultiChange[]) {
  const selection = new Map(objects.map(item => [item.handle, item]))
  const edits: VisualStyleEdit[] = []
  for (const change of changes) {
    const item = selection.get(change.handle)
    if (!item?.target) throw new Error('无法单独定位「' + (item?.label || '所选对象') + '」，请取消选中此项后再试。')
    const { target, frame } = item
    if (change.style) {
      const patch = { ...change.style }
      if (item.kind === 'svg' && ['fill','stroke','stroke-width','color'].some(k => k in patch)) {
        edits.push(...svgStyleEdits(item, patch as SvgPaintPatch))
        for (const k of ['fill','stroke','stroke-width','color']) delete patch[k]
      }
      if (!Object.keys(patch).length) continue
      edits.push({ target, patch })
      // Apply only the requested properties to runs that can override the
      // paragraph. Opacity and other compositing effects must apply once.
      const inline = Object.fromEntries(Object.entries(patch).filter(([k]) =>
        /^(?:color|-webkit-text-fill-color|font-.+|text-decoration.*|letter-spacing|line-height)$/.test(k)))
      if (Object.keys(inline).length) for (const suffix of item.runs ?? [])
        edits.push({ target: descendantTarget(target, suffix), patch: inline })
    } else if (!item.parent && (change.dx || change.dy || change.rotation || change.scaleX !== 1 || change.scaleY !== 1)) {
      if (!frame) throw new Error('「' + item.label + '」无法独立变换，已保留原位置。请取消选中此项后再试。')
      edits.push(transformFrame(frame, change))
    }
  }
  return edits
}

export function pictureStyleEdits(report: HtmlPreviewTargetReport, patch: Patch): VisualStyleEdit[] {
  const { visualFrame: frame, live, imageStyle } = report
  if (!live) return []
  const edits: VisualStyleEdit[] = []
  const style = { ...patch }
  if (frame) {
    if ('scale' in style || 'rotate' in style) {
      const patch: Patch = {}
      if ('scale' in style) patch.scale = style.scale ?? frame.scale.map(Math.abs).join(' ')
      if ('rotate' in style) patch.rotate = style.rotate ?? null
      edits.push({ target: frame.target, patch })
      delete style.scale
      delete style.rotate
    }
    if (style.width || style.height) {
      const factor = style.width ? parseFloat(style.width) / (parseFloat(imageStyle?.width ?? '') * Math.abs(frame.scale[0])) :
        parseFloat(style.height!) / (parseFloat(imageStyle?.height ?? '') * Math.abs(frame.scale[1]))
      if (!(factor > 0 && Number.isFinite(factor))) throw new Error('请填写有效的图片尺寸。')
      edits.push(transformFrame(frame, { dx: 0, dy: 0, scaleX: factor, scaleY: factor }))
    }
    delete style.width
    delete style.height
  }
  if (Object.keys(style).length) edits.push({ target: live, patch: style })
  return edits
}
