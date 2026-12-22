import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import type { HtmlSourceStructure } from '../../shared/html/htmlSourceStructure'
import { proveHitTransformChain } from '../../shared/html/v2/dragHitSync'
import { elementAt, type EditorHit } from './glxSourceEditing'

const number = (value: number) => String(+value.toPrecision(8))

/** Keep the author's transform, rotate, translate and transform-origin intact.
 * A uniform factor composes with both axes even if the original scale is asymmetric. */
export function resizeHit(source: string, tree: HtmlSourceStructure, hit: EditorHit, ratio: number) {
  const measured = hit.resize
  const box = elementAt(tree, hit.box, hit.imageIndex)
  if (!measured || !box?.address || ['body', 'html'].includes(box.name))
    throw new Error('所选对象没有可单独缩放的源码位置。')
  if ('issue' in measured) throw new Error(measured.issue)
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('缩放比例无效。')
  if (ratio === 1) return source
  const selector = hit.box.slice(1).map(s => s.name + ':nth-child(' + (s.index + 1) + ')').join(' > ')
  const check = (html: string) => {
    const proof = proveHitTransformChain(html, selector, { computedDisplay: hit.display, resize: true })
    if (!proof.provable) throw new Error(proof.reason)
    if (proof.start !== box.address!.from) throw new Error('无法唯一定位缩放对象，请在源码中修改。')
    return proof
  }
  const proof = check(source)
  const [x, y, z] = proof.axes
  const axis = (expression: string | undefined, value: number) =>
    expression && /^(?:var|calc|min|max|clamp)\(/i.test(expression)
      ? 'calc(' + expression + ' * ' + number(ratio) + ')' : number(value * ratio)
  const single = x && !y && measured.scaleX !== measured.scaleY
  const sx = axis(single ? undefined : x, measured.scaleX), sy = axis(single ? undefined : y ?? x, measured.scaleY)
  const scale = [sx, ...(sx !== sy || z || measured.scaleZ !== 1 ? [sy] : []),
    ...(z || measured.scaleZ !== 1 ? [z || number(measured.scaleZ)] : [])].join(' ') + (proof.important ? ' !important' : '')
  const result = applyHtmlSourceEdit(source, { type: 'style', target: box.address,
    patch: { ...(proof.inlineBox && { display: 'inline-block' }), scale } })
  if (!result.ok) throw new Error(result.message)
  // Adding a style attribute can activate a detached overlay or a stronger scale rule.
  if (check(result.source).important && !proof.important)
    throw new Error('页面样式会覆盖这次缩放，请在源码中修改对应的缩放规则。')
  return result.source
}
