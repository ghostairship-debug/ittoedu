// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { formalCreationReviewContent } from '../../src/core/tools/creationReviewScope'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { WEB_DEFINITION } from '../../src/components/web/data'
import type { ComponentEdit, ComponentFrame, JsonValue } from '../../src/shared/contracts/component-platform'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'

const gateways: DocumentToolGateway[] = []
afterEach(async () => { for (const gateway of gateways.splice(0)) await gateway.stop('parent') })
const encode = (text: string) => new TextEncoder().encode(text)
const frame: ComponentFrame = { width: 300, height: 100, transform: [1, 0, 0, 1, 30, 40] }
const sourceText = 'export default { mount({root,scope}) { root.textContent = JSON.stringify(scope.target({kind:"instance",instanceId:"b-content"}).read()); return {update(){},dispose(){}}; } };'

/** Real Gateway, serial Session, component commands and History. Persistence is
 * recorded in memory; no model, file materialization, renderer or save is used. */
async function fixture(customSource = false) {
  const project = createBlankCourseProjectV10('Formal review boundaries')
  const first = testContainerInstance(project, 0), a = first.id
  const ownerId = 'shared-lesson-source'
  project.definitions.shared = customSource
    ? { id: 'shared', role: 'content', title: 'Shared explanation',
      implementation: { kind: 'source', language: 'javascript', workspace: { ownerId, entry: 'main.js' } } }
    : { ...TEXT_DEFINITION, id: 'shared', title: 'Shared explanation' }
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances['a-content'] = { id: 'a-content', definitionId: 'shared', data: createTextComponentData('First lesson') as unknown as JsonValue, frame }
  project.instances['b-content'] = { id: 'b-content', definitionId: 'shared', data: createTextComponentData('Second lesson') as unknown as JsonValue, frame }
  project.instances['global-note'] = { id: 'global-note', definitionId: WEB_DEFINITION.id,
    data: { html: '<p>Shared author note</p>' }, frame }
  first.childIds = ['a-content']
  appendRootContainers(project, { id: 'b', kind: 'slide', title: 'Second', childIds: ['b-content'],
    designSize: { width: 1280, height: 720 } })
  project.global.overlay = ['global-note']
  project.theme = { css: '.lesson { color: #123456; }' }

  const driver = new CourseV10Driver(), journal: unknown[] = []
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append(state) { journal.push(structuredClone(state)) }, async save() { throw new Error('No save is admitted') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: customSource ? {
    [ownerId]: { 'main.js': encode(sourceText), 'opaque.bin': Uint8Array.of(255, 0, 254) },
  } : {} } }, 'formal-review.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  gateways.push(gateway)
  await gateway.beginRun({ runId: 'parent', actor: 'agent',
    documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const snapshot = (): ComponentProjectSnapshot => {
    const current = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected formal V10 project')
    return current as ComponentProjectSnapshot
  }
  const contexts = new Map([['pages/first.html', { documentId: session.documentId, epoch: snapshot().epoch,
    target: { kind: 'container', container: { kind: 'surface', surfaceId: a } } }]])
  let serial = 0
  const command = (edits: ComponentEdit[]) => {
    const before = snapshot()
    return session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      actor: 'human', operationId: 'human-command-' + ++serial,
      mutation: { type: 'command', command: captureComponentOperation(before.model.project, edits) } })
  }
  const history = (type: 'undo' | 'redo') => {
    const before = snapshot()
    return session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      actor: 'human', operationId: 'human-history-' + ++serial, mutation: { type } })
  }
  const updateFirst = async (callId: string) => {
    const target = await gateway.issueTarget('parent', session.documentId,
      { kind: 'course-instance', surfaceId: a, instanceId: 'a-content' })
    return gateway.execute('parent', callId, { name: 'object.update', input: { target, properties: { frame: { width: 360 } } } })
  }
  return { a, ownerId, gateway, session, snapshot, contexts, journal, command, history, updateFirst }
}

