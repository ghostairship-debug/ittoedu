// @vitest-environment node
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ComponentProjectFileCoordinator, type ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { componentProjectFiles, type ComponentProjectFile } from '../../src/core/projectFiles/componentPlatform/projection'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { defaultShapeData } from '../../src/components/shape/data'
import type { ComponentEdit, ComponentFrame } from '../../src/shared/contracts/component-platform'
import type { DocumentPersistence, DocumentResources, DurableDocumentState } from '../../src/shared/workbench/document'

const facts: Array<Record<string, unknown>> = []
const frame: ComponentFrame = { width: 320, height: 180, transform: [1, 0, 0, 1, 30, 40] }
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

afterAll(async () => {
  const directory = 'output/creation-remediation-20261111/candidate-page-identity'
  await mkdir(directory, { recursive: true })
  const filename = directory + '/negative-facts-' + Date.now() + '.json'
  await writeFile(filename, JSON.stringify({ externalModelRequests: 0,
    boundary: 'Real DocumentSession, CourseV10Driver, coordinator public read/ack/context/prepare; in-memory DocumentPersistence and fixed scoped host ports. No original experiment files or private observation maps changed.',
    facts }, null, 2) + '\n', { flag: 'wx' })
  console.info('TASK_TARGET_PROJECTION_NEGATIVES ' + filename)
})

async function fixture(sourceInstance = false) {
  const project = createBlankCourseProjectV10('Projection identity')
  const surface = testContainerInstance(project, 0), surfaceId = surface.id
  surface.name = 'Original page'
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions.shape = { id: 'shape', role: 'content', implementation: { kind: 'builtin', key: 'guoling.shape' } }
  const resources: DocumentResources = { assets: {}, components: {} }
  if (sourceInstance) {
    project.definitions.program = { id: 'program', role: 'content', implementation: {
      kind: 'source', language: 'javascript', workspace: { ownerId: 'original-source-owner', entry: 'entry.js' },
    } }
    resources.components['original-source-owner'] = { 'entry.js': new TextEncoder().encode(
      "export const document='web'; export function mount(c) { c.root.textContent='ORIGINAL_SOURCE'; return { dispose() {} }; }") }
  }
  project.instances.member = { id: 'member', definitionId: sourceInstance ? 'program' : WEB_DEFINITION.id,
    data: sourceInstance ? { caption: 'Source member' } : { html: '<h1>Original page member</h1>' }, frame }
  project.instances.private = { id: 'private', definitionId: WEB_DEFINITION.id,
    data: { html: '<p>OTHER_PAGE_PRIVATE_BYTES</p>' }, frame }
  surface.childIds = ['member']
  appendRootContainers(project, { id: 'other-page', kind: 'slide', title: 'Other page', childIds: ['private'], designSize: { width: 1280, height: 720 } })
  const durable: DurableDocumentState[] = []
  const persistence: DocumentPersistence = {
    async append(state) { durable.push(structuredClone(state)) },
    async save() { throw new Error('The readonly identity tests never save a document') },
  }
  const driver = new CourseV10Driver()
  let session = await DocumentSession.create({ documentId: 'projection-identity', epoch: 'epoch-original',
    binding: { kind: 'untitled', suggestedName: 'projection-identity.glx' },
    model: { kind: 'course-v10', project, resources } }, driver, persistence)
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const coordinator = new ComponentProjectFileCoordinator({
    async document() { return snapshot() },
    scope: (_run, selector) => selector === 'first-page' ? { kind: 'surface', surfaceId }
      : selector === 'other-page' ? { kind: 'surface', surfaceId: 'other-page' } : { kind: 'document' },
    async source() { throw new Error('No external source reader is admitted') },
    async apply() { throw new Error('Candidate preparation cannot call a writer') },
  })
  let serial = 0
  const files = () => componentProjectFiles(snapshot().model.project, snapshot().model.resources)
  const observe = async (file: ComponentProjectFile, selector?: string) => {
    const result = await coordinator.execute('run', 'read-' + ++serial, 'read-' + serial,
      'project.read', { path: file.path, ...(selector ? { project: selector } : {}) })
    expect(result.kind, JSON.stringify(result)).toBe('read')
    expect(coordinator.captureFile('run', snapshot(), file.path, true, selector).file.kind).toBe(file.kind)
  }
  const mutate = async (edits: ComponentEdit[], own = true) => {
    const before = snapshot(), command = captureComponentOperation(before.model.project, edits)
    const result = await session.execute({ documentId: before.documentId, epoch: before.epoch,
      operationId: 'mutation-' + ++serial, baseRevision: before.revision, actor: own ? 'agent' : 'human',
      ...(own ? { runId: 'run' } : {}), mutation: { type: 'command', command } })
    expect(result.status, JSON.stringify(result)).toBe('applied')
    if (own && result.status === 'applied') coordinator.acknowledge('run', before.documentId, before.epoch, result.revision, command)
    return result
  }
  const insertNative = (own = true) => mutate([{ type: 'instance.insert', container: { kind: 'surface', surfaceId }, index: 1,
    rootIds: ['native-shape'], instances: [{ id: 'native-shape', definitionId: 'shape', data: JSON.parse(JSON.stringify(defaultShapeData())), frame }] }], own)
  const page = () => files().find(file => file.kind === 'page' && file.target?.kind === 'container'
    && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)!
  const structure = () => files().find(file => file.kind === 'structure' && file.target?.kind === 'container'
    && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)!
  return { coordinator, snapshot, files, observe, mutate, insertNative, page, structure, surfaceId,
    get journalEntries() { return durable.length },
    async coldRestore(epoch: string) { session = await DocumentSession.restore(structuredClone(durable.at(-1)!), epoch, driver, persistence) },
  }
}

