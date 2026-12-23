type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>
type Card = { key: string; rect: DOMRect | null; height: number; dismissed: boolean }
type Panel = {
  left: number; top: number; width: number; maxHeight: number
  target: { left: number; top: number; width: number; height: number }
}
const gap = 8, stripHeight = 36
const bound = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

/** Only the live drawing viewport is available. Opening a card never resizes that viewport. */
export function canvasCardLayout(viewport: DOMRect, cards: Card[], selection?: DOMRect, tools?: DOMRect) {
  const left = Math.max(0, viewport.left) + gap, right = Math.min(window.innerWidth, viewport.right) - gap
  const top = Math.max(0, viewport.top) + gap, bottom = Math.min(window.innerHeight, viewport.bottom) - gap
  const width = Math.min(320, right - left)
  const opened = cards.filter(card => !card.dismissed && card.rect && overlap(viewport, card.rect))
  const selected = selection ?? opened[0]?.rect
  const roomForPair = opened.length > 1 && right - left >= width * 2 + gap
  const stripAtTop = selected && selected.top + selected.bottom > top + bottom
  function place(reserve: boolean) {
    const start = top + (reserve && stripAtTop ? stripHeight + gap : 0)
    const end = bottom - (reserve && !stripAtTop ? stripHeight + gap : 0)
    const maxHeight = end - start
    const occupied: Box[] = []
    const panels: Record<string, Panel> = {}
    for (const { key, rect, height: measured } of opened) {
      if (!rect || width <= 0 || maxHeight <= 0) continue
      const height = Math.min(measured, maxHeight)
      const target = { left: Math.max(viewport.left, rect.left), top: Math.max(viewport.top, rect.top),
        width: Math.min(viewport.right, rect.right) - Math.max(viewport.left, rect.left),
        height: Math.min(viewport.bottom, rect.bottom) - Math.max(viewport.top, rect.top) }
      let best = Infinity
      // Prefer the nearest free side. Keep the selected object and its handles visible before
      // trying to show another card. If the object fills the page, allow an edge to overlap.
      const beside = occupied.flatMap(panel => [panel.left - width, panel.right])
      for (const x of [rect.left, rect.right + gap, rect.left - width - gap, left, right - width, ...beside]) {
        for (const y of [rect.bottom + gap, rect.top - height - gap, rect.top, start, end - height]) {
          const px = bound(x, left, right - width), py = bound(y, start, end - height)
          const box = { left: px, top: py, right: px + width, bottom: py + height }
          if (occupied.some(other => overlap(box, other))) continue
          const hidesPoint = selected && selected.left + selected.width / 2 > px && selected.left + selected.width / 2 < box.right
            && selected.top + selected.height / 2 > py && selected.top + selected.height / 2 < box.bottom
          if (occupied.length && hidesPoint) continue
          // A centered panel can otherwise consume both free lanes on a medium canvas.
          const splitsPair = roomForPair && !occupied.length && Math.max(px - left, right - box.right) < width + gap
          const cost = (hidesPoint ? 5 : splitsPair ? 4 : 0) * width * height + (selected ? overlap(box, selected) : 0)
            + overlap(box, rect) + (tools ? overlap(box, tools) : 0)
          if (cost < best) { best = cost; panels[key] = { left: px, top: py, width, maxHeight, target } }
        }
      }
      const placed = panels[key]
      if (placed) occupied.push({ left: placed.left - gap, top: placed.top - gap,
        right: placed.left + width + gap, bottom: placed.top + height + gap })
    }
    return panels
  }
  const expanded = place(false)
  if (Object.keys(expanded).length === cards.length) return { panels: expanded }
  const strip = { left, top: stripAtTop ? top : bottom - stripHeight, width: right - left, height: stripHeight }
  return { panels: place(true), strip }
}
