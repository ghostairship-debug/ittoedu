// @vitest-environment node
import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostJobRef, HostToolServices } from '../../src/core/tools/HostToolServices'
import { workbenchServiceToolCatalog } from '../../src/core/tools/WorkbenchServiceTools'
import type { ComputeJobInput, ComputeJobSnapshot } from '../../src/shared/workbench/compute'
import type { ExecutionPermissionMode } from '../../src/shared/workbench/executionPermission'
import { canonicalToolRegistration, describeTools } from '../../src/core/tools/ToolCatalog'
import { objectUpdateInputSchema } from '../../src/core/tools/toolSchemas'

const jobs = ['job.status', 'job.wait', 'job.logs', 'job.cancel', 'compute.run', 'delegate.start', 'delegate.readonly',
  'delegate.models', 'delegate.resume', 'delegate.message', 'delegate.read']
const media = ['media.start', 'media.apply', 'media.insert', 'course.media']
const baseline = ['media.discover', 'image.preview']
const serviceNames = new Set<string>(workbenchServiceToolCatalog.map(tool => tool.name))

it('projects observed appearance copying with distinct read-source fields and no invented HTML range formatting', () => {
  const input = { target: 'writable-b', properties: { appearanceFrom: { target: 'readonly-a', fields: ['color', 'shadows'] }, appearance: { color: '#FFFF00' } } }
  expect(objectUpdateInputSchema.parse(input)).toEqual(input)
  for (const fields of [[], ['color', 'color'], Array.from({ length: 65 }, (_, index) => `field-${index}`)])
    expect(objectUpdateInputSchema.safeParse({ ...input, properties: { appearanceFrom: { target: 'readonly-a', fields } } }).success).toBe(false)
  expect(objectUpdateInputSchema.safeParse({ ...input, properties: { appearanceFrom: { target: 'readonly-a', fields: ['color'], frame: {} } } }).success).toBe(false)
  const schema = JSON.stringify(describeTools(['object.update'])[0].schema)
  expect(schema).toContain('appearanceFrom'); expect(schema).toContain('"uniqueItems":true')
  const format = canonicalToolRegistration('text.format')!
  expect(format.manual.targetKinds).not.toContain('html-author-field')
  expect(format.supports({ scopes: [{ kind: 'text', writableTargetKinds: ['html-author-field'], wholeDocumentWritable: true }] })).toBe(false)
  expect(format.supports({ scopes: [{ kind: 'markdown', writableTargetKinds: ['html-author-field'], wholeDocumentWritable: false }] })).toBe(false)
  expect(format.supports({ scopes: [{ kind: 'markdown', writableTargetKinds: ['markdown-range'], wholeDocumentWritable: false }] })).toBe(true)
})

function fixture(external = false) {
  const driver = new MarkdownDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { append: async () => {}, save: async () => { throw new Error('Discovery must not save files') } } })
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const calls: string[] = []
  const ownedJobs = new Map<string, { runId: string; kind: HostJobRef['kind']; status: string; stopped: boolean }>()
  const owned = (ref: HostJobRef) => {
    const job = ownedJobs.get(ref.jobId)
    if (!job) throw Object.assign(new Error('作业不存在'), { code: 'unknown-job' })
    if (job.runId !== ref.runId || job.kind !== ref.kind)
      throw Object.assign(new Error('作业不属于当前运行'), { code: 'job-not-authorized' })
    return job
  }
  const jobView = (name: string, ref: HostJobRef) => {
    const job = owned(ref)
    calls.push(name)
    if (name === 'job.cancel') { job.status = 'cancelled'; job.stopped = true }
    return { kind: job.kind, jobId: ref.jobId, status: job.status, terminal: job.status !== 'running',
      snapshot: { runId: job.runId, jobId: ref.jobId, status: job.status, stopped: job.stopped, artifacts: [] } }
  }
  const compute = (input: ComputeJobInput): ComputeJobSnapshot => ({ runId: input.runId, jobId: input.jobId,
    requestDigest: 'fixture', status: 'running', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    stopped: false, outputNames: input.outputNames ?? [], artifacts: [] })
  const unused = async (): Promise<never> => { throw new Error('Unexpected service operation') }
  const services: HostToolServices = {
    jobs: { status: async ref => jobView('job.status', ref), wait: async ref => jobView('job.wait', ref),
      logs: async ref => { owned(ref); calls.push('job.logs'); return { entries: [] } }, cancel: async ref => jobView('job.cancel', ref) },
    compute: { start: async input => {
      calls.push('compute.run'); ownedJobs.set(input.jobId, { runId: input.runId, kind: 'compute', status: 'running', stopped: false })
      return compute(input)
    },
      readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    delegation: { availability: () => ({ ready: true, reason: 'Local catalog fixture' }),
      startManaged: async input => {
        calls.push('delegate.start'); ownedJobs.set(input.jobId, { runId: input.runId, kind: 'delegation', status: 'running', stopped: false })
        return { jobId: input.jobId, status: 'running',
        terminal: false, stopped: false, artifacts: [] } },
      readArtifact: async (runId, jobId, name) => { owned({ runId, jobId, kind: 'delegation' }); calls.push('delegate.read'); return {
        artifact: { name, digest: 'fixture', byteLength: 4 }, bytes: new TextEncoder().encode('done') } },
      cancel: unused, cancelRun: async () => {} },
    media: { discover: () => ({ capabilities: [] }), start: async () => {
      calls.push('media.start'); return { status: 'not-configured' }
    } },
  }
  if (external) services.web = { search: async () => ({ status: 'not-configured', reason: '没有搜索连接' }),
    open: async () => { calls.push('web.open'); return { status: 'not-configured', reason: '没有网页读取连接' } } }
  gateway.configureHostServices(services)
  const begin = (runId: string, permission: ExecutionPermissionMode = 'workspace') => gateway.beginRun({
    runId, actor: 'agent', documents: [], fileAccess: { permission, workspaceRoot: 'D:/catalog-fixture' },
  })
  const names = async (runId: string) => (await gateway.describeRun(runId)).map(tool => tool.name)
  return { driver, registry, gateway, calls, begin, names, services }
}

