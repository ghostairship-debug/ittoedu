import { svgPathPoints } from '../../shared/html/svgPathPoints'

type XY = { x: number; y: number }
export type Vertex = XY & { axis?: 'x' | 'y'; anchors?: XY[]; apply(node: Element, x: number, y: number): void }

/** Called only on an explicit alignment gesture. Coordinates and threshold must use the same units. */
export function alignVertex(point: XY, candidates: XY[], tolerance: number) {
  const result = { ...point }
  for (const axis of ['x', 'y'] as const) {
    let best = tolerance
    for (const other of candidates) {
      const distance = Math.abs(other[axis] - point[axis])
      if (distance < best) { result[axis] = other[axis]; best = distance }
    }
  }
  return result
}

/** Keep the original path commands, relative coordinates and precision on all untouched nodes. */
export function svgVertices(node: Element): Vertex[] {
  if (node.localName === 'line') {
    const points = [1, 2].map(i => ({
      x: Number(node.getAttribute('x' + i)), y: Number(node.getAttribute('y' + i)),
      apply(target: Element, x: number, y: number) {
        target.setAttribute('x' + i, String(x))
        target.setAttribute('y' + i, String(y))
      },
    }))
    return points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)) ? points : []
  }
  const polygon = node.localName === 'polyline' || node.localName === 'polygon'
  if (!polygon && node.localName !== 'path') return []
  const attr = polygon ? 'points' : 'd'
  const data = node.getAttribute(attr)
  if (!data || polygon && /[^0-9.+\s,eE-]/.test(data)) return []
  const points = svgPathPoints(polygon ? 'M' + data : data)
  // Keep existing vertex numbering stable, including on mixed line/curve paths.
  return [...points.filter(p => p.kind === 'node'), ...points.filter(p => p.kind === 'control')].map(p => ({
    x: p.x, y: p.y, axis: p.axis, anchors: p.anchors.length ? p.anchors : undefined,
    apply(target, x, y) {
      const next = p.move(x, y)
      if (next !== data) target.removeAttribute('data-brace-curve')
      target.setAttribute(attr, polygon ? next.slice(1) : next)
    },
  }))
}

/** Add a bend to the longest straight edge, or remove an explicitly chosen corner. */
export function bend(node: Element, remove?: number): void {
  const points: XY[] = svgVertices(node)
  const closed = node.localName === 'polygon'
  if (!['line', 'polyline', 'polygon'].includes(node.localName) || points.length < 2) return
  if (remove !== undefined) {
    if (closed ? points.length < 4 : remove <= 0 || remove >= points.length - 1) return
    points.splice(remove, 1)
  } else {
    let best = 1, size = -1
    for (let i = 1; i < points.length + Number(closed); i++) {
      const a = points[i - 1], b = points[i % points.length]
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      if (distance > size) { size = distance; best = i }
    }
    const a = points[best - 1], b = points[best % points.length]
    points.splice(best, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  }
  if (node.localName === 'line') {
    const line = node.ownerDocument.createElementNS(node.namespaceURI, 'polyline')
    for (const attr of Array.from(node.attributes)) if (!/^[xy][12]$/.test(attr.name))
      line.setAttributeNS(attr.namespaceURI, attr.name, attr.value)
    if (!line.hasAttribute('fill')) line.setAttribute('fill', 'none')
    while (node.firstChild) line.append(node.firstChild)
    node.replaceWith(line)
    node = line
  }
  node.setAttribute('points', points.map(p => p.x + ',' + p.y).join(' '))
}
