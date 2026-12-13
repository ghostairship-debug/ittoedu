import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planCourseRecipeEdits, recipeDefaults, createSortComponentPackage } from '../../src/core/course/courseRecipeEdits'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { componentCompilationInput } from '../../src/core/components/compilation/componentCompilationInput'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { createCourseProductivityPreview, inspectCourseRemixSlots, previewCourseStyleRemix, planCourseProductivityEdits, planCourseStyleRemixEdits, prepareCourseReferenceClone } from '../../src/core/course/courseProductivityEdits'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { TEXT_DEFINITION, createTextComponentData, textComponentDataSchema } from '../../src/components/text'
import { INPUT_DEFINITION, createInputData, inputDataSchema } from '../../src/components/input/data'
import { TEACHER_CONTROLLER_DEFINITION } from '../../src/components/teacher-controller/data'
import { INTERACTIONS_DEFINITION, interactionRules } from '../../src/shared/componentInteractionData'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { CourseProjectV10, JsonValue } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { surfaceDuplicateInputSchema, surfaceRemixInputSchema } from '../../src/core/tools/toolSchemas'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'

const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue
async function sessionPlan(project: CourseProjectV10, edits: ComponentEdit[], resources: DocumentResources = { assets: {}, components: {} }) {
  const driver = new CourseV10Driver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: { kind: 'course-v10', project, resources },
    binding: { kind: 'untitled', suggestedName: 'intent.h5lesson' } }, driver, { async append() {}, async save() { throw new Error('archive verification uses the production Driver') } })
  expect(await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'intent', baseRevision: project.revision, actor: 'human', mutation: { type: 'command', command: captureComponentOperation(project, edits) } })).toMatchObject({ status: 'applied' })
  const saved = session.read()
  if (saved.model.kind !== 'course-v10') throw new Error('Expected V10')
  expect(saved.undoDepth).toBe(1)
  const reopened = driver.load(driver.serialize(saved.model))
  expect(reopened).toEqual(saved.model)
  expect(await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'undo-intent', baseRevision: saved.revision, actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  const undone = session.read().model
  expect(undone.kind === 'course-v10' && undone.project.instances).toEqual(project.instances)
  expect(undone.kind === 'course-v10' && componentSurfaces(undone.project)).toEqual(componentSurfaces(project))
  expect(undone.resources).toEqual(resources)
  return saved.model
}

it('generates recipe item identities from content and resolves authored correct order before one saved Session operation', async () => {
  const project = createBlankCourseProjectV10('内容排序'), original = structuredClone(project)
  let serial = 0
  const plan = planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId: componentSurfaces(project)[0].id,
    slots: { ...recipeDefaults('classify-sort-v1'), mode: 'sort', items: '观察\n比较\n解释', correctOrder: '解释\n观察\n比较' } }, { createId: () => `prepared-${++serial}` })
  if (!plan.ok) throw new Error(plan.reason)
  const model = await sessionPlan(project, plan.edits)
  const surface = componentSurfaces(model.project).find(surface => surface.id === plan.createdLocationId)!
  const interactive = surface.childIds.map(id => model.project.instances[id]).find(item => item.name === '教学互动')!
  const data = interactive.data as { items: { id: string; text: string }[]; correctOrder: string[] }
  expect(data.items.map(item => item.text)).toEqual(['观察', '比较', '解释'])
  expect(new Set(data.items.map(item => item.id)).size).toBe(3)
  expect(data.correctOrder.map(id => data.items.find(item => item.id === id)!.text)).toEqual(['解释', '观察', '比较'])
  expect(data.items.every(item => !['观察', '比较', '解释'].includes(item.id))).toBe(true)
  expect(project).toEqual(original)
})

it('accepts classification text and ordinals for repeated sort text, while retiring the stable-ID input format', () => {
  const project = createBlankCourseProjectV10(), surfaceId = componentSurfaces(project)[0].id, defaults = recipeDefaults('classify-sort-v1')
  const classification = planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId, slots: defaults })
  expect(classification.ok).toBe(true)
  const ordered = planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId, slots: { ...defaults, mode: 'sort', items: '相同\n不同\n相同', correctOrder: '3,2,1' } })
  expect(ordered.ok).toBe(true)
  expect(planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId, slots: { ...defaults, items: 'cat | 小猫 | 动物\ntree | 大树 | 植物' } })).toMatchObject({ ok: false, kind: 'invalid' })
  expect(planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId, slots: { ...defaults, mode: 'sort', items: '相同\n不同\n相同', correctOrder: '相同,不同,相同' } })).toMatchObject({ ok: false, kind: 'invalid' })
})

