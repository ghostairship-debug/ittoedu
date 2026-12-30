// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { LocalToolRunner } from '../../src/main/workbench/delegation/LocalToolRunner'
import type { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'

const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.cancelRun('parent')))
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })))
})

async function localPreview() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'delegation-local-')); roots.push(root)
  const localRunner = new LocalToolRunner()
  vi.spyOn(localRunner, 'prepare').mockImplementation(async cwd => ({ cwd, executable: 'fixture', sandboxExecutable: 'fixture', args: [] }))
  const run = vi.spyOn(localRunner, 'run').mockImplementation(async (taskId, { cwd }) => {
    await fs.writeFile(path.join(cwd, 'answer.txt'), 'original')
    return { taskId, status: 'verified', exitCode: 0, reason: 'finished', artifacts: [], externalChangesPossible: false }
  })
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), localRunner }
  const service = new DelegationJobService(options); services.push(service)
  const input = { runId: 'parent', jobId: 'local-job', taskId: 'task', intent: { command: 'fixture', outputs: ['answer.txt'] } }
  await service.prepareLocal(input)
  const reopen = async () => {
    const directory = await fs.mkdtemp(path.join(root, 'interrupted-'))
    await fs.cp(options.directory, directory, { recursive: true })
    return new DelegationJobService({ ...options, directory })
  }
  return { service, input, run, reopen }
}

it('reports an interrupted local preview as never launched when approval was still pending', async () => {
  const { input, reopen, run } = await localPreview()
  expect(await (await reopen()).status(input.runId, input.jobId)).toMatchObject({ status: 'failed', terminal: true,
    executionStarted: false, failure: { phase: 'preparation' } })
  expect(run).not.toHaveBeenCalled()
})

it('does not advertise a local artifact stopped during sealing, including after reopening', async () => {
  const { service, input, run, reopen } = await localPreview()
  let entered!: () => void, release!: () => void
  const sealing = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  const seal = service['snapshotArtifactBytes'].bind(service)
  service['snapshotArtifactBytes'] = async (...args) => {
    const artifact = await seal(...args)
    entered(); await resume
    return artifact
  }
  service.authorizeLocal(input)
  await service.startLocal(input)
  await sealing
  const stopped = await (async () => {
    try {
      expect(await (await reopen()).status(input.runId, input.jobId)).toMatchObject({ status: 'unknown', executionStarted: true, artifacts: [] })
      return service.cancel(input.runId, input.jobId)
    } finally { release() }
  })()
  expect(stopped).toMatchObject({ status: 'cancelled', terminal: true, stopped: true, exitCode: 0, artifacts: [] })
  expect(await (await reopen()).status(input.runId, input.jobId)).toEqual(stopped)
  await expect(service.readArtifact(input.runId, input.jobId, 'answer.txt')).rejects.toMatchObject({ code: 'artifact-not-ready' })
  expect(run).toHaveBeenCalledOnce()
})

it('keeps a completed local artifact readable after a late stop and a change to the working copy', async () => {
  const { service, input, run, reopen } = await localPreview()
  service.authorizeLocal(input)
  await service.startLocal(input)
  const done = await service.wait(input.runId, input.jobId, 5000)
  expect(done.status).toBe('ready')
  await fs.writeFile(path.join(run.mock.calls[0]![1].cwd, 'answer.txt'), 'later change')
  expect(await service.cancel(input.runId, input.jobId)).toEqual(done)
  const { bytes } = await (await reopen()).readArtifact(input.runId, input.jobId, 'answer.txt')
  expect(Buffer.from(bytes).toString()).toBe('original')
  expect(run).toHaveBeenCalledOnce()
})

it.each(['native', 'acp'] as const)('settles only proven pre-execution interruptions for %s', async executionKind => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'delegation-interrupted-')); roots.push(root)
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const service = new DelegationJobService(options); services.push(service)
  for (const [jobId, executionStarted, status] of [
    ['queued', false, 'failed'], ['cancel-marker', false, 'cancelled'], ['stopped', false, 'cancelled'],
    ['started', true, 'unknown'], ['historical', undefined, 'unknown'],
  ] as const) {
    const folder = path.join(options.directory, createHash('sha256').update(jobId).digest('hex'))
    await fs.mkdir(folder, { recursive: true })
    const identity = { version: 1, runId: 'parent', jobId }
    await fs.writeFile(path.join(folder, 'state.json'), JSON.stringify({ ...identity, executionKind, executionStarted,
      requestDigest: 'original', status: 'preparing', stopped: jobId === 'stopped', terminal: false, scheduling: 'queued',
      copyRoot: path.join(options.copyRootBase, jobId), expectedArtifacts: ['result.txt'], artifacts: [], logs: [], nextLogCursor: 0 }))
    if (jobId === 'cancel-marker') await fs.writeFile(path.join(folder, 'cancellation.json'), JSON.stringify(identity))
    const settled = await service.status('parent', jobId)
    expect(settled).toMatchObject({ status, terminal: true, stopped: status === 'cancelled' })
    if (status === 'failed') expect(settled.failure).toMatchObject({ phase: 'preparation' })
    else expect(settled.failure).toBeUndefined()
    expect(await new DelegationJobService(options).status('parent', jobId)).toEqual(settled)
  }
})

