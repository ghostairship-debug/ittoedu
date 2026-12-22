import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { ToolTarget } from '../../shared/workbench/tools'
import { modelToProjectData } from '../v2/glxDocumentModel'
import type { ProjectEditInput } from '../v2/projectEdit'
import { pathKey } from '../v2/projectPaths'
import { expandGlxDependencies } from './creationReviewScope'
import { ToolError } from './ToolError'

const localAttributes = new Set(['name', 'hidden', 'initiallyHidden', 'rotation', 'opacity', 'fit', 'sourceWidth', 'sourceHeight'])
const outside = () => new ToolError('not-authorized', '当前修改超出本次选定对象的范围，未改动原稿。')
const shared = () => new ToolError('not-authorized', '该原件还有其他使用处。可只改此处的布局，或先创建独立副本再改内容。')

/** Resolve actual write owners. A page grant never implicitly becomes permission to edit a block source. */
export function glxEditTargets(snapshot: DocumentSnapshot, change: string | ProjectEditInput, grants: readonly ToolTarget[]) {
  const project = modelToProjectData(snapshot.model)
  const { canvas: { blocks }, deck, manifest } = project
  const placement = (id: string) => {
    const block = blocks.find(item => item.id === id)
    if (!block) throw outside()
    if (block.global) throw new ToolError('not-authorized', '该对象是全局层，改动会影响适用页。请先明确跨页修改范围。')
    if (!grants.some(t => t.kind === 'course-instance' && t.instanceId === id && t.surfaceId === block.pageId && t.stateId == null)) throw outside()
    if (block.locked) throw new ToolError('not-authorized', '该图层已锁定，请先解锁。')
    return { kind: 'course-instance', instanceId: id, surfaceId: block.pageId } as const
  }
  if (typeof change !== 'string') {
    if (change.fileMutations) throw outside()
    const ids = new Set<string>()
    for (const op of change.operations) {
      if (op.op === 'block.update') {
        if (Object.keys(op.patch).some(key => !localAttributes.has(key))) throw outside()
      } else if (op.op !== 'block.move' && op.op !== 'block.resize' && op.op !== 'block.trim') throw outside()
      ids.add(op.blockId)
    }
    return [...ids].map(placement)
  }

  const key = pathKey(change)
  const pages = deck.pages.filter(page => pathKey(page.path) === key)
  const owners = blocks.filter(block => pathKey(block.path) === key)
  if (pages.length + owners.length > 1) throw shared()
  const page = pages[0], owner = owners[0]
  if (!page && !owner) throw outside()
  const target = owner ? placement(owner.id) : { kind: 'course-surface', surfaceId: page.id } as const
  if (page && !grants.some(t => t.kind === 'course-surface' && t.surfaceId === page.id && t.stateId == null)) throw outside()

  // "shared" describes how an original can be reused. Actual placements, backgrounds,
  // bindings and embedded dependencies decide whether writing it affects anyone else.
  const other = new Set<string>()
  const reused = () => [...other].some(path => pathKey(path) === key)
  if (owner || pathKey(manifest.entry) !== key) other.add(manifest.entry)
  if (deck.background?.image) other.add(deck.background.image)
  for (const p of deck.pages) {
    if (p !== page) other.add(p.path)
    if (p.background?.image) other.add(p.background.image)
  }
  for (const b of blocks) {
    if (b !== owner) other.add(b.path)
    if (b.captions) other.add(b.captions)
  }
  if (reused() || project.bindings.links.some(link => pathKey(link.from.path) === key && pathKey(link.to.path) !== key)) throw shared()
  expandGlxDependencies(snapshot.model, project, other)
  if (reused()) throw shared()
  return [target]
}
