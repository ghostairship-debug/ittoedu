import { componentRevealSequenceEdits, interactionBehavior, interactionRules } from '../../shared/componentInteractionData'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentContainerForInstance, componentIsLocked, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { InteractionRule, NodeMotionAction } from '../../shared/interactionTypes'

/** A single click group replaces outgoing content with the initially hidden targets. */
export function planComposeReveal(project: CourseProjectV10, triggerId: string, targets: string[], hideTargets: string[] = []): ComponentEdit[] {
  const requested = new Map<string, NodeMotionAction['type']>()
  for (const id of hideTargets) requested.set(id, 'node.exit')
  for (const id of targets) {
    if (requested.get(id) === 'node.exit') throw new Error('同一对象不能同时显示和隐藏')
    if (id === triggerId) throw new Error('点击对象不能同时作为自身的初始隐藏目标')
    requested.set(id, 'node.enter')
  }
  if (!requested.size) return []
  const surface = componentContainerForInstance(project, triggerId)
  if (!surface || !project.instances[triggerId]) throw new Error('找不到点击对象所在的页面')
  const owner = { kind: 'surface' as const, surfaceId: surface.id }
  const rules = interactionRules(interactionBehavior(project, owner))
  const covered = new Set<string>()
  for (const rule of rules) {
    if (!rule.enabled || rule.conditions.length || rule.trigger.type !== 'node.click' || rule.trigger.nodeId !== triggerId) continue
    for (const { action } of rule.actions) {
      if (action.type !== 'node.enter' && action.type !== 'node.exit') continue
      const type = requested.get(action.nodeId)
      if (type && type !== action.type) throw new Error('已有点击规则对同一对象设置了相反的显示或隐藏动作')
      if (type) covered.add(action.nodeId)
    }
  }

  const pending: NodeMotionAction[] = [], edits: ComponentEdit[] = []
  for (const [id, type] of requested) {
    const item = project.instances[id]
    if (!item || componentContainerForInstance(project, id)?.id !== surface.id) throw new Error('点击对象与显隐目标必须在同一页面')
    if (!covered.has(id)) pending.push({ type, nodeId: id, durationMs: 0, effect: 'none', easing: 'linear' })
    else if (type === 'node.enter' && item.playbackInitialVisibility !== 'hidden') {
      if (componentIsLocked(project, id)) throw new Error('锁定对象不能修改初始可见性，请先解锁。')
      edits.push({ type: 'instance.patch', instanceId: id, patch: { playbackInitialVisibility: 'hidden' } })
    }
  }
  if (!pending.length) return edits
  const rule: InteractionRule = {
    id: crypto.randomUUID(), enabled: true, trigger: { type: 'node.click', nodeId: triggerId }, conditions: [],
    actions: pending.map((action, index) => ({
      id: crypto.randomUUID(), start: index === 0 ? 'after-previous' : 'with-previous', delayMs: 0, action,
    })),
  }
  return [...edits, ...componentRevealSequenceEdits(project, owner, rule, rules)]
}
