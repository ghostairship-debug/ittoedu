export interface QuickBarRect { left: number; top: number; width: number; height: number }
export type QuickBarAnchor = QuickBarRect & { rotationHandles?: readonly QuickBarRect[]; textRows?: readonly QuickBarRect[] }
export interface QuickBarBounds { left: number; top: number; right: number; bottom: number }
export type QuickBarPlacement = 'above' | 'below' | 'inside' | 'beside'

/** Measure the text, not the full-width paragraph. Only the neighbouring rows can share the bar's height. */
export function textBarAnchor(anchor: QuickBarRect, editor: HTMLElement, selector: string): QuickBarAnchor {
  const selection = window.getSelection()
  const start = selection?.rangeCount ? selection.getRangeAt(0).startContainer : null
  if (!start || !editor.contains(start)) return anchor
  const row = (start instanceof Element ? start : start.parentElement)?.closest(selector)
  if (!row) return anchor
  const range = document.createRange()
  if (typeof range.getBoundingClientRect !== 'function') return anchor
  const textRows: QuickBarRect[] = []
  for (const line of [row.previousElementSibling, row, row.nextElementSibling]) {
    if (!line?.matches(selector)) continue
    range.selectNodeContents(line)
    const box = range.getBoundingClientRect()
    if (box.width && box.height) textRows.push(box)
  }
  const { left, top, width, height } = anchor
  return { left, top, width, height, textRows }
}

/**
 * Use empty space beside measured text first. Otherwise place the bar above the selection when it fits, then below,
 * aligned to the selection's left edge. When neither side fits (a selection taller than the view) it is pinned
 * inside the top of the selection. The bar never leaves `bounds` and never participates in layout.
 */
export function placeQuickBar(anchor: QuickBarAnchor, bounds: QuickBarBounds, size: { width: number; height: number }, gap = 8, aboveOffset = gap): { left: number; top: number; placement: QuickBarPlacement } {
  const leftEdge = bounds.left + gap, rightEdge = bounds.right - gap
  const topEdge = bounds.top + gap, bottomEdge = bounds.bottom - gap
  const width = Math.min(size.width, Math.max(0, rightEdge - leftEdge))
  const left = Math.max(leftEdge, Math.min(anchor.left, rightEdge - width))
  // Panning keeps the selection, even when its frame is entirely beyond the viewport.
  const lastTop = Math.max(topEdge, bottomEdge - size.height)
  const anchorBottom = anchor.top + anchor.height
  if (anchor.textRows?.length && anchorBottom > bounds.top && anchor.top < bottomEdge) {
    const top = Math.min(lastTop, Math.max(topEdge, anchor.top + Math.min(0, (anchor.height - size.height) / 2)))
    const occupied = anchor.textRows.filter(row => row.top < top + size.height && row.top + row.height > top)
    // A heading's top padding can scroll away before its text. Once clipped,
    // require text in the anchor itself, not just the following paragraph.
    if (occupied.length && (anchor.top >= bounds.top || occupied.some(row => row.top < anchorBottom))) {
      const beside = Math.max(...occupied.map(row => row.left + row.width)) + gap
      if (beside >= leftEdge && beside + size.width <= rightEdge) return { left: beside, top, placement: 'beside' }
    }
  }
  // `aboveOffset` clears handles drawn above a selection, such as a canvas object's rotation handle.
  const above = anchor.top - aboveOffset - size.height
  // Preserve clearance from the selection. The outer margin can shrink
  // before flipping the bar over the next line of controls.
  if (above >= bounds.top) return { left, top: Math.min(above, lastTop), placement: 'above' }
  let below = Math.max(anchorBottom + gap, topEdge)
  // A rotated selection can put the handle below its frame, under the flipped bar.
  for (const handle of anchor.rotationHandles ?? []) {
    if (handle.left < left + size.width && handle.left + handle.width > left &&
      handle.top < below + size.height && handle.top + handle.height > below) below = handle.top + handle.height + gap
  }
  if (below + size.height <= bottomEdge) return { left, top: below, placement: 'below' }
  return { left, top: Math.max(topEdge, Math.min(anchor.top + gap, lastTop)), placement: 'inside' }
}

/** Axis-aligned box of a rectangle rotated (degrees) about its centre. */
export function rotatedBoundingBox(box: QuickBarRect & { rotation?: number }): QuickBarRect {
  // Exact quarter turns must not flip a just-fitting toolbar to the opposite side.
  const rotation = Math.abs((box.rotation ?? 0) % 180)
  if (!rotation) return { left: box.left, top: box.top, width: box.width, height: box.height }
  const radians = rotation * Math.PI / 180
  const cos = rotation === 90 ? 0 : Math.abs(Math.cos(radians)), sin = Math.sin(radians)
  const width = box.width * cos + box.height * sin, height = box.width * sin + box.height * cos
  const centerX = box.left + box.width / 2, centerY = box.top + box.height / 2
  return { left: centerX - width / 2, top: centerY - height / 2, width, height }
}

/** Smallest box containing every selected box; null when nothing is on screen. */
export function unionBoxes(boxes: readonly QuickBarRect[]): QuickBarRect | null {
  if (!boxes.length) return null
  const left = Math.min(...boxes.map(box => box.left)), top = Math.min(...boxes.map(box => box.top))
  const right = Math.max(...boxes.map(box => box.left + box.width)), bottom = Math.max(...boxes.map(box => box.top + box.height))
  return { left, top, width: right - left, height: bottom - top }
}

/** Visible part of `element` after clipping by every scrolling or clipping ancestor and the window. */
export function visibleBounds(element: Element, inset = 0): QuickBarBounds {
  const rect = element.getBoundingClientRect()
  let left = Math.max(inset, rect.left), right = Math.min(window.innerWidth - inset, rect.right)
  let top = Math.max(inset, rect.top), bottom = Math.min(window.innerHeight - inset, rect.bottom)
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const box = parent.getBoundingClientRect()
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right) }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom) }
  }
  return { left, top, right: Math.max(left, right), bottom: Math.max(top, bottom) }
}
