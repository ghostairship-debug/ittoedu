// @vitest-environment node
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { afterAll, afterEach, expect, it } from 'vitest'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { defaultShapeData } from '../../src/components/shape/data'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { resolveTaskSourceBindings } from '../../src/shared/workbench/taskSourceBindings'
import type { ComponentEdit, ComponentFrame } from '../../src/shared/contracts/component-platform'
import type { NativeDocumentGrant, NativeDelegationIntent, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ModelToolCall, ToolTarget } from '../../src/shared/workbench/tools'

const facts: Array<Record<string, unknown>> = []
const gateways: DocumentToolGateway[] = []
const frame: ComponentFrame = { width: 300, height: 200, transform: [1, 0, 0, 1, 30, 40] }
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
afterEach(async () => { for (const gateway of gateways.splice(0)) await gateway.stop('parent') })
afterAll(async () => {
  const directory = 'output/creation-remediation-20261111/candidate-page-identity'
  await mkdir(directory, { recursive: true })
  const filename = directory + '/stable-target-facts-' + Date.now() + '.json'
  await writeFile(filename, JSON.stringify({ modelRequests: 0,
    boundary: 'Real DocumentRegistry/Session, CourseV10Driver, Gateway and HostToolCoordinator. The native Job start/status port is a deterministic recorder; it invokes the real deferred source preparation, but no child Engine, model or file save runs.', facts }, null, 2) + '\n', { flag: 'wx' })
  console.info('STABLE_NATIVE_TARGET_FACTS ' + filename)
})

