import { expect, it, vi } from 'vitest'
import { TEXT_DEFINITION, createTextData } from '../../src/components/text'
import { planComposeReveal } from '../../src/core/course/composeReveal'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ComponentPlatformRuntime } from '../../src/player/components/ComponentPlatformRuntime'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'
import { interactionBehavior, interactionRules } from '../../src/shared/componentInteractionData'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

function fixture() {
  const project = createBlankCourseProjectV10(), page = testContainerInstance(project, 0)
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const id of ['trigger', 'first', 'second']) {
    project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextData(id))) }
    page.childIds.push(id)
  }
  return project
}
const apply = (project: CourseProjectV10, ...targets: string[]) =>
  applyComponentOperation(project, captureComponentOperation(project, planComposeReveal(project, 'trigger', targets)))
const rules = (project: CourseProjectV10) => interactionRules(interactionBehavior(project, { kind: 'surface', surfaceId: project.rootIds[0] }))

it('reveals two initially hidden native objects on one runtime click and does not repeat the rule', async () => {
  const project = apply(fixture(), 'first', 'second', 'first')
  expect(rules(project)).toMatchObject([{ trigger: { type: 'node.click', nodeId: 'trigger' }, actions: [
    { start: 'after-previous', action: { type: 'node.enter', nodeId: 'first' } },
    { start: 'with-previous', action: { type: 'node.enter', nodeId: 'second' } },
  ] }])
  expect(planComposeReveal(project, 'trigger', ['second', 'first'])).toEqual([])
  await checkClick(project, [true, true], [false, false])
})

it.each([
  { targets: ['second'], beforeHidden: [false, true], label: 'replaces a hint with initially hidden content' },
  { targets: [], beforeHidden: [false, false], label: 'hides only the requested object' },
])('$label on one runtime click', async ({ targets, beforeHidden }) => {
  const initial = fixture(), edits = planComposeReveal(initial, 'trigger', targets, ['first', 'first'])
  const project = applyComponentOperation(initial, captureComponentOperation(initial, edits))
  expect(rules(project)).toHaveLength(1)
  expect(rules(project)[0].actions.map(step => step.action.type)).toEqual(['node.exit', ...targets.map(() => 'node.enter')])
  expect(planComposeReveal(project, 'trigger', targets, ['first'])).toEqual([])
  await checkClick(project, beforeHidden, [true, false])
})

async function checkClick(project: CourseProjectV10, beforeHidden: boolean[], afterHidden: boolean[]) {
  const navigation = new ComponentNavigationOwner({ project: () => project, surfaceId: () => project.rootIds[0], select() {} })
  const world = new ComponentPlatformRuntime('compose-reveal', { teacherController: navigation })
  const [trigger, first, second] = ['trigger', 'first', 'second'].map(id => {
    const element = document.createElement('div')
    document.body.append(element)
    world.bind(id, element)
    world.bindTarget(id, element)
    return element
  })
  try {
    await world.sync(project, { assets: {}, components: {} })
    expect([trigger.hidden, first.hidden, second.hidden]).toEqual([false, ...beforeHidden])
    trigger.click()
    await vi.waitFor(() => expect([trigger.hidden, first.hidden, second.hidden]).toEqual([false, ...afterHidden]))
  } finally {
    await world.dispose()
    navigation.dispose()
    for (const element of [trigger, first, second]) element.remove()
  }
}

it('rejects opposing actions for the same target without rewriting an existing rule', () => {
  const project = apply(fixture(), 'first'), existing = rules(project)
  expect(() => planComposeReveal(project, 'trigger', ['second'], ['second'])).toThrow('同时显示和隐藏')
  expect(() => planComposeReveal(project, 'trigger', [], ['first'])).toThrow('相反')
  expect(rules(project)).toEqual(existing)
})

it('retains an existing click program, restores its initial hiding and adds only the missing target', () => {
  const initial = apply(fixture(), 'first'), [existing] = rules(initial)
  initial.instances.first.playbackInitialVisibility = 'inherit'
  const project = apply(initial, 'first', 'second')
  expect(rules(project)).toEqual([existing, expect.objectContaining({
    actions: [expect.objectContaining({ action: expect.objectContaining({ nodeId: 'second' }) })],
  })])
  expect(project.instances.first.playbackInitialVisibility).toBe('hidden')
  expect(initial.instances.first.playbackInitialVisibility).toBe('inherit')
})

it('cannot hide the trigger itself or affect another page', () => {
  const project = fixture()
  testContainerInstance(project, 0).childIds.pop()
  appendRootContainers(project, { id: 'other', title: 'Other', kind: 'slide', childIds: ['second'] })
  expect(() => planComposeReveal(project, 'trigger', ['trigger'])).toThrow('自身')
  expect(() => planComposeReveal(project, 'trigger', ['first', 'second'])).toThrow('同一页面')
})
