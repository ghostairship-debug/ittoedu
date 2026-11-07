import { expect, it } from 'vitest'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'
import type { ComponentDefinition, ComponentInstance, CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'

const project = (): CourseProjectV10 => ({ schemaVersion: 11, id: 'destination', revision: 0, title: '', rootIds: ['page'],
  definitions: { page: { id: 'page', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.flow' } } },
  instances: { page: { id: 'page', definitionId: 'page', data: {}, childIds: [], container: { kind: 'flow' } } },
  assets: {}, global: { underlay: [], overlay: [] } })
const definition = (id: string, key = id): ComponentDefinition => ({ id, role: 'content', implementation: { kind: 'builtin', key } })
const entry = (instances: ComponentInstance[], definitions: ComponentDefinition[], roots = instances.map(instance => instance.id)): ComponentLibraryEntry => ({
  schemaVersion: 2, id: 'asset', title: 'Asset', definitions: Object.fromEntries(definitions.map(definition => [definition.id, definition])),
  example: { instances: Object.fromEntries(instances.map(instance => [instance.id, instance])), rootIds: roots }, assets: {}, resources: { assets: {}, components: {} },
})
const options = () => { let id = 0; return { container: { kind: 'instance' as const, instanceId: 'page' }, index: 0, createId: () => `copy-${++id}` } }

it('retains background metadata and inputs for an explicit full-root selection, including reordered roots', () => {
  const asset = entry([{ id: 'a', definitionId: 'custom', data: { title: 'a' } }, { id: 'b', definitionId: 'custom', data: { title: 'b' } }], [definition('custom', 'fixture')])
  asset.usage = { kind: 'background', placement: 'underlay', host: 'container' }
  asset.inputs = [{ instanceId: 'a', path: ['title'], role: 'title' }]
  const ordinary = prepareComponentLibraryInsertion(project(), asset, { ...options(), inputs: { title: 'new' } })
  const selected = prepareComponentLibraryInsertion(project(), asset, { ...options(), rootIds: ['b', 'a'], inputs: { title: 'new' } })
  expect(selected.command).toEqual(ordinary.command)
  expect(selected.diagnostics).toEqual([])
  expect(applyComponentOperation(project(), selected.command).instances[selected.rootIds[0]]).toMatchObject({ data: { title: 'new' }, flowPlacement: { space: 'paper', plane: 'underlay' } })
  expect(asset.example.instances.a.data).toEqual({ title: 'a' })
})

it('preserves rootless transition attachment metadata when all roots are explicitly selected', () => {
  const destination = project()
  destination.definitions.nav = definition('nav', 'guoling.navigation')
  destination.instances.nav = { id: 'nav', definitionId: 'nav', data: { buttons: [{ action: { type: 'step.next' } }] } }
  destination.instances.page.childIds!.push('nav')
  const asset = entry([], [])
  asset.usage = { kind: 'transition', host: 'navigation', transition: { effect: 'fade', durationMs: 180 } }
  const base = { ...options(), targetBindings: { navigation: 'nav' } }
  expect(prepareComponentLibraryInsertion(destination, asset, { ...base, rootIds: [] }).command)
    .toEqual(prepareComponentLibraryInsertion(destination, asset, base).command)
})

it('filters subtree inputs and diagnoses a presentation purpose removed by the selection', () => {
  const asset = entry([{ id: 'root', definitionId: 'container', data: {}, childIds: ['text'], container: { kind: 'slide', presentation: { states: [] } } },
    { id: 'text', definitionId: 'fixture', data: { title: 'keep' } }], [definition('container', 'guoling.container.slide'), definition('fixture')], ['root'])
  asset.kind = 'page'; asset.usage = { kind: 'presentation', host: 'any' }
  asset.inputs = [{ instanceId: 'root', path: ['unused'], role: 'gone' }, { instanceId: 'text', path: ['title'], role: 'title' }]
  const copied = prepareComponentLibraryInsertion(project(), asset, { ...options(), rootIds: ['text'], inputs: { title: 'changed' } })
  expect(copied.diagnostics).toContainEqual(expect.objectContaining({ code: 'usage-not-applicable' }))
  expect(applyComponentOperation(project(), copied.command).instances.page.childIds).toEqual(copied.rootIds)
  expect(copied.command.edits.find(edit => edit.type === 'instance.insert')).toMatchObject({ instances: [{ data: { title: 'changed' } }] })
  expect(() => prepareComponentLibraryInsertion(project(), asset, { ...options(), rootIds: ['text'], inputs: { gone: 'value' } })).toThrow('没有声明输入角色')
})

function choiceBundle() {
  const data = { label: 'Question', options: [{ id: 'yes', label: 'Yes' }], correctOptionIds: ['yes'], stateKey: 'shared-answer' }
  return entry([{ id: 'choice', definitionId: 'choice', data }, { id: 'other', definitionId: 'choice', data: structuredClone(data) },
    { id: 'feedback', definitionId: 'feedback', data: { stateKey: 'shared-answer', target: { kind: 'instance', instanceId: 'choice' }, correct: 'choice' } },
    { id: 'visibility', definitionId: 'visibility', data: { stateKey: 'shared-answer', target: { kind: 'instance', instanceId: 'other' }, field: 'correct' } }],
  [definition('choice', 'guoling.choice'), definition('feedback', 'guoling.feedback'), definition('visibility', 'guoling.visibility')])
}

it('copies legacy choice writers and feedback/visibility consumers through one independent state map, with explicit sharing available', () => {
  const asset = choiceBundle(), source = project()
  Object.assign(source.definitions, asset.definitions); Object.assign(source.instances, asset.example.instances)
  source.instances.page.childIds!.push(...asset.example.rootIds)
  source.logic = { courseState: [{ key: 'shared-answer', valueType: 'boolean', defaultValue: false }], navigationGuards: [] }
  const extracted = extractComponentLibraryEntry(source, { assets: {}, components: {} }, { id: 'copy', title: '', rootIds: asset.example.rootIds }).entry
  expect(extracted.logic?.courseState.map(state => state.key)).toEqual(['shared-answer'])
  const copied = prepareComponentLibraryInsertion(source, extracted, options()), after = applyComponentOperation(source, copied.command)
  const ids = copied.identities.instances, read = (id: string) => after.instances[ids.get(id)!].data
  const stateKey = (read('choice') as { stateKey: string }).stateKey
  expect(stateKey).not.toBe('shared-answer')
  for (const id of asset.example.rootIds) expect(read(id)).toMatchObject({ stateKey })
  expect(read('feedback')).toMatchObject({ target: { instanceId: ids.get('choice') }, correct: 'choice' })
  expect(read('visibility')).toMatchObject({ target: { instanceId: ids.get('other') } })
  expect(after.instances.choice.data).toMatchObject({ stateKey: 'shared-answer' })
  const shared = prepareComponentLibraryInsertion(source, extracted, { ...options(), stateBindings: { 'shared-answer': 'shared-answer' } })
  const sharedAfter = applyComponentOperation(source, shared.command)
  for (const id of asset.example.rootIds) expect(sharedAfter.instances[shared.identities.instances.get(id)!].data).toMatchObject({ stateKey: 'shared-answer' })
  expect(sharedAfter.logic!.courseState).toHaveLength(1)
})

it('rebinds declared native input references and validates them, while keeping identical prose unchanged', () => {
  const asset = choiceBundle(), destination = project()
  asset.inputs = [{ instanceId: 'feedback', path: ['target'], role: 'target' }, { instanceId: 'feedback', path: ['correct'], role: 'prose' }]
  const copied = prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { target: { kind: 'instance', instanceId: 'other' }, prose: 'other' } })
  expect(applyComponentOperation(destination, copied.command).instances[copied.identities.instances.get('feedback')!].data)
    .toMatchObject({ target: { instanceId: copied.identities.instances.get('other') }, correct: 'other' })
  const bound = prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { target: { kind: 'instance', instanceId: 'page' } } })
  expect(applyComponentOperation(destination, bound.command).instances[bound.identities.instances.get('feedback')!].data).toMatchObject({ target: { instanceId: 'page' } })
  expect(() => prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { target: { kind: 'instance', instanceId: 'missing' } } })).toThrow('对象不存在')
  expect(destination.instances.page.childIds).toEqual([])
  asset.inputs.push({ instanceId: 'choice', path: ['correctOptionIds'], role: 'answers' })
  expect(() => prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { answers: ['missing'] } })).toThrow('答案指向不存在')
})

it('uses declared Source schemas for input validation and asset binding without interpreting arbitrary Source data', () => {
  const definition: ComponentDefinition = { id: 'custom', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default {}' },
    dataSchema: { type: 'object', properties: { image: { type: 'string', format: 'image-asset' }, speed: { type: 'number', minimum: 0 }, note: { type: 'object' } } } }
  const asset = entry([{ id: 'custom', definitionId: 'custom', data: { image: '', speed: 1, note: {} } }], [definition])
  asset.inputs = ['image', 'speed', 'note'].map(role => ({ instanceId: 'custom', path: [role], role }))
  const destination = project()
  destination.assets.photo = { id: 'photo', path: 'assets/photo.png', mimeType: 'image/png' }
  const copied = prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { image: 'photo', note: { kind: 'instance', instanceId: 'missing' } } })
  expect(applyComponentOperation(destination, copied.command).instances[copied.rootIds[0]].data).toEqual({ image: 'photo', speed: 1, note: { kind: 'instance', instanceId: 'missing' } })
  expect(copied.diagnostics).toEqual([])
  expect(() => prepareComponentLibraryInsertion(destination, asset, { ...options(), inputs: { speed: -1 } })).toThrow()
})
