import { visualFrame, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'

type Block = ProjectData['canvas']['blocks'][number]
type Rect = Omit<Block['frame'], 'z'>
type Point = Pick<Rect, 'x' | 'y'>
type Axis = keyof Point
type Operations = ProjectEditInput['operations']
export type Projection = { left: number; top: number; zoom: number; rotation: number }

const dimension = (axis: Axis) => axis === 'x' ? 'w' : 'h'
const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const radians = (degrees: number) => degrees * Math.PI / 180

export function turn(point: Point, degrees: number, pivot = { x: 0, y: 0 }) {
  const x = point.x - pivot.x, y = point.y - pivot.y
  const angle = radians(degrees)
  const sin = degrees % 90 ? Math.sin(angle) : Math.round(Math.sin(angle))
  const cos = degrees % 90 ? Math.cos(angle) : Math.round(Math.cos(angle))
  return { x: pivot.x + x * cos - y * sin, y: pivot.y + x * sin + y * cos }
}

export function toScreen(view: Projection, point: Point) {
  const p = turn(point, view.rotation)
  return { x: view.left + p.x * view.zoom, y: view.top + p.y * view.zoom }
}

export function fromScreen(view: Projection, point: Point) {
  return turn({ x: (point.x - view.left) / view.zoom, y: (point.y - view.top) / view.zoom }, -view.rotation)
}

export function screenRect(view: Projection, rect: Rect): Rect {
  const p = toScreen(view, center(rect))
  const w = rect.w * view.zoom, h = rect.h * view.zoom
  return { x: p.x - w / 2, y: p.y - h / 2, w, h }
}

export function projectedBlock(view: Projection, b: Block): Block {
  return { ...b, frame: { ...screenRect(view, b.frame), z: b.frame.z }, rotation: view.rotation + (b.rotation ?? 0) }
}

export function surfaceRotation(el: HTMLElement) {
  return Number(el.closest<HTMLElement>('.glx-surface-world')?.dataset.rotation ?? 0) +
    Number(el.closest<HTMLElement>('.glx-surface-block')?.dataset.rotation ?? 0)
}

export function surfaceLocalPoint(el: HTMLElement, screen: { clientX: number; clientY: number }) {
  return surfacePointProjection(el)(screen)
}

/** Save the inverse projection once for a frozen picture, including a scaled HTML frame. */
export function surfacePointProjection(el: HTMLElement) {
  const r = el.getBoundingClientRect()
  const angle = -surfaceRotation(el)
  const scale = Number(el.closest<HTMLElement>('.glx-surface-world')?.dataset.zoom ?? 1)
  const original = el.closest<HTMLElement>('.glx-surface-original')
  const width = el.offsetWidth * scale * Number(original?.dataset.scaleX ?? 1)
  const height = el.offsetHeight * scale * Number(original?.dataset.scaleY ?? 1)
  return (screen: { clientX: number; clientY: number }) => {
    const delta = turn({ x: screen.clientX - r.left - r.width / 2, y: screen.clientY - r.top - r.height / 2 }, angle)
    return { x: .5 + delta.x / (width || r.width), y: .5 + delta.y / (height || r.height) }
  }
}

export function localPoint({ frame, rotation }: Block, point: Point) {
  const p = turn(point, -(rotation ?? 0), center(frame))
  return { x: (p.x - frame.x) / frame.w, y: (p.y - frame.y) / frame.h }
}

export { visualFrame }

export function visualBounds(items: Block[]): Rect {
  const frames = items.map(visualFrame)
  const x = Math.min(...frames.map(f => f.x)), y = Math.min(...frames.map(f => f.y))
  return { x, y, w: Math.max(...frames.map(f => f.x + f.w)) - x, h: Math.max(...frames.map(f => f.y + f.h)) - y }
}

// The inspector and the eight handles edit a single placement in its local axes.
export function bounds(items: Block[]): Rect {
  if (items.length !== 1) return visualBounds(items)
  const { x, y, w, h } = items[0].frame
  return { x, y, w, h }
}

export function changes(items: Block[], next: Block[]): Operations {
  const original = new Map(items.map(item => [item.id, item]))
  const result: Operations = []
  for (const { id: blockId, frame: { x, y, w, h, z }, rotation, fit, sourceWidth, sourceHeight } of next) {
    const before = original.get(blockId)!
    const frame = before.frame
    if (fit === 'scale' && before.fit !== fit)
      result.push({ op: 'block.update', blockId, patch: { fit, sourceWidth, sourceHeight } })
    if (x !== frame.x || y !== frame.y || z !== frame.z)
      result.push({ op: 'block.move', blockId, x, y, ...(z !== frame.z && { z }) })
    if (w !== frame.w || h !== frame.h) result.push({ op: 'block.resize', blockId, w, h })
    if ((rotation ?? 0) !== (before.rotation ?? 0)) result.push({ op: 'block.update', blockId, patch: { rotation: rotation || null } })
  }
  return result
}

export function translate(items: Block[], offset: Point) {
  return items.map(b => ({ ...b, frame: { ...b.frame, x: b.frame.x + offset.x, y: b.frame.y + offset.y } }))
}

export function scaled(items: Block[], rect: Rect, from: Rect) {
  const sx = rect.w / from.w, sy = rect.h / from.h
  return items.map(({ frame, ...block }) => ({ ...block, frame: {
    x: rect.x + (frame.x - from.x) * sx, y: rect.y + (frame.y - from.y) * sy,
    w: frame.w * sx, h: frame.h * sy, z: frame.z,
  } }))
}

export function setBounds(items: Block[], rect: Rect) {
  return changes(items, scaled(items, rect, bounds(items)))
}

export function rotate(items: Block[], delta: number) {
  const pivot = center(bounds(items))
  return items.map(b => {
    const frame = b.frame
    const p = turn(center(frame), delta, pivot)
    const rotation = Math.round(((b.rotation ?? 0) + delta) * 100) / 100 % 360
    return { ...b, rotation, frame: items.length === 1 ? frame : { ...frame, x: p.x - frame.w / 2, y: p.y - frame.h / 2 } }
  })
}

export function rotateBlocks(items: Block[], delta: number) {
  return changes(items, rotate(items, delta))
}

export function layerKey(b: Block) {
  return b.global?.layer ?? 'page:' + b.pageId
}

export function moveLayers(blocks: Block[], chosen: Block[], direction: 'front' | 'back' | 'up' | 'down', current = blocks) {
  const page = new Set(current.map(b => b.id))
  const selection = new Set(chosen.map(b => b.id))
  const picked = (b: Block) => selection.has(b.id)
  const result: Operations = []
  for (const layer of new Set(chosen.map(layerKey))) {
    // Use the entire shared layer, including placements excluded from the current page.
    const before = blocks.filter(b => layerKey(b) === layer).sort((a, b) => a.frame.z - b.frame.z)
    const after = [...before]
    if (direction === 'front' || direction === 'back') {
      after.sort((a, b) => (Number(picked(a)) - Number(picked(b))) * (direction === 'front' ? 1 : -1))
    } else {
      if (direction === 'down') after.reverse()
      for (let i = after.length - 2; i >= 0; i--) {
        if (!picked(after[i])) continue
        let j = i + 1
        while (j < after.length && (picked(after[j]) || !page.has(after[j].id))) j++
        if (j < after.length) after.splice(j, 0, ...after.splice(i, 1))
      }
      if (direction === 'down') after.reverse()
    }
    if (after.every((b, i) => b === before[i])) continue
    const slots = new Set(before.map(b => b.frame.z))
    result.push(...changes(before, after.map((b, i) => ({
      ...b, frame: { ...b.frame, z: slots.size === before.length ? before[i].frame.z : i },
    }))))
  }
  return result
}

export function units(items: Block[]) {
  const list = new Map<string | Block, Block[]>()
  for (const block of items) {
    const key = block.groupId ?? block
    if (!list.has(key)) list.set(key, [])
    list.get(key)!.push(block)
  }
  return [...list.values()].map(members => ({ members, frame: visualBounds(members) }))
}

export function alignBlocks(items: Block[], page: Rect, axis: Axis, amount: number) {
  const groups = units(items)
  const anchor = (f: Rect) => f[axis] + amount * f[dimension(axis)]
  const target = anchor(groups.length > 1 ? visualBounds(items) : page)
  return changes(items, groups.flatMap(({ members, frame }) =>
    translate(members, { x: 0, y: 0, [axis]: target - anchor(frame) })))
}

export function distributeBlocks(items: Block[], axis: Axis): Operations {
  const groups = units(items).sort((a, b) => a.frame[axis] - b.frame[axis])
  if (groups.length < 3) return []
  const size = dimension(axis)
  const gap = (visualBounds(items)[size] - groups.reduce((n, { frame }) => n + frame[size], 0)) / (groups.length - 1)
  let cursor = groups[0].frame[axis]
  const next = groups.flatMap(({ members, frame }) => {
    const offset = cursor - frame[axis]
    cursor += frame[size] + gap
    return translate(members, { x: 0, y: 0, [axis]: offset })
  })
  return changes(items, next)
}

export type Guide = { axis: Axis; at: number; from: number; to: number }

function nearby(box: Rect, axis: Axis, edge: string | undefined, targets: Rect[], tolerance: number) {
  const size = dimension(axis)
  const cross = axis === 'x' ? 'y' : 'x'
  const sides = edge ? [edge.includes(axis === 'x' ? 'e' : 's') ? 1 : 0] : [0, .5, 1]
  let result: { offset: number; guide: Guide } | undefined
  for (const target of targets) {
    for (const side of sides) {
      const pos = box[axis] + side * box[size]
      for (const reference of side === .5 ? [.5] : [0, 1]) {
        const at = target[axis] + reference * target[size]
        const offset = at - pos
        if (Math.abs(offset) > tolerance || (result && Math.abs(offset) >= Math.abs(result.offset))) continue
        result = { offset, guide: { axis, at, from: Math.min(box[cross], target[cross]),
          to: Math.max(box[cross] + box[dimension(cross)], target[cross] + target[dimension(cross)]) } }
      }
    }
  }
  return result
}

export function snapRect(rect: Rect, targets: Rect[], tolerance: number) {
  const x = nearby(rect, 'x', undefined, targets, tolerance)
  const y = nearby(rect, 'y', undefined, targets, tolerance)
  return { x: x?.offset ?? 0, y: y?.offset ?? 0, guides: [x, y].flatMap(hit => hit ? [hit.guide] : []) }
}

export function resize(rect: Rect, offset: Point, edge: string, rotation: number, ratio: boolean): Rect {
  const local = turn(offset, -rotation)
  const sx = edge.includes('w') ? -1 : edge.includes('e') ? 1 : 0
  const sy = edge.includes('n') ? -1 : edge.includes('s') ? 1 : 0
  let w = Math.max(1, rect.w + local.x * sx)
  let h = Math.max(1, rect.h + local.y * sy)
  if (ratio) {
    const scale = Math.abs(w / rect.w - 1) >= Math.abs(h / rect.h - 1) ? w / rect.w : h / rect.h
    w = rect.w * scale
    h = rect.h * scale
  }
  const delta = turn({ x: sx * (w - rect.w) / 2, y: sy * (h - rect.h) / 2 }, rotation)
  return { x: rect.x + (delta.x + (rect.w - w) / 2), y: rect.y + (delta.y + (rect.h - h) / 2), w, h }
}

export function dragBlocks(items: Block[], delta: Point, edge: string | undefined,
  targets: Rect[], tolerance: number, shift: boolean) {
  const rect = bounds(items)
  const rotation = items.length === 1 ? items[0].rotation ?? 0 : 0
  const guides: Guide[] = []
  const offset = { ...delta }
  const fixed = shift && !edge ? Math.abs(delta.x) > Math.abs(delta.y) ? 'y' : 'x' : undefined
  if (fixed) offset[fixed] = 0
  if (tolerance && !(edge && (rotation || shift))) {
    const shape = edge ? resize(rect, offset, edge, rotation, shift) : visualBounds(translate(items, offset))
    for (const axis of ['x', 'y'] as const) {
      if (fixed === axis || (edge && !(axis === 'x' ? /[ew]/ : /[ns]/).test(edge))) continue
      const snap = nearby(shape, axis, edge, targets, tolerance)
      if (!snap) continue
      offset[axis] += snap.offset
      guides.push(snap.guide)
    }
  }
  const blocks = edge ? scaled(items, resize(rect, offset, edge, rotation, shift), rect) : translate(items, offset)
  // Shift keeps one embedded page's layout viewport as well as its aspect
  // ratio. Preview and commit both use the size from before the drag.
  const original = items[0]
  if (edge && shift && items.length === 1 && /\.html?$/i.test(original.path) &&
      (blocks[0].frame.w !== rect.w || blocks[0].frame.h !== rect.h)) {
    const block: Block = blocks[0]
    block.fit = 'scale'
    block.sourceWidth = original.fit === 'scale' ? original.sourceWidth ?? rect.w : rect.w
    block.sourceHeight = original.fit === 'scale' ? original.sourceHeight ?? rect.h : rect.h
  }
  return { guides, blocks }
}
