// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { HostToolCoordinator } from '../../src/core/tools/HostToolServices'
import type { ImageJobSnapshot } from '../../src/shared/workbench/images'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

it('freezes only selected ready originals for HTML and keeps ordinary paths under their file owner', async () => {
  const root = process.cwd(), workspace = 'workspace:' + documentDigest({ root })
  const id = 'image_' + 'a'.repeat(64)
  const original = new Uint8Array([1, 2, 3])
  const readReady = vi.fn(async () => ({ filename: 'original.jpg', mimeType: 'image/jpeg', bytes: original }))
  const freeze = vi.fn(async (_runId: string, sources: readonly string[]) => {
    if (sources.some(source => source !== 'notes')) throw new Error('未授权文件')
    return [{ source: 'notes', name: 'assets/image-1.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([4]) }]
  })
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call') }
  const registry = new DocumentRegistry({ drivers: [], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { append: unexpected, save: unexpected } })
  let prepared: readonly PreparedTaskSource[] = []
  const host = new HostToolCoordinator({
    taskInputs: { freeze },
    images: {
      selection: unexpected, run: unexpected, stop: unexpected, readResource: unexpected,
      read: async jobId => ({ jobId, runId: 'parent', status: 'ready', stopped: false,
        documentId: jobId === 'foreign' ? 'workspace:' + '0'.repeat(64) : workspace } as ImageJobSnapshot),
      readReadyResourceFromJob: readReady,
    },
    delegation: {
      availability: unexpected, startManaged: unexpected, cancel: unexpected, cancelRun: unexpected, readArtifact: unexpected,
      async startNative(input) {
        prepared = await input.prepareSources!(new AbortController().signal)
        return { jobId: input.jobId, status: 'ready', terminal: true, stopped: false, artifacts: [] }
      },
    },
  }, registry, { resolveImage: unexpected, readImage: unexpected, provideImage: unexpected,
    active: () => {}, ownsDocument: () => false })
  await host.beginRun({ runId: 'parent', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const source = 'image-job@' + id
  const page = { goal: '制作网页', outputs: ['index.html'] }
  await host.runNativeDelegate('parent', 'first', { ...page, sources: [source, 'notes', source] })
  expect(freeze.mock.calls[0]![1]).toEqual(['notes'])
  expect(readReady).toHaveBeenCalledWith({ jobId: 'image-job', resourceId: id, sourceDocumentId: workspace, sourceRunId: 'parent' })
  expect(prepared).toHaveLength(2)
  expect(prepared[1]).toEqual({ source, name: 'assets-2/image-1.jpg', mimeType: 'image/jpeg', version: id.slice(6), bytes: original })
  await expect(host.runNativeDelegate('parent', 'foreign', { ...page, sources: ['foreign@' + id] })).rejects.toThrow('工作空间')
  await expect(host.runNativeDelegate('parent', 'path', { ...page, sources: ['private.jpg'] })).rejects.toThrow('未授权文件')
  await expect(host.runNativeDelegate('parent', 'text', { goal: '文章', delivery: 'text', sources: [source] })).rejects.toThrow('未授权文件')
  expect(readReady).toHaveBeenCalledTimes(1)
})