it.each([
  { items: '10\n20\n30', order: '30,10,20', expected: ['30', '10', '20'] },
  { items: '2\n1', order: '1,2', expected: ['1', '2'] },
  { items: '观察\n比较\n解释', order: '3,1,2', expected: ['解释', '观察', '比较'] },
  { items: '2\n1', order: '序号：1,2', expected: ['2', '1'] },
])('resolves numeric recipe content and explicit ordinal intent: $items / $order', async ({ items, order, expected }) => {
  const project = createBlankCourseProjectV10('数字排序语义')
  const plan = planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId: componentSurfaces(project)[0].id,
    slots: { ...recipeDefaults('classify-sort-v1'), mode: 'sort', items, correctOrder: order } })
  if (!plan.ok) throw new Error(plan.reason)
  const model = await sessionPlan(project, plan.edits)
  const surface = componentSurfaces(model.project).find(value => value.id === plan.createdLocationId)!
  const interactive = surface.childIds.map(id => model.project.instances[id]).find(item => item.name === '教学互动')!
  const data = interactive.data as { items: { id: string; text: string }[]; correctOrder: string[] }
  expect(data.correctOrder.map(id => data.items.find(item => item.id === id)!.text)).toEqual(expected)
  expect(new Set(data.items.map(item => item.id)).size).toBe(data.items.length)
})

it('rejects partially matching numeric recipe text instead of silently guessing ordinals', () => {
  const project = createBlankCourseProjectV10('混合数字排序'), before = structuredClone(project)
  const plan = planCourseRecipeEdits(project, { recipeId: 'classify-sort-v1', surfaceId: componentSurfaces(project)[0].id,
    slots: { ...recipeDefaults('classify-sort-v1'), mode: 'sort', items: '2\n3\n4', correctOrder: '1,2,3' } })
  expect(plan).toMatchObject({ ok: false, kind: 'invalid', reason: expect.stringContaining('序号：') })
  expect(project).toEqual(before)
})

it.each(['continuous-variable-v1', 'dynamic-background-v1'] as const)('binds %s to an explicit numeric state and copies its closed component independently', async recipeId => {
  const project = createBlankCourseProjectV10('共享与独立复用'), surfaceId = componentSurfaces(project)[0].id
  project.logic = { courseState: [{ key: 'shared-strength', valueType: 'number', defaultValue: .6 }], navigationGuards: [] }
  const plan = planCourseRecipeEdits(project, { recipeId, surfaceId, slots: { ...recipeDefaults(recipeId), stateKey: 'shared-strength' } })
  if (!plan.ok) throw new Error(plan.reason)
  const original = await sessionPlan(project, plan.edits)
  const instance = Object.values(original.project.instances).find(value => Object.values(value.stateBindings ?? {}).includes('shared-strength'))!
  expect(instance).toBeTruthy()
  expect(instance.data).not.toHaveProperty('stateKey')
  expect(original.project.logic?.courseState).toEqual(project.logic.courseState)
  const extracted = extractComponentLibraryEntry(original.project, original.resources, { id: 'reusable-recipe', title: '可独立复用', rootIds: [instance.id] })
  expect(extracted.diagnostics).toEqual(recipeId === 'dynamic-background-v1' ? [expect.objectContaining({ code: 'target-binding-required' })] : [])
  expect(Object.keys(extracted.entry.definitions)).toHaveLength(2)
  const insertion = prepareComponentLibraryInsertion(original.project, extracted.entry, { container: { kind: 'surface', surfaceId }, index: 0, surfaceBindings: { [surfaceId]: surfaceId } })
  expect(insertion.diagnostics).toEqual([])
  const copied = await sessionPlan(original.project, insertion.command.edits, original.resources)
  const copy = copied.project.instances[insertion.rootIds[0]], alias = recipeId === 'continuous-variable-v1' ? 'value' : 'intensity'
  expect(copy.stateBindings?.[alias]).toBeTruthy()
  expect(copy.stateBindings?.[alias]).not.toBe('shared-strength')
  expect(copied.project.instances[instance.id].stateBindings?.[alias]).toBe('shared-strength')
  expect(copied.project.logic?.courseState.find(value => value.key === copy.stateBindings?.[alias])).toMatchObject({ valueType: 'number', defaultValue: .6 })
  const implementation = copied.project.definitions[copy.definitionId].implementation
  if (implementation.kind !== 'source') throw new Error('Expected saved recipe Source')
  const input = componentCompilationInput(copied.project, implementation, copied.resources)
  expect(Object.values(input.dependencies ?? {}).flatMap(value => Object.values(value.files)).join('\n')).toContain('export const parseRecipeData')
  expect((await createEsbuildComponentCompiler().compile(input)).status).toBe('ready')
})