async function fixture(writable?: (a: string) => ToolTarget[]) {
  const project = createBlankCourseProjectV10('Stable identity fixture')
  const first = testContainerInstance(project, 0), a = first.id
  first.name = 'Same'
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions.shape = { id: 'shape', role: 'content', implementation: { kind: 'builtin', key: 'guoling.shape' } }
  for (const id of ['a-content', 'b-content', 'private-content']) project.instances[id] = {
    id, definitionId: WEB_DEFINITION.id, data: { html: '<h1>' + id.toUpperCase() + '</h1>' }, frame }
  first.childIds = ['a-content']
  appendRootContainers(project,
    { id: 'b', kind: 'slide', title: 'Same', childIds: ['b-content'], designSize: { width: 1280, height: 720 } },
    { id: 'private', kind: 'slide', title: 'Private', childIds: ['private-content'], designSize: { width: 1280, height: 720 } })
  const driver = new CourseV10Driver()
  const journal: unknown[] = []
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append(state) { journal.push(structuredClone(state)) }, async save() { throw new Error('No save is admitted') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'stable-targets.glx')
  type Started = { jobId: string; intent: NativeDelegationIntent; documentGrant: NativeDocumentGrant; sources: readonly PreparedTaskSource[] }
  const started: Started[] = [], attempts: Array<{ jobId: string; documentGrant: NativeDocumentGrant }> = []
  const jobs = new Map<string, { jobId: string; status: string; terminal: boolean; stopped: boolean; artifacts: [] }>()
  let beforeSources: (() => Promise<void>) | undefined
  const services: HostToolServices = {
    delegation: {
      availability: () => ({ ready: true, reason: 'Deterministic native port only' }), nativeAvailable: () => true,
      async startNative(input) {
        expect(input.documentGrant).toBeTruthy()
        attempts.push({ jobId: input.jobId, documentGrant: structuredClone(input.documentGrant!) })
        await beforeSources?.()
        const sources = await input.prepareSources!(new AbortController().signal)
        started.push({ jobId: input.jobId, intent: structuredClone(input.intent), documentGrant: structuredClone(input.documentGrant!), sources })
        const job = { jobId: input.jobId, status: 'ready', terminal: true, stopped: false, artifacts: [] as [] }
        jobs.set(job.jobId, job)
        return job
      },
      async startManaged() { throw new Error('No external agent') },
      async readArtifact() { throw new Error('No artifact request') },
      async cancel(_run, jobId) { return jobs.get(jobId)! }, async cancelRun() {},
    },
    jobs: {
      async status(ref) { const job = jobs.get(ref.jobId); if (!job) throw Object.assign(new Error('missing fixture job'), { code: 'unknown-job' })
        return { kind: 'delegation', jobId: ref.jobId, status: job.status, terminal: job.terminal, snapshot: job } },
      async wait() { throw new Error('No job waiting') }, async logs() { return [] }, async cancel() { throw new Error('No job cancel') },
    },
  }
  const grant = { runId: 'parent', actor: 'agent' as const,
    documents: [{ documentId: session.documentId, writable: writable?.(a) ?? [{ kind: 'document' as const }] }],
    fileAccess: { permission: 'full' as const, workspaceRoot: process.cwd() } }
  const makeGateway = async () => {
    const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { services, componentContent: {
      async source() { throw new Error('No external source read') }, async apply() { throw new Error('Preparation cannot write') },
    } })
    gateways.push(gateway)
    await gateway.beginRun(grant)
    return gateway
  }
  const gateway = await makeGateway()
  const snapshot = () => { const current = session.read(); if (current.model.kind !== 'course-v10') throw new Error('Expected V10'); return current as ComponentProjectSnapshot }
  const files = () => componentProjectFiles(snapshot().model.project, snapshot().model.resources)
  const file = (surfaceId: string, kind: 'page' | 'structure' = 'page') => files().find(value => value.kind === kind
    && value.target?.kind === 'container' && value.target.container.kind === 'surface' && value.target.container.surfaceId === surfaceId)!
  const originalFiles = [file(a), file('b')]
  for (const original of originalFiles) for (const path of [original.path, original.path.replace(/\.html$/, '.json')]) {
    const read = await gateway.execute('parent', 'observe-' + path, { name: 'project.read', input: { project: 'stable-targets.glx', path } })
    expect(read.kind, JSON.stringify(read)).toBe('read')
  }
  const contexts = originalFiles.map(value => ({ path: value.path, documentId: session.documentId, epoch: snapshot().epoch, target: value.target! }))
  let serial = 0
  const mutate = async (edits: ComponentEdit[]) => {
    const before = snapshot()
    const result = await session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      actor: 'agent', runId: 'parent', operationId: 'fixture-mutation-' + ++serial,
      mutation: { type: 'command', command: captureComponentOperation(before.model.project, edits) } })
    expect(result.status, JSON.stringify(result)).toBe('applied')
  }
  const reorderAndNative = () => mutate([
    { type: 'instance.insert', container: { kind: 'surface', surfaceId: a }, index: 1, rootIds: ['native-shape'],
      instances: [{ id: 'native-shape', definitionId: 'shape', data: JSON.parse(JSON.stringify(defaultShapeData())), frame }] },
    { type: 'surface.move', surfaceId: a, index: 1 },
  ])
  const replaceFirst = () => mutate([{ type: 'surface.remove', surfaceId: a },
    { type: 'surface.insert', surface: { id: 'same-name-replacement', kind: 'slide', title: 'Same', childIds: [],
      designSize: { width: 1280, height: 720 } }, index: 0 }])
  const call = (paths = [contexts[0]!.path]): ModelToolCall => ({ name: 'delegate.agent', input: {
    goal: '仅修复原候选检查范围', delivery: 'document', role: 'repair', target: {
      project: 'stable-targets.glx', path: paths[0], ...(paths.length > 1 ? { paths } : {}) },
  } })
  const run = async (id: string, input = call(), targets: readonly unknown[] = [contexts[0]!]) => {
    gateway.captureHostOperation('parent', gateway.operationIdentity('parent', id), input, undefined, targets)
    return gateway.execute('parent', id, input, undefined, targets)
  }
  return { a, contexts, gateway, registry, session, snapshot, file, files, journal, started, attempts, services, makeGateway,
    mutate, reorderAndNative, replaceFirst, call, run, beforeSources: (value: () => Promise<void>) => { beforeSources = value } }
}

