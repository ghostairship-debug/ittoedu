// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { glxProjectGateway, page } from '../helpers/glxProjectGateway'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { NativeDocumentGrant, NativeDelegationIntent, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ModelToolCall, ToolTarget } from '../../src/shared/workbench/tools'

async function fixture(writable?: (a: string) => ToolTarget[]) {
  const h = await glxProjectGateway({ 'index.html': '<h1>A-CONTENT</h1><script src="lib/a.js"></script>',
    'lib/a.js': 'const answer = 1', 'b.html': '<h1>B-CONTENT</h1>', 'private.html': '<h1>PRIVATE-CONTENT</h1>' })
  await h.change([{ op: 'page.update', pageId: 'start', patch: { title: 'Same' } },
    { op: 'page.add', page: page('b', 'Same') }, { op: 'page.add', page: page('private') }])
  const session = h.owner, a = 'start'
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
    fileAccess: { permission: 'full' as const, workspaceRoot: h.root } }
  const makeGateway = async () => {
    const gateway = new DocumentToolGateway(h.host.registry, [], randomUUID, { services })
    onTestFinished(() => gateway.stop('parent'))
    await gateway.beginRun(grant)
    return gateway
  }
  const gateway = await makeGateway()
  const snapshot = () => session.read()
  const file = (id: string) => h.snapshot().deck.pages.find(item => item.id === id)!
  const contexts = (await h.section('deck')).pages.slice(0, 2).map(({ path, id }) => ({
    path, documentId: h.documentId, epoch: h.epoch, target: { kind: 'container', container: { kind: 'page', pageId: id } },
  }))
  const reorderAndNative = async () => {
    await h.human([{ op: 'page.move', pageId: 'b', index: 0 }])
    await h.humanWrite('lib/a.js', 'const answer = 2')
    expect(h.snapshot().deck.pages.map(item => item.id)).toEqual(['b', 'start', 'private'])
  }
  const replaceFirst = async () => {
    await h.human([{ op: 'page.remove', pageId: a }, { op: 'page.add', page: page('same-name-replacement', 'Same', 'index.html'), index: 0 }])
    expect(file('same-name-replacement').path).toBe('index.html')
  }
  const call = (paths = [contexts[0]!.path]): ModelToolCall => ({ name: 'delegate.agent', input: {
    goal: '仅修复原候选检查范围', delivery: 'document', role: 'repair', target: {
      project: session.documentId, path: paths[0], ...(paths.length > 1 ? { paths } : {}) },
  } })
  const run = async (id: string, input = call(), targets: readonly unknown[] = [contexts[0]!]) => {
    gateway.captureHostOperation('parent', gateway.operationIdentity('parent', id), input, undefined, targets)
    return gateway.execute('parent', id, input, undefined, targets)
  }
  return { a, contexts, gateway, session, snapshot, file, started, attempts, makeGateway,
    reorderAndNative, replaceFirst, call, run, beforeSources: (value: () => Promise<void>) => { beforeSources = value } }
}

function contextsFrom(sources: readonly PreparedTaskSource[]) {
  return sources.filter(source => source.source.startsWith('task-target:')).map(source => {
    const context = JSON.parse(new TextDecoder().decode(source.bytes)) as Record<string, any>
    expect(source.version).toBe(documentDigest(context))
    return context
  })
}

