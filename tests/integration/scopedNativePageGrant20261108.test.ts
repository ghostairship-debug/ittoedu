// @vitest-environment node
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { afterEach, expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { componentProjectFiles, type ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { prepareImageResource } from '../../src/main/workbench/admittedImageResource'
import type { NativeDocumentGrant } from '../../src/shared/workbench/toolPorts'
import type { ToolResult, ToolRunGrant, ToolTarget } from '../../src/shared/workbench/tools'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

const releases: Array<() => void> = []
const cleanups: Array<() => Promise<unknown>> = []
function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  releases.push(release)
  return { promise, release }
}
afterEach(async () => {
  releases.splice(0).forEach(release => release())
  await Promise.allSettled(cleanups.splice(0).map(cleanup => cleanup()))
})
function applied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
}
function denied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'error' })
}

async function fixture() {
  const project = createBlankCourseProjectV10('Shared formal author')
  const first = testContainerInstance(project, 0)
  first.name = 'Page A'; first.childIds = ['a']
  appendRootContainers(project, { id: 'page-b', kind: 'slide', title: 'Page B', childIds: ['b1', 'b2'] })
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  for (const id of ['a', 'b1', 'b2']) project.instances[id] = { id, definitionId: WEB_DEFINITION.id,
    name: id, data: { html: `<p>Human ${id}</p>` }, style: { color: '#245566' },
    frame: { width: 280, height: 120, transform: [1, 0, 0, 1, 30, 420] } }
  const driver = new CourseV10Driver()
  let beforeAppend: (() => Promise<void>) | undefined
  let beforeBegin: ((grant: ToolRunGrant) => Promise<void>) | undefined
  let beforeStop: ((runId: string) => Promise<void>) | undefined
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() { await beforeAppend?.() }, async save() { throw new Error('No disk save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'shared.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { prepareImage: prepareImageResource,
    services: { async beginRun(grant) { await beforeBegin?.(grant) }, stopRun(runId) { return beforeStop?.(runId) } },
    componentContent: { async source() { throw new Error('No external source requested') },
      async apply() { throw new Error('Use the canonical Session writer') } } })
  const runs = new Set<string>()
  const begin = async (runId: string, writable: readonly ToolTarget[] = [{ kind: 'document' }], holdHumanEditing = false) => {
    runs.add(runId)
    await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable }], ...(holdHumanEditing ? { holdHumanEditing } : {}) })
  }
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const call = (runId: string, name: string, input: Record<string, unknown>, callId: string = randomUUID()) =>
    gateway.execute(runId, callId, { name, input })
  const pagePath = (surfaceId = first.id) => componentProjectFiles(snapshot().model.project, snapshot().model.resources)
    .find(file => file.kind === 'structure' && file.target?.kind === 'container'
      && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)!.path
  const derive = async (parent = 'parent') => {
    const path = pagePath()
    expect(await call(parent, 'project.read', { path })).toMatchObject({ kind: 'read' })
    return gateway.prepareNativeDocument(parent, { path })
  }
  const child = async (runId: string, delegatedDocument: NativeDocumentGrant, parent = 'parent') => {
    runs.add(runId)
    await gateway.beginRun({ runId, actor: 'agent', delegatedBy: { runId: parent, jobId: 'job-' + runId }, delegatedDocument,
      documents: [{ documentId: session.documentId, writable: delegatedDocument.targets ?? [delegatedDocument.target],
        selection: delegatedDocument.targets ?? [delegatedDocument.target] }] })
  }
  const pageHandle = (runId: string, surfaceId = first.id) => gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId })
  const objectHandle = (runId: string, instanceId = 'a', surfaceId = first.id) =>
    gateway.issueTarget(runId, session.documentId, { kind: 'course-instance', surfaceId, instanceId })
  cleanups.push(async () => { beforeAppend = undefined; beforeBegin = undefined; beforeStop = undefined
    await Promise.allSettled([...runs].map(runId => gateway.stop(runId))) })
  await begin('parent'); await begin('independent')
  return { registry, session, gateway, snapshot, call, derive, child, begin, pagePath, pageHandle, objectHandle,
    surfaceId: first.id, delayAppend(work?: () => Promise<void>) { beforeAppend = work },
    delayBegin(work?: (grant: ToolRunGrant) => Promise<void>) { beforeBegin = work },
    delayStop(work?: (runId: string) => Promise<void>) { beforeStop = work } }
}