it('discloses authorized general services in empty and Markdown runs while keeping professional schemas deferred and unavailable routes absent', async () => {
  const h = fixture()
  await h.begin('empty')
  const document = await h.registry.create(h.driver.load(new TextEncoder().encode('draft')), 'draft.md')
  await h.gateway.beginRun({ runId: 'markdown', actor: 'agent',
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 5 }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: 'D:/catalog-fixture' } })
  for (const runId of ['empty', 'markdown']) {
    expect((await h.names(runId)).filter(name => serviceNames.has(name))).toEqual([...jobs, ...baseline])
    expect(await h.gateway.availableToolFamilies(runId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: 'jobs', count: 11 }), expect.objectContaining({ family: 'media', count: 4 }),
    ]))
    const available = await h.gateway.availableToolFamilies(runId)
    expect(available.find(item => item.family === 'jobs')!.description).toContain(`可用工具：${jobs.join('、')}。`)
    expect(available.find(item => item.family === 'media')!.description).toContain(`可用工具：${media.join('、')}。`)
    expect(await h.names(runId)).not.toEqual(expect.arrayContaining(['web.search', 'mcp.discover']))
    const discovered = await h.gateway.execute(runId, 'builtin-search', { name: 'asset.search', input: { query: '柱形图' } })
    expect(discovered).toMatchObject({ kind: 'read', data: { directory: { available: false }, entries: expect.arrayContaining([
      expect.objectContaining({ id: 'chart:bar', action: expect.objectContaining({ tool: 'object.insert' }) }),
    ]) } })
  }
  await h.gateway.beginRun({ runId: 'without-file-grant', actor: 'agent', documents: [] })
  await h.gateway.loadToolFamilies('without-file-grant', ['jobs', 'media'])
  expect((await h.names('without-file-grant')).filter(name => serviceNames.has(name))).toEqual([])
  expect((await h.gateway.availableToolFamilies('without-file-grant')).filter(item => item.family === 'jobs')).toEqual([])
  // A family may also advertise document tools; none of these service routes gains a host grant.
  for (const call of [
    { name: 'compute.run', input: { code: 'print(1)' } },
    { name: 'delegate.start', input: { goal: 'Do work', expectedArtifacts: ['answer.txt'] } },
    { name: 'media.start', input: { kind: 'speech', prompt: 'Read this' } },
  ]) {
    expect(await h.gateway.resolveRunTool('without-file-grant', call.name), call.name).toBeNull()
    expect(await h.gateway.execute('without-file-grant', call.name, call), call.name).toMatchObject({ kind: 'error' })
  }
  const builtin = await h.gateway.execute('without-file-grant', 'builtin-search', { name: 'asset.search', input: { query: '柱形图' } })
  expect(builtin).toMatchObject({ kind: 'read', data: { directory: { available: false }, entries: expect.arrayContaining([
    expect.objectContaining({ id: 'chart:bar' }),
  ]) } })
  expect(document.read()).toMatchObject({ revision: 0, undoDepth: 0, redoDepth: 0 })
  expect(h.calls).toEqual([])
})

