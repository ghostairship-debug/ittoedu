import type { ProjectData } from '../../core/v2/guolingProject'
import { blocksForPage } from '../../core/v2/guolingProject'
import { selectedPassage } from '../../shared/html/v2/glxPassageText'
import type { ExecutionDocumentReference, ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'

type BehaviorFocus = {
  kind: 'edge' | 'trigger' | 'gesture' | 'motion' | 'timeline'
  id?: string; source: string; triggerLabel?: string; action?: string
  pageId?: string; blockId?: string; path?: string; to?: string; cameraId?: string
  back?: boolean; disabled?: boolean; issue?: string; destinations?: string[]
}
type DataFocus = {
  kind: 'cell' | 'office' | 'media' | 'binding'; sourcePath: string; sheet?: string; range?: string
  officeOnly?: ExecutionDocumentReference['officeOnly']
  targetPath?: string; targetField?: string; pageId?: string; blockId?: string; draft?: boolean
}
type PassageFocus = { kind: 'source' | 'passage'; path: string; text: string; from: number; to: number
  draft?: boolean; line?: number; endLine?: number }
type ExternalFocus = { kind: 'external'; path: string; label: string; sessionId?: string; sourceVersion?: string
  pending?: number; paused?: boolean }
export type GlxAiFocus = BehaviorFocus | DataFocus | PassageFocus | ExternalFocus | { kind: 'flow'; pages: string[] }

const priority = { external: 8, passage: 7, source: 7, binding: 6, cell: 5, office: 5, media: 5, edge: 4, flow: 4, gesture: 3, timeline: 2, trigger: 1, motion: 1 }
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
  if (focus.kind === 'external') {
    const displayLabel = label(['外改', focus.label, focus.path, focus.sourceVersion,
      focus.paused === undefined ? undefined : focus.paused ? '已暂停' : '跟随已存版',
      focus.pending ? focus.pending + ' 处待合回' : undefined])
    return [{ ...base, displayLabel, referenceId: base.documentId + ':glx-focus:' + JSON.stringify([focus.kind, focus.sessionId, displayLabel]) }]
  }
  if ('text' in focus) {
    const { kind, from, to, text, path, draft } = focus
    const code = project.files[path]
    const available = typeof code === 'string'
    if (!draft && (!available || from < 0 || to <= from || to > code.length ||
      (kind === 'source' ? code.slice(from, to) : selectedPassage({ source: code, from, to })) !== text))
      throw new Error('选段原文已改变，请在当前稿中重新选择。')
    const lineAt = (offset: number) => available && !draft ? code.slice(0, offset).split(/\r\n?|\n/).length : undefined
    const line = focus.line ?? lineAt(from), end = focus.endLine ?? lineAt(to - 1)
    const displayLabel = label([kind === 'source' ? '源码' : '正文', path, draft ? '未应用草稿' : undefined,
      line ? '第 ' + line + (end && end > line ? '–' + end : '') + ' 行' : undefined,
      '[' + from + ',' + to + ')', text.length > 400 ? text.slice(0, 400) + '…' : text])
    return [{ ...base, displayLabel, referenceId: base.documentId + ':glx-focus:' + JSON.stringify([kind, path, from, to, displayLabel]),
      ...(available && { selection: [{ kind: 'source-asset' as const, path }] }) }]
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
  const name = { edge: '连线', trigger: '触发', gesture: '手势', motion: '动画', timeline: '时间轴', cell: '表格', office: 'Office', media: '片段', binding: '数据来源' }[focus.kind]
  // Capture facts stay with the quote. The composer displays live document
  // save state separately and never rewrites this label after an apply/save.
  const displayLabel = label([name, detail, focus.kind === 'media' && focus.draft ? '截取时未应用' : undefined])
  const key = [focus.kind, source?.id, block?.id, (!data && focus.id) || detail, destinations]
  const prefix = focus.kind === 'media' ? ':glx-focus:media:' : ':glx-focus:'
  return [{ ...base, displayLabel, referenceId: base.documentId + prefix + JSON.stringify(key),
    ...(data && focus.officeOnly && { officeOnly: focus.officeOnly }),
    ...(targets.length && { selection: targets }),
    ...(source && { glxSelection: { pageId: source.id, blockIds: block ? [block.id] : [] } }) }]
}