it('retains the original path, page identity and current script when same-title pages change position', async () => {
  const h = await fixture()
  await h.reorderAndNative()
  const before = h.snapshot()
  expect(h.file('b').title).toBe(h.file('start').title)
  expect((await h.gateway.prepareNativeDocument('parent', { path: 'b.html' })).target.surfaceId).toBe('b')
  expect(await h.run('repair-stable')).toMatchObject({ kind: 'read', data: { status: 'ready' } })
  const started = h.started[0]!, captured = contextsFrom(started.sources)
  expect(started.documentGrant.target.surfaceId).toBe(h.a)
  expect(started.intent.target?.path).toBe(h.contexts[0]!.path)
  expect(captured).toHaveLength(1)
  expect(captured[0]).toMatchObject({ path: h.contexts[0]!.path, revision: before.revision, target: h.contexts[0]!.target })
  const text = started.sources.map(source => new TextDecoder().decode(source.bytes)).join('\n')
  expect(text).toContain('A-CONTENT')
  expect(text).not.toContain('B-CONTENT')
  expect(text).not.toContain('PRIVATE-CONTENT')
  expect(started.sources.find(item => item.name.endsWith('/lib/a.js'))?.bytes).toEqual(new TextEncoder().encode('const answer = 2'))
  expect(h.snapshot()).toEqual(before)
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
  const version = 'document:' + h.session.documentId + ':' + h.snapshot().epoch + ':' + h.snapshot().revision
  for (const context of captured) {
    expect(started.sources.find(item => item.name === context.inputs.entry.path)).toMatchObject({ version,
      source: 'project:' + h.session.documentId + '#project:' + context.path })
  }
  expect(new Set(captured.map(context => context.inputs.entry.path.split('/')[0])).size).toBe(2)
  const text = started.sources.map(source => new TextDecoder().decode(source.bytes)).join('\n')
  expect(text).toContain('A-CONTENT'); expect(text).toContain('B-CONTENT'); expect(text).not.toContain('PRIVATE-CONTENT')
})

it.each(['before-grant', 'between-grant-and-sources'] as const)('rejects deleted and same-name replacement at %s', async boundary => {
  const h = await fixture()
  if (boundary === 'before-grant') await h.replaceFirst()
  else h.beforeSources(h.replaceFirst)
  const result = await h.run('no-replacement')
  expect(result.kind).toBe('error')
  expect(h.started).toHaveLength(0)
  expect(h.file('same-name-replacement').path).toBe(h.contexts[0]!.path)
})

it('does not derive page authority outside the current writable grant or across an epoch', async () => {
  const h = await fixture(a => [{ kind: 'course-surface', surfaceId: a }])
  const foreign = await h.run('outside-current-scope', h.call([h.contexts[1]!.path]), [h.contexts[1]!])
  expect(foreign).toMatchObject({ kind: 'error', code: 'not-authorized' })
  const stale = await h.run('stale-epoch', h.call(), [{ ...h.contexts[0], epoch: 'previous-epoch' }])
  expect(stale).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(h.attempts).toHaveLength(0)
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
})

it('rejects missing, duplicate, extra or wrong-use metadata before any native start', async () => {
  const h = await fixture(), multi = h.call(h.contexts.map(context => context.path))
  const cases = [
    { label: 'missing', call: multi, targets: [h.contexts[0]!] },
    { label: 'duplicate', call: multi, targets: [h.contexts[0]!, h.contexts[0]!] },
    { label: 'extra', call: h.call(), targets: h.contexts },
    { label: 'text-delivery', call: { name: 'delegate.agent', input: { goal: 'text', delivery: 'text' } }, targets: [h.contexts[0]!] },
    { label: 'other-tool', call: { name: 'file.read', input: { source: 'project', path: h.contexts[0]!.path } }, targets: [h.contexts[0]!] },
  ]
  for (const item of cases) {
    const result = await h.gateway.execute('parent', 'invalid-' + item.label, item.call, undefined, item.targets)
    expect(result).toMatchObject({ kind: 'error', code: 'invalid-host-task-targets' })
  }
  const mixed = await h.gateway.execute('parent', 'mixed-save-host', h.call(),
    { documentId: h.session.documentId, epoch: h.snapshot().epoch, revision: h.snapshot().revision }, [h.contexts[0]!])
  expect(mixed).toMatchObject({ kind: 'error', code: 'invalid-host-task-targets' })
  const modelField = await h.gateway.execute('parent', 'model-cannot-pass-host-field', { name: 'delegate.agent',
    input: { ...(h.call().input as Record<string, unknown>), hostTaskTargets: [h.contexts[0]!] } })
  expect(modelField.kind).toBe('error')
  expect(h.attempts).toHaveLength(0)
})