it('admits disjoint independent generation roots and rejects an overlapping async start before either owner becomes mutually blocked', async () => {
  const h = await fixture(), first = { kind: 'course-surface' as const, surfaceId: h.surfaceId }, second = { ...first, surfaceId: 'page-b' }
  const entered = gate(), release = gate()
  h.delayBegin(async grant => { if (grant.runId === 'slow-root') { entered.release(); await release.promise } })
  const slow = h.begin('slow-root', [first], true)
  const refused = expect(slow).rejects.toMatchObject({ code: 'write-scope-busy' })
  await entered.promise
  await h.begin('winning-root', [first], true)
  await h.begin('disjoint-root', [second], true)
  release.release(); await refused
  expect(h.gateway.runtimeCounts('slow-root').activeRuns).toBe(0)
  applied(await h.call('winning-root', 'object.update', { target: await h.objectHandle('winning-root'), properties: { label: 'First owner' } }))
  applied(await h.call('disjoint-root', 'object.update', { target: await h.objectHandle('disjoint-root', 'b1', 'page-b'), properties: { label: 'Disjoint owner' } }))
  await expect(h.begin('whole-root', [{ kind: 'document' }], true)).rejects.toMatchObject({ code: 'write-scope-busy' })
  await h.gateway.stop('winning-root')
  await h.begin('next-root', [first], true)
  applied(await h.call('next-root', 'object.update', { target: await h.objectHandle('next-root'), properties: { label: 'Next owner' } }))
  expect(h.snapshot().humanEditingBlocked).toBe(true)
})

it('rejects partially intersecting generation ranges while adjacent exact ranges remain independently writable', async () => {
  const driver = new MarkdownDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'markdown', source: 'abcdefghijklmnop', resources: { assets: {}, components: {} } }, 'ranges.md')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runs: string[] = []
  cleanups.push(async () => { await Promise.allSettled(runs.map(runId => gateway.stop(runId))) })
  const range = (from: number, to: number): ToolTarget => ({ kind: 'markdown-range', from, to })
  const begin = async (runId: string, target: ToolTarget) => { runs.push(runId); await gateway.beginRun({ runId, actor: 'agent',
    holdHumanEditing: true, documents: [{ documentId: session.documentId, writable: [target] }] }) }
  await begin('range-left', range(0, 8))
  await expect(begin('partial-overlap', range(4, 12))).rejects.toMatchObject({ code: 'write-scope-busy' })
  await expect(begin('selection-overlap', { kind: 'text-selection', fragments: [{ target: { kind: 'markdown-range', from: 6, to: 10 } }] }))
    .rejects.toMatchObject({ code: 'write-scope-busy' })
  await begin('range-right', range(8, 16))
  for (const [runId, target, content] of [['range-left', range(0, 8), 'ABCDEFGH'], ['range-right', range(8, 16), 'IJKLMNOP']] as const)
    applied(await gateway.execute(runId, randomUUID(), { name: 'text.replace', input: {
      target: await gateway.issueTarget(runId, session.documentId, target), content } }))
  expect(session.read().model).toMatchObject({ kind: 'markdown', source: 'ABCDEFGHIJKLMNOP' })
})

it('groups exact pages, rejects an overlapping producer and releases ownership after that child settles', async () => {
  const h = await fixture(), paths = [h.pagePath(), h.pagePath('page-b')]
  for (const path of paths) expect(await h.call('parent', 'project.read', { path })).toMatchObject({ kind: 'read' })
  const grouped = await h.gateway.prepareNativeDocument('parent', { path: paths[0]!, paths })
  expect(grouped.targets).toEqual([{ kind: 'course-surface', surfaceId: h.surfaceId }, { kind: 'course-surface', surfaceId: 'page-b' }])
  await h.child('grouped', grouped)
  applied(await h.call('grouped', 'object.update', { target: await h.objectHandle('grouped', 'b1', 'page-b'), properties: { label: 'Grouped second page' } }))
  await expect(h.child('overlap', grouped)).rejects.toMatchObject({ code: 'write-scope-busy' })
  denied(await h.call('parent', 'object.update', { target: await h.objectHandle('parent'), properties: { label: 'Concurrent overwrite' } }))
  await h.gateway.stop('grouped')
  applied(await h.call('parent', 'object.update', { target: await h.objectHandle('parent'), properties: { label: 'Parent after settlement' } }))
  expect(h.snapshot().model.project.instances.b1!.name).toBe('Grouped second page')
})

