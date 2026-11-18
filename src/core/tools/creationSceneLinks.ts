import { interactionBehavior, interactionRules } from '../../shared/componentInteractionData'
import { componentSurface, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { CreationEntryCheck, CreationSceneLink } from '../../shared/workbench/creationWorkflow'
import { instanceWithinScope } from './ToolTargets'
import type { BatchMutationCall } from './ToolCatalog'

type LinkRule = Extract<Extract<BatchMutationCall, { name: 'interaction.update' }>['input']['change'], { rule: unknown }>['rule']
export type CreationLinkOperation = { surfaceId: string; stateId?: string; rule: LinkRule }

type Scene = NonNullable<ReturnType<typeof componentSurface>>
function namedSceneState(page: Scene, name: string) {
  const matches = (page.presentation?.states ?? []).filter(state => state.id === name || state.title === name)
  if (matches.length !== 1) throw new Error(`“${page.title}”的命名状态“${name}”缺失或重名`)
  return matches[0]!.id
}

export function planCreationEntryCheck(project: CourseProjectV10, input: CreationEntryCheck,
  pageId: (path: string) => string | undefined) {
  return input.steps.map(step => {
    if (!('path' in step.expect)) return { ...step, expect: step.expect }
    const id = pageId(step.expect.path), destination = id && componentSurface(project, id)
    if (!destination) throw new Error(`播放预期“${step.expect.path}”缺少正式场景身份`)
    const stateId = step.expect.state === undefined ? undefined : namedSceneState(destination, step.expect.state)
    return { ...step, expect: { locationId: destination.id, ...(stateId === undefined ? {} : { stateId }) } }
  })
}

/** Resolve exact author names published to the participating producers. */
export function planCreationSceneLinks(project: CourseProjectV10, links: readonly CreationSceneLink[],
  pageId: (path: string) => string | undefined): CreationLinkOperation[] {
  const fail = (message: string): never => { throw Object.assign(new Error(message), { code: 'creation-link-unresolved' }) }
  const surface = (path: string) => {
    const id = pageId(path), page = id && componentSurface(project, id)
    return page || fail(`接线页面“${path}”缺少本次正式交付身份`)
  }
  const controls = new Map<string, Array<readonly string[]>>()
  const operations: CreationLinkOperation[] = []
  for (const link of links) {
    const source = surface(link.from.path), destination = surface(link.to.path)
    const candidates = Object.values(project.instances).filter(instance => instance.name === link.from.control
      && instance.id !== source.id && instanceWithinScope(project, instance.id, source.id))
    if (candidates.length !== 1) fail(`“${source.title}”的接线对象“${link.from.control}”缺失或重名`)
    const nodeId = candidates[0]!.id
    const states = [...new Set((link.from.states ?? []).map(name => namedSceneState(source, name)))]
    const overlaps = (other: readonly string[]) => !states.length || !other.length || states.some(state => other.includes(state))
    const seen = controls.get(nodeId) ?? []
    const duplicate = () => fail(`“${source.title}”的“${link.from.control}”在同一状态已有跳转，请保留一个规则归属`)
    if (seen.some(overlaps)) duplicate()
    seen.push(states)
    controls.set(nodeId, seen)
    const targetStateId = link.to.state === undefined ? undefined : namedSceneState(destination, link.to.state)
    const rule: LinkRule = {
      name: link.from.control, enabled: true, trigger: { type: 'node.click', nodeId },
      conditions: states.length ? [{ type: 'presentation.in', stateIds: states }] : [],
      actions: [{ start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: destination.id,
        ...(targetStateId === undefined ? {} : { targetStateId }) } }],
    }
    const behavior = interactionBehavior(project, { kind: 'surface', surfaceId: source.id })
    const overridden = behavior ? (source.presentation?.states ?? []).filter(state =>
      state.overrides[behavior.id]?.data !== undefined && (!states.length || states.includes(state.id))) : []
    const add = (current: ReturnType<typeof interactionRules>, effectiveStates: readonly string[], stateId?: string) => {
      const conflicting = current.some(existing => {
        if (!existing.enabled || existing.trigger.type !== 'node.click' || existing.trigger.nodeId !== nodeId
          || !existing.actions.some(step => ['scene.go', 'location.go', 'scene.next', 'scene.previous'].includes(step.action.type))) return false
        const only = existing.conditions.filter(condition => condition.type === 'presentation.in')
        return !only.length || effectiveStates.some(state => only.every(condition => condition.stateIds.includes(state)))
      })
      if (conflicting) duplicate()
      operations.push({ surfaceId: source.id, ...(stateId ? { stateId } : {}), rule })
    }
    const inherited = (states.length ? states : (source.presentation?.states ?? []).map(state => state.id))
      .filter(id => !overridden.some(state => state.id === id))
    if (!states.length || inherited.length) add(interactionRules(behavior), inherited)
    for (const state of overridden) add(interactionRules({ ...behavior!, data: state.overrides[behavior!.id]!.data! }), [state.id], state.id)
  }
  return operations
}
