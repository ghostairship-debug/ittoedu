// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import type { HtmlAssembly } from '../../src/core/contentApply/assembly/htmlAssembly'
import { parseContentObjectSource } from '../../src/core/contentApply/planning/objectSource'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { DocumentToolGateway, type DocumentToolGatewayOptions } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { planContentApply } from '../../src/main/workbench/contentApply/application/plan'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import type { ComponentContainer, ComponentFrame } from '../../src/shared/contracts/component-platform'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const original = JSON.parse(readFileSync(new URL('../fixtures/contentInsertionBounds20261110.json', import.meta.url), 'utf8')) as {
  pageNames: string[]; pages: Array<{ operation: { path: string; intent: 'insert'; content: string }; frame: ComponentFrame }>
}
const code = 'insertion-container-overflow'
const frame = (width: number, height: number, x = 0, y = 0): ComponentFrame => ({ width, height, transform: [1, 0, 0, 1, x, y] })
function data(result: ToolResult): Record<string, any> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected a content ACK')
  return result.data as Record<string, any>
}

async function fixture(measured: ComponentFrame) {
  const project = createBlankCourseProjectV10('Measured insertion boundary'), first = structuredClone(project.instances[project.rootIds[0]])
  project.instances = {}; project.rootIds = original.pageNames.map((name, index) => {
    const id = `page-${index + 1}`; project.instances[id] = { ...structuredClone(first), id, name, childIds: [] }; return id
  })
  project.entry = { rootInstanceId: project.rootIds[0] }
  const append = vi.fn(async () => {}), driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: value => value.path, persistence: { append, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'insertion-bounds.glx')
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  // Original ACK geometry is injected passively; this is not a new browser measurement or visual claim.
  const measure = vi.fn(async (request: HtmlDesignMeasurementRequest): Promise<HtmlAssembly> => ({
    viewport: request.viewport, source: { html: request.html }, diagnostics: [], root: {
      kind: 'group', label: 'Measured original root', sourcePath: [], frame: structuredClone(measured),
      style: {}, pseudoElements: {}, decorations: [], sourceRegions: [], children: [{
        kind: 'text', label: 'Original geometry fixture', sourcePath: [0], frame: frame(400, 40, 20, 20),
        style: {}, pseudoElements: {}, decorations: [], sourceRegions: [], children: [],
        content: { kind: 'element', tagName: 'p', attributes: {}, style: {}, pseudoElements: {},
          children: [{ kind: 'text', text: 'Original geometry fixture' }] },
      }],
    },
  }))
  const plan = vi.fn<NonNullable<NonNullable<DocumentToolGatewayOptions['componentContent']>['plan']>>(async (input, options) =>
    new ContentApplyService({ compilation, measure, session: { project: () => input.baseline.model.project,
      resources: () => input.baseline.model.resources, async dispatch() { throw new Error('Batch items cannot dispatch') } } }).plan(input.request, undefined, options))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: { plan,
    async apply() { throw new Error('Use the canonical Gateway batch writer') }, async source() { throw new Error('No external source') } } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  const commits: unknown[] = [], off = session.subscribeCommits(commit => commits.push(commit))
  return { call, plan, measure, commits, read: () => session.read() as ComponentProjectSnapshot,
    close: async () => { off(); await gateway.stop(runId) } }
}

it.each(original.pages)('reports the original $operation.path measured frame as partial and commits it unchanged', async page => {
  const h = await fixture(page.frame)
  try {
    data(await h.call('project.read', { path: page.operation.path, full: true }))
    const before = h.read(), result = data(await h.call('project.apply', { operations: [page.operation] }))
    expect(result).toMatchObject({ commit: 'committed', usability: 'partial', receipt: { status: 'applied' } })
    expect(result.operations[0].data).toMatchObject({ commit: 'committed', usability: 'partial', frame: page.frame })
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ level: 'warning', code, repairable: true, operationIndex: 0 }))
    const changed = h.read(), pageNumber = Number(page.operation.path.slice(6, 8)), root = changed.model.project.instances[`page-${pageNumber}`]
    expect(changed.model.project.instances[root.childIds![0]].frame).toEqual(page.frame)
    expect(changed.model.project.instances['page-1']).toEqual(before.model.project.instances['page-1'])
    expect(changed.model.resources).toEqual(before.model.resources)
    expect(changed.revision).toBe(before.revision + 1); expect(changed.undoDepth).toBe(before.undoDepth + 1)
    expect(h.commits).toHaveLength(1); expect(h.measure).toHaveBeenCalledTimes(1)
    const request = h.plan.mock.calls[0][0].request
    expect(request).toMatchObject({ intent: 'insert', target: { kind: 'container' }, source: { kind: 'html' } })
    expect(request).not.toHaveProperty('region')
  } finally { await h.close() }
})

function planned(kind: 'slide' | 'flow' | 'spatial', measured: ComponentFrame, alias: 'instance' | 'surface' = 'instance', region?: ComponentFrame) {
  const project = createBlankCourseProjectV10('Local frame boundary'), surface = testContainerInstance(project, 0)
  surface.container.kind = kind; surface.container.designSize = { width: 1280, height: 720 }
  // The container's parent/world position is not the child's local coordinate system.
  surface.frame = frame(1280, 720, 2000, 3000)
  const target: ComponentContainer = alias === 'instance' ? { kind: 'instance', instanceId: surface.id } : { kind: 'surface', surfaceId: surface.id }
  const plan = planContentApply({ project, preserveLayout: true, createId: () => 'inserted', request: { intent: 'insert',
    target: { kind: 'container', container: target }, ...(region ? { region } : {}),
    source: parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.text', inputs: { text: 'Position retained' }, frame: measured }] }) } })
  return { project, plan, changed: applyComponentOperation(project, plan.command) }
}

it.each(['instance', 'surface'] as const)('checks slide-local coordinates for the %s container alias without moving the author frame', alias => {
  const inside = planned('slide', frame(1280, 720), alias)
  expect(inside.plan.usability).toBe('usable'); expect(inside.plan.diagnostics).toEqual([])
  const outside = planned('slide', frame(40, 40, -6, 10), alias)
  expect(outside.plan.usability).toBe('partial')
  expect(outside.plan.diagnostics).toEqual([expect.objectContaining({ level: 'warning', code })])
  expect(outside.changed.instances.inserted.frame).toEqual(frame(40, 40, -6, 10))
  expect(outside.changed.instances[outside.project.rootIds[0]].frame).toEqual(frame(1280, 720, 2000, 3000))
})

it.each(['flow', 'spatial'] as const)('does not impose slide bounds on %s content', kind => {
  const h = planned(kind, frame(1280, 943.5))
  expect(h.plan.usability).toBe('usable'); expect(h.plan.diagnostics).toEqual([])
})

it('does not duplicate the existing explicit-region warning or resize its retained frame', () => {
  const h = planned('slide', frame(100, 60), 'instance', frame(80, 40, 1250, 700))
  expect(h.plan.diagnostics.filter(item => item.code === code)).toHaveLength(1)
  expect(h.plan.diagnostics.filter(item => item.code === 'content-region-overflow')).toHaveLength(1)
  expect(h.plan.usability).toBe('partial')
  expect(h.changed.instances.inserted.frame).toEqual(frame(100, 60, 1250, 700))
})