function sourceFacts(started: { sources: readonly PreparedTaskSource[] }) {
  return started.sources.map(source => ({ name: source.name, source: source.source, version: source.version,
    bytes: source.bytes.byteLength, sha256: hash(source.bytes), moduleBindings: source.moduleBindings }))
}
function contextsFrom(sources: readonly PreparedTaskSource[]) {
  return sources.filter(source => source.source.startsWith('task-target:')).map(source => {
    const context = JSON.parse(new TextDecoder().decode(source.bytes)) as Record<string, any>
    expect(source.version).toBe(documentDigest(context))
    return context
  })
}

it('retains original page identity when the current physical path hits another page observation alias', async () => {
  const h = await fixture()
  await h.reorderAndNative()
  const physical = h.file(h.a, 'structure').path
  // This is the old rebind path: ordinary observed aliases correctly still mean the original B.
  const legacyAddress = await h.gateway.prepareNativeDocument('parent', { project: 'stable-targets.glx', path: physical })
  expect(legacyAddress.target.surfaceId).toBe('b')
  const before = h.snapshot(), entries = h.journal.length
  expect(await h.run('repair-stable')).toMatchObject({ kind: 'read', data: { status: 'ready' } })
  const started = h.started[0]!, captured = contextsFrom(started.sources)
  expect(started.documentGrant.target.surfaceId).toBe(h.a)
  expect(started.intent.target?.path).toBe(h.contexts[0]!.path)
  expect(captured).toHaveLength(1)
  expect(captured[0]).toMatchObject({ path: h.contexts[0]!.path, currentPath: physical, target: h.contexts[0]!.target })
  const text = started.sources.map(source => new TextDecoder().decode(source.bytes)).join('\n')
  expect(text).toContain('A-CONTENT')
  expect(text).not.toContain('B-CONTENT')
  expect(text).not.toContain('PRIVATE-CONTENT')
  expect(started.sources.some(source => source.name.endsWith('02-shape.data.json'))).toBe(true)
  expect(h.snapshot()).toEqual(before)
  expect(h.journal.length).toBe(entries)
  facts.push({ name: 'single-page-alias-collision', logicalPath: h.contexts[0]!.path, physical,
    oldPathResolution: legacyAddress.target, stableGrant: started.documentGrant, contexts: captured, sources: sourceFacts(started) })
})

it('keeps both original logical paths and exact multi-page grants with current source closures after reordering', async () => {
  const h = await fixture()
  await h.reorderAndNative()
  const input = h.call(h.contexts.map(context => context.path))
  expect(await h.run('multi-page-stable', input, h.contexts)).toMatchObject({ kind: 'read', data: { status: 'ready' } })
  const started = h.started[0]!, captured = contextsFrom(started.sources)
  expect(started.documentGrant.targets?.map(target => target.surfaceId)).toEqual([h.a, 'b'])
  expect(captured.map(context => context.path)).toEqual(h.contexts.map(context => context.path))
  expect(captured.map(context => context.target)).toEqual(h.contexts.map(context => context.target))
  expect(started.intent.target).toEqual((input.input as NativeDelegationIntent).target)
  for (const context of captured) for (const file of context.inputs.files) expect(started.sources.some(source => source.name === file.path)).toBe(true)
  const bindings = resolveTaskSourceBindings(started.sources, hash)
  expect(bindings.some(entry => entry.moduleBindings)).toBe(true)
  const text = started.sources.map(source => new TextDecoder().decode(source.bytes)).join('\n')
  expect(text).toContain('A-CONTENT'); expect(text).toContain('B-CONTENT'); expect(text).not.toContain('PRIVATE-CONTENT')
  facts.push({ name: 'multi-page-current-closure', grants: started.documentGrant, contexts: captured,
    bindingCount: bindings.filter(entry => entry.moduleBindings).length, sources: sourceFacts(started) })
})

it.each(['before-grant', 'between-grant-and-sources'] as const)('rejects deleted and same-name replacement at %s', async boundary => {
  const h = await fixture()
  if (boundary === 'before-grant') await h.replaceFirst()
  else h.beforeSources(h.replaceFirst)
  const result = await h.run('no-replacement')
  expect(result.kind).toBe('error')
  expect(h.started).toHaveLength(0)
  expect(h.file('same-name-replacement').path).toBe(h.contexts[0]!.path)
  facts.push({ name: 'same-name-' + boundary, original: h.contexts[0], result, startAttempts: h.attempts.length,
    acceptedStarts: h.started.length, replacement: h.file('same-name-replacement').target })
})

