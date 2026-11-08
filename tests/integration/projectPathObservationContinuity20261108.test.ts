// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles, type ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { await Promise.allSettled(cleanups.splice(0).map(cleanup => cleanup())) })
const applied = (result: ToolResult) => expect(result, JSON.stringify(result))
  .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })

async function fixture() {
  const project = createBlankCourseProjectV10('Observed page continuity')
  const first = testContainerInstance(project, 0)
  first.name = 'Human page'; first.childIds = ['human-object']
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  project.instances['human-object'] = { id: 'human-object', definitionId: WEB_DEFINITION.id, name: 'Human label',
    data: { html: '<p>Preserve the human body</p>' }, style: { opacity: 0.7 },
    frame: { width: 280, height: 100, transform: [1, 0, 0, 1, 30, 80] } }
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No disk Save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'observed.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async source() { throw new Error('No external source requested') },
    apply: input => new ContentApplyService({
      session: { project: () => input.baseline.model.project, resources: () => input.baseline.model.resources,
        dispatch: async command => {
          input.assertActive()
          const current = await session.drain()
          input.assertActive()
          return session.execute({ documentId: current.documentId, epoch: input.baseline.epoch, baseRevision: current.revision,
            operationId: input.operationId, requestDigest: input.requestDigest, actor: input.actor, runId: input.runId,
            runLeaseId: input.runLeaseId, mutation: { type: 'command', command } })
        } },
      async measure() { throw new Error('Empty native pages need no HTML measurement') },
      compilation: { async compile() { throw new Error('Empty native pages need no source compilation') } },
    }).apply(input.request),
  } })
  const runs = new Set(['agent'])
  await gateway.beginRun({ runId: 'agent', actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  cleanups.push(async () => { await Promise.allSettled([...runs].map(runId => gateway.stop(runId))) })
  const snapshot = () => registry.get(session.documentId).read() as ComponentProjectSnapshot
  const call = (name: string, input: Record<string, unknown>, runId = 'agent') => gateway.execute(runId, randomUUID(), { name, input })
  expect(await call('project.list', {})).toMatchObject({ kind: 'read' })
  const added = await call('project.apply', { path: 'pages', intent: 'surface.add', pages: [
    { kind: 'slide', title: 'Second page' },
    { kind: 'slide', title: 'Third page' },
  ] })
  expect(added, JSON.stringify(added)).toMatchObject({ kind: 'read', data: { commit: 'committed', targets: [{ title: 'Second page' }, { title: 'Third page' }] } })
  const targets = (added as { kind: 'read'; data: { targets: Array<{ surfaceId: string; path: string }> } }).data.targets
  const firstPagePath = componentProjectFiles(snapshot().model.project, snapshot().model.resources)
    .find(file => file.kind === 'structure' && file.target?.kind === 'container'
      && file.target.container.kind === 'surface' && file.target.container.surfaceId === first.id)!.path
  const listFirstPageOnly = async () => {
    const files = componentProjectFiles(snapshot().model.project, snapshot().model.resources)
    const limit = files.findIndex(file => file.path === targets[0]!.path)
    expect(limit).toBeGreaterThan(0)
    const result = await call('project.list', { offset: 0, limit })
    expect(result).toMatchObject({ kind: 'read', data: { nextOffset: expect.any(Number) } })
    const listed = (result as { kind: 'read'; data: { files: Array<{ path: string }> } }).data.files
    expect(listed.some(file => file.path === firstPagePath)).toBe(true)
    expect(listed.some(file => targets.some(target => file.path === target.path))).toBe(false)
  }
  const human = async (edits: ComponentEdit[]) => {
    const current = snapshot()
    const result = await registry.get(session.documentId).execute({ documentId: current.documentId, epoch: current.epoch,
      baseRevision: current.revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: captureComponentOperation(current.model.project, edits) } })
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied' })
  }
  const insert = (path: string, text: string, runId = 'agent') => call('object.insert', { target: path, kind: 'text', text }, runId)
  return { snapshot, call, targets, listFirstPageOnly, human, insert }
}

it('keeps surface.add ACK page paths through unrelated human geometry changes and a partial fresh directory listing', async () => {
  const h = await fixture(), original = h.snapshot().model.project.instances['human-object']!
  await h.human([{ type: 'instance.patch', instanceId: original.id, patch: { name: 'Human retained rename' } },
    { type: 'frame.set', instanceId: original.id, frame: { ...original.frame!, transform: [1, 0, 0, 1, 34, 83] } }])
  await h.human([{ type: 'frame.set', instanceId: original.id, frame: original.frame! }])
  const before = h.snapshot()
  await h.listFirstPageOnly()
  for (const [index, target] of h.targets.entries()) applied(await h.insert(target.path, 'Native title ' + index))
  const after = h.snapshot()
  expect(after.model.project.instances['human-object']).toEqual({ ...original, name: 'Human retained rename' })
  expect(after.model.project.instances[before.model.project.rootIds[0]!]).toEqual(before.model.project.instances[before.model.project.rootIds[0]!])
  expect(after.undoDepth).toBe(before.undoDepth + 2)
  for (const target of h.targets) expect(after.model.project.instances[target.surfaceId]!.childIds!.length)
    .toBe(before.model.project.instances[target.surfaceId]!.childIds!.length + 1)
  // Keep the identity boundary in this same real case: unreturned old paths
  // cannot switch to a new page merely because its display path is identical.
  const [second, third] = h.targets
  await h.human([{ type: 'surface.remove', surfaceId: third!.surfaceId }, { type: 'surface.remove', surfaceId: second!.surfaceId },
    { type: 'surface.insert', index: 1, surface: { id: 'replacement-page', kind: 'slide', title: 'Second page', childIds: [] } }])
  await h.listFirstPageOnly()
  const replaced = h.snapshot()
  for (const target of h.targets) expect(await h.insert(target.path, 'Must not write an unobserved replacement'))
    .toMatchObject({ kind: 'error' })
  expect(h.snapshot()).toEqual(replaced)
  const fresh = await h.call('project.read', { path: second!.path, refresh: true })
  expect(fresh).toMatchObject({ kind: 'read', data: { target: expect.any(String) } })
  const target = (fresh as { kind: 'read'; data: { target: string } }).data.target
  applied(await h.call('object.insert', { target, kind: 'text', text: 'Explicitly observed replacement' }))
  expect(h.snapshot().model.project.instances['replacement-page']!.childIds).toHaveLength(1)
})
