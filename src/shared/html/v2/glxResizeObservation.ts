import { z } from 'zod'

const number = z.number().finite()
export const glxResizeObservation = z.union([
  z.object({ x: number, y: number, scaleX: number, scaleY: number, scaleZ: number,
    rotation: number.optional(), size: z.object({ width: number, height: number, sx: number, sy: number }).optional() }),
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
  const contentBox = style.boxSizing !== 'border-box'
  const inlineSize = (value: string, extent: number, edges: string[]) => Number.isFinite(parseFloat(value))
    ? parseFloat(value) : extent - (contentBox ? edges.reduce((total, edge) => total + (parseFloat(edge) || 0), 0) : 0)
  const width = inlineSize(style.width, box.offsetWidth, [style.borderLeftWidth, style.paddingLeft, style.paddingRight, style.borderRightWidth])
  const height = inlineSize(style.height, box.offsetHeight, [style.borderTopWidth, style.paddingTop, style.paddingBottom, style.borderBottomWidth])
  // A one-sided frame resize changes the CSS box, so its text can reflow.
  // Keep aspect-ratio resizing for replaced media and non-axis-aligned boxes.
  const size = !box.matches('img,canvas,iframe,video,audio,object,embed') &&
    Number.isFinite(width + height) && matrix.a > 0 && matrix.d > 0 && Math.abs(matrix.b) + Math.abs(matrix.c) < 1e-5
    ? { width, height, sx: matrix.a, sy: matrix.d } : undefined
  return { x: rect.x + rect.width / 2 - offset.x, y: rect.y + rect.height / 2 - offset.y,
    scaleX: sx, scaleY: sy, scaleZ: sz, rotation: parseFloat(rotation), size }
}
