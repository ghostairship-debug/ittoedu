import { textComponentDataSchema } from '../../components/text/data'
import { componentDefinitionBuiltinKey, componentSurface, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { CourseV10ViewState } from './CourseV10DocumentBridge'
import type { DocumentProjectionState } from './DocumentProjection'

interface Sample { x: number; y: number; fontSize?: number }
export interface CourseAdjustment {
  surfaceId: string
  instanceId: string
  before: Sample
  after: Sample
}

function fontSize(project: CourseProjectV10, instanceId: string) {
  const item = project.instances[instanceId]
  if (componentDefinitionBuiltinKey(project.definitions[item.definitionId]) !== 'guoling.text') return
  const parsed = textComponentDataSchema.safeParse(item.data)
  if (!parsed.success) return
  const { content, appearance } = parsed.data
  const size = content.inlines[0]?.style?.fontSize ?? appearance.fontSize
  if (content.inlines.every(run => (run.style?.fontSize ?? appearance.fontSize) === size)) return size
}

const rounded = (n: number) => Math.round(n * 100) / 100
function changes(a: Sample, b: Sample) {
  const dx = rounded(b.x - a.x), dy = rounded(b.y - a.y)
  return [
    dx && `${dx < 0 ? '左' : '右'}移 ${Math.abs(dx)} px（X ${rounded(a.x)} → ${rounded(b.x)}）`,
    dy && `${dy < 0 ? '上' : '下'}移 ${Math.abs(dy)} px（Y ${rounded(a.y)} → ${rounded(b.y)}）`,
    a.fontSize !== undefined && b.fontSize !== undefined && a.fontSize !== b.fontSize && `字号 ${a.fontSize} → ${b.fontSize}`,
  ].filter(Boolean).join('，')
}

/** Derive a single display sample from accepted human edits. Undo/redo have their
 * own operation IDs, distinct from the history head they expose. */
export function projectCourseAdjustment(view: CourseV10ViewState, active?: DocumentProjectionState): CourseAdjustment | undefined {
  const previous = view.snapshot, current = active?.committed
  if (!previous || !current || previous.documentId !== current.documentId || previous.epoch !== current.epoch) return
  if (previous.revision === current.revision) return view.recentAdjustment
  const head = current.undoHead, { surfaceId, selectedInstanceId: instanceId } = view
  if (head?.actor !== 'human' || !active.pending.some(op => op.operationId === head.operationId)
    || previous.revision + 1 !== current.revision || previous.model.kind !== 'course-v10' || current.model.kind !== 'course-v10'
    || !surfaceId || !instanceId || view.activeStateId || view.interactionSelection?.kind !== 'objects' || view.selectedInstanceIds.length !== 1) return
  const from = previous.model.project, to = current.model.project
  const page = componentSurface(to, surfaceId)
  if (!to.rootIds.includes(surfaceId) || page?.kind !== 'slide' || !page.childIds.includes(instanceId)) return
  const a = from.instances[instanceId]?.frame, b = to.instances[instanceId]?.frame
  if (!a || !b || a.transform.slice(0, 4).some((value, i) => value !== b.transform[i])) return
  const start = { x: a.transform[4], y: a.transform[5], fontSize: fontSize(from, instanceId) }
  const after = { x: b.transform[4], y: b.transform[5], fontSize: fontSize(to, instanceId) }
  if ((a.width !== b.width || a.height !== b.height) && start.fontSize === after.fontSize) return
  if (!changes(start, after)) return
  // Keep consecutive nudges and size steps on this selection together.
  const last = view.recentAdjustment
  const before = last?.instanceId === instanceId && last.surfaceId === surfaceId ? last.before : start
  if (changes(before, after)) return { surfaceId, instanceId, before, after }
}

export function courseAdjustmentDraft(adjustment: CourseAdjustment, label: string) {
  return [
    `手改示范 · ${label}，${changes(adjustment.before, adjustment.after)}。`,
    '示范对象保持原样。范围不明确时先问我。请先预览，逐页列出受影响的对象和改前改后，等我确认后再应用。',
    '同步范围（页码、同类对象及例外）：',
  ].join('\n')
}
