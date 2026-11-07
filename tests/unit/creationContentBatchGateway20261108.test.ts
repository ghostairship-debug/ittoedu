// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import type { ContentApplyResult } from '../../src/core/contentApply/planning/types'
import type { HtmlAssembly } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import type { ComponentProjectFileBatchItem, ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { DocumentToolGateway, type DocumentToolGatewayOptions } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { testContainerInstance } from '../helpers/glxWorkFixture'

function data(result: ToolResult): Record<string, any> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected a content receipt')
  return result.data as Record<string, any>
}

async function fixture(scope: 'page' | 'document' = 'page') {
  const project = createBlankCourseProjectV10('Gateway content batch'), surface = testContainerInstance(project, 0)
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const id of ['a', 'b', 'c']) project.instances[id] = { id, definitionId: TEXT_DEFINITION.id,
    data: JSON.parse(JSON.stringify(createTextComponentData(id))), style: { color: '#000000' } }
  surface.childIds = ['a', 'b', 'c']
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'gateway-batch.glx')
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const measure = vi.fn(async (request: HtmlDesignMeasurementRequest): Promise<HtmlAssembly> => {
    const style = { 'font-size': '28px', 'font-family': 'Arial', color: '#123456', 'line-height': '36px' }
    return { viewport: request.viewport, source: { html: request.html }, diagnostics: [], root: { kind: 'group', label: 'Page', sourcePath: [],
      frame: { ...request.viewport, transform: [1, 0, 0, 1, 0, 0] }, style: {}, pseudoElements: {}, decorations: [], sourceRegions: [],
      children: [{ kind: 'text', label: 'First draft', sourcePath: [0], frame: { width: 400, height: 60, transform: [1, 0, 0, 1, 30, 30] },
        style, pseudoElements: {}, children: [], decorations: [], sourceRegions: [], content: { kind: 'element', tagName: 'h1', attributes: {},
          style, pseudoElements: {}, children: [{ kind: 'text', text: 'First draft' }] } }] } }
  })
  const plan = vi.fn<NonNullable<NonNullable<DocumentToolGatewayOptions['componentContent']>['plan']>>(async (input, options) =>
    new ContentApplyService({ compilation, measure, session: { project: () => input.baseline.model.project,
      resources: () => input.baseline.model.resources, async dispatch() { throw new Error('An item must not dispatch') } } }).plan(input.request, undefined, options))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    plan, async apply() { throw new Error('Expected the final Gateway batch writer') },
    async source() { throw new Error('No external file requested') },
  } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId,
    writable: scope === 'document' ? [{ kind: 'document' }] : [{ kind: 'course-surface', surfaceId: surface.id }] }] })
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const paths = Object.fromEntries(componentProjectFiles(project, snapshot().model.resources).flatMap(file =>
    file.kind === 'style' && file.target?.kind === 'instance' ? [[file.target.instanceId, file.path]] : []))
  return { project, surface, driver, session, gateway, runId, call, snapshot, paths, plan, measure }
}

it('commits usable local siblings under a page grant and later repairs only the failed middle item', async () => {
  const h = await fixture(), target = await h.gateway.issueTarget(h.runId, h.session.documentId, { kind: 'course-surface', surfaceId: h.surface.id })
  await h.call('project.list', { project: target, limit: 1000 })
  const original = h.snapshot()
  const first = data(await h.call('project.apply', { project: target, operations: [
    { path: h.paths.a, content: '{"color":"#ff0000"}' }, { path: h.paths.b, content: '[]' }, { path: h.paths.c, content: '{"color":"#0000ff"}' },
  ] }))
  expect(first).toMatchObject({ commit: 'committed', usability: 'partial', operations: [
    { kind: 'read', data: { operationIndex: 0, commit: 'committed' } },
    { kind: 'error', data: { operationIndex: 1, commit: 'not_committed' } },
    { kind: 'read', data: { operationIndex: 2, commit: 'committed' } },
  ] })
  expect(h.snapshot().undoDepth).toBe(original.undoDepth + 1)
  expect(['a', 'b', 'c'].map(id => h.snapshot().model.project.instances[id].style)).toEqual([
    { color: '#ff0000' }, { color: '#000000' }, { color: '#0000ff' },
  ])
  expect(h.plan).toHaveBeenCalledTimes(2)
  const repaired = data(await h.call('project.apply', { project: target, operations: [{ path: h.paths.b, content: '{"color":"#00ff00"}' }] }))
  expect(repaired).toMatchObject({ commit: 'committed', operations: [{ kind: 'read', data: { operationIndex: 0, path: h.paths.b, commit: 'committed' } }] })
  expect(h.plan).toHaveBeenCalledTimes(3)
  expect(h.snapshot().undoDepth).toBe(original.undoDepth + 2)
  expect(['a', 'b', 'c'].map(id => h.snapshot().model.project.instances[id].style)).toEqual([
    { color: '#ff0000' }, { color: '#00ff00' }, { color: '#0000ff' },
  ])
})