it('does not derive page authority outside the current writable grant or across an epoch', async () => {
  const h = await fixture(a => [{ kind: 'course-surface', surfaceId: a }])
  const foreign = await h.run('outside-current-scope', h.call([h.contexts[1]!.path]), [h.contexts[1]!])
  expect(foreign).toMatchObject({ kind: 'error', code: 'not-authorized' })
  const stale = await h.run('stale-epoch', h.call(), [{ ...h.contexts[0], epoch: 'previous-epoch' }])
  expect(stale).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(h.attempts).toHaveLength(0)
  facts.push({ name: 'current-grant-and-epoch', foreign, stale, startAttempts: h.attempts.length })
})

it('binds host facts to the same operation digest, including restored original admission before lookup', async () => {
  const h = await fixture(), input = h.call(), id = 'stable-operation', original = [h.contexts[0]!]
  expect(await h.run(id, input, original)).toMatchObject({ kind: 'read' })
  const changed = [{ ...h.contexts[0], target: h.contexts[1]!.target }]
  expect(await h.gateway.execute('parent', id, input, undefined, changed)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(await h.gateway.execute('parent', id, input)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(await h.gateway.lookup('parent', id, input, undefined, changed)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(() => h.gateway.captureHostOperation('parent', h.gateway.operationIdentity('parent', id), input, undefined, changed)).toThrow(/同一调用编号/)
  await h.gateway.stop('parent')
  const cold = await h.makeGateway()
  cold.captureHostOperation('parent', cold.operationIdentity('parent', id), input, undefined, original)
  const restored = await cold.lookup('parent', id, input, undefined, original)
  expect(restored).toMatchObject({ kind: 'read', data: { job: h.started[0]!.jobId } })
  expect(await cold.lookup('parent', id, input, undefined, changed)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(await cold.lookup('parent', id, input)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(h.started).toHaveLength(1)
  facts.push({ name: 'original-operation-metadata', restored, original, changed, acceptedStarts: h.started.length,
    coldBasis: 'Original host facts re-admitted from the test journal before lookup; no claim that bare Job lookup alone persists this digest.' })
})

it('rejects missing, duplicate, extra or wrong-use metadata before any native start', async () => {
  const h = await fixture(), multi = h.call(h.contexts.map(context => context.path))
  const cases = [
    { label: 'missing', call: multi, targets: [h.contexts[0]!] },
    { label: 'duplicate', call: multi, targets: [h.contexts[0]!, h.contexts[0]!] },
    { label: 'extra', call: h.call(), targets: h.contexts },
    { label: 'text-delivery', call: { name: 'delegate.agent', input: { goal: 'text', delivery: 'text' } }, targets: [h.contexts[0]!] },
    { label: 'other-tool', call: { name: 'project.read', input: { path: h.contexts[0]!.path } }, targets: [h.contexts[0]!] },
  ]
  const results = []
  for (const item of cases) {
    const result = await h.gateway.execute('parent', 'invalid-' + item.label, item.call, undefined, item.targets)
    expect(result).toMatchObject({ kind: 'error', code: 'invalid-host-task-targets' })
    results.push({ label: item.label, result })
  }
  const mixed = await h.gateway.execute('parent', 'mixed-save-host', h.call(),
    { documentId: h.session.documentId, epoch: h.snapshot().epoch, revision: h.snapshot().revision }, [h.contexts[0]!])
  expect(mixed).toMatchObject({ kind: 'error', code: 'invalid-host-task-targets' })
  const modelField = await h.gateway.execute('parent', 'model-cannot-pass-host-field', { name: 'delegate.agent',
    input: { ...(h.call().input as Record<string, unknown>), hostTaskTargets: [h.contexts[0]!] } })
  expect(modelField.kind).toBe('error')
  expect(h.attempts).toHaveLength(0)
  facts.push({ name: 'host-only-completeness', results, mixed, modelField, startAttempts: h.attempts.length })
})
