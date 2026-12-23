import { blocksForPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { copyPath } from './glxCopyPath'

type Scene = ProjectData['canvas']['states'][number]
type Block = ProjectData['canvas']['blocks'][number]
type Operations = ProjectEditInput['operations']

export function copyScene(states: Scene[], source: Scene): Scene {
  const base = source.name + ' 副本'
  let name = base
  for (let i = 2; states.some(s => s.name === name); i++) name = base + ' ' + i
  // The original keeps the entry flag and any IDs referenced by authored controls.
  return { id: crypto.randomUUID(), name, pageId: source.pageId,
    ...(source.visibleBlockIds && { visibleBlockIds: [...source.visibleBlockIds] }) }
}

export function isolateInScene(project: ProjectData, scene: Scene, block: Block) {
  const id = crypto.randomUUID()
  const layers = blocksForPage(project, scene.pageId).filter(b => !b.global)
  const shown = scene.visibleBlockIds ?? layers.filter(b => blockVisibleForReader(b, scene)).map(b => b.id)
  const operations: Operations = [
    { op: 'block.duplicate', blockId: block.id, newBlockId: id, copyPath: copyPath(project, block.path) },
    // An implicit state, or a page with no initial state, must never reveal both versions.
    { op: 'block.update', blockId: id, patch: { initiallyHidden: true,
      ...(block.name && { name: block.name + ' · 独立副本' }) } },
    { op: 'state.update', stateId: scene.id, patch: { visibleBlockIds: shown.map(key => key === block.id ? id : key) } },
  ]
  // Duplicates append to the canvas. Resolve tied z values only where that would
  // put the copy above a layer that used to cover the original.
  let z = block.frame.z
  for (const above of layers.slice(layers.findIndex(b => b.id === block.id) + 1)) {
    const { frame } = above
    if (frame.z > z) break
    operations.push({ op: 'block.move', blockId: above.id, x: frame.x, y: frame.y, z: ++z })
  }
  return { id, operations }
}
