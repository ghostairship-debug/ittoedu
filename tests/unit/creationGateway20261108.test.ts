// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { testContainerInstance, appendRootContainers } from '../helpers/glxWorkFixture'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { recipeDefaults } from '../../src/core/course/courseRecipeEdits'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'
import { FEEDBACK_DEFINITION } from '../../src/components/input/behaviors'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'

async function fixture(asset?: ComponentLibraryEntry) {
  const project = createBlankCourseProjectV10('Creation contracts'), surface = testContainerInstance(project, 0)
  appendRootContainers(project, { id: 'neighbor', kind: 'slide', title: 'Neighbor', childIds: [] })
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('Not a save test') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'creation.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async source() { throw new Error('No source requested') }, async apply() { throw new Error('Use canonical writer') },
  }, ...(asset ? { services: { assetLibrary: {
    async import() {}, async delete() {}, async search() { return {} }, async save() {},
    async read() { return { status: 'ready' as const, packageId: asset.id, version: '1.0.0', name: asset.title, entry: asset } },
  } } } : {}) }), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'course-surface', surfaceId: surface.id }] }],
    ...(asset ? { fileAccess: { permission: 'workspace' as const, workspaceRoot: process.cwd() } } : {}) })
  const target = await gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId: surface.id })
  const snapshot = () => { const value = session.read(); if (value.model.kind !== 'course-v10') throw new Error('Expected GLX'); return { ...value, model: value.model } }
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  return { project, surface, session, gateway, runId, target, snapshot, call }
}
function applied(result: ToolResult): asserts result is Extract<ToolResult, { kind: 'document-operation' }> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  if (result.kind !== 'document-operation') throw new Error('Expected a committed result')
}

it('inserts one independent choice and continues from its ACK without reading the page', async () => {
  const h = await fixture(), before = h.snapshot()
  const result = await h.call('object.insert', { target: h.target, kind: 'choice', choice: {
    options: [{ text: '15%', correct: true }, { text: '20%' }], feedback: { success: '按总量计算。' },
  } })
  applied(result)
  expect(result.products).toHaveLength(1)
  expect(result.products![0]).toMatchObject({ operationIndex: 0, commit: 'committed' })
  const product = result.products![0], inserted = h.snapshot().model.project.instances[product.instanceId]
  expect(inserted.data).toMatchObject({ contractVersion: 3, correctOptionIds: expect.any(Array) })
  applied(await h.call('object.update', { target: product.target, properties: { label: '一题' } }))
  expect(h.snapshot().model.project.instances[product.instanceId].name).toBe('一题')
  expect(h.snapshot().model.project.rootIds).toEqual(before.model.project.rootIds)
  expect(h.snapshot().model.project.instances.neighbor).toEqual(before.model.project.instances.neighbor)
})

it('keeps the real overlap code in the public ACK instead of reporting ordinary authoring preservation', async () => {
  const h = await fixture()
  const manual = await h.call('object.insert', { target: h.target, kind: 'text', text: '已有内容', x: 0, y: 0, width: 1280, height: 720 })
  applied(manual)
  const before = h.snapshot(), oldId = manual.products![0].instanceId
  const result = await h.call('object.insert', { target: h.target, kind: 'choice', choice: {
    options: [{ text: '正确', correct: true }, { text: '其他' }],
  } })
  applied(result)
  expect(result.advisories).toContainEqual({ step: 1, code: 'insertion-overlap', message: expect.stringContaining('布局待修') })
  expect(h.snapshot().model.project.instances[oldId]).toEqual(before.model.project.instances[oldId])
})

it('recipe ACK exposes its separate prompt and interaction roots', async () => {
  const h = await fixture()
  const result = await h.call('surface.recipe', { target: h.target, recipeId: 'choice-feedback-v1', placement: 'current-page',
    slots: { ...recipeDefaults('choice-feedback-v1'), title: '总体节电率', question: '是多少？', options: '15%\n20%', correct: '1' } })
  applied(result)
  expect(result.products).toHaveLength(2)
  for (const product of result.products!) applied(await h.call('object.update', { target: product.target, properties: { label: 'ACK-' + product.instanceId } }))
})

it('reports the real public appearance field and batch item before any side effect', async () => {
  const h = await fixture(), before = h.snapshot()
  const result = await h.call('batch', { target: h.target, operations: [
    { name: 'object.insert', input: { kind: 'text', text: 'Never commit' } },
    { name: 'object.insert', input: { kind: 'table', table: { rows: [['a']] }, appearance: { headerFill: '#fff' } } },
  ] })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'error', data: { operationIndex: 1, tool: 'object.insert', phase: 'planning', commit: 'not_committed' } })
  expect(JSON.stringify(result)).toContain('appearance')
  expect(h.snapshot()).toEqual(before)
})

