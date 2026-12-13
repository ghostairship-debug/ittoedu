// @vitest-environment node
import { expect, it } from 'vitest'
import { compileFunction, constants } from 'node:vm'
import { JSDOM } from 'jsdom'
import { build } from 'esbuild'
import { choiceInputSchema, createInteractionComponentPackage, normalizeInteractionInput, prepareInteractionComponentInsertion } from '../../src/core/course/interactionComponentFactory'
import { parseRecipeData } from '../../src/core/course/courseRecipeData'
import { authoredChoiceExperienceCheck } from '../../src/core/projectFiles/componentPlatform/choiceExperienceCheck'
import { createSortComponentPackage, planCourseRecipeEdits, recipeDefaults } from '../../src/core/course/courseRecipeEdits'
import { objectInsertInputSchema } from '../../src/core/tools/toolSchemas'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { ComponentInstance, ComponentRuntimeImplementation, ComponentRuntimeScope, JsonObject, JsonValue } from '../../src/shared/contracts/component-platform'

const load = compileFunction('return import(url)', ['url'], { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
const importSource = (source: string) => load('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const choice = () => normalizeInteractionInput('choice', { options: [{ text: '相同' }, { text: '相同', correct: true }, { text: '另一个' }] })
async function savedRuntime(data: JsonObject, options?: Parameters<typeof createInteractionComponentPackage>[1]) {
  const project = createBlankCourseProjectV10('独立互动'), entry = createInteractionComponentPackage(data, options)
  const insertion = prepareInteractionComponentInsertion(project, entry, { container: { kind: 'instance', instanceId: project.rootIds[0] }, index: 0 })
  const driver = new CourseV10Driver(), applied = driver.apply({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, insertion.command)
  const reopened = driver.load(driver.serialize(applied))
  if (reopened.kind !== 'course-v10') throw new Error('Expected course')
  const instance = reopened.project.instances[insertion.rootIds[0]], implementation = reopened.project.definitions[instance.definitionId].implementation
  if (implementation.kind !== 'source') throw new Error('Expected saved editable Source')
  const compiled = await createEsbuildComponentCompiler().compile(componentCompilationInput(reopened.project, implementation, reopened.resources))
  if (compiled.status !== 'ready') throw new Error(JSON.stringify(compiled.diagnostics))
  return { instance, definition: reopened.project.definitions[instance.definitionId], source: (await importSource(compiled.artifact.code)).default as ComponentRuntimeImplementation }
}
function harness(instance: ComponentInstance, source: ComponentRuntimeImplementation) {
  const dom = new JSDOM('<div id="root"></div>'), root = dom.window.document.getElementById('root')!
  const state = new Map<string, JsonValue>(), events: { name: string; value: JsonValue }[] = []
  const scope: ComponentRuntimeScope = { runScopeId: 'run', instanceId: instance.id, generation: 1, signal: new AbortController().signal,
    isActive: () => true, cleanup() {}, target: () => null, events: { emit: (name, value) => { events.push({ name, value }) }, subscribe: () => () => {} },
    state: { get: key => state.get(key), set: (key, value) => { state.set(key, value) }, subscribe: () => () => {} } }
  return { dom, root, state, events, mount: () => source.mount({ instance, root, scope }),
    click: (text: string) => { const control = [...root.querySelectorAll('button')].find(button => button.textContent === text); if (!control) throw new Error(`Missing ${text}`); control.click() },
    option: (id: string) => { root.querySelector<HTMLButtonElement>(`[data-option-id="${id}"]`)!.click() } }
}

it('admits compact typed interaction facts without guessing answers or requiring external prompts', () => {
  const input = { target: 'observed', kind: 'choice', choice: { options: [{ text: 'A' }, { text: 'B', correct: true }] } }
  expect(objectInsertInputSchema.parse(input)).toEqual(input)
  expect(objectInsertInputSchema.safeParse({ ...input, choice: { options: [{ text: 'A' }, { text: 'B' }] } }).success).toBe(false)
  expect(objectInsertInputSchema.safeParse({ target: 'observed', kind: 'choice' }).success).toBe(false)
  expect(choiceInputSchema.safeParse({ options: [{ text: 'A' }, { text: 'B' }], graded: false }).success).toBe(true)
  expect(choiceInputSchema.safeParse({ options: [{ text: 'A', correct: true }, { text: 'B', correct: true }], selectionMode: 'single' }).success).toBe(false)
  const value = choice()
  expect(value).toMatchObject({ contractVersion: 3, graded: true, selectionMode: 'single' })
  expect(value).not.toHaveProperty('correct'); expect(value).not.toHaveProperty('correctIndices'); expect(value).not.toHaveProperty('prompt')
  expect((value.options as JsonObject[])[0].id).not.toBe((value.options as JsonObject[])[1].id)
  expect(normalizeInteractionInput('reveal', { steps: ['观察', '解释'] })).toEqual({ mode: 'reveal', steps: ['观察', '解释'], initialStep: 0 })
  expect(normalizeInteractionInput('variable', { min: 2, max: 12, multiplier: 3 })).toEqual({ mode: 'variable', min: 2, max: 12, multiplier: 3, step: .1, value: 2 })
  expect(() => normalizeInteractionInput('variable', { min: 2, max: 12 })).toThrow()
  const ordered = normalizeInteractionInput('sort', { items: ['相同', '相同'], correctOrder: [2, 1] })
  expect(ordered.correctOrder).toEqual((ordered.items as JsonObject[]).map(item => item.id).reverse())
})

it('cold-opens saved choice Source and retains stable answers through reorder, presentation edits and remount', async () => {
  const { instance, source } = await savedRuntime(choice()), original = structuredClone(instance)
  const data = instance.data as JsonObject, options = data.options as { id: string; text: string }[], selected = options[1].id
  const host = harness(instance, source), mounted = await host.mount()
  try {
    host.option(selected)
    expect(host.events).toEqual([{ name: 'choice.change', value: { instanceId: instance.id, optionIds: [selected], submitted: true, correct: true, progress: 1 } }])
    await mounted.update({ ...instance, style: { color: 'red' }, data: { ...data, options: [options[2], options[1], options[0]] } })
    expect(host.root.querySelector(`[data-option-id="${selected}"]`)?.getAttribute('aria-pressed')).toBe('true')
    expect(host.events).toHaveLength(1)
    await mounted.update({ ...instance, data: { ...data, correctOptionIds: [options[0].id] } })
    expect(host.state.get(`component:${instance.id}:choice`)).toMatchObject({ optionIds: [selected], correct: false, submitted: true })
    expect(host.events).toHaveLength(1)
    await mounted.dispose()
    const remounted = await host.mount()
    expect(host.root.querySelector(`[data-option-id="${selected}"]`)?.getAttribute('aria-pressed')).toBe('true')
    expect(host.events).toHaveLength(1)
    await remounted.update({ ...instance, data: { ...data, options: [options[0], options[2]], correctOptionIds: [options[0].id] } })
    expect(host.state.get(`component:${instance.id}:choice`)).toMatchObject({ optionIds: [], submitted: false, correct: null })
    await remounted.dispose()
    expect(instance).toEqual(original)
  } finally { host.dom.window.close() }
})

it('keeps distinct option explanations across save, reopen, changing answers and reset', async () => {
  const data = normalizeInteractionInput('choice', { prompt: '车和竹耙，谁最后留下？', options: [
    { text: '车最后', feedback: '缺少车晚于耙的证据。' },
    { text: '耙最后', feedback: '缺少耙晚于车的证据。' },
    { text: '还定不下来', correct: true, feedback: '两者没有直接交点。' },
    { text: '都比蜗牛早' },
  ], feedback: { failure: '请再核对交点。' } })
  const { instance, definition, source } = await savedRuntime(data)
  expect(authoredChoiceExperienceCheck(instance, definition)).toEqual({
    correct: { label: 'C. 还定不下来', feedback: '两者没有直接交点。' },
    incorrect: { label: 'A. 车最后', feedback: '缺少车晚于耙的证据。' },
  })
  const host = harness(instance, source), mounted = await host.mount()
  const status = () => host.root.querySelector('[role=status]')?.textContent
  try {
    expect(host.root.querySelector('p')?.textContent).toBe(data.prompt)
    expect(status()).toBe('')
    host.click('A. 车最后'); expect(status()).toBe('缺少车晚于耙的证据。')
    host.click('B. 耙最后'); expect(status()).toBe('缺少耙晚于车的证据。')
    host.click('C. 还定不下来'); expect(status()).toBe('两者没有直接交点。')
    host.click('D. 都比蜗牛早'); expect(status()).toBe('请再核对交点。')
    host.click('重置'); expect(status()).toBe('已重置')
    expect(host.root.querySelector('[aria-pressed=true]')).toBeNull()
  } finally { await mounted.dispose(); host.dom.window.close() }
})

it('uses explicit multiple-choice submission and resets incompatible mode changes without duplicate answer events', async () => {
  const value = normalizeInteractionInput('choice', { options: [
    { text: 'A', correct: true, feedback: '依据甲。' }, { text: 'B', correct: true, feedback: '依据乙。' }, { text: 'C', feedback: '未选项。' },
  ] })
  const { instance, source } = await savedRuntime(value), options = value.options as { id: string; text: string }[]
  const host = harness(instance, source), mounted = await host.mount()
  try {
    host.option(options[0].id); host.option(options[1].id)
    expect(host.events.map(event => event.name)).toEqual(['choice.change', 'choice.change'])
    expect(host.events[1].value).toMatchObject({ submitted: false, correct: null })
    expect(host.root.querySelector('[role=status]')?.textContent).toBe('')
    host.click('提交选择')
    expect(host.root.querySelector('[role=status]')?.textContent).toBe('回答正确！ 依据甲。 依据乙。')
    expect(host.events[2]).toMatchObject({ name: 'choice.change', value: { optionIds: [options[0].id, options[1].id], submitted: true, correct: true } })
    await mounted.update({ ...instance, data: { ...value, selectionMode: 'single', correctOptionIds: [options[0].id] } })
    expect(host.state.get(`component:${instance.id}:choice`)).toMatchObject({ optionIds: [], submitted: false })
    expect(host.events).toHaveLength(3)
  } finally { await mounted.dispose(); host.dom.window.close() }
})

it('keeps legacy recipe calls on the answer event and diagnoses stable identity errors locally', async () => {
  const entry = createSortComponentPackage({ mode: 'choice', options: ['A', 'B'], correct: 1 }), definition = entry.definitions[entry.example.instances.example.definitionId]
  expect(definition.implementation).toMatchObject({ kind: 'source', source: expect.stringContaining("scope.events.emit('answer'") })
  const { instance, source } = await savedRuntime({ mode: 'choice', options: ['A', 'B'], correct: 1 })
  const host = harness(instance, source), mounted = await host.mount()
  try { host.click('B. B'); expect(host.events).toEqual([{ name: 'answer', value: { correct: true, progress: 1 } }]) }
  finally { await mounted.dispose(); host.dom.window.close() }
  const valid = choice()
  expect(() => parseRecipeData({ ...valid, correctOptionIds: ['missing'] }, 'choice')).toThrow('data.correctOptionIds')
  expect(() => parseRecipeData({ ...valid, options: ['A', 'B'] }, 'choice')).toThrow('data.options[0]')
})

it('normalizes new legacy-slots recipe calls to stable identities while emitting the old answer exactly once at submission', async () => {
  const project = createBlankCourseProjectV10('兼容配方'), plan = planCourseRecipeEdits(project, { recipeId: 'choice-feedback-v1', surfaceId: project.rootIds[0],
    slots: { ...recipeDefaults('choice-feedback-v1'), selectionMode: 'multiple', correct: '1,3' } })
  if (!plan.ok) throw new Error(plan.reason)
  const insertion = plan.edits.find(edit => edit.type === 'instance.insert' && edit.instances.some(instance => (instance.data as JsonObject).mode === 'choice'))
  if (!insertion || insertion.type !== 'instance.insert') throw new Error('Expected independent recipe choice')
  const data = insertion.instances.find(instance => (instance.data as JsonObject).mode === 'choice')!.data as JsonObject
  expect(data).toMatchObject({ contractVersion: 3, selectionMode: 'multiple' })
  expect(data).not.toHaveProperty('correct'); expect(data).not.toHaveProperty('correctIndices')
  const definition = plan.edits.find(edit => edit.type === 'definition.set' && edit.definition.id.endsWith('.legacy-answer'))
  expect(definition && definition.type === 'definition.set' && definition.definition.implementation).toMatchObject({ kind: 'source', source: expect.not.stringContaining("scope.events.emit('choice.change'") })
  const { instance, source } = await savedRuntime(data, { eventMode: 'legacy-answer' }), host = harness(instance, source), mounted = await host.mount()
  try {
    const ids = data.correctOptionIds as string[]
    host.option(ids[0]); host.option(ids[1]); expect(host.events).toEqual([])
    host.click('提交选择')
    expect(host.events).toEqual([{ name: 'answer', value: { correct: true, progress: 1 } }])
    host.click('重置'); expect(host.events).toHaveLength(1)
  } finally { await mounted.dispose(); host.dom.window.close() }
})

it('keeps the stable parser dependency self-contained after production minification', async () => {
  const bundled = await build({ entryPoints: ['src/core/course/interactionComponentFactory.ts'], bundle: true, write: false,
    platform: 'browser', target: 'es2022', minify: true, format: 'iife', globalName: 'Probe' })
  const factory = (new Function(bundled.outputFiles[0].text + ';return Probe;')() as { createInteractionComponentPackage: typeof createInteractionComponentPackage }).createInteractionComponentPackage
  const entry = factory(choice()), support = Object.values(entry.definitions).find(definition => definition.role === 'behavior')!.implementation
  if (support.kind !== 'source' || typeof support.source !== 'string') throw new Error('Expected editable support')
  const parse = (await importSource(support.source)).parseRecipeData
  expect(parse(choice(), 'choice')).toMatchObject({ contractVersion: 3 })
  expect(() => parse({ ...choice(), correctOptionIds: ['missing'] }, 'choice')).toThrow('data.correctOptionIds')
})
