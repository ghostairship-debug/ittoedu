import type { ProjectData } from '../../core/v2/guolingProject'
import { blocksForPage } from '../../core/v2/guolingProject'
import type { ExecutionDocumentReference, ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'

type BehaviorFocus = {
  kind: 'edge' | 'trigger' | 'gesture' | 'motion' | 'timeline'
  id?: string; source: string; triggerLabel?: string; action?: string
  pageId?: string; blockId?: string; path?: string; to?: string; cameraId?: string
  back?: boolean; disabled?: boolean; issue?: string; destinations?: string[]
}
type DataFocus = {
  kind: 'cell' | 'binding'; sourcePath: string; sheet?: string; range?: string
  targetPath?: string; targetField?: string; pageId?: string; blockId?: string
}
export type GlxAiFocus = BehaviorFocus | DataFocus | { kind: 'flow'; pages: string[] }

const priority = { binding: 6, cell: 5, edge: 4, flow: 4, gesture: 3, timeline: 2, trigger: 1, motion: 1 }
export function foregroundFocus(inputs: Iterable<GlxAiFocus>) {
  let active: GlxAiFocus | undefined
  for (const input of inputs) if (!active || priority[input.kind] >= priority[active.kind]) active = input
  return active
}
const label = (parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
const field = (sheet?: string, range?: string) => [sheet, range].filter(Boolean).join('!')

/** One reference for the actual relationship. Existing page/block addresses
 * locate its endpoints. A workbook cell is context, never a writable text file. */
export function glxFocusReferences(project: ProjectData, base: ExecutionDocumentReference, focus: GlxAiFocus,
  view?: ExecutionDocumentReference['glxSelection']): ExecutionDocumentReference[] {
  const page = (id?: string) => project.deck.pages.find(item => item.id === id)
  if (focus.kind === 'flow') {
    const pages = [...new Set(focus.pages)].filter(id => page(id))
    return pages.length ? pages.map(pageId => ({ ...base, glxSelection: { pageId, blockIds: [] } })) : [{ ...base, displayLabel: '全作' }]
  }
  const data = 'sourcePath' in focus
  const sourcePath = data ? focus.kind === 'binding' ? focus.targetPath : focus.sourcePath : focus.path
  const origin = page(focus.kind === 'binding' || focus.kind === 'edge' ? focus.pageId : view?.pageId ?? focus.pageId)
  const blockId = focus.blockId ?? (focus.kind !== 'binding' && focus.kind !== 'edge' && origin?.id === view?.pageId && view?.blockIds.length === 1
    ? view.blockIds[0] : undefined)
  const block = origin && blockId ? blocksForPage(project, origin.id).find(item => item.id === blockId) : undefined
  const source = origin && (!blockId || block) && (!sourcePath || (block ?? origin).path === sourcePath) ? origin : undefined
  const camera = !data && focus.cameraId ? project.canvas.cameras.find(item =>
    (!focus.to || item.pageId === focus.to) && item.id === focus.cameraId) : undefined
  const destinations = data ? [] : [...new Set([focus.to ?? camera?.pageId, ...(focus.destinations ?? [])].filter((id): id is string => !!id))]
  const targets: ExecutionSelectionTarget[] = []
  if (source) targets.push(block ? { kind: 'course-instance', surfaceId: source.id, instanceId: block.id }
    : { kind: 'course-surface', surfaceId: source.id })
  for (const id of destinations) if (source?.id !== id && page(id)) targets.push({ kind: 'course-surface', surfaceId: id })
  const originLabel = source && source.title
  const detail = data ? label([focus.sourcePath, field(focus.sheet, focus.range),
    focus.targetPath ? '→ ' + label([focus.targetPath, focus.targetField]) : undefined])
    : label([originLabel, focus.source, focus.triggerLabel, focus.action,
      focus.back ? '→ 返回' : destinations.length ? '→ ' + destinations.map(id => page(id)?.title ?? id).join(' / ') : undefined,
      camera?.name ?? focus.cameraId, focus.disabled ? '已停用' : undefined, focus.issue, focus.path ?? block?.path])
  const name = { edge: '连线', trigger: '触发', gesture: '手势', motion: '动画', timeline: '时间轴', cell: '表格', binding: '数据来源' }[focus.kind]
  const displayLabel = label([name, detail])
  const key = [focus.kind, source?.id, block?.id, (!data && focus.id) || detail, destinations]
  return [{ ...base, displayLabel, referenceId: base.documentId + ':glx-focus:' + JSON.stringify(key),
    ...(targets.length && { selection: targets }),
    ...(source && { glxSelection: { pageId: source.id, blockIds: block ? [block.id] : [] } }) }]
}
