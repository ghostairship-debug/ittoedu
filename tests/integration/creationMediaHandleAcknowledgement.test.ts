// @vitest-environment node
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { createCourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { prepareImageResource } from '../../src/main/workbench/admittedImageResource'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ToolResult } from '../../src/shared/workbench/tools'

function data<T>(result: ToolResult): T {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data as T
}

async function fixture(afterCommit?: (session: ReturnType<DocumentRegistry['get']>) => Promise<void>) {
  const driver = createCourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('Unused physical save') } } })
  const session = await registry.create({ kind: 'course-v10', project: createBlankCourseProjectV10('Image insertion'),
    resources: { assets: {}, components: {} } }, 'images.h5lesson')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { prepareImage: prepareImageResource,
    componentContent: {
      source: async () => { throw new Error('Unused file source') },
      apply: async input => {
        const result = await new ContentApplyService({
          session: { project: () => input.baseline.model.project, resources: () => input.baseline.model.resources,
            dispatch: async command => {
              input.assertActive()
              return session.execute({ documentId: session.documentId, epoch: input.baseline.epoch,
                baseRevision: session.read().revision, operationId: input.operationId, requestDigest: input.requestDigest,
                actor: input.actor, runId: input.runId, runLeaseId: input.runLeaseId, mutation: { type: 'command', command } })
            } },
          measure: async () => { throw new Error('Surface creation does not measure HTML') },
          compilation: { compile: async () => { throw new Error('Surface creation does not compile') } },
        }).apply(input.request)
        if (result.commit === 'committed') await afterCommit?.(session)
        return result
      },
    },
  })
  await gateway.beginRun({ runId: 'author', actor: 'agent', documents: [],
    fileAccess: { permission: 'workspace', workspaceRoot: 'D:/creation-media-fixture' } })
  await gateway.attachRunDocument('author', session.documentId, true, 'select')
  const target = await gateway.issueTarget('author', session.documentId, { kind: 'document' })
  let sequence = 0
  return { session, gateway, target,
    call: (name: string, input: unknown) => gateway.execute('author', String(++sequence), { name, input }) }
}

