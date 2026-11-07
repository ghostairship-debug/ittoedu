// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ComponentProjectFileCoordinator, type ComponentProjectSnapshot, type ComponentProjectFileBatchItem } from '../../src/core/projectFiles/componentPlatform/coordinator'
import type { ContentApplyResult } from '../../src/core/contentApply/planning/types'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { projectFileRegistration } from '../../src/core/tools/ProjectFileTools'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { testContainerInstance } from '../helpers/glxWorkFixture'

function data(result: ToolResult): Record<string, any> {
  expect(result).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected batch receipt')
  return result.data as Record<string, any>
}

async function fixture(unknown = false) {
  const project = createBlankCourseProjectV10('Batch receipt')
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  for (const id of ['a', 'b', 'c']) project.instances[id] = {
    id, definitionId: WEB_DEFINITION.id, data: { html: `<p>${id}</p>` }, style: { color: '#000000' },
  }
  testContainerInstance(project, 0).childIds = ['a', 'b', 'c']
  const session = await DocumentSession.create({ documentId: 'batch-document', epoch: 'batch-epoch',
    binding: { kind: 'untitled', suggestedName: 'batch.glx' },
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } }, new CourseV10Driver(),
  { async append() {}, async save() { throw new Error('No save requested') } })
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const applyBatch = vi.fn(async (_run: string, operationId: string, requestDigest: string, items: ComponentProjectFileBatchItem[]): Promise<ContentApplyResult[]> => {
    const before = snapshot()
    const edits = items.flatMap(item => {
      if (item.request.intent !== 'canonical') throw new Error('Fixture uses canonical style preparation')
      return item.request.edits
    })
    const receipt = await session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      actor: 'agent', operationId, requestDigest, mutation: { type: 'command', command: captureComponentOperation(before.model.project, edits) } })
    return items.map(item => ({ input: item.request, commit: unknown ? 'unknown' : 'committed', usability: unknown ? 'unverified' : 'usable',
      delivery: 'not_requested', insertedIds: [], diagnostics: unknown ? [{ level: 'error', code: 'content-dispatch-failed', message: 'Lost reply' }] : [],
      ...(unknown ? {} : { receipt }) }))
  })
  const coordinator = new ComponentProjectFileCoordinator({ async document() { return snapshot() },
    async apply() { throw new Error('Batch owner expected') }, applyBatch,
    async source() { throw new Error('No external source requested') } })
  const paths = Object.fromEntries(componentProjectFiles(project, snapshot().model.resources).flatMap(file =>
    file.kind === 'style' && file.target?.kind === 'instance' ? [[file.target.instanceId, file.path]] : []))
  const execute = async (operationId: string, operations: object[]) => coordinator.execute('run', operationId, operationId, 'project.apply', { operations })
  return { snapshot, paths, execute, applyBatch }
}

it('keeps committed siblings identifiable and repairs only the failed content item in a later transaction', async () => {
  const h = await fixture()
  const first = data(await h.execute('original', [
    { path: h.paths.a, content: '{"color":"#ff0000"}' },
    { path: h.paths.b, content: '[]' },
    { path: h.paths.c, content: '{"color":"#0000ff"}' },
  ]))
  expect(first).toMatchObject({ commit: 'committed', usability: 'partial', operationId: 'original', operations: [
    { kind: 'read', data: { commit: 'committed', operationIndex: 0, operationId: 'original', path: h.paths.a, phase: 'commit' } },
    { kind: 'error', data: { commit: 'not_committed', operationIndex: 1, tool: 'project.apply', path: h.paths.b,
      inputField: 'content', phase: 'preparation', repair: { kind: 'input' } } },
    { kind: 'read', data: { commit: 'committed', operationIndex: 2, path: h.paths.c } },
  ] })
  expect(first.operations[1].data.repair).not.toHaveProperty('read')
  expect(first.diagnostics[0]).toMatchObject({ operationIndex: 1, tool: 'project.apply', path: h.paths.b, inputField: 'content', phase: 'preparation' })
  expect(h.snapshot()).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(h.snapshot().model.project.instances.a.style).toEqual({ color: '#ff0000' })
  expect(h.snapshot().model.project.instances.b.style).toEqual({ color: '#000000' })
  expect(h.snapshot().model.project.instances.c.style).toEqual({ color: '#0000ff' })
  const repaired = data(await h.execute('repair-only-b', [{ path: h.paths.b, content: '{"color":"#00ff00"}' }]))
  expect(repaired.operations).toHaveLength(1)
  expect(h.applyBatch.mock.calls[1][3]).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ revision: 2, undoDepth: 2 })
  expect(h.snapshot().model.project.instances.a.style).toEqual({ color: '#ff0000' })
  expect(h.snapshot().model.project.instances.b.style).toEqual({ color: '#00ff00' })
  expect(h.snapshot().model.project.instances.c.style).toEqual({ color: '#0000ff' })
})

it('preserves the original operation identity for every unknown item without replaying a lost reply', async () => {
  const h = await fixture(true)
  const raw = await h.execute('lost-reply', [{ path: h.paths.a, content: '{"color":"#ff0000"}' },
    { path: h.paths.c, content: '{"color":"#0000ff"}' }])
  const result = data(modelToolResult('project.apply', raw))
  expect(result).toMatchObject({ commit: 'unknown', operationId: 'lost-reply', operations: [
    { data: { commit: 'unknown', operationIndex: 0, operationId: 'lost-reply', path: h.paths.a, phase: 'settlement' } },
    { data: { commit: 'unknown', operationIndex: 1, operationId: 'lost-reply', path: h.paths.c, phase: 'settlement' } },
  ] })
  expect(result.operations[0].data.repair.read).toHaveLength(1)
  expect(result.operations[0].data.repair.read[0].input.path).toBe(h.paths.a)
  expect(result.operations[0].data.repair.next).toContain('不重新应用')
  expect(h.applyBatch).toHaveBeenCalledTimes(1)
  expect(h.snapshot()).toMatchObject({ revision: 1, undoDepth: 1 })
})

it('keeps each retained item operationId after removing its repeated common receipt', () => {
  const receipt = { status: 'applied', operationId: 'retained', documentId: 'document', beforeRevision: 0, revision: 1, persistence: 'recoverable' }
  const raw = { kind: 'read', data: { commit: 'committed', receipt, operations: [
    { kind: 'read', data: { commit: 'committed', receipt, operationIndex: 0, path: 'a.style.json' } },
  ] } } as ToolResult
  const before = structuredClone(raw), result = data(modelToolResult('project.apply', raw))
  expect(result.operations[0].data).toMatchObject({ operationId: 'retained', operationIndex: 0, path: 'a.style.json', commit: 'committed' })
  expect(result.operations[0].data).not.toHaveProperty('receipt')
  expect(raw).toEqual(before)
})

it.each(['course-instance', 'course-surface'] as const)('offers project.apply to an authorized %s scope', kind => {
  const registration = projectFileRegistration('project.apply')!
  expect(registration.supports({ componentContent: true, scopes: [{ kind: 'course-v10', writableTargetKinds: [kind], wholeDocumentWritable: false }] })).toBe(true)
  expect(registration.supports({ componentContent: true, scopes: [{ kind: 'course-v10', writableTargetKinds: [], wholeDocumentWritable: false }] })).toBe(false)
})
