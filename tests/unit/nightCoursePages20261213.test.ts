import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ComponentWorldInteractions } from '../../src/player/components/runtime/ComponentWorldInteractions'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'
import { componentRuleEdits, interactionBehavior, interactionRules } from '../../src/shared/componentInteractionData'
import type { ComponentRuntimeContext, CourseProjectV10 } from '../../src/shared/contracts/component-platform'
import { readTeacherControllerConfig } from '../../src/shared/teacherControllerConfig'
import { appendRootContainers } from '../helpers/glxWorkFixture'

const driver = new CourseV10Driver()
const model = (project: CourseProjectV10) => ({ kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } })
function reopenCopy(project: CourseProjectV10, id: string) {
  const plan = duplicateSurfaceEdits(project, id)
  const after = driver.apply(model(project), captureComponentOperation(project, plan.edits))
  const reopened = driver.load(driver.serialize(after))
  if (reopened.kind !== 'course-v10') throw new Error('Expected a GLX project')
  const navigation = new ComponentNavigationOwner({ project: () => reopened.project, surfaceId: () => plan.surfaceId, select() {} })
  return { copy: plan.surfaceId, ids: plan.ids, project: reopened.project, navigation }
}

it('executes an explicitly scoped answer action on the reopened copy, keeping a sibling target intact', async () => {
  const source = createBlankCourseProjectV10(), id = source.rootIds[0]
  const presentation = { states: [{ id: 'answer', title: '显示答案', overrides: {} }] }
  source.instances[id].container!.presentation = presentation
  appendRootContainers(source, { id: 'sibling', kind: 'slide', title: '另一题', childIds: [], presentation })
  const rules = componentRuleEdits(source, { kind: 'instance', instanceId: id }, [id, 'sibling'].map(containerId => ({
    id: 'reveal-' + containerId, enabled: true, trigger: { type: 'node.click', nodeId: id }, conditions: [],
    actions: [{ id: 'show-' + containerId, start: 'after-previous', delayMs: 0, action: { type: 'presentation.set', stateId: 'answer', containerId } }],
  })))
  const authored = driver.apply(model(source), captureComponentOperation(source, rules))
  if (authored.kind !== 'course-v10') throw new Error('Expected a GLX project')
  const { project, copy, navigation } = reopenCopy(authored.project, id)
  const behavior = interactionBehavior(project, { kind: 'instance', instanceId: copy })!
  const [local, external] = interactionRules(behavior)
  const world = new ComponentWorldInteractions({ project: () => project, navigation, document: () => document,
    active: () => true, playback: () => true, element: () => undefined, audio: () => undefined, report() {} })
  try {
    const ports = world.ports({ scope: { instanceId: behavior.id, isActive: () => true } } as ComponentRuntimeContext)
    const step = local.actions[0]
    expect(await ports.executeAction(step.action, { signal: new AbortController().signal, ruleId: local.id,
      stepId: step.id, restartFromBeginning: false })).toBe(true)
    expect(navigation.currentStateId(copy)).toBe(project.instances[copy].container!.presentation!.states[0].id)
    expect(external.actions[0].action).toEqual({ type: 'presentation.set', containerId: 'sibling', stateId: 'answer' })
  } finally { world.dispose(); navigation.dispose() }
})

it('follows the copied chapter from a Flow navigation button after a GLX round trip', async () => {
  const source = createBlankCourseProjectV10()
  appendRootContainers(source, { id: 'reader', kind: 'flow', title: '讲义', childIds: ['heading', 'nav'] })
  source.definitions.heading = { id: 'heading', role: 'content', implementation: { kind: 'builtin', key: 'guoling.document-block' } }
  source.definitions.nav = { id: 'nav', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.navigation' } }
  source.instances.heading = { id: 'heading', definitionId: 'heading', data: { type: 'heading', level: 1, content: { inlines: [{ type: 'text', text: '小结' }] } } }
  source.instances.nav = { id: 'nav', definitionId: 'nav', data: { buttons: [{ id: 'summary', visible: true, label: '小结',
    action: { type: 'scene.go', sceneId: 'reader', targetKind: 'chapter', targetInstanceId: 'heading' } }] } }
  const { project, ids, copy, navigation } = reopenCopy(source, 'reader')
  const button = readTeacherControllerConfig(project.instances[ids.get('nav')!].data as Record<string, unknown>).buttons[0]
  let destination: string | null = null
  navigation.registerObservation(copy, { readZoom: () => 1, setZoom() {}, reset() {}, goToInstance(id) { destination = id; return true } })
  try {
    expect(await navigation.execute(button.action)).toBe(true)
    expect(destination).toBe(ids.get('heading'))
    expect(project.instances.nav.data).toEqual(source.instances.nav.data)
  } finally { navigation.dispose() }
})