it('one jobs load exposes working compute, delegation and all job management routes together', async () => {
  const h = fixture()
  await h.begin('work')
  await h.gateway.loadToolFamilies('work', ['jobs'])
  const loaded = await h.names('work')
  expect(loaded.filter(name => jobs.includes(name))).toEqual(jobs)
  expect(loaded).not.toContain('media.start')
  await h.gateway.loadToolFamilies('work', ['media'])
  expect(await h.names('work')).toContain('media.start')
  const compute = await h.gateway.execute('work', 'compute', { name: 'compute.run', input: { code: 'print(1)' } })
  expect(compute).toMatchObject({ kind: 'read', data: { status: 'running' } })
  if (compute.kind !== 'read') throw new Error('Expected a compute receipt')
  const job = (compute.data as { job: string }).job
  for (const name of ['job.status', 'job.wait', 'job.logs', 'job.cancel']) {
    expect(await h.gateway.execute('work', name, { name, input: { job,
      ...(name === 'job.wait' ? { milliseconds: 0 } : {}) } })).toMatchObject({ kind: 'read' })
  }
  const delegated = await h.gateway.execute('work', 'delegate', { name: 'delegate.start',
    input: { goal: 'Produce the requested text', expectedArtifacts: ['answer.txt'] } })
  expect(delegated).toMatchObject({ kind: 'read', data: { status: 'running' } })
  if (delegated.kind !== 'read') throw new Error('Expected a delegation receipt')
  expect(await h.gateway.execute('work', 'read-delegate', { name: 'delegate.read',
    input: { job: (delegated.data as { job: string }).job, name: 'answer.txt' } }))
    .toMatchObject({ kind: 'read', data: { status: 'read', text: 'done' } })
  expect(h.calls).toEqual(['compute.run', 'job.status', 'job.wait', 'job.logs', 'job.cancel', 'delegate.start', 'delegate.read'])
})

it('directly exposes the connected native route in general work, while precise focus, read-only and missing Engines remain honest', async () => {
  const h = fixture()
  let available = true
  h.services.delegation!.availability = () => ({ ready: false, reason: 'Legacy executable is unavailable' })
  h.services.delegation!.nativeAvailable = () => available
  h.services.delegation!.startNative = async input => {
    h.calls.push('delegate.agent')
    return { jobId: input.jobId, status: 'running', terminal: false, stopped: false, artifacts: [] }
  }
  await h.begin('native')
  const initial = await h.names('native')
  expect(initial).toContain('delegate.agent')
  expect(initial.filter(name => jobs.includes(name))).toEqual(jobs)
  expect(await h.gateway.execute('native', 'child', { name: 'delegate.agent', input: { goal: '独立交付一份素材', outputs: ['asset.svg'] } }))
    .toMatchObject({ kind: 'read', data: { status: 'running' } })
  await h.begin('focused')
  h.gateway.setInitialToolProfile('focused', 'content-edit')
  expect(await h.names('focused')).toContain('delegate.agent')
  expect(await h.gateway.resolveRunTool('focused', 'delegate.agent')).toMatchObject({ name: 'delegate.agent' })
  await h.begin('native-readonly', 'read-only')
  expect(await h.gateway.resolveRunTool('native-readonly', 'delegate.agent')).toBeNull()
  available = false
  await h.begin('disconnected')
  expect(await h.gateway.resolveRunTool('disconnected', 'delegate.agent')).toBeNull()
  expect(h.calls).toEqual(['delegate.agent'])
})

