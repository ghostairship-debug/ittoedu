import type { ProjectData } from './guolingProject'
import type { ProjectEditInput } from './projectEdit'

type Block = ProjectData['canvas']['blocks'][number]

/** The editor and the project command agree on new identities before commit. */
export function duplicatePlacements(blocks: readonly Block[], dx = 24, dy = 24) {
  const copies = blocks.map(b => ({ blockId: b.id, newBlockId: crypto.randomUUID() }))
  return [{ op: 'block.copy', copies, dx, dy }] satisfies ProjectEditInput['operations']
}

export function redirectPlacement(copy: Block, copiedId: (id: string) => string) {
  if (copy.stepSourceId) copy.stepSourceId = copiedId(copy.stepSourceId)
  if (copy.anchorId) copy.anchorId = copiedId(copy.anchorId)
  if (copy.onClick?.dropBlockId) copy.onClick.dropBlockId = copiedId(copy.onClick.dropBlockId)
}

function rotate(x: number, y: number, degrees: number) {
  const radians = degrees * Math.PI / 180
  const c = Math.cos(radians), s = Math.sin(radians)
  return { x: x * c - y * s, y: y * c + x * s }
}

// Frames remain absolute on disk. Move the child's centre in the anchor's local
// axes so detaching or reassigning the anchor doesn't require a visual reset.
function follow(child: Block, before: Block, after: Block): Block {
  const a = before.frame, b = after.frame, f = child.frame
  const sx = b.w / a.w, sy = b.h / a.h
  const delta = (after.rotation ?? 0) - (before.rotation ?? 0)
  if (!delta && sx === 1 && sy === 1) {
    return { ...child, frame: { ...f, x: f.x + (b.x - a.x), y: f.y + (b.y - a.y) } }
  }
  const p = rotate(f.x + f.w / 2 - (a.x + a.w / 2), f.y + f.h / 2 - (a.y + a.h / 2), -(before.rotation ?? 0))
  const q = rotate(p.x * sx, p.y * sy, after.rotation ?? 0)
  const w = f.w * sx, h = f.h * sy
  return { ...child, ...(delta && { rotation: (child.rotation ?? 0) + delta }),
    frame: { ...f, x: b.x + (b.w - w) / 2 + q.x, y: b.y + (b.h - h) / 2 + q.y, w, h } }
}

/** Only return implicit changes. Explicit members of a multi-selection win
 * regardless of update order. Both the drag preview and the commit use this. */
export function followAnchors(blocks: readonly Block[], changed: readonly Block[]): Block[] {
  const before = new Map(blocks.map(b => [b.id, b]))
  const explicit = new Set(changed.map(b => b.id))
  const followers = new Map<string, Block[]>()
  for (const b of blocks) if (b.anchorId && !explicit.has(b.id)) {
    const list = followers.get(b.anchorId) ?? []
    list.push(b)
    followers.set(b.anchorId, list)
  }
  const queue = [...changed]
  for (const next of queue) {
    const old = before.get(next.id)
    if (!old) continue
    for (const child of followers.get(next.id) ?? []) queue.push(follow(child, old, next))
  }
  return queue.slice(changed.length)
}
