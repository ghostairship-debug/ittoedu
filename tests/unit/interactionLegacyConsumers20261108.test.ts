// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { compileFunction, constants } from 'node:vm'
import { JSDOM } from 'jsdom'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planCourseRecipeEdits } from '../../src/core/course/courseRecipeEdits'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { ComponentPlatformRuntime } from '../../src/player/components/ComponentPlatformRuntime'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'
import { INTERACTIONS_DEFINITION } from '../../src/shared/componentInteractionData'
import { CHOICE_DEFINITION } from '../../src/components/choice'
import type { ComponentRuntimeImplementation, CourseProjectV10, JsonObject } from '../../src/shared/contracts/component-platform'

const load = compileFunction('return import(url)', ['url'], { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
const importSource = (source: string) => load('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const emptyResources = { assets: {}, components: {} }

/** An existing ordinary Source consumer of the legacy event name/payload. */
function legacySubscriber(project: CourseProjectV10, eventName: string) {
  project.definitions.legacySubscriber = { id: 'legacySubscriber', role: 'behavior', implementation: { kind: 'source', language: 'javascript', source: `export default {
    mount({scope}) {
      const off=scope.events.subscribe(${JSON.stringify(eventName)},value=>{
        scope.state.set('legacy-events',[...(scope.state.get('legacy-events')||[]),value]);
      });
      return {update(){},dispose:off};
    }
  };` } }
  project.instances.legacySubscriber = { id: 'legacySubscriber', definitionId: 'legacySubscriber', data: {} }
  project.instances[project.rootIds[0]].childIds!.push('legacySubscriber')
}

async function coldWorld(project: CourseProjectV10, quizIds: string[]) {
  const driver = new CourseV10Driver(), reopened = driver.load(driver.serialize({ kind: 'course-v10', project, resources: emptyResources }))
  if (reopened.kind !== 'course-v10') throw new Error('Expected saved course')
  const dom = new JSDOM('<!doctype html><body></body>'), compiler = createEsbuildComponentCompiler(), reports: string[] = []
  const navigation = new ComponentNavigationOwner({ project: () => reopened.project, surfaceId: () => reopened.project.rootIds[0], select() {} })
  const world = new ComponentPlatformRuntime('cold-legacy-consumer', { teacherController: navigation, progressPersistence: false,
    report: message => reports.push(message), resolveSource: async implementation => {
      const compiled = await compiler.compile(componentCompilationInput(reopened.project, implementation, reopened.resources))
      if (compiled.status !== 'ready') throw new Error(JSON.stringify(compiled.diagnostics))
      return { implementation: (await importSource(compiled.artifact.code)).default as ComponentRuntimeImplementation }
    } })
  const roots = quizIds.map(id => { const root = dom.window.document.createElement('div'); dom.window.document.body.append(root); world.bind(id, root); return root })
  await world.sync(reopened.project, reopened.resources)
  return { world, roots, reopened, reports, dom,
    dispose: async () => { await world.dispose(); navigation.dispose(); dom.window.close() } }
}

it.each(['single', 'multiple'] as const)('keeps old recipeId %s calls connected to the real old answer rule and Source consumer after saved Source deep editing', async selectionMode => {
  const original = createBlankCourseProjectV10('旧消费者兼容'), surfaceId = original.rootIds[0], driver = new CourseV10Driver()
  const recipe = planCourseRecipeEdits(original, { recipeId: 'choice-feedback-v1', surfaceId, placement: 'current-page',
    slots: { title: '真实问题', options: '甲\n乙\n丙', correct: selectionMode === 'multiple' ? '1,3' : '2', selectionMode, success: '原正确反馈', failure: '原错误反馈' } })
  if (!recipe.ok) throw new Error(recipe.reason)
  const applied = driver.apply({ kind: 'course-v10', project: original, resources: emptyResources }, captureComponentOperation(original, recipe.edits))
  if (applied.kind !== 'course-v10') throw new Error('Expected course')
  const project = applied.project, quiz = Object.values(project.instances).find(instance => (instance.data as JsonObject).mode === 'choice')!
  expect(quiz.definitionId).toMatch(/\.v3\.legacy-answer$/)
  const definition = project.definitions[quiz.definitionId], implementation = definition.implementation
  if (implementation.kind !== 'source' || typeof implementation.source !== 'string') throw new Error('Expected editable Source')
  const source = implementation.source.replace('next.correct ? data.success : data.failure', 'next.correct ? data.success + "（源码深改）" : data.failure')
  expect(source).not.toBe(implementation.source)
  // Instance Source keeps the original identity and dependency bindings; the shared definition stays intact.
  quiz.implementationOverride = { ...implementation, source }
  const neighborId = 'neighbor-choice'
  project.instances[neighborId] = { ...structuredClone(quiz), id: neighborId }
  delete project.instances[neighborId].implementationOverride
  project.instances[surfaceId].childIds!.push(neighborId)
  project.definitions[INTERACTIONS_DEFINITION.id] = structuredClone(INTERACTIONS_DEFINITION)
  project.instances.legacyRule = { id: 'legacyRule', definitionId: INTERACTIONS_DEFINITION.id, data: { rules: [{ id: 'old-answer', name: '原有答案规则', enabled: true,
    trigger: { type: 'component.event', nodeId: quiz.id, eventName: 'answer' }, conditions: [],
    actions: [{ id: 'old-action', start: 'after-previous', delayMs: 0, action: { type: 'course-state.set', key: 'legacy-rule-fired', value: true } }] }] } }
  project.instances[surfaceId].childIds!.push('legacyRule')
  legacySubscriber(project, 'answer')
  const before = structuredClone(project), h = await coldWorld(project, [quiz.id, neighborId]), root = h.roots[0]
  const writes = vi.spyOn(h.world, 'setState'), ruleWrites = () => writes.mock.calls.filter(([key]) => key === 'legacy-rule-fired').length
  const option = (index: number) => root.querySelectorAll<HTMLButtonElement>('[data-option-id]')[index].click()
  const submit = () => [...root.querySelectorAll('button')].find(button => button.textContent === '提交选择')!.click()
  try {
    expect(h.world.getState('legacy-events')).toBeUndefined()
    if (selectionMode === 'multiple') { option(0); expect(ruleWrites()).toBe(0); submit() }
    else option(0)
    await vi.waitFor(() => expect(ruleWrites()).toBe(1))
    expect(h.world.getState('legacy-events')).toEqual([{ correct: false, progress: 0 }])
    if (selectionMode === 'multiple') { option(2); expect(ruleWrites()).toBe(1); submit() }
    else option(1)
    await vi.waitFor(() => expect(ruleWrites()).toBe(2))
    expect(h.world.getState('legacy-events')).toEqual([{ correct: false, progress: 0 }, { correct: true, progress: 1 }])
    expect(root.querySelector('[role="status"]')?.textContent).toBe('原正确反馈（源码深改）')
    const neighbor = h.roots[1], neighborOption = selectionMode === 'multiple' ? [0, 2] : [1]
    for (const index of neighborOption) neighbor.querySelectorAll<HTMLButtonElement>('[data-option-id]')[index].click()
    if (selectionMode === 'multiple') [...neighbor.querySelectorAll('button')].find(button => button.textContent === '提交选择')!.click()
    expect(neighbor.querySelector('[role="status"]')?.textContent).toBe('原正确反馈')
    expect(ruleWrites()).toBe(2) // The old component.event consumer remains bound to the original instance.
    expect(h.reopened.project).toEqual(before)
    expect(h.reports).toEqual([])
    expect(h.world.runtimeDiagnostics()).toEqual([])
  } finally { writes.mockRestore(); await h.dispose() }
})

it('cold-opens the old guoling.choice builtin with its original immediate multiple-selection result contract', async () => {
  const project = createBlankCourseProjectV10('旧builtin重开'), quizId = 'old-choice'
  project.definitions[CHOICE_DEFINITION.id] = structuredClone(CHOICE_DEFINITION)
  project.instances[quizId] = { id: quizId, definitionId: CHOICE_DEFINITION.id, data: { label: '旧题面', multiple: true,
    options: [{ id: 'first', label: '旧甲' }, { id: 'second', label: '旧乙' }], correctOptionIds: ['first', 'second'] } }
  project.instances[project.rootIds[0]].childIds!.push(quizId)
  legacySubscriber(project, 'choice.change')
  const before = structuredClone(project), h = await coldWorld(project, [quizId]), root = h.roots[0]
  try {
    const options = root.querySelectorAll<HTMLInputElement>('input')
    options[0].checked = true; options[0].dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
    options[1].checked = true; options[1].dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
    expect(h.world.getState('legacy-events')).toEqual([
      { instanceId: quizId, value: ['first'], submitted: true, correct: false },
      { instanceId: quizId, value: ['first', 'second'], submitted: true, correct: true },
    ])
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect(h.reopened.project).toEqual(before)
    expect(h.reports).toEqual([])
  } finally { await h.dispose() }
})
