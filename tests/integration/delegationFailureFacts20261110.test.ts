// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'

const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.cancelRun('parent')))
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })))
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
