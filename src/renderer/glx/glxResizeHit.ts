import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { writeLiveStyle } from '../../shared/html/liveEdit'
import { inspectHtmlSource, type HtmlSourceStructure } from '../../shared/html/htmlSourceStructure'
import { proveHitTransformChain, rotatedCss, scaledCss } from '../../shared/html/v2/dragHitSync'
import { elementAt, moveHit, type EditorHit } from './glxSourceEditing'

export type InlineResize = { kind: 'scale'; ratio: number; anchor?: { x: number; y: number } } | { kind: 'rotate'; degrees: number }
  | { kind: 'width' | 'height'; value: number; shift: number }

/** All handles use the same source address and one document operation. Width
 * and height change the layout box. Scaling preserves the media aspect ratio. */
export function resizeHit(source: string, tree: HtmlSourceStructure, hit: EditorHit, edit: number | InlineResize) {
  const measured = hit.resize
  const box = elementAt(tree, hit.box, hit.imageIndex)
  if (!measured || !box?.address && !hit.liveBox?.movable || box && ['body', 'html'].includes(box.name))
    throw new Error('所选对象没有可单独调整的源码位置。')
  if ('issue' in measured) throw new Error(measured.issue)
  const action: InlineResize = typeof edit === 'number' ? { kind: 'scale', ratio: edit } : edit
  const field = action.kind
  if (action.kind === 'scale' && action.ratio === 1 || action.kind === 'rotate' && !action.degrees) return source
  if (!box?.address) {
    const live = hit.liveBox!
    const value = action.kind === 'rotate' ? +((measured.rotation ?? 0) + action.degrees).toFixed(3) + 'deg'
      : action.kind === 'scale' ? [+(measured.scaleX * action.ratio).toFixed(5), +(measured.scaleY * action.ratio).toFixed(5),
        ...(measured.scaleZ !== 1 ? [measured.scaleZ] : [])].join(' ') : +action.value.toFixed(2) + 'px'
    const next = writeLiveStyle(source, live, { [field]: value,
      ...(hit.display === 'inline' && live.tag !== 'img' && { display: 'inline-block' }) })
    if (action.kind === 'scale' && action.anchor)
      return moveHit(next, tree, hit, (action.anchor.x - measured.x) * (1 - action.ratio),
        (action.anchor.y - measured.y) * (1 - action.ratio))
    if ('shift' in action && action.shift)
      return moveHit(next, tree, hit, field === 'width' ? action.shift : 0, field === 'height' ? action.shift : 0)
    return next
  }
  const selector = hit.box.slice(1).map(s => s.name + ':nth-child(' + (s.index + 1) + ')').join(' > ')
  const check = (html: string) => {
    const proof = proveHitTransformChain(html, selector, { computedDisplay: hit.display, resize: field === 'scale' ? true : field })
    if (!proof.provable) throw new Error(proof.reason)
    if (proof.start !== box.address!.from) throw new Error('无法唯一定位所选对象，请在源码中修改。')
    return proof
  }
  const proof = check(source)
  let value: string
  if (action.kind === 'scale') {
    if (!Number.isFinite(action.ratio) || action.ratio <= 0) throw new Error('缩放比例无效。')
    value = scaledCss(proof, measured, action.ratio)
  } else if (action.kind === 'rotate') {
    if (!Number.isFinite(action.degrees)) throw new Error('旋转角度无效。')
    value = rotatedCss(proof, measured.rotation ?? 0, action.degrees)
  } else {
    if (!measured.size || !Number.isFinite(action.value + action.shift) || action.value < 1) throw new Error('不能单独调整这条边。')
    value = +action.value.toFixed(2) + 'px' + (proof.important ? ' !important' : '')
  }
  const result = applyHtmlSourceEdit(source, { type: 'style', target: box.address,
    patch: { ...(proof.inlineBox && { display: 'inline-block' }), [field]: value } })
  if (!result.ok) throw new Error(result.message)
  // Adding style can activate a detached overlay or a stronger style rule.
  if (check(result.source).important && !proof.important)
    throw new Error('页面样式会覆盖这次调整，请在源码中修改对应的规则。')
  if (action.kind === 'scale' && action.anchor)
    return moveHit(result.source, inspectHtmlSource(result.source), hit,
      (action.anchor.x - measured.x) * (1 - action.ratio), (action.anchor.y - measured.y) * (1 - action.ratio))
  if ('shift' in action && action.shift)
    return moveHit(result.source, inspectHtmlSource(result.source), hit,
      field === 'width' ? action.shift : 0, field === 'height' ? action.shift : 0)
  return result.source
}