it('offers ACP delegation only when the host has its worker route and the run allows writing', async () => {
  const h = fixture()
  await h.begin('missing-acp')
  await h.gateway.loadToolFamilies('missing-acp', ['jobs'], ['delegate.acp'])
  expect(await h.gateway.resolveRunTool('missing-acp', 'delegate.acp')).toBeNull()
  expect(await h.names('missing-acp')).toContain('delegate.start')

  h.services.delegation!.startAcp = async input => {
    h.calls.push('delegate.acp')
    return { jobId: input.jobId, status: 'running', terminal: false, stopped: false, artifacts: [] }
  }
  await h.begin('connected-acp')
  expect(await h.names('connected-acp')).toContain('delegate.acp')
  await h.begin('focused-acp')
  h.gateway.setInitialToolProfile('focused-acp', 'text')
  expect(await h.names('focused-acp')).not.toContain('delegate.acp')
  await h.gateway.loadToolFamilies('focused-acp', [], ['delegate.acp'])
  expect(await h.names('focused-acp')).toContain('delegate.acp')
  expect(await h.gateway.execute('focused-acp', 'worker', { name: 'delegate.acp',
    input: { executor: { kind: 'acp', agentId: 'codex' }, goal: '核对资料', delivery: 'text' } }))
    .toMatchObject({ kind: 'read', data: { status: 'running' } })
  await h.begin('readonly-acp', 'read-only')
  expect(await h.gateway.resolveRunTool('readonly-acp', 'delegate.acp')).toBeNull()
  expect(h.calls).toEqual(['delegate.acp'])
})

it('loading jobs and media never grants permission to submit write jobs in a read-only run', async () => {
  const h = fixture()
  await h.begin('read-only', 'read-only')
  await h.gateway.loadToolFamilies('read-only', ['jobs', 'media'])
  expect(await h.names('read-only')).toContain('media.start')
  const observed = []
  for (const call of [
    { name: 'compute.run', input: { code: 'print(1)' } },
    { name: 'delegate.start', input: { goal: 'Do work', expectedArtifacts: ['answer.txt'] } },
    { name: 'media.start', input: { kind: 'speech', prompt: 'Read this' } },
  ]) observed.push({ name: call.name, result: await h.gateway.execute('read-only', call.name, call) })
  for (const item of observed) expect(item.result, item.name).toMatchObject({ kind: 'error', message: expect.stringContaining('只读') })
  expect(h.calls).toEqual([])
  expect(h.gateway.runFileAccess('read-only')?.permission).toBe('read-only')
})

it('keeps cancellation scoped to the owning run while preserving legal cancellation and frozen read-only authority', async () => {
  const h = fixture()
  await h.begin('owner')
  const created = await h.gateway.execute('owner', 'compute', { name: 'compute.run', input: { code: 'print(1)' } })
  if (created.kind !== 'read') throw new Error(JSON.stringify(created))
  const job = (created.data as { job: string }).job
  await h.begin('reader', 'read-only')
  await h.gateway.loadToolFamilies('reader', ['jobs'])
  expect(await h.names('reader')).toContain('job.cancel')
  expect(await h.gateway.execute('reader', 'cancel-foreign', { name: 'job.cancel', input: { job } }))
    .toMatchObject({ kind: 'error', code: 'job-not-authorized' })
  expect(await h.gateway.execute('reader', 'cancel-unknown', { name: 'job.cancel', input: { job: 'compute-prior-job' } }))
    .toMatchObject({ kind: 'error', code: 'unknown-job' })
  expect(h.calls).toEqual(['compute.run'])
  expect(await h.gateway.execute('owner', 'status', { name: 'job.status', input: { job } }))
    .toMatchObject({ kind: 'read', data: { status: 'running', snapshot: { runId: 'owner', stopped: false } } })
  expect(await h.gateway.execute('owner', 'cancel-own', { name: 'job.cancel', input: { job } }))
    .toMatchObject({ kind: 'read', data: { status: 'cancelled', snapshot: { runId: 'owner', stopped: true } } })
  expect(h.calls).toEqual(['compute.run', 'job.status', 'job.cancel'])
  expect(h.gateway.runFileAccess('reader')?.permission).toBe('read-only')
})

it('keeps public search directly available and honestly reports its missing connection without granting unrelated routes', async () => {
  const h = fixture(true)
  await h.begin('external', 'read-only')
  expect(await h.names('external')).toContain('web.open')
  expect(await h.gateway.availableToolFamilies('external')).toContainEqual(expect.objectContaining({ family: 'external', count: 2 }))
  const tool = await h.gateway.resolveRunTool('external', 'web.open')
  expect(tool?.schema).toHaveProperty('properties.url')
  expect(await h.names('external')).toContain('web.open')
  expect(await h.gateway.execute('external', 'open', { name: 'web.open', input: { url: 'https://example.org/' } }))
    .toMatchObject({ kind: 'read', data: { status: 'not-configured' } })
  expect(await h.gateway.resolveRunTool('external', 'mcp.invoke')).toBeNull()
  expect(h.calls).toEqual(['web.open'])
  expect(h.gateway.runFileAccess('external')?.permission).toBe('read-only')
})