it.each(['native', 'acp'] as const)('keeps frozen requirements distinct from user files and directories for %s', async kind => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'delegation-requirements-')); roots.push(root)
  const requirements = createNativeTaskRequirementsSource({ runId: 'parent', input: { instruction: 'Original' } },
    { current: { id: 'node', task: 'Prepare' }, context: { mode: 'isolated' } })
  const received: Array<{ copyRoot: string; filename?: string }> = []
  const finish = async (copyRoot: string, taskId: string, filename?: string) => {
    received.push({ copyRoot, filename })
    await fs.writeFile(path.join(copyRoot, 'answer.txt'), 'done')
    return { taskId, status: 'verified' as const, artifacts: [], reason: 'done', externalChangesPossible: false }
  }
  const service = new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
    nativeRunner: { available: () => true, message: async () => {}, requirements: async () => requirements,
      run: request => finish(request.copyRoot, request.taskId, request.requirements?.name) },
    acpRunner: { availability: async () => ({ ready: true, reason: 'fixture' }),
      run: request => finish(request.copyRoot, request.taskId, request.requirements?.path) } })
  services.push(service)
  for (const name of ['__task_requirements.json', '__TASK_REQUIREMENTS.JSON', '__task_requirements.json/a.md']) {
    const jobId = 'job-' + received.length
    const input = { runId: 'parent', jobId, taskId: jobId, permission: 'workspace' as const,
      sources: [{ source: 'input', name, bytes: Buffer.from('user file'), mimeType: 'text/plain' }] }
    const intent = { goal: 'Prepare', outputs: ['answer.txt'] }
    if (kind === 'native') await service.startNative({ ...input, intent })
    else await service.startAcp({ ...input, intent: { ...intent, executor: { kind: 'acp', agentId: 'codex' } } })
    expect(await service.wait('parent', jobId, 5000)).toMatchObject({ status: 'ready' })
    const { copyRoot, filename } = received.at(-1)!
    expect(filename).toBe(name === '__TASK_REQUIREMENTS.JSON' && process.platform !== 'win32'
      ? requirements.name : '__task_requirements-2.json')
    expect(await fs.readFile(path.join(copyRoot, name), 'utf8')).toBe('user file')
    expect(await fs.readFile(path.join(copyRoot, filename!), 'utf8')).toBe(new TextDecoder().decode(requirements.bytes))
  }
})

it.each([
  { phase: 'preparation', suppliedCode: 'file-not-authorized', expectedCode: 'file-not-authorized' },
  { phase: 'preparation', suppliedCode: undefined, expectedCode: 'delegation-preparation-failed' },
  { phase: 'execution', suppliedCode: 'candidate-owner-failed', expectedCode: 'candidate-owner-failed' },
  { phase: 'execution', suppliedCode: undefined, expectedCode: 'delegation-execution-failed' },
] as const)('persists $phase failure facts and reopens both current and historical ordinary delegates without replay', async ({ phase, suppliedCode, expectedCode }) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'delegation-failure-facts-')); roots.push(root)
  const failure = Object.assign(new Error('Diagnostic wording has no authority'), suppliedCode ? { code: suppliedCode } : {})
  const run = vi.fn<NativeTaskRunner['run']>(async () => { throw failure })
  const nativeRunner = { available: () => true, run, message: async () => {} }
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), nativeRunner }
  const service = new DelegationJobService(options); services.push(service)
  const prepareSources = vi.fn(async () => {
    if (phase === 'preparation') throw failure
    return []
  })
  const input = { runId: 'parent', jobId: 'ordinary-delegate', taskId: 'ordinary-task', permission: 'workspace' as const,
    intent: { goal: 'Prepare a candidate', sources: [], outputs: ['candidate.md'] }, prepareSources }
  await service.startNative(input)
  const snapshot = await service.wait('parent', input.jobId, 5000)
  const expected = { phase, code: expectedCode }
  expect(snapshot).toMatchObject({ status: 'failed', stopped: false, executionStarted: phase === 'execution', failure: expected })
  const stateFile = path.join(options.directory, createHash('sha256').update(input.jobId).digest('hex'), 'state.json')
  const stored = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  expect(stored.failure).toEqual(expected)
  expect(prepareSources).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledTimes(phase === 'execution' ? 1 : 0)

  const reopened = new DelegationJobService(options); services.push(reopened)
  expect(await reopened.status('parent', input.jobId)).toMatchObject({ status: 'failed', failure: expected })
  const replaySources = vi.fn(async () => { throw new Error('A receipt lookup must not freeze again') })
  expect(await reopened.startNative({ ...input, prepareSources: replaySources })).toMatchObject({ status: 'failed', failure: expected })

  // Existing version-1 records predate this optional field and remain authoritative.
  delete stored.failure
  await fs.writeFile(stateFile, JSON.stringify(stored))
  const historical = new DelegationJobService(options); services.push(historical)
  const old = await historical.startNative({ ...input, prepareSources: replaySources })
  expect(old.status).toBe('failed')
  expect(old.failure).toBeUndefined()
  expect(replaySources).not.toHaveBeenCalled()
  expect(prepareSources).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledTimes(phase === 'execution' ? 1 : 0)
})