it('projects the live generation grant into Session and UI state, blocks human history writes and unlocks only after cleanup', async () => {
  const h = await fixture(), events: boolean[] = []
  const unwatch = h.session.subscribe(event => {
    if (event.type === 'state') events.push(event.head.humanEditingBlocked === true)
  })
  await h.gateway.beginRun({ runId: 'generation', actor: 'agent', holdHumanEditing: true,
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }] })
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  const human = (id: string) => { const current = h.snapshot(); return h.session.execute({ documentId: current.documentId,
    epoch: current.epoch, baseRevision: current.revision, operationId: id, actor: 'human', mutation: { type: 'undo' } }) }
  const before = h.snapshot()
  expect(await human('human-during-generation')).toMatchObject({ status: 'denied', code: 'generation-in-progress', applied: false })
  expect(h.snapshot().revision).toBe(before.revision)
  applied(await h.call('generation', 'object.update', { target: await h.objectHandle('generation'), properties: { label: 'Agent production' } }))
  const cleanup = gate()
  h.delayStop(async id => { if (id === 'generation') await cleanup.promise })
  const stopping = h.gateway.stop('generation')
  await Promise.resolve()
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  expect(await human('human-before-settlement')).toMatchObject({ code: 'generation-in-progress' })
  cleanup.release(); await stopping
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  expect(await human('human-after-settlement')).toMatchObject({ status: 'applied' })
  expect(events).toContain(true); expect(events.at(-1)).toBe(false)
  unwatch()
})

it('retains the human guard through a pending Session barrier even when host cleanup rejects early', async () => {
  const h = await fixture()
  await h.begin('failing-cleanup', [{ kind: 'document' }], true)
  const target = await h.objectHandle('failing-cleanup'), entered = gate(), release = gate()
  h.delayAppend(async () => { entered.release(); await release.promise })
  const writing = h.call('failing-cleanup', 'object.update', { target, properties: { label: 'Already accepted write' } })
  await entered.promise
  h.delayStop(() => { throw new Error('fixture host cleanup failed') })
  let done = false
  const stopping = h.gateway.stop('failing-cleanup')
  const refused = expect(stopping).rejects.toThrow('fixture host cleanup failed')
  void stopping.finally(() => { done = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(done).toBe(false)
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  release.release(); await writing; await refused
  expect(h.snapshot().humanEditingBlocked).toBe(false)
})

it('writes a derived page in the same Session, adds native definitions/assets and merges independent page writes without changing human fields', async () => {
  const h = await fixture(), grant = await h.derive()
  expect(grant).toMatchObject({ documentId: h.session.documentId, epoch: h.snapshot().epoch,
    target: { kind: 'course-surface', surfaceId: h.surfaceId } })
  await h.child('child', grant)
  const before = h.snapshot(), page = await h.pageHandle('child')
  const parentB = await h.objectHandle('parent', 'b1', 'page-b'), independentB = await h.objectHandle('independent', 'b2', 'page-b')
  const results = await Promise.all([
    h.call('child', 'object.insert', { target: page, kind: 'text', text: 'Child native title', x: 40, y: 40, width: 300, height: 55 }),
    h.call('parent', 'object.update', { target: parentB, properties: { label: 'Parent B' } }),
    h.call('independent', 'object.update', { target: independentB, properties: { label: 'Independent B' } }),
  ])
  results.forEach(applied)
  const inserted = Object.keys(h.snapshot().model.project.instances).find(id => !before.model.project.instances[id])!
  expect(inserted).toBeTruthy()
  applied(await h.call('child', 'object.update', { target: await h.objectHandle('child', inserted), properties: { label: 'Edited child title' } }))
  const bytes = new Uint8Array(await sharp({ create: { width: 3, height: 2, channels: 4, background: '#448866' } }).png().toBuffer())
  const resource = await h.gateway.provideImage('child', h.session.documentId, { bytes, filename: 'child.png', mimeType: 'image/png' })
  applied(await h.call('child', 'media.insert', { target: await h.pageHandle('child'), resource }))
  const after = h.snapshot(), authored = after.model.project
  expect(after.documentId).toBe(before.documentId)
  expect(authored.instances.a).toEqual(before.model.project.instances.a)
  expect(authored.instances.b1).toEqual({ ...before.model.project.instances.b1, name: 'Parent B' })
  expect(authored.instances.b2).toEqual({ ...before.model.project.instances.b2, name: 'Independent B' })
  expect(authored.instances['page-b']).toEqual(before.model.project.instances['page-b'])
  expect(authored.definitions[WEB_DEFINITION.id]).toEqual(before.model.project.definitions[WEB_DEFINITION.id])
  expect(Object.keys(authored.definitions).length).toBeGreaterThan(Object.keys(before.model.project.definitions).length)
  expect(Object.keys(authored.assets)).toHaveLength(1)
  expect(Object.keys(after.model.resources.assets)).toHaveLength(1)
  expect(after.model.resources.components).toEqual(before.model.resources.components)
  expect(authored.global).toEqual(before.model.project.global)
  expect(after.undoDepth).toBe(before.undoDepth + 5)
})

it('does not promote an object/region/read-only parent into page authority and rejects child cross-page or shared definition writes', async () => {
  const h = await fixture(), file = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(file => file.target?.kind === 'instance' && file.target.instanceId === 'a' && file.kind === 'html')!
  expect(await h.call('parent', 'project.read', { path: file.path })).toMatchObject({ kind: 'read' })
  await expect(h.gateway.prepareNativeDocument('parent', { path: file.path })).rejects.toMatchObject({ code: 'invalid-target' })
  await expect(h.gateway.prepareNativeDocument('parent', { path: h.pagePath(), region: { width: 300, height: 200, transform: [1, 0, 0, 1, 0, 0] } }))
    .rejects.toMatchObject({ code: 'invalid-target' })
  await h.begin('read-only', [])
  expect(await h.call('read-only', 'project.read', { path: h.pagePath() })).toMatchObject({ kind: 'read' })
  await expect(h.gateway.prepareNativeDocument('read-only', { path: h.pagePath() })).rejects.toThrow()
  const grant = await h.derive(); await h.child('child', grant)
  await expect(h.gateway.beginRun({ runId: 'widened', actor: 'agent', delegatedBy: { runId: 'parent', jobId: 'widened' }, delegatedDocument: grant,
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }] })).rejects.toMatchObject({ code: 'not-authorized' })
  const before = h.snapshot(), outside = await h.objectHandle('child', 'b1', 'page-b')
  denied(await h.call('child', 'object.update', { target: outside, properties: { label: 'Wrong page' } }))
  const shared = componentProjectFiles(before.model.project, before.model.resources)
    .find(file => file.binding?.kind === 'definition' && file.binding.definitionId === WEB_DEFINITION.id)!
  const read = await h.call('child', 'project.read', { path: shared.path })
  if (read.kind === 'read' && read.data && typeof read.data === 'object' && 'content' in read.data) {
    const content = JSON.parse(String(read.data.content)); content.title = 'Forbidden shared change'
    denied(await h.call('child', 'project.apply', { path: shared.path, content: JSON.stringify(content) }))
  } else {
    denied(read)
    denied(await h.call('child', 'project.apply', { path: shared.path, content: JSON.stringify({ title: 'Forbidden shared change' }) }))
  }
  expect(h.snapshot()).toEqual(before)
})

