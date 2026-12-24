import { localTranslationCss } from '../../shared/html/v2/dragHitSync'
import type { EditorHit } from './glxSourceEditing'
import type { InlineResize } from './glxResizeHit'

type Action = { dx: number; dy: number } | { degrees: number } | { ratio: number } | InlineResize

/** Send absolute values from the original observation. A queued pointermove
 * can never accumulate deltas or replay after the release and verification. */
export function previewGlxGeometry(frame: HTMLIFrameElement, hit: EditorHit, action?: Action) {
  const live = hit.liveBox, target = frame.contentWindow
  if (!live || !target) return
  const message = { type: 'glx.edit.geometry', selector: live.selector }
  if (!action) return target.postMessage(message, '*')
  const style: Record<string, string> = {}
  const move = (x: number, y: number) => {
    const [a, b, c, d] = hit.inverse
    style.translate = localTranslationCss(live.translate, x * a + y * c, x * b + y * d)
  }
  if ('dx' in action) move(action.dx, action.dy)
  else if ('degrees' in action) style.rotate = ((parseFloat(live.rotate) || 0) + action.degrees) + 'deg'
  else if ('ratio' in action) {
    const [sx = 1, sy = sx, sz] = live.scale === 'none' ? [] : live.scale.split(/\s+/).map(Number)
    style.scale = [sx * action.ratio, sy * action.ratio, ...(sz === undefined ? [] : [sz])].join(' ')
    const pivot = hit.resize
    if ('anchor' in action && action.anchor && pivot && 'x' in pivot) {
      move((action.anchor.x - pivot.x) * (1 - action.ratio), (action.anchor.y - pivot.y) * (1 - action.ratio))
    }
  } else {
    style[action.kind] = action.value + 'px'
    move(action.kind === 'width' ? action.shift : 0, action.kind === 'height' ? action.shift : 0)
  }
  target.postMessage({ ...message, style }, '*')
}
