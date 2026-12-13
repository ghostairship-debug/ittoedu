import { documentBlockChildren, type DocumentBlock, type DocumentContent } from '../../shared/document/content'

export interface DocumentBlockDropTarget {
  targetId: string
  side: 'before' | 'after' | 'inside'
  left: number
  top: number
  width: number
}

/** The shared pointer target for block moves and media insertion. */
export function documentBlockContainerAt(content: DocumentContent, root: HTMLElement, point: { x: number; y: number }, excluded: ReadonlySet<string> = new Set(), cachedRects?: ReadonlyMap<string,DOMRect>) {
  const elements = new Map([...root.querySelectorAll<HTMLElement>('[data-flow-block-id]')]
    .map(element => [element.dataset.flowBlockId!, element]))
  const rect = (block: DocumentBlock) => {
    const bounds = cachedRects?.get(block.id) ?? elements.get(block.id)?.getBoundingClientRect()
    return bounds && bounds.height > 0 && bounds.width > 0 ? bounds : null
  }
  const horizontal = (bounds: DOMRect) => point.x >= bounds.left && point.x <= bounds.right
  const contains = (bounds: DOMRect) => horizontal(bounds) && point.y >= bounds.top && point.y <= bounds.bottom
  function container(blocks: readonly DocumentBlock[], parent: DocumentBlock | null): { blocks: readonly DocumentBlock[]; parent: DocumentBlock | null } {
    const children = blocks.filter(block => !excluded.has(block.id) && documentBlockChildren(block) && rect(block))
    let child = children.find(block => contains(rect(block)!))
    // A short column still owns the blank space beside a taller sibling. This is
    // limited to actual side-by-side reading containers, not arbitrary CSS order.
    if (!child && parent?.type === 'course-instance') child = children.find(block => {
      const bounds = rect(block)!
      return horizontal(bounds) && children.some(other => {
        const sibling = rect(other)!
        return sibling.left >= bounds.right || sibling.right <= bounds.left
      })
    })
    return child ? container(documentBlockChildren(child)!, child) : { blocks, parent }
  }
  return { ...container(content.blocks, null), rect }
}

/** Resolve the reading container in two dimensions, then its logical insertion edge.
 * The document tree supplies order; DOM rectangles supply only the user's column. */
export function documentBlockDropTarget(content: DocumentContent, root: HTMLElement, sourceId: string,
  point: { x: number; y: number }, cachedRects?: ReadonlyMap<string,DOMRect>): DocumentBlockDropTarget | null {
  const excluded = new Set<string>()
  const exclude = (blocks: readonly DocumentBlock[]) => {
    for (const block of blocks) { excluded.add(block.id); const children = documentBlockChildren(block); if (children) exclude(children) }
  }
  let found = false
  const find = (blocks: readonly DocumentBlock[]) => {
    for (const block of blocks) {
      if (block.id === sourceId) { found = true; exclude([block]); return }
      const children = documentBlockChildren(block); if (children) find(children)
    }
  }
  find(content.blocks)
  if (!found) return null
  const destination = documentBlockContainerAt(content, root, point, excluded,cachedRects), { rect } = destination
  const candidates: { id: string; bounds: DOMRect }[] = []
  for (const block of destination.blocks) {
    if (excluded.has(block.id)) continue
    const bounds = rect(block)
    if (bounds) candidates.push({ id: block.id, bounds })
  }
  if (!candidates.length) {
    const bounds = destination.parent && rect(destination.parent)
    return bounds ? { targetId: destination.parent!.id, side: 'inside', top: bounds.top, left: bounds.left, width: bounds.width } : null
  }
  const edge = ({ id, bounds }: typeof candidates[number], side: 'before' | 'after'): DocumentBlockDropTarget => ({
    targetId: id, side, top: side === 'before' ? bounds.top : bounds.bottom, left: bounds.left, width: bounds.width,
  })
  // A float can extend above or below its following paragraph. Outside the
  // whole visible group, anchor to the first or last block in reading order.
  if (candidates.every(({ bounds }) => point.y < bounds.top)) return edge(candidates[0]!, 'before')
  if (candidates.every(({ bounds }) => point.y > bounds.bottom)) return edge(candidates[candidates.length - 1]!, 'after')
  let closest: DocumentBlockDropTarget | null = null, distance = Infinity
  for (const block of candidates) {
    const bounds = block.bounds
    for (const side of ['before', 'after'] as const) {
      const top = side === 'before' ? bounds.top : bounds.bottom
      if (Math.abs(point.y - top) < distance) {
        distance = Math.abs(point.y - top)
        closest = edge(block, side)
      }
    }
  }
  return closest
}