async function rejectPreparation(name: string, h: Awaited<ReturnType<typeof fixture>>, target: { path: string; project?: string }, pattern: RegExp) {
  const before = h.snapshot(), journal = h.journalEntries
  let failure: unknown
  try { await h.coordinator.prepareTaskTargetInputs('run', target) } catch (error) { failure = error }
  facts.push({ name, target, revision: before.revision, epoch: before.epoch,
    rejection: failure instanceof Error ? failure.message : failure ?? null, journalEntriesBefore: journal, journalEntriesAfter: h.journalEntries })
  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toMatch(pattern)
  expect(h.snapshot()).toEqual(before)
  expect(h.journalEntries).toBe(journal)
}

it.each(['own-ack', 'human'] as const)('prepares the same surface after page HTML disappears (%s), without refreshing the content observation', async actor => {
  const h = await fixture(), page = h.page()
  expect(page).toBeTruthy()
  await h.observe(page)
  const original = h.snapshot()
  await h.insertNative(actor === 'own-ack')
  expect(h.page()).toBeUndefined()
  const before = h.snapshot(), journal = h.journalEntries, structure = h.structure()
  const capture = () => h.coordinator.captureFile('run', h.snapshot(), page.path, true)
  if (actor === 'own-ack') expect(capture).toThrow(/原工程文件目标已不存在或类型已变化/)
  else expect(capture().snapshot.revision).toBe(original.revision)
  const prepared = await h.coordinator.prepareTaskTargetInputs('run', { path: page.path }, undefined, [], true)
  expect(prepared.context).toMatchObject({ path: page.path, currentPath: structure.path, fileKind: 'structure', revision: before.revision,
    target: { kind: 'container', container: { kind: 'surface', surfaceId: h.surfaceId } } })
  expect(prepared.snapshot).toEqual(before)
  expect(prepared.sources.length).toBeGreaterThan(0)
  const nativeData = h.files().find(file => file.kind === 'data' && file.target?.kind === 'instance'
    && file.target.instanceId === 'native-shape')!
  expect(nativeData).toBeTruthy()
  const capturedNativeData = prepared.sources.find(source => source.source === 'project:' + before.documentId + '#project:' + nativeData.path)!
  expect(capturedNativeData).toBeTruthy()
  expect(new TextDecoder().decode(capturedNativeData.bytes)).toBe(nativeData.content)
  const allBytes = prepared.sources.map(source => new TextDecoder().decode(source.bytes)).join('\n')
  expect(allBytes).not.toContain('OTHER_PAGE_PRIVATE_BYTES')
  if (actor === 'own-ack') expect(capture).toThrow(/原工程文件目标已不存在或类型已变化/)
  else expect(capture().snapshot.revision).toBe(original.revision)
  expect(h.snapshot()).toEqual(before)
  expect(h.journalEntries).toBe(journal)
  facts.push({ name: 'same-surface-' + actor, observedPath: page.path, currentPath: structure.path,
    target: (prepared.context as Record<string, unknown>).target, revision: before.revision,
    ordinaryCapture: actor === 'own-ack' ? 'still rejects unavailable' : 'retains original CAS revision',
    capturedFiles: prepared.sources.map(source => ({ source: source.source, name: source.name, bytes: source.bytes.length, sha256: sha(source.bytes) })) })
})