it('keeps the reviewed page and shared inputs read-only while another page and a new page remain writable', async () => {
  const h = await fixture(), before = h.snapshot(), entries = h.journal.length
  const held = await h.gateway.holdCreationReview('parent', 'candidate-a', h.contexts)
  expect(held).toHaveLength(1)
  expect(held[0]).toMatchObject({ context: { storage: 'document', path: 'pages/first.html', revision: before.revision },
    sources: [], snapshot: { documentId: before.documentId, epoch: before.epoch, revision: before.revision } })
  expect(h.journal).toHaveLength(entries)
  expect(formalCreationReviewContent(before.model, h.a).workspaceSources).toEqual([])
  expect(await h.updateFirst('blocked-author-write')).toMatchObject({ kind: 'document-operation',
    result: { status: 'denied', code: 'creation-review-pending' } })

  const attempts: ComponentEdit[][] = [
    [{ type: 'data.set', instanceId: 'global-note', path: ['html'], value: '<p>Changed shared note</p>' }],
    [{ type: 'project.theme.set', theme: { css: '.lesson { color: red; }' } }],
    [{ type: 'definition.set', definition: { ...before.model.project.definitions.shared!, title: 'Changed shared implementation' } }],
  ]
  for (const edits of attempts) {
    expect(await h.command(edits)).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
    expect(h.snapshot()).toEqual(before)
    expect(h.journal).toHaveLength(entries)
  }

  expect(await h.command([
    { type: 'data.set', instanceId: 'b-content', path: ['content'], value: createTextComponentData('Second lesson completed').content as unknown as JsonValue },
    { type: 'surface.insert', surface: { id: 'new-page', kind: 'slide', title: 'New independent page',
      childIds: [], designSize: { width: 1280, height: 720 } }, index: 2 },
  ])).toMatchObject({ status: 'applied', revision: before.revision + 1 })
  expect(h.snapshot().model.project.instances['a-content']).toEqual(before.model.project.instances['a-content'])
  expect(h.snapshot().model.project.instances['b-content']!.data).toEqual(createTextComponentData('Second lesson completed'))
  expect(h.snapshot().model.project.rootIds).toContain('new-page')
  expect(h.gateway.creationReviewSnapshots('parent', 'candidate-a').get('pages/first.html')).toEqual(held[0]!.snapshot)

  h.gateway.releaseCreationReview('parent', 'candidate-a')
  expect(h.gateway.creationReviewSnapshots('parent', 'candidate-a').size).toBe(0)
  expect(await h.updateFirst('released-author-write')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(h.snapshot().model.project.instances['a-content']!.frame!.width).toBe(360)
})

it('freezes arbitrary cross-page reads for a custom Source and includes its workspace body in review content', async () => {
  const h = await fixture(true), before = h.snapshot(), entries = h.journal.length
  await h.gateway.holdCreationReview('parent', 'candidate-source', h.contexts)
  expect(formalCreationReviewContent(before.model, h.a).workspaceSources).toEqual([
    { ownerId: h.ownerId, files: [
      { path: 'main.js', text: sourceText },
      { path: 'opaque.bin', binary: true, byteLength: 3 },
    ] },
  ])

  const otherPageEdit: ComponentEdit = { type: 'data.set', instanceId: 'b-content', path: ['content'],
    value: createTextComponentData('Second lesson completed').content as unknown as JsonValue }
  for (const edits of [[otherPageEdit], [{ type: 'component.files.set', ownerId: h.ownerId,
    expectedFiles: before.model.resources.components[h.ownerId]!,
    files: { 'main.js': encode(sourceText + '\n// changed') } }]] as ComponentEdit[][]) {
    expect(await h.command(edits)).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
    expect(h.snapshot()).toEqual(before)
    expect(h.journal).toHaveLength(entries)
  }

  h.gateway.releaseCreationReview('parent', 'candidate-source')
  expect(await h.command([otherPageEdit])).toMatchObject({ status: 'applied' })
  expect(h.snapshot().model.project.instances['b-content']!.data).toEqual(createTextComponentData('Second lesson completed'))
})

it('rejects History changes without side effects while review is pending and allows human Undo after stop', async () => {
  const h = await fixture()
  expect(await h.command([{ type: 'frame.set', instanceId: 'a-content', frame: { ...frame, width: 420 } }]))
    .toMatchObject({ status: 'applied' })
  await h.gateway.holdCreationReview('parent', 'candidate-a', h.contexts)
  const held = h.snapshot(), entries = h.journal.length
  expect(held.undoDepth).toBe(1)
  expect(await h.history('undo')).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
  expect(h.snapshot()).toEqual(held)
  expect(h.journal).toHaveLength(entries)

  await h.gateway.stop('parent')
  const stopped = h.snapshot()
  expect(stopped.undoDepth).toBe(held.undoDepth)
  expect(stopped.redoDepth).toBe(held.redoDepth)
  expect(await h.history('undo')).toMatchObject({ status: 'applied' })
  expect(h.snapshot().model.project.instances['a-content']!.frame!.width).toBe(frame.width)
  expect(h.snapshot().undoDepth).toBe(0)
  expect(h.snapshot().redoDepth).toBe(1)
})
