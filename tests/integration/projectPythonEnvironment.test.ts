// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ComputeBackend } from '../../src/main/workbench/compute/ComputeBackend'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'

it('freezes project dependencies, binds them to the job and never runs them on a backend that cannot install them', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'compute-deps-'))
  const start = vi.fn<ComputeBackend['start']>(async () => ({
    done: Promise.resolve({ exitCode: 0, stdout: '', stderr: '', truncated: false, cancelled: false }),
    cancel: async () => true,
  }))
  const backend = { kind: 'native-python', start, availability: async () => ({ available: true }) } as const
  const request = { runId: 'A', jobId: 'trip', language: 'python' as const, code: 'import openpyxl',
    scope: 'spring', dependencies: ['openpyxl==3.1.5'] }
  try {
    const service = new ComputeJobService({ directory, backend })
    const first = service.start(request)
    request.dependencies[0] = 'openpyxl==3.1.4'
    await first
    expect(await service.wait('A', 'trip', 3000)).toMatchObject({ status: 'ready' })
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ scope: 'spring', dependencies: ['openpyxl==3.1.5'] }))
    await expect(service.start(request)).rejects.toMatchObject({ code: 'job-conflict' })
    const other = new ComputeJobService({ directory, backend: { ...backend, kind: 'pyodide' } })
    await expect(other.start({ ...request, jobId: 'next' })).rejects.toMatchObject({ code: 'unsupported-dependencies' })
    expect(start).toHaveBeenCalledOnce()
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
})
