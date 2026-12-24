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
    ...(source.background && { background: { ...source.background } }),
    ...(source.skipDemo && { skipDemo: true }),
    ...(source.visibleBlockIds && { visibleBlockIds: [...source.visibleBlockIds] }) }
}

function localCopy(project: ProjectData, block: Block, id: string): Operations[number] {
  // A media placement already stores its frame and playback controls apart
  // from the binary. Only a mutable source file needs a private copy.
  return { op: 'block.duplicate', blockId: block.id, newBlockId: id, stepLocal: true,
    ...(Object.hasOwn(project.files, block.path) && { copyPath: copyPath(project, block.path) }) }
}

export function isolateInScene(project: ProjectData, scene: Scene, block: Block) {
  const id = crypto.randomUUID()
  const layers = blocksForPage(project, scene.pageId).filter(b => !b.global)
  const shown = scene.visibleBlockIds ?? layers.filter(b => blockVisibleForReader(b, scene)).map(b => b.id)
  const operations: Operations = [
    localCopy(project, block, id),
    { op: 'state.update', stateId: scene.id, patch: { visibleBlockIds: shown.map(key => key === block.id ? id : key) } },
  ]
  if (block.name && !block.stepSourceId)
    operations.push({ op: 'block.update', blockId: id, patch: { name: block.name + ' · 独立副本' } })
  return { id, operations }
}

/** Shared objects stay shared. A previously isolated object must not start
 * leaking its next source or frame edit back into the step being copied. */
export function duplicateScene(project: ProjectData, scene: Scene) {
  const next = copyScene(project.canvas.states.filter(s => s.pageId === scene.pageId), scene)
  const operations: Operations = []
  const layers = blocksForPage(project, scene.pageId)
  const visible = new Set(next.visibleBlockIds ?? layers.filter(b => !b.global && !b.initiallyHidden).map(b => b.id))
  const local = layers.filter(block => block.stepSourceId && visible.has(block.id))
  const copies = new Map<string, string>()
  for (const block of local) {
    const id = crypto.randomUUID()
    copies.set(block.id, id)
    operations.push(localCopy(project, block, id))
  }
  for (const block of local) {
    const target = block.onClick?.dropBlockId && copies.get(block.onClick.dropBlockId)
    const anchor = block.anchorId && copies.get(block.anchorId)
    if (anchor || target) operations.push({ op: 'block.update', blockId: copies.get(block.id)!, patch: {
      ...(anchor && { anchorId: anchor }), ...(target && { onClick: { ...block.onClick!, dropBlockId: target } }),
    } })
  }
  if (copies.size) next.visibleBlockIds = [...visible].map(id => copies.get(id) ?? id)
  operations.push({ op: 'state.add', state: next })
  return { next, operations, copies }
}

export type SceneDifference = { block: Block; base?: Block; label: string }

/** Compare against the unqualified reader view, never the previous tab or a
 * cached snapshot of the work. Only visible local copies replace their base. */
export function sceneDifferences(project: ProjectData, scene: Scene): SceneDifference[] {
  const layers = blocksForPage(project, scene.pageId).filter(b => !b.global)
  const byId = new Map(layers.map(b => [b.id, b]))
  const visible = new Set(scene.visibleBlockIds ?? layers.filter(b => !b.initiallyHidden).map(b => b.id))
  const replaced = new Set(layers.filter(b => visible.has(b.id)).map(b => b.stepSourceId))
  const rows: SceneDifference[] = []
  for (const block of layers) {
    const shown = visible.has(block.id)
    const base = block.stepSourceId && byId.get(block.stepSourceId)
    if (shown && base) {
      const labels = ['独立原件']
      if (block.frame.x !== base.frame.x || block.frame.y !== base.frame.y) labels.push('位置')
      if (block.frame.w !== base.frame.w || block.frame.h !== base.frame.h) labels.push('尺寸')
      if (block.rotation !== base.rotation) labels.push('旋转')
      if (block.opacity !== base.opacity) labels.push('透明度')
      if (JSON.stringify(block.image) !== JSON.stringify(base.image)) labels.push('图片样式')
      if (JSON.stringify(block.media) !== JSON.stringify(base.media) || JSON.stringify(block.clip) !== JSON.stringify(base.clip))
        labels.push('播放设置')
      if (!Object.hasOwn(project.files, block.path) && block.path !== base.path) labels.push('媒体来源')
      if (typeof project.files[block.path] === 'string' && project.files[block.path] !== project.files[base.path])
        labels.push('内容')
      rows.push({ block, base, label: labels.join('、') })
    } else if (!replaced.has(block.id) && shown === !!block.initiallyHidden) {
      rows.push({ block, label: shown ? '本步显示' : '本步隐藏' })
    }
  }
  return rows
}

export function restoreSceneDifferences(project: ProjectData, scene: Scene, rows: SceneDifference[], background = false) {
  const { blocks, cameras, routes, states } = project.canvas
  const shown = new Set(blocksForPage(project, scene.pageId)
    .filter(b => !b.global && blockVisibleForReader(b, scene)).map(b => b.id))
  const operations: Operations = []
  for (const { block, base } of rows) {
    shown.delete(block.id)
    const original = base ?? block
    if (!original.initiallyHidden) shown.add(original.id)
    else shown.delete(original.id)
    // Keep the source file, and keep the placement if another step or
    // control still uses it. Clearing one step cannot delete a camera.
    if (!base || states.some(s => s.id !== scene.id && s.visibleBlockIds?.includes(block.id))
      || cameras.some(c => c.blockId === block.id)
      || routes?.some(r => r.stops.some(stop => stop.revealBlockIds?.includes(block.id)))
      || blocks.some(b => b.anchorId === block.id || b.stepSourceId === block.id || b.onClick?.dropBlockId === block.id)) continue
    operations.push({ op: 'block.remove', blockId: block.id })
  }
  const visibleBlockIds = [...shown]
  operations.unshift({ op: 'state.update', stateId: scene.id, patch: {
    ...(rows.length && { visibleBlockIds }), ...(background && { background: null }),
  } })
  return { operations, visibleBlockIds }
}