it('rejects incompatible explicit shared state without changing the project', () => {
  const project = createBlankCourseProjectV10('状态类型检查')
  project.logic = { courseState: [{ key: 'named-value', valueType: 'string', defaultValue: '原字符串' }], navigationGuards: [] }
  const before = structuredClone(project)
  expect(planCourseRecipeEdits(project, { recipeId: 'continuous-variable-v1', surfaceId: componentSurfaces(project)[0].id,
    slots: { ...recipeDefaults('continuous-variable-v1'), stateKey: 'named-value' } })).toMatchObject({ ok: false, kind: 'invalid', reason: expect.stringContaining('不是数值') })
  expect(project).toEqual(before)
})

it('creates one readable mechanism with relevant fields and diagnoses its actual data consumer', () => {
  const choice = createSortComponentPackage({ mode: 'choice', options: ['A', 'B'], selectionMode: 'single', correct: 1 })
  const definition = choice.definitions[choice.example.instances.example.definitionId]
  expect(Object.keys((definition.dataSchema?.properties ?? {}) as object)).toEqual(['mode', 'options', 'selectionMode', 'correct', 'correctIndices', 'success', 'failure'])
  expect(definition.implementation).toMatchObject({ kind: 'source', source: expect.stringContaining('data.options.forEach') })
  expect(definition.implementation).not.toMatchObject({ source: expect.stringContaining('data.items') })
  expect(definition.implementation).not.toMatchObject({ source: expect.stringContaining('variableChanged') })
  expect(createSortComponentPackage().definitions['com.ittoedu.teaching.sort-order'].dataSchema?.properties).not.toHaveProperty('options')
  expect(() => createSortComponentPackage({ mode: 'choice', options: 'A\nB', correct: 0 })).toThrow('data.options 应为数组')
  expect(() => createSortComponentPackage({ mode: 'choice', options: ['A', 2], correct: 0 })).toThrow('data.options[1] 应为字符串')
  expect(() => createSortComponentPackage({ mode: 'choice', options: ['A', 'B'], correct: 4 })).toThrow('data.correct 应为0—1 的整数')
})

