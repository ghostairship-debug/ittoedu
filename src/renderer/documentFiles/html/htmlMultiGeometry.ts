import { resizeFactors, type FreeResizeHandle } from '../../../shared/html/authorTransform'
import type { HtmlSelectedObject } from '../../../shared/html/preview/contracts'

type Item = Pick<HtmlSelectedObject, 'handle' | 'rect'>
type Rect = Item['rect']

/** All deltas are in preview pixels, relative to the start of this gesture.
 * Each element's local basis is resolved by the preview, never by the toolbar. */
export type HtmlMultiChange = {
  handle: string
  dx: number
  dy: number
  scaleX: number
  scaleY: number
  rotation?: number
  style?: Record<string, string | null>
}

export function groupBounds(objects: Item[]): Rect {
  const x = Math.min(...objects.map(({ rect }) => rect.x))
  const y = Math.min(...objects.map(({ rect }) => rect.y))
  const width = Math.max(...objects.map(({ rect }) => rect.x + rect.width)) - x
  const height = Math.max(...objects.map(({ rect }) => rect.y + rect.height)) - y
  return { x, y, width, height }
}

export function moveGroup(objects: Item[], dx: number, dy: number): HtmlMultiChange[] {
  return objects.map(({ handle }) => ({ handle, dx, dy, scaleX: 1, scaleY: 1 }))
}

/** Corner handles preserve proportions. Side handles scale just one axis. */
export function resizeGroup(objects: Item[], grip: FreeResizeHandle, dx: number, dy: number): HtmlMultiChange[] {
  const box = groupBounds(objects)
  const { x, y, anchor } = resizeFactors(grip, box.width, box.height, { x: 0, y: 0 }, { x: dx, y: dy }, grip.length === 2)
  const scaleX = Math.max(0.001, x), scaleY = Math.max(0.001, y)
  return objects.map(({ rect, handle }) => ({
    handle, scaleX, scaleY,
    dx: (rect.x + rect.width / 2 - box.x - anchor.x) * (scaleX - 1),
    dy: (rect.y + rect.height / 2 - box.y - anchor.y) * (scaleY - 1),
  }))
}

export function rotateGroup(objects: Item[], rotation: number): HtmlMultiChange[] {
  const box = groupBounds(objects), angle = rotation * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  return objects.map(({ rect, handle }) => {
    const x = rect.x + rect.width / 2 - box.x - box.width / 2
    const y = rect.y + rect.height / 2 - box.y - box.height / 2
    return { handle, dx: (cos - 1) * x - sin * y, dy: sin * x + (cos - 1) * y,
      scaleX: 1, scaleY: 1, rotation }
  })
}

/** Arrange visual edges; equal gaps also work for differently sized items. */
export function arrangeGroup(objects: Item[], axis: 'x' | 'y', alignment: 0 | 0.5 | 1 | 'distribute'): HtmlMultiChange[] {
  const box = groupBounds(objects), extent = axis === 'x' ? 'width' : 'height'
  const result = moveGroup(objects, 0, 0), delta = axis === 'x' ? 'dx' : 'dy'
  if (alignment === 'distribute') {
    const order = objects.map(({ rect }, i) => ({ rect, i })).sort((a, b) => a.rect[axis] - b.rect[axis])
    const gap = (box[extent] - order.reduce((sum, { rect }) => sum + rect[extent], 0)) / (order.length - 1)
    let cursor = box[axis]
    for (const { rect, i } of order) {
      result[i]![delta] = cursor - rect[axis]
      cursor += rect[extent] + gap
    }
  } else {
    objects.forEach(({ rect }, i) => {
      result[i]![delta] = box[axis] - rect[axis] + (box[extent] - rect[extent]) * alignment
    })
  }
  return result
}

export function previewRect(rect: Rect, move: HtmlMultiChange): Rect {
  const width = rect.width * move.scaleX, height = rect.height * move.scaleY
  return { x: rect.x + move.dx + (rect.width - width) / 2, y: rect.y + move.dy + (rect.height - height) / 2, width, height }
}
