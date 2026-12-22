import { z } from 'zod'

const number = z.number().finite()
export const glxResizeObservation = z.union([
  z.object({ x: number, y: number, scaleX: number, scaleY: number, scaleZ: number }),
  z.object({ issue: z.string() }),
])

/** Executed in the editor frame. The CSS scale property acts after transform
 * and before rotate. Find its screen-space pivot without mutating the page. */
export function observeGlxResize(box: Element, style: CSSStyleDeclaration, rect: DOMRect, parents: DOMMatrix) {
  if (!(box instanceof HTMLElement)) return { issue: '此图形使用独立坐标系，请在源码中同步修改图形与点击区域。' }
  const transform = new DOMMatrix(style.transform === 'none' ? undefined : style.transform)
  const rotation = style.rotate === 'none' ? '0deg' : style.rotate
  if (!parents.is2D || !transform.is2D || !/^[+\-.\de]+deg$/i.test(rotation) || style.perspective !== 'none')
    return { issue: '此元素包含三维变换，请在源码中调整缩放。' }
  const [sx = 1, sy = sx, sz = 1] = style.scale === 'none' ? [] : style.scale.split(/\s+/).map(Number)
  const [ox, oy] = style.transformOrigin.split(/\s+/).map(parseFloat)
  if (!(sx && sy) || !Number.isFinite(sz) || !Number.isFinite(ox + oy) || box.getClientRects().length !== 1)
    return { issue: '无法确定所选元素的缩放中心，请在源码中调整。' }
  const matrix = parents.rotate(parseFloat(rotation)).scale(sx, sy).multiply(transform)
  const offset = matrix.transformPoint(new DOMPoint(box.offsetWidth / 2 - ox, box.offsetHeight / 2 - oy))
  return { x: rect.x + rect.width / 2 - offset.x, y: rect.y + rect.height / 2 - offset.y,
    scaleX: sx, scaleY: sy, scaleZ: sz }
}