it('synchronously revokes active and starting descendants during slow cleanup while an unrelated same-document writer stays authorized', async () => {
  const h = await fixture(), independent = await h.objectHandle('independent', 'b2', 'page-b')
  const paths = [h.pagePath(), h.pagePath('page-b')]
  for (const path of paths) await h.call('parent', 'project.read', { path })
  const grant = await h.gateway.prepareNativeDocument('parent', { path: paths[0]!, paths }); await h.child('child', grant)
  const grandGrant = await h.derive('child'); await h.child('grandchild', grandGrant, 'child')
  const target = await h.objectHandle('child')
  await h.call('child', 'project.read', { path: paths[1] })
  const startingGrant = await h.gateway.prepareNativeDocument('child', { path: paths[1]! })
  const grandTarget = await h.objectHandle('grandchild')
  const preparing = gate(), releaseBegin = gate(), releaseCleanup = gate()
  h.delayBegin(async input => { if (input.runId === 'starting-child') { preparing.release(); await releaseBegin.promise } })
  const starting = h.child('starting-child', startingGrant, 'child')
  const startingRejected = expect(starting).rejects.toMatchObject({ code: 'run-stopped' })
  await preparing.promise
  h.delayStop(async runId => { if (runId === 'parent') await releaseCleanup.promise })
  let stopped = false
  const stop = h.gateway.stop('parent').then(() => { stopped = true })
  try {
    expect(await h.call('child', 'object.update', { target, properties: { label: 'Too late' } }))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
    expect(await h.call('grandchild', 'object.update', { target: grandTarget, properties: { label: 'Also too late' } }))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
    applied(await h.call('independent', 'object.update', { target: independent, properties: { label: 'Still allowed' } }))
    expect(stopped).toBe(false)
    releaseBegin.release(); await startingRejected
    expect(h.snapshot().model.project.instances.a.name).toBe('a')
    expect(h.snapshot().model.project.instances.b2.name).toBe('Still allowed')
  } finally { releaseBegin.release(); releaseCleanup.release(); await Promise.allSettled([stop, starting]) }
})