it('continues native authoring from page, state and object receipts without re-observing the document', async () => {
  const f = await fixture()
  try {
    type Page = { path: string; target: string; surfaceId: string; title: string }
    const opened = await f.gateway.completeOpenedDocument('author', { documentId: f.session.documentId, writable: true },
      { includeCourseSurfaces: true })
    const first = data<{ course: { surfaces: Page[] } }>(modelToolResult('file.create', { kind: 'read', data: opened })).course.surfaces[0]!
    expect(first).toMatchObject({ path: 'pages/01-第 1 页.json', target: expect.any(String) })
    const apply = async (input: unknown) =>
      data<{ commit: string; targets: Page[] }>(modelToolResult('project.apply', await f.call('project.apply', input)))
    const renamed = await apply({ path: first.path, intent: 'surface.title', title: 'Opening' })
    expect(renamed).toMatchObject({ commit: 'committed', targets: [{ path: 'pages/01-Opening.json', target: expect.any(String), surfaceId: first.surfaceId }] })
    expect(await f.call('object.insert', { target: renamed.targets[0]!.target, kind: 'text', text: 'Opening text' }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const added = await apply({ path: 'pages', intent: 'surface.add', kind: 'slide', title: 'New image page' })
    expect(added.commit).toBe('committed')
    const page = added.targets[0]!
    const grant = await f.gateway.prepareNativeDocument('author', { project: f.target, path: page.path })
    expect(grant.target).toMatchObject({ kind: 'course-surface', surfaceId: page.surfaceId })
    await f.gateway.beginRun({ runId: 'producer', actor: 'agent', delegatedBy: { runId: 'author', jobId: 'produce' }, delegatedDocument: grant,
      documents: [{ documentId: grant.documentId, writable: [grant.target] }] })
    const pageTarget = await f.gateway.issueTarget('producer', grant.documentId, grant.target)
    let step = 0
    const produce = async (name: string, input: unknown) => modelToolResult(name, await f.gateway.execute('producer', String(++step), { name, input }))
    const states = await produce('batch', { target: pageTarget, operations: [
      { name: 'presentation.update', input: { action: 'add', title: 'First outcome' } },
      { name: 'presentation.update', input: { action: 'add', title: 'Second outcome' } },
    ] })
    expect(states).toMatchObject({ kind: 'document-operation', result: { status: 'applied' }, states: [
      { operationIndex: 0, surfaceId: page.surfaceId, stateId: expect.any(String), title: 'First outcome', target: expect.any(String), pageTarget: expect.any(String) },
      { operationIndex: 1, surfaceId: page.surfaceId, stateId: expect.any(String), title: 'Second outcome', target: expect.any(String), pageTarget: expect.any(String) },
    ] })
    if (states.kind !== 'document-operation') throw new Error(JSON.stringify(states))
    const [firstState, nextState] = states.states!
    const beforeInvalid = f.session.read().revision
    expect(await produce('batch', { target: firstState!.target, operations: [
      { name: 'object.insert', input: { kind: 'text', text: 'Keep the batch atomic' } },
      { name: 'object.insert', input: { kind: 'shape', appearance: { fill: '#347d68' } } },
    ] })).toMatchObject({ kind: 'error', code: 'invalid-input', data: {
      operationIndex: 1, inputField: 'appearance.fill', commit: 'not_committed',
    } })
    expect(f.session.read().revision).toBe(beforeInvalid)
    const object = await produce('object.insert', { target: firstState!.target, kind: 'shape', label: 'Ticket',
      appearance: { fillColor: '#347d68', borderColor: '#18292a', borderWidth: 2 }, x: 32, y: 32, width: 120, height: 60 })
    if (object.kind !== 'document-operation') throw new Error(JSON.stringify(object))
    const ticket = object.products![0]!
    expect(await produce('object.update', { target: ticket.target, properties: { frame: { x: 60 } } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(await produce('interaction.update', { target: firstState!.pageTarget, change: { kind: 'add', rule: { name: 'Choose the other ending',
      enabled: true, trigger: { type: 'node.click', nodeId: ticket.instanceId }, conditions: [],
      actions: [{ start: 'after-previous', delayMs: 0, action: { type: 'presentation.set', stateId: nextState!.stateId } }] } } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const bytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#347d68' } }).png().toBuffer()
    const resource = await f.gateway.provideImage('producer', f.session.documentId, { bytes, filename: 'ready.png', mimeType: 'image/png' })
    expect(await produce('media.insert', { target: nextState!.target, resource, fit: 'contain' }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const current = f.session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected V10')
    const surface = componentSurfaces(current.model.project).find(item => item.title === 'New image page')!
    expect(surface.presentation?.states).toMatchObject([
      { id: firstState!.stateId, overrides: { [ticket.instanceId]: { frame: { transform: [1, 0, 0, 1, 60, 32] } } } },
      { id: nextState!.stateId },
    ])
    expect(Object.keys(current.model.resources.assets)).toHaveLength(1)
  } finally { await f.gateway.stop('producer'); await f.gateway.stop('author') }
})

it('keeps the original page receipt and refuses to overwrite a human rename just after the append', async () => {
  const f = await fixture(async session => {
    const current: DocumentSnapshot = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected V10')
    const page = componentSurfaces(current.model.project).find(item => item.title === 'New page')!
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(current.model.project,
        [{ type: 'surface.title.set', surfaceId: page.id, title: 'Human rename' }]) } })).toMatchObject({ status: 'applied' })
  })
  try {
    const added = data<{ commit: string; targets: { path: string; target: string; surfaceId: string; title: string }[] }>(
      await f.call('project.apply', { path: 'pages', intent: 'surface.add', kind: 'slide', title: 'New page' }))
    expect(added).toMatchObject({ commit: 'committed', targets: [{ path: 'pages/02-New page.json', title: 'New page', target: expect.any(String) }] })
    const page = added.targets[0]!
    expect(await f.call('project.apply', { path: page.path, intent: 'surface.title', title: 'Overwritten' }))
      .toMatchObject({ kind: 'read', data: { commit: 'not_committed', receipt: { status: 'conflict' } } })
    const current = f.session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected V10')
    expect(componentSurfaces(current.model.project).find(item => item.id === page.surfaceId)?.title).toBe('Human rename')
  } finally { await f.gateway.stop('author') }
})
