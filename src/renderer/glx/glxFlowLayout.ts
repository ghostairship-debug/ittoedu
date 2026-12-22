import type { Page } from './glxPageOperations'

export type FlowPoint = { x: number; y: number }
export type FlowPose = FlowPoint & { zoom: number }
export type FlowSpace = { w: number; h: number }
export const card = { w: 200, h: 164 }
export const flowOrigin = { x: 0, y: 0 }
export const initialSpace = { w: 700, h: 445 }

// A saved position is only for the author's map. There are no implied links
// between adjacent cards, and the map never sorts the underlying deck.
export function defaultFlowPosition(index: number): FlowPoint {
  const row = Math.floor(index / 2)
  return { x: index % 2 === row % 2 ? 0 : 418, y: row * 260 }
}

export function flowPositions(pages: readonly Page[]) {
  const fixed = pages.flatMap(p => p.flowPosition ? [p.flowPosition] : [])
  let fallback = pages.length
  return new Map(pages.map((p, i) => {
    let pos = defaultFlowPosition(i)
    if (!p.flowPosition) {
      while (fixed.some(q => Math.abs(pos.x - q.x) < card.w + 12 && Math.abs(pos.y - q.y) < card.h + 12))
        pos = defaultFlowPosition(fallback++)
    }
    return [p.id, p.flowPosition ?? pos]
  }))
}

export function fitFlow(positions: FlowPoint[], size: FlowSpace): FlowPose {
  if (!positions.length) return { ...flowOrigin, zoom: 1 }
  const xs = positions.map(p => p.x), ys = positions.map(p => p.y)
  const x = Math.min(...xs), y = Math.min(...ys)
  const w = Math.max(...xs) + card.w - x, h = Math.max(...ys) + card.h - y
  const zoom = Math.max(.04, Math.min((size.w - 52) / w, (size.h - 48) / h, 1.32))
  return { x: size.w / 2 - (x + w / 2) * zoom, y: size.h / 2 - (y + h / 2) * zoom, zoom }
}

export function zoomFlow(pose: FlowPose, at: FlowPoint, factor: number): FlowPose {
  const zoom = Math.min(3, Math.max(.04, pose.zoom * factor))
  return { zoom, x: at.x - (at.x - pose.x) * zoom / pose.zoom, y: at.y - (at.y - pose.y) * zoom / pose.zoom }
}

export function centerFlow(p: FlowPoint, size: FlowSpace, zoom: number): FlowPose {
  return { x: size.w / 2 - (p.x + card.w / 2) * zoom, y: size.h / 2 - (p.y + card.h / 2) * zoom, zoom }
}

export type FlowLanes = { cards: FlowPoint[]; labels: FlowPoint[]; ends: FlowPoint[] }

function handle(lanes: FlowLanes, p: FlowPoint, side: number, rise: number) {
  const x = p.x + (1 + side) * card.w / 2, y = p.y + card.h / 2 + rise
  const points = [0, 26, -26, 52, -52, 78, -78].map(d => side ? { x, y: y + d } : { x: x + d, y })
  const end = points.find(q => q.y >= p.y && q.y <= p.y + card.h &&
    !(side === 1 && q.y < p.y + 38) && lanes.ends.every(e => Math.hypot(e.x - q.x, e.y - q.y) > 23)) ?? points[0]
  lanes.ends.push(end)
  return end
}

export function flowCurve(from: FlowPoint, to: FlowPoint, lanes: FlowLanes) {
  const dx = to.x - from.x, dy = to.y - from.y
  const wide = Math.abs(dx) > card.w + 26 || Math.abs(dy) < card.h + 26
  // Route a long vertical jump through the gutter instead of covering the intervening page.
  const detour = !wide && Math.abs(dy) > card.h * 2 && lanes.cards.some(p => p !== from && p !== to &&
    Math.abs(p.x - (from.x + to.x) / 2) < card.w && (p.y - from.y) * (p.y - to.y) < 0)
  const sx = detour ? from.x + to.x < 418 ? 1 : -1 : Math.sign(dx) || 1
  const sy = Math.sign(dy) || 1
  const side = wide || detour ? sx : 0
  const rise = sy * (detour ? 50 : !wide ? card.h / 2 : Math.abs(dy) > card.h + 26 ? 35 : 0)
  const a = handle(lanes, from, side, rise)
  const b = handle(lanes, to, detour ? side : -side, -rise)
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
  const lane = mx + sx * 84
  const path = `M${a.x} ${a.y} ` + (detour
    ? `Q${lane} ${a.y} ${lane} ${a.y + sy * 72} V${b.y - sy * 72} Q${lane} ${b.y} ${b.x} ${b.y}`
    : wide ? `C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}` : `C${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y}`)
  const x = detour ? mx + sx * 109 : mx
  const offsets = detour ? [-70 * sx, 70 * sx, 0, -35, 35, -105, 105] : [0, 35, -35, 70, -70, 105, -105]
  const candidates = offsets.map(d => ({ x, y: my + d }))
  const clear = candidates.filter(q => lanes.cards.every(p => q.x < p.x - 94 || q.x > p.x + card.w + 94 ||
    q.y < p.y - 17 || q.y > p.y + card.h + 17))
  const label = clear.find(q => lanes.labels.every(p => Math.abs(p.x - q.x) > 185 || Math.abs(p.y - q.y) > 31)
    && lanes.ends.every(p => Math.abs(p.x - q.x) > 103 || Math.abs(p.y - q.y) > 25)) ?? clear[0]
  if (label) lanes.labels.push(label)
  return { a, b, label, path, angle: side ? (detour ? -sx : sx) === 1 ? 0 : 180 : sy * 90 }
}