it('returns every item as not committed with no identities or History after a required middle failure', async () => {
  const h = await fixture('document'), before = h.snapshot()
  // required belongs to the internal candidate owner; the public file batch does not expose it.
  const owner = h.gateway as unknown as { applyComponentContentBatch(runId: string, operationId: string, digest: string,
    items: ComponentProjectFileBatchItem[]): Promise<ContentApplyResult[]> }
  const items: ComponentProjectFileBatchItem[] = [
    { baseline: before, request: { intent: 'canonical', edits: [{ type: 'instance.insert', container: { kind: 'instance', instanceId: h.surface.id },
      index: 3, instances: [{ id: 'candidate-only', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData('Candidate'))) }], rootIds: ['candidate-only'] }] } },
    { baseline: before, required: true, request: { intent: 'canonical', edits: [{ type: 'data.set', instanceId: 'missing', path: [], value: {} }] } },
    { baseline: before, request: { intent: 'canonical', edits: [{ type: 'style.set', instanceId: 'c', path: [], value: { color: '#0000ff' } }] } },
  ]
  const results = await owner.applyComponentContentBatch(h.runId, randomUUID(), 'required-middle', items)
  expect(results).toHaveLength(items.length)
  expect(results.every(result => result.commit === 'not_committed' && result.insertedIds.length === 0 && !result.receipt)).toBe(true)
  expect(results.map(result => result.input)).toEqual(items.map(item => item.request))
  expect(results.every(result => result.diagnostics.some(diagnostic => diagnostic.code === 'required-operation-failed'))).toBe(true)
  expect(h.plan).toHaveBeenCalledTimes(2)
  expect(h.snapshot()).toEqual(before)
})

it('accepts a whole-document surface.add with its first draft without a prior target', async () => {
  const h = await fixture('document'), before = h.snapshot()
  const result = data(await h.call('project.apply', { path: 'pages', intent: 'surface.add', kind: 'slide', title: 'New page', content: '<h1>First draft</h1>' }))
  expect(result, JSON.stringify(result)).toMatchObject({ commit: 'committed', receipt: { status: 'applied' } })
  const changed = h.snapshot(), newId = changed.model.project.rootIds.find(id => !before.model.project.rootIds.includes(id))!
  expect(changed.model.project.instances[newId]).toMatchObject({ name: 'New page', childIds: [expect.any(String)] })
  expect(JSON.stringify(changed.model.project.instances[changed.model.project.instances[newId].childIds![0]].data)).toContain('First draft')
  expect(h.measure).toHaveBeenCalledTimes(1)
  expect(changed.undoDepth).toBe(before.undoDepth + 1)
})

it('accepts a whole-document program.set that establishes its initial owner without a prior target', async () => {
  const h = await fixture('document'), before = h.snapshot()
  const html = '<main>Program body</main>'
  const result = data(await h.call('project.apply', { path: 'entry.html', intent: 'program.set', content: html }))
  expect(result, JSON.stringify(result)).toMatchObject({ commit: 'committed', receipt: { status: 'applied' }, insertedIds: [expect.any(String)] })
  const changed = h.snapshot(), entry = changed.model.project.entry!.rootInstanceId
  expect(changed.model.project.instances[entry].data).toMatchObject({ html })
  expect(changed.model.project.instances[h.surface.id]).toEqual(before.model.project.instances[h.surface.id])
  expect(changed.undoDepth).toBe(before.undoDepth + 1)
})
