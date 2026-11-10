// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const deferred = <T = void>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const input = (jobId: string) => ({ runId: 'parent', jobId, taskId: jobId, permission: 'workspace' as const,
  intent: { goal: jobId, sources: ['already-authorized'], outputs: ['candidate.md'] } })
const source = (name: string, text: string, version = 'v1'): PreparedTaskSource => ({
  source: 'already-authorized#' + name, name, mimeType: 'text/plain', bytes: new TextEncoder().encode(text), version,
})
const requirements: NonNullable<NativeTaskRunner['requirements']> = async (_runId, accepted) =>
  createNativeTaskRequirementsSource({ runId: 'parent', input: { instruction: 'Unrelated parent text' } }, {
    current: { id: accepted!.callId, task: accepted!.intent.goal }, context: { mode: 'isolated' },
  })
const completed = (taskId: string) => ({ taskId, status: 'verified' as const, artifacts: [],
  reason: 'fixture completed', candidateComplete: true, externalChangesPossible: false })

it('freezes a worker complete source group before capacity queuing and never recaptures the accepted version', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-source-admission-'))
  const first = deferred(), started: string[] = [], received = new Map<string, { name: string; text: string; version?: string }[]>()
  const run = vi.fn<NativeTaskRunner['run']>(async (request, options) => {
    started.push(request.jobId)
    received.set(request.jobId, await Promise.all(request.sources.filter(item => !item.source.startsWith('task-requirements:'))
      .map(async item => ({ name: item.name, version: item.version, text: await fs.readFile(path.join(request.copyRoot, item.name), 'utf8') }))))
    if (request.jobId === 'one') await Promise.race([first.promise, new Promise<void>(resolve => {
      options?.signal?.addEventListener('abort', () => resolve(), { once: true })
    })])
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), request.jobId)
    return completed(request.taskId)
  })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    maxConcurrentNativePerRun: 1, nativeRunner: { available: () => true, run, message: async () => {}, requirements } })
  let group = [source('input/index.html', '<link href="style.css">accepted'), source('input/style.css', 'body{color:green}')]
  const prepareSources = vi.fn(async () => group)
  try {
    await service.startNative({ ...input('one'), sources: [] })
    await expect.poll(() => started).toEqual(['one'])
    expect(await service.startNative({ ...input('two'), prepareSources })).toMatchObject({ status: 'preparing', scheduling: 'queued' })
    expect(prepareSources).toHaveBeenCalledOnce()
    group[0]!.bytes.fill(0)
    group = [source('input/index.html', 'late edit', 'v2')]
    await service.startNative({ ...input('two'), prepareSources })
    expect(prepareSources).toHaveBeenCalledOnce()
    expect(started).toEqual(['one'])
    first.resolve()
    expect(await service.wait('parent', 'two', 5000)).toMatchObject({ status: 'ready', outputNames: ['candidate.md'] })
    expect(received.get('two')).toEqual([
      { name: 'input/index.html', version: 'v1', text: '<link href="style.css">accepted' },
      { name: 'input/style.css', version: 'v1', text: 'body{color:green}' },
    ])
    const folders = await fs.readdir(path.join(directory, 'jobs'))
    for (const folder of folders) {
      const stored = JSON.parse(await fs.readFile(path.join(directory, 'jobs', folder, 'state.json'), 'utf8'))
      expect(stored).not.toHaveProperty('outputNames')
    }
  } finally {
    first.resolve(); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('fails a missing or unauthorized source before capacity becomes available and does not replay its capture', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-source-failure-'))
  const held = deferred(), started: string[] = []
  const run = vi.fn<NativeTaskRunner['run']>(async (request, options) => {
    started.push(request.jobId)
    await Promise.race([held.promise, new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }))])
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), 'one')
    return completed(request.taskId)
  })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    maxConcurrentNativePerRun: 1, nativeRunner: { available: () => true, run, message: async () => {}, requirements } })
  const prepareSources = vi.fn(async (): Promise<readonly PreparedTaskSource[]> => { throw new Error('source permission denied: explicit-input') })
  try {
    await service.startNative({ ...input('one'), sources: [] })
    await expect.poll(() => started).toEqual(['one'])
    await service.startNative({ ...input('missing'), prepareSources })
    const failed = await service.wait('parent', 'missing', 3000)
    expect(failed).toMatchObject({ status: 'failed', terminal: true, executionStarted: false })
    expect(failed.reason).toContain('source permission denied')
    expect(await service.startNative({ ...input('missing'), prepareSources })).toMatchObject({ status: 'failed' })
    expect(prepareSources).toHaveBeenCalledOnce()
    expect(started).toEqual(['one'])
    expect(await fs.readdir(path.join(directory, 'copies'))).toHaveLength(1)
  } finally {
    held.resolve(); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('cancels the original operation during source capture, ignores late bytes and leaves parent admission open', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-source-cancel-'))
  const entered = deferred<AbortSignal>(), late = deferred<readonly PreparedTaskSource[]>()
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), 'new permitted work')
    return completed(request.taskId)
  })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: { available: () => true, run, message: async () => {}, requirements } })
  try {
    const pending = service.startNative({ ...input('cancelled'), prepareSources: async signal => {
      entered.resolve(signal); return late.promise
    } })
    const signal = await entered.promise
    await service.cancelPending('parent', 'cancelled')
    await pending
    expect(signal.aborted).toBe(true)
    expect(await service.wait('parent', 'cancelled', 3000)).toMatchObject({ status: 'cancelled', stopped: true, executionStarted: false })
    late.resolve([source('late.md', 'must not dispatch')])
    await service.startNative({ ...input('new-work'), sources: [] })
    expect(await service.wait('parent', 'new-work', 3000)).toMatchObject({ status: 'ready' })
    expect(run).toHaveBeenCalledOnce()
    expect(run.mock.calls[0]![0].jobId).toBe('new-work')
  } finally {
    late.resolve([]); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
