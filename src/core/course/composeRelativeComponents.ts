import { identityTransform } from '../../shared/contracts/component-platform/frame'
import { resolveLinkedFrame, type ComponentFrameLink } from '../../shared/contracts/component-platform/frameLink'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentContainerForInstance, componentIsLocked, containerChildIds, owningContainer,
  type CourseProjectV10, type JsonValue } from '../../shared/contracts/component-platform/project'
import { isNativeFlowLayoutGroup } from '../../shared/flowNativeLayout'
import { applyComponentOperation, captureComponentOperation } from '../drivers/courseV10Operations'
import type { CourseElementKind, CourseInsertionOptions } from './courseElementInsertion'
import { CourseInsertionError, planCourseElementInsertion } from './courseElementInsertPlan'
import { courseInsertionUsesFlowBody, type CourseInsertionDiagnostic } from './courseInsertionGeometry'

export interface RelativeComponentInput extends Omit<ComponentFrameLink, 'anchorId'>,
  Pick<CourseInsertionOptions, 'text' | 'width' | 'height' | 'shapeType' | 'chart' | 'chartType' | 'table'> {
  kind: CourseElementKind
  reveal?: boolean | 'until-click'
  appearance?: Record<string, JsonValue>
  name?: string
}

interface RelativeAnchorTarget { surfaceId: string; instanceId: string; stateId?: string | null }

export function resolveRelativeAnchor(project: CourseProjectV10, target: RelativeAnchorTarget) {
  const anchor = project.instances[target.instanceId], container = owningContainer(project, target.instanceId)
  if (!anchor?.frame || !container || container.kind === 'project'
    || container.kind !== 'global' && componentContainerForInstance(project, target.instanceId)?.id !== target.surfaceId)
    throw new CourseInsertionError('invalid-target', '请选择当前页面上有独立位置的参考对象')
  if (courseInsertionUsesFlowBody(project, container))
    throw new CourseInsertionError('invalid-target', 'Flow 正文和纸面浮层不支持相对定位，请选择自由布局内的对象')
  if (componentIsLocked(project, anchor.id))
    throw new CourseInsertionError('locked-target', '参考对象或所属容器已锁定，请先解锁')
  const parent = container.kind === 'instance' ? project.instances[container.instanceId] : undefined
  if (parent && isNativeFlowLayoutGroup(parent, project.definitions[parent.definitionId]))
    throw new CourseInsertionError('invalid-target', '父容器正在自动排版，请选择自由摆放的对象')

  return { anchor: { ...anchor, frame: anchor.frame }, container }
}

/** Plan native siblings on the current presentation. The caller maps stages and commits one transaction. */
export function planRelativeComponents(project: CourseProjectV10, target: RelativeAnchorTarget, items: readonly RelativeComponentInput[]) {
  const { anchor, container } = resolveRelativeAnchor(project, target)
  const edits: ComponentEdit[] = [], stages: ComponentEdit[][] = [], instanceIds: string[] = []
  const diagnostics: CourseInsertionDiagnostic[] = []
  const sides: { index: number; left: number; top: number; right: number; bottom: number }[] = []
  let working = project, foreground = anchor.id
  for (const [i, item] of items.entries()) {
    const { kind, relation, gap, padding, width, height, text, chart, chartType, table, shapeType } = item
    const align = item.align ?? ((relation === 'above' || relation === 'below') && width === undefined ? 'stretch' : undefined)
    const link: ComponentFrameLink = { anchorId: anchor.id, relation, ...(align && { align }),
      ...(gap !== undefined && { gap }), ...(padding !== undefined && { padding }) }
    const behind = relation === 'behind'
    // Explicit placement bypasses automatic empty-space search. Native insertion owns the size and appearance.
    const plan = planCourseElementInsertion(working, {
      surfaceId: target.surfaceId, stateId: target.stateId, kind, appearance: item.appearance,
      afterInstanceId: behind ? undefined : foreground,
      options: { container, index: behind ? containerChildIds(working, container).indexOf(anchor.id) : undefined,
        x: anchor.frame.transform[4], y: anchor.frame.transform[5], width, height, text, chart, chartType, table, shapeType },
    })
    const id = plan.instanceIds[0]
    const insert = plan.edits.find(edit => edit.type === 'instance.insert')
    const instance = insert?.instances.find(value => value.id === id)
    if (!instance?.frame) throw new CourseInsertionError('invalid-target', '新组件缺少可定位的外框')
    instance.frameLink = link
    instance.frame = resolveLinkedFrame(anchor.frame, instance.frame, link)
    if (item.name?.trim()) instance.name = item.name.trim()
    if (!behind && relation !== 'front' && items.length > 1) {
      // Compare in the anchor's own axes, even for rotated or sheared groups.
      const local = resolveLinkedFrame({ ...anchor.frame, transform: identityTransform() }, instance.frame, link)
      const left = local.transform[4], top = local.transform[5], right = left + local.width, bottom = top + local.height
      // Two layers occupying one slot at different times are intentionally coincident.
      const overlap = sides.find(box => items[box.index].relation === relation
        && !(items[box.index].reveal && item.reveal && items[box.index].reveal !== item.reveal)
        && left < box.right && right > box.left && top < box.bottom && bottom > box.top)
      if (overlap) diagnostics.push({ level: 'warning', code: 'insertion-overlap', repairable: true,
        message: `第 ${overlap.index + 1} 项和第 ${i + 1} 项在参考对象同侧重叠。每项的 gap 都从参考对象边缘计算，可调整 gap 或 align 错开。` })
      sides.push({ index: i, left, top, right, bottom })
    }
    if (!behind) foreground = id
    instanceIds.push(id)
    edits.push(...plan.edits)
    stages.push(...plan.stages)
    diagnostics.push(...plan.diagnostics)
    if (i + 1 < items.length) working = applyComponentOperation(working,
      captureComponentOperation(working, plan.edits, [], { deferTextRelationships: true }))
  }
  return { edits, stages, instanceIds, diagnostics }
}