function reference() {
  const project = createBlankCourseProjectV10('完整参考页'), surface = testContainerInstance(project, 0)
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.definitions[INPUT_DEFINITION.id] = INPUT_DEFINITION
  project.definitions[INTERACTIONS_DEFINITION.id] = INTERACTIONS_DEFINITION
  project.definitions[TEACHER_CONTROLLER_DEFINITION.id] = TEACHER_CONTROLLER_DEFINITION
  project.definitions.custom = { id: 'custom', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default {}' } }
  project.instances.text = { id: 'text', definitionId: TEXT_DEFINITION.id, name: '课题', data: json(createTextComponentData({ inlines: [{ type: 'text', text: '旧头' }, { type: 'text', text: '强调', style: { bold: true } }, { type: 'text', text: '旧尾' }] })), frame: { width: 340, height: 70, transform: [1, .2, .3, 1, 25, 42] } }
  project.instances.input = { id: 'input', definitionId: INPUT_DEFINITION.id, data: json(createInputData({ stateKey: 'interaction:input', answer: { type: 'text', stateKey: 'input:input:value', validityKey: 'input:input:valid', ruleFamilyRuleIds: ['rule'] } })) }
  project.instances.behavior = { id: 'behavior', definitionId: INTERACTIONS_DEFINITION.id, attachments: [{ instanceId: 'behavior', target: { kind: 'surface', surfaceId: surface.id } }], data: json({ rules: [{ id: 'rule', enabled: true,
    trigger: { type: 'presentation.enter', stateId: 'answer' }, conditions: [{ type: 'presentation.in', stateIds: ['answer'] }, { type: 'course-state.exists', key: 'input:input:value', exists: true }],
    actions: [{ id: 'step-state', start: 'after-previous', delayMs: 0, action: { type: 'presentation.set', stateId: 'answer' } }, { id: 'step-variable', start: 'after-previous', delayMs: 0, action: { type: 'course-state.set', key: 'author-variable', value: 'answer' } }, { id: 'step-self', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: surface.id, targetStateId: 'answer' } }] },
    { id: 'external-rule', enabled: true, trigger: { type: 'node.click', nodeId: 'text' }, conditions: [], actions: [{ id: 'step-external', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: 'external', targetStateId: 'answer' } }] }] }) }
  project.instances.program = { id: 'program', definitionId: 'custom', data: { assetId: 'logo', stateId: 'answer', caption: 'answer' } }
  project.instances.nav = { id: 'nav', definitionId: TEACHER_CONTROLLER_DEFINITION.id, data: { buttons: [{ id: 'button', label: 'answer', action: { type: 'scene.go', sceneId: surface.id, targetStateId: 'answer' } }] } }
  surface.childIds = ['text', 'input', 'behavior', 'program', 'nav']
  surface.container.presentation = { initialStateId: 'answer', thumbnailStateId: 'answer', states: [{ id: 'answer', title: '答案', overrides: { text: { visible: false }, behavior: { data: project.instances.behavior.data } }, order: ['program', 'text', 'input', 'behavior', 'nav'] }] }
  appendRootContainers(project, { id: 'external', kind: 'slide', title: '外部页面', childIds: [], presentation: { states: [{ id: 'answer', title: '同名但外部状态', overrides: {} }] } })
  project.instances.decoration = { id: 'decoration', definitionId: TEXT_DEFINITION.id, data: json(createTextComponentData('共享装饰')), visibility: { mode: 'include', surfaceIds: [surface.id] } }
  project.global.overlay.push('decoration')
  project.assets.logo = { id: 'logo', path: 'assets/logo.svg', mimeType: 'image/svg+xml' }
  project.logic = { courseState: [{ key: 'input:input:value', valueType: 'string', defaultValue: '' }, { key: 'input:input:valid', valueType: 'boolean', defaultValue: false }, { key: 'author-variable', valueType: 'string', defaultValue: 'answer' }], navigationGuards: [] }
  return { project, surface, resources: { assets: { logo: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') }, components: {} } }
}

it('uses the full formal copy for reference and remix: named states, rule families, scope, shared assets and opaque author data survive', async () => {
  const { project, surface, resources } = reference(), original = structuredClone(project)
  const slots = inspectCourseRemixSlots(project, surface.id)
  expect(slots.slots.map(slot => slot.original)).toEqual(['旧头强调旧尾', '填写答案', '', '提交', 'answer'])
  const cloned = prepareCourseReferenceClone(project, surface.id)
  expect(cloned.surface.title).toBe(`${surface.name} 副本`)
  expect(cloned.edits.some(edit => edit.type === 'instance.patch' && edit.instanceId === 'decoration')).toBe(true)
  const plan = planCourseStyleRemixEdits(project, surface.id, { [slots.slots[0].id]: '新头强调新尾' })
  const model = await sessionPlan(project, plan.edits, resources)
  const copy = componentSurfaces(model.project).find(value => value.id === plan.createdSurfaceId)!, state = copy.presentation!.states[0]
  expect(model.project.rootIds).toEqual([surface.id, copy.id, 'external'])
  expect(copy.title).toBe(`${surface.name} 改写`)
  const id = (sourceId: string) => plan.instanceIds.get(sourceId)!
  expect(state.id).not.toBe('answer')
  expect(copy.presentation).toMatchObject({ initialStateId: state.id, thumbnailStateId: state.id })
  expect(state.order).toEqual(['program', 'text', 'input', 'behavior', 'nav'].map(id))
  expect(state.overrides[id('text')]).toEqual({ visible: false })
  expect(model.project.instances[id('text')].frame).toEqual(project.instances.text.frame)
  expect(textComponentDataSchema.parse(model.project.instances[id('text')].data).content.inlines).toEqual([{ type: 'text', text: '新头' }, { type: 'text', text: '强调', style: { bold: true } }, { type: 'text', text: '新尾' }])
  const rule = interactionRules(model.project.instances[id('behavior')])[0]
  expect(rule.trigger).toEqual({ type: 'presentation.enter', stateId: state.id })
  expect(rule.conditions[0]).toEqual({ type: 'presentation.in', stateIds: [state.id] })
  expect(rule.actions[0].action).toEqual({ type: 'presentation.set', stateId: state.id })
  expect(rule.actions[1].action).toEqual({ type: 'course-state.set', key: 'author-variable', value: 'answer' })
  expect(rule.actions[2].action).toEqual({ type: 'scene.go', sceneId: copy.id, targetStateId: state.id })
  expect(interactionRules(model.project.instances[id('behavior')])[1].actions[0].action).toEqual({ type: 'scene.go', sceneId: 'external', targetStateId: 'answer' })
  const input = inputDataSchema.parse(model.project.instances[id('input')].data)
  expect(rule.conditions[1]).toEqual({ type: 'course-state.exists', key: `input:${id('input')}:value`, exists: true })
  const stateRule = interactionRules({ ...model.project.instances[id('behavior')], data: state.overrides[id('behavior')].data! })[0]
  expect(stateRule.trigger).toEqual({ type: 'presentation.enter', stateId: state.id })
  expect(stateRule.conditions[1]).toEqual(rule.conditions[1])
  expect(input.answer).toMatchObject({ stateKey: `input:${id('input')}:value`, validityKey: `input:${id('input')}:valid`, ruleFamilyRuleIds: [rule.id] })
  expect(model.project.logic!.courseState.some(item => item.key === input.answer!.stateKey)).toBe(true)
  expect(model.project.instances[id('program')].data).toEqual(project.instances.program.data)
  expect(model.project.instances[id('nav')].data).toEqual({ buttons: [{ id: 'button', label: 'answer', action: { type: 'scene.go', sceneId: copy.id, targetStateId: state.id } }] })
  expect(model.project.instances.decoration.visibility!.surfaceIds).toEqual([surface.id, copy.id])
  expect(model.resources.assets.logo).toEqual(resources.assets.logo)
  expect(project).toEqual(original)
})

it('lets ordinary batch intent reuse the human scan without assembling field paths and preserves custom program data', async () => {
  const { project, surface, resources } = reference()
  const request = { kind: 'text' as const, scope: 'page' as const, find: '旧', replacement: '新' }
  const preview = createCourseProductivityPreview(project, surface.id, request)
  const plan = planCourseProductivityEdits(project, surface.id, request)
  expect(plan.items).toEqual(preview.items)
  expect(plan.unsupported.some(item => item.includes('自定义组件'))).toBe(true)
  const model = await sessionPlan(project, plan.edits, resources)
  expect(textComponentDataSchema.parse(model.project.instances.text.data).content.inlines.map(item => item.type === 'text' ? item.text : '').join('')).toBe('新头强调新尾')
  expect(model.project.instances.program).toEqual(project.instances.program)
  expect(componentSurfaces(model.project)).toEqual(componentSurfaces(project))
})


it.each(['新头强调新尾', ''])('applies partial remix intent with explicit text %j and preserves omitted slots', async replacement => {
  const { project, surface, resources } = reference()
  project.instances.second = { id: 'second', definitionId: TEXT_DEFINITION.id, name: '保留正文', data: json(createTextComponentData({ inlines: [{ type: 'text', text: '保留第二正文', style: { italic: true } }] })), frame: { width: 260, height: 80, transform: [1, 0, .1, 1, 500, 160] } }
  surface.childIds.push('second')
  const before = structuredClone(project), observed = inspectCourseRemixSlots(project, surface.id)
  expect(observed.slots.filter(slot => slot.property === '正文').map(slot => slot.instanceId)).toEqual(['text', 'second'])
  const plan = planCourseStyleRemixEdits(project, surface.id, { [observed.slots[0].id]: replacement })
  const model = await sessionPlan(project, plan.edits, resources), firstId = plan.instanceIds.get('text')!, secondId = plan.instanceIds.get('second')!
  expect(textComponentDataSchema.parse(model.project.instances[firstId].data).content.inlines.map(inline => inline.type === 'text' ? inline.text : '').join('')).toBe(replacement)
  expect(model.project.instances[secondId].data).toEqual(project.instances.second.data)
  expect(model.project.instances[firstId].frame).toEqual(project.instances.text.frame)
  expect(model.project.instances[secondId].frame).toEqual(project.instances.second.frame)
  expect(project).toEqual(before)
})

it('diagnoses unknown observed slots for partial remix intent without changing the source', () => {
  const { project, surface } = reference(), before = structuredClone(project)
  expect(() => planCourseStyleRemixEdits(project, surface.id, { missing: '' })).toThrow('已不存在')
  expect(project).toEqual(before)
})

it.each([['remix', false], ['remix', true], ['duplicate', false], ['duplicate', true]] as const)('names and appends a %s page in the existing owner in one undoable transaction (nested=%j)', async (operation, nested) => {
  const { project, surface, resources } = reference()
  if (nested) {
    appendRootContainers(project, { id: 'wrapper', kind: 'slide', title: '保留父容器', childIds: [...project.rootIds] })
    project.rootIds = ['wrapper']; project.entry = { ...project.entry, rootInstanceId: 'wrapper' }
  }
  const before = structuredClone(project), observed = inspectCourseRemixSlots(project, surface.id)
  const input = surfaceRemixInputSchema.parse({ target: 'observed-reference', replacements: { [observed.slots[0].id]: '新头强调新尾' }, title: '  河畔夜市  ', placement: 'end' })
  const plan = operation === 'remix' ? planCourseStyleRemixEdits(project, surface.id, input.replacements, undefined, input)
    : duplicateSurfaceEdits(project, surface.id, undefined, surfaceDuplicateInputSchema.parse({ target: input.target, title: input.title, placement: input.placement }))
  const createdId = 'createdSurfaceId' in plan ? plan.createdSurfaceId : plan.surfaceId, ids = 'instanceIds' in plan ? plan.instanceIds : plan.ids
  const model = await sessionPlan(project, plan.edits, resources), copy = model.project.instances[createdId]
  expect(copy.name).toBe('河畔夜市')
  expect(nested ? model.project.instances.wrapper.childIds : model.project.rootIds).toEqual([surface.id, 'external', copy.id])
  if (nested) expect(model.project.rootIds).toEqual(['wrapper'])
  expect(model.project.instances[ids.get('text')!].frame).toEqual(project.instances.text.frame)
  expect(model.project.instances.external).toEqual(project.instances.external)
  expect(model.resources).toEqual(resources)
  expect(project).toEqual(before)
})


it('inspects remix slots without form-required issues and preserves genuine structural diagnostics', () => {
  const { project, surface } = reference()
  project.instances.mixed = { id: 'mixed', definitionId: TEXT_DEFINITION.id, name: '混合公式', data: json(createTextComponentData({ inlines: [{ type: 'text', text: '保留公式' }, { type: 'math', formulaId: 'math-a', latex: 'x^2', accessibleText: 'x平方' }] })) }
  surface.childIds.push('mixed')
  const before = structuredClone(project), observed = inspectCourseRemixSlots(project, surface.id)
  expect(observed.slots.filter(slot => slot.instanceId === 'mixed')).toMatchObject([{ original: '保留公式' }])
  expect(observed.slots[0]).toMatchObject({ instanceId: 'text', original: '旧头强调旧尾' })
  expect(observed.slots[0]).not.toHaveProperty('issue')
  expect(observed.issues).toEqual(expect.arrayContaining([expect.stringContaining('自定义组件'), '混合公式：保留公式，可分段改写相邻文字']))
  expect(previewCourseStyleRemix(project, surface.id, {}).slots[0].issue).toBe('请填写此槽位')
  expect(project).toEqual(before)
})