it('keeps unrelated human fields outside a new object ACK observation', async () => {
  const h = await fixture()
  const created = await h.call('object.insert', { target: h.target, kind: 'text', text: 'Original', x: 0, y: 0, width: 300, height: 60 })
  applied(created)
  const product = created.products![0], beforeHuman = h.snapshot()
  await h.session.execute({ documentId: h.session.documentId, epoch: beforeHuman.epoch, baseRevision: beforeHuman.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(beforeHuman.model.project,
      [{ type: 'frame.set', instanceId: product.instanceId, frame: { width: 300, height: 60, transform: [1, 0, 0, 1, 33, 27] } }]) } })
  applied(await h.call('object.update', { target: product.target, properties: { label: 'Renamed' } }))
  expect(h.snapshot().model.project.instances[product.instanceId].frame?.transform.slice(4)).toEqual([33, 27])
})

it('permits a local library closure and rejects a new root container under a page grant', async () => {
  const h = await fixture()
  const listing = await h.call('project.list', { project: h.target })
  expect(listing.kind, JSON.stringify(listing)).toBe('read')
  const current = h.snapshot(), file = componentProjectFiles(current.model.project, current.model.resources).find(value => value.kind === 'structure' && (
    value.target?.kind === 'container' && value.target.container.kind === 'surface' && value.target.container.surfaceId === h.surface.id
      || value.target?.kind === 'instance' && value.target.instanceId === h.surface.id))
  expect(file).toBeDefined()
  const inserted = await h.call('asset.use', { packageId: 'guoling.work.program', project: h.target, path: file!.path, placement: 'local' })
  applied(inserted)
  expect(inserted.affected.length).toBeGreaterThan(0)
  applied(await h.call('object.update', { target: inserted.affected[0], properties: { label: 'Local program' } }))
  const before = h.snapshot()
  const outside = await h.call('asset.use', { packageId: 'guoling.work.slide', project: h.target, path: file!.path, placement: 'root' })
  expect(outside, JSON.stringify(outside)).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.snapshot()).toEqual(before)
})

it('identifies author examples separately from actual business input without removing editable defaults', async () => {
  const h = await fixture()
  const result = await h.call('batch', { target: h.target, operations: [
    { name: 'object.insert', input: { kind: 'chart' } },
    { name: 'object.insert', input: { kind: 'formula' } },
    { name: 'object.insert', input: { kind: 'formula', text: 'a+b' } },
    { name: 'object.insert', input: { kind: 'text', text: '' } },
  ] })
  applied(result)
  expect(result.products?.map(value => value.contentOrigin)).toEqual(['authoring-example', 'authoring-example', 'provided', 'blank'])
  expect(result.advisories).toEqual(expect.arrayContaining([
    expect.objectContaining({ step: 1, inputField: 'chart' }), expect.objectContaining({ step: 2, inputField: 'text' }),
  ]))
  const before = h.snapshot()
  expect(await h.call('object.insert', { target: h.target, kind: 'formula', text: '' })).toMatchObject({ kind: 'error' })
  expect(h.snapshot()).toEqual(before)
})

it('resolves declared library references from observed handles and rejects unread destination identities', async () => {
  const asset: ComponentLibraryEntry = { schemaVersion: 2, id: 'reference-test', title: 'Reference test',
    definitions: { [TEXT_DEFINITION.id]: TEXT_DEFINITION, [FEEDBACK_DEFINITION.id]: FEEDBACK_DEFINITION },
    example: { rootIds: ['sample', 'feedback'], instances: {
      sample: { id: 'sample', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData('Sample'))) },
      feedback: { id: 'feedback', definitionId: FEEDBACK_DEFINITION.id, data: { stateKey: 'response', target: { kind: 'instance', instanceId: 'sample' }, correct: 'Good' } },
    } }, inputs: [{ instanceId: 'feedback', path: ['target'], role: 'target' }], assets: {}, resources: { assets: {}, components: {} } }
  const h = await fixture(asset), created = await h.call('object.insert', { target: h.target, kind: 'text', text: 'Observed destination' })
  applied(created)
  await h.call('project.list', { project: h.target })
  const path = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources).find(value => value.kind === 'structure'
    && value.target?.kind === 'container' && value.target.container.kind === 'surface' && value.target.container.surfaceId === h.surface.id)!.path
  const before = h.snapshot()
  expect(await h.call('asset.use', { packageId: asset.id, project: h.target, path, inputs: { target: { kind: 'instance', instanceId: 'neighbor' } } }))
    .toMatchObject({ kind: 'error', code: 'unobserved-reference', data: { inputField: 'inputs.target' } })
  expect(h.snapshot()).toEqual(before)
  const inserted = await h.call('asset.use', { packageId: asset.id, project: h.target, path,
    inputs: { target: { kind: 'instance', instanceId: created.products![0].target } } })
  applied(inserted)
  const copiedFeedback = Object.values(h.snapshot().model.project.instances).find(value => value.id !== 'feedback'
    && (value.data as { correct?: string }).correct === 'Good')!
  expect(copiedFeedback.data).toMatchObject({ target: { kind: 'instance', instanceId: created.products![0].instanceId } })
})
