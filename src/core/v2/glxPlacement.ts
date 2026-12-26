import type { ProjectData } from './guolingProject'

type Block = ProjectData['canvas']['blocks'][number]

/** Find a nearby open slot for a suggested frame. Explicit placements skip this. */
export function openGlxPosition(page: { width: number; height: number }, blocks: readonly Block[],
  frame: { x: number; y: number; w: number; h: number }, preferSides = false) {
  const { w, h } = frame
  let { x, y } = frame
  const neighbors = blocks.filter(b => !b.hidden && !b.global).map(b => b.frame)
  const clear = (left: number, top: number) => !neighbors.some(b =>
    left < b.x + b.w && left + w > b.x && top < b.y + b.h && top + h > b.y)
  if (clear(x, y)) return { x, y }
  const slots = neighbors.flatMap(b => [[x, b.y + b.h + 16], [x, b.y - h - 16], [b.x + b.w + 16, y], [b.x - w - 16, y]])
  const candidates = slots.filter(([a, b]) => a >= 0 && b >= 0 && a + w <= page.width && b + h <= page.height)
    .sort(([a, b], [c, d]) => Math.hypot(a - x, b - y) - Math.hypot(c - x, d - y))
  // A selected picture has editing controls above or below its frame.
  const side = preferSides && candidates.find(([a, b]) => b === y && clear(a, b))
  const free = side || candidates.find(([a, b]) => clear(a, b))
  if (free) return { x: free[0], y: free[1] }
  // Preserve the slight cascade when the page is already crowded.
  while (x + w + 20 <= page.width && y + h + 20 <= page.height &&
    neighbors.some(b => b.x === x && b.y === y)) { x += 20; y += 20 }
  return { x, y }
}