it('rejects an unavailable page removed and recreated under exactly the same natural path', async () => {
  const h = await fixture(), page = h.page()
  await h.observe(page)
  await h.insertNative()
  await h.mutate([{ type: 'surface.remove', surfaceId: h.surfaceId },
    { type: 'surface.insert', surface: { id: 'replacement-page', kind: 'slide', title: 'Original page', childIds: [], designSize: { width: 1280, height: 720 } }, index: 0 }])
  const sameName = h.files().find(file => file.kind === 'page' && file.path === page.path)
  expect(sameName?.target).toEqual({ kind: 'container', container: { kind: 'surface', surfaceId: 'replacement-page' } })
  expect(h.snapshot().model.project.instances[h.surfaceId]).toBeUndefined()
  await rejectPreparation('deleted-then-same-name', h, { path: page.path }, /原目标已不存在或已移出当前范围/)
  expect(() => h.coordinator.captureFile('run', h.snapshot(), page.path, true)).toThrow(/原工程文件目标已不存在或类型已变化/)
})

it('does not broaden an observed page into another current scoped selector', async () => {
  const h = await fixture(), page = h.page()
  await h.observe(page)
  await h.insertNative()
  await rejectPreparation('different-current-scope', h, { project: 'other-page', path: page.path }, /没有这个工程文件|原目标已不存在或已移出/)
})

it('rejects an observed instance physically moved outside its original page scope', async () => {
  const h = await fixture(), member = h.files().find(file => file.kind === 'html' && file.target?.kind === 'instance' && file.target.instanceId === 'member')!
  await h.observe(member, 'first-page')
  await h.mutate([{ type: 'instance.move', instanceId: 'member', container: { kind: 'surface', surfaceId: 'other-page' }, index: 1, frame }])
  expect(testContainerInstance(h.snapshot().model.project, 'other-page').childIds).toContain('member')
  await rejectPreparation('instance-moved-out-of-scope', h, { project: 'first-page', path: member.path }, /原目标已不存在或已移出当前范围/)
})

it('rejects the old page observation after a real DocumentSession cold restore changes epoch', async () => {
  const h = await fixture(), page = h.page()
  await h.observe(page)
  await h.insertNative()
  await h.coldRestore('epoch-restored')
  expect(h.snapshot().epoch).toBe('epoch-restored')
  await rejectPreparation('cold-restored-epoch', h, { path: page.path }, /工程身份已变化/)
  expect(() => h.coordinator.captureFile('run', h.snapshot(), page.path, true)).toThrow(/工程身份已变化/)
})

it('does not apply the page fallback to an instance HTML entrance changed into a native object', async () => {
  const h = await fixture(), member = h.files().find(file => file.kind === 'html' && file.target?.kind === 'instance' && file.target.instanceId === 'member')!
  await h.observe(member)
  await h.mutate([{ type: 'instance.definition.set', instanceId: 'member', definitionId: 'shape' },
    { type: 'data.set', instanceId: 'member', path: [], value: JSON.parse(JSON.stringify(defaultShapeData())) }])
  expect(h.snapshot().model.project.instances.member.definitionId).toBe('shape')
  expect(h.files().some(file => file.kind === 'data' && file.target?.kind === 'instance' && file.target.instanceId === 'member')).toBe(true)
  await rejectPreparation('instance-kind-changed', h, { path: member.path }, /原工程文件目标已不存在或类型已变化/)
})

it('does not apply the page fallback when the same Source workspace path becomes a binary asset', async () => {
  const h = await fixture(true), source = h.files().find(file => file.kind === 'source' && file.target?.kind === 'instance'
    && file.target.instanceId === 'member' && file.sourceFile?.path === 'entry.js')!
  expect(source).toBeTruthy()
  await h.observe(source)
  const current = h.snapshot().model.resources.components['original-source-owner']!
  await h.mutate([{ type: 'component.files.set', ownerId: 'original-source-owner', expectedFiles: current,
    files: { 'entry.js': new Uint8Array([0, 255, 216, 255, 217]) } }])
  expect(h.files().find(file => file.path === source.path)?.kind).toBe('asset')
  await rejectPreparation('source-kind-changed', h, { path: source.path }, /原工程文件目标已不存在或类型已变化/)
  expect(() => h.coordinator.captureFile('run', h.snapshot(), source.path, true)).toThrow(/原工程文件目标已不存在或类型已变化/)
})