it('keeps a canonical operation already in the Session queue and its durable receipt while refusing new child writes after Stop', async () => {
  const h = await fixture(), grant = await h.derive(); await h.child('child', grant)
  const target = await h.objectHandle('child'), entered = gate(), release = gate(), before = h.snapshot()
  h.delayAppend(async () => { entered.release(); await release.promise })
  const input = { target, properties: { label: 'Admitted before Stop' } }
  const write = h.call('child', 'object.update', input, 'admitted-before-stop')
  await entered.promise
  const stop = h.gateway.stop('parent')
  try {
    expect(await h.call('child', 'object.update', { target, properties: { label: 'Not admitted' } }, 'after-stop'))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
  } finally { release.release() }
  const result = await write; applied(result); await stop
  expect(h.snapshot().model.project.instances.a.name).toBe('Admitted before Stop')
  expect(h.snapshot().undoDepth).toBe(before.undoDepth + 1)
  const committed = h.snapshot()
  expect(await h.call('child', 'object.update', input, 'admitted-before-stop')).toMatchObject({
    kind: 'document-operation', result: result.kind === 'document-operation' ? result.result : undefined, affected: [],
  })
  expect(h.snapshot()).toEqual(committed)
})

it('does not revive an old child grant when the parent document lease is detached and reopened', async () => {
  const h = await fixture(), oldGrant = await h.derive(); await h.child('old-child', oldGrant)
  const oldTarget = await h.objectHandle('old-child')
  await h.gateway.stopRunDocument('parent', h.session.documentId)
  const detached = h.snapshot()
  expect(await h.call('old-child', 'object.update', { target: oldTarget, properties: { label: 'Detached authority' } }))
    .toMatchObject({ kind: 'error', code: 'run-stopped' })
  expect(h.snapshot()).toEqual(detached)
  await h.gateway.completeOpenedDocument('parent', { documentId: h.session.documentId, writable: true })
  const freshGrant = await h.gateway.prepareNativeDocumentResume('parent', {
    documentId: oldGrant.documentId, epoch: oldGrant.epoch, revision: oldGrant.revision, target: oldGrant.target,
    status: 'no-change', commits: [],
  })
  expect(freshGrant.parentLease).not.toBe(oldGrant.parentLease)
  const before = h.snapshot()
  expect(await h.call('old-child', 'object.update', { target: oldTarget, properties: { label: 'Old authority' } }))
    .toMatchObject({ kind: 'error', code: 'run-stopped' })
  await expect(h.child('replayed-child', oldGrant)).rejects.toMatchObject({ code: 'run-stopped' })
  expect(h.snapshot()).toEqual(before)
  await h.child('fresh-child', freshGrant)
  applied(await h.call('fresh-child', 'object.update', { target: await h.objectHandle('fresh-child'), properties: { label: 'Fresh authority' } }))
})

it('admits an explicit host user continuation of an isolated candidate after the parent stops without admitting late children or formal writers', async () => {
  const h = await fixture(), oldGrant = await h.derive()
  await h.gateway.stop('parent')
  const candidate = { actor: 'agent' as const, delegatedBy: { runId: 'parent', jobId: 'user-candidate-job' }, documents: [] }
  await expect(h.gateway.beginRun({ ...candidate, runId: 'late-candidate' })).rejects.toMatchObject({ code: 'run-stopped' })
  await h.gateway.beginRun({ ...candidate, runId: 'user-candidate', userInitiatedCandidate: true })
  try {
    expect(h.gateway.runtimeCounts('user-candidate').activeRuns).toBe(1)
    await expect(h.gateway.issueTarget('user-candidate', h.session.documentId, { kind: 'document' }))
      .rejects.toMatchObject({ code: 'not-authorized' })
    await expect(h.gateway.beginRun({ ...candidate, runId: 'user-formal-bypass', userInitiatedCandidate: true,
      documents: [{ documentId: h.session.documentId, writable: [oldGrant.target] }] }))
      .rejects.toMatchObject({ code: 'not-authorized' })
    await expect(h.gateway.beginRun({ ...candidate, runId: 'user-old-grant-bypass', userInitiatedCandidate: true,
      delegatedDocument: oldGrant })).rejects.toMatchObject({ code: 'not-authorized' })
  } finally { await h.gateway.stop('user-candidate') }
})
