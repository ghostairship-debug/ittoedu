// @vitest-environment node
import { getEventListeners } from 'node:events'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectOfficeContentOffThread, inspectOfficeFieldsOffThread, projectEmbeddedOfficeOffThread,
  projectEmbeddedWorkbookOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { embeddedWorkbookCell } from '../../src/shared/workbench/embeddedWorkbook'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function observeWorkers() {
  const post = vi.spyOn(Worker.prototype, 'postMessage')
  return () => post.mock.contexts.at(-1) as Worker
}

it('reuses a serial worker, isolates workbook revisions and retires after the last idle interval', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const lastWorker = observeWorkers()
  const id = 'sample'
  const { snapshot: empty } = await projectEmbeddedWorkbookOffThread({ id })
  const worker = lastWorker()
  const listeners = () => ['message', 'error', 'exit'].map(name => worker.listenerCount(name))
  const before = listeners()
  const sheet = empty.inspection.sheets[0].name
  const { snapshot: original } = await projectEmbeddedWorkbookOffThread({ id, bytes: empty.bytes, content: {
    format: 'xlsx', edits: [{ sheet, cell: 'A1', value: 2 }, { sheet, cell: 'B1', value: { formula: 'A1*3' } }],
  } })
  const { snapshot: changed } = await projectEmbeddedWorkbookOffThread({ id, bytes: original.bytes,
    expectedVersion: original.binding.fileVersion, content: { format: 'xlsx', edits: [{ sheet, cell: 'A1', value: 4 }] } })
  expect(embeddedWorkbookCell(changed, sheet, 'B1')?.value).toBe(12)
  expect(embeddedWorkbookCell((await projectEmbeddedWorkbookOffThread({ id, bytes: original.bytes })).snapshot, sheet, 'B1')?.value).toBe(6)
  expect(lastWorker()).toBe(worker)
  const separate = await projectEmbeddedWorkbookOffThread({ id, bytes: original.bytes, selection: { sheet, input: 'C3', range: 'A1:B1' } })
  expect(separate.trialError).toBeTruthy()
  expect(lastWorker()).not.toBe(worker)
  const terminate = vi.spyOn(worker, 'terminate')
  vi.advanceTimersByTime(9_000)
  await inspectOfficeContentOffThread(original.bytes, 'xlsx')
  expect(lastWorker()).toBe(worker)
  expect(listeners()).toEqual(before)
  vi.advanceTimersByTime(1_000)
  expect(terminate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(9_000)
  expect(terminate).toHaveBeenCalledOnce()
}, 20000)

it('cancels only the borrowed worker and evicts failed, exited and rejected workers', async () => {
  const lastWorker = observeWorkers()
  const source = { id: 'note', format: 'docx' } as const
  const controller = new AbortController()
  const doc = await projectEmbeddedOfficeOffThread(source, controller.signal)
  const borrowed = lastWorker()
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  const cancelled = inspectOfficeFieldsOffThread(doc.bytes, controller.signal)
  expect(lastWorker()).toBe(borrowed)
  const parallel = inspectOfficeFieldsOffThread(doc.bytes)
  const survivor = lastWorker()
  expect(survivor).not.toBe(borrowed)
  controller.abort(new Error('取消本次字段检查'))
  await expect(cancelled).rejects.toBe(controller.signal.reason)
  await expect(parallel).resolves.toMatchObject({ format: 'docx', fields: [] })
  await expect(projectEmbeddedOfficeOffThread({ ...source, bytes: doc.bytes, expectedVersion: 'stale' })).rejects.toThrow('已改变')
  expect(lastWorker()).toBe(survivor)
  const pending = inspectOfficeFieldsOffThread(doc.bytes)
  const exited = lastWorker()
  expect(exited).not.toBe(survivor)
  const rejected = expect(pending).rejects.toThrow('未返回结果')
  await exited.terminate()
  await rejected
  await inspectOfficeFieldsOffThread(doc.bytes)
  const idle = lastWorker()
  await idle.terminate()
  await inspectOfficeFieldsOffThread(doc.bytes)
  expect(lastWorker()).not.toBe(idle)
}, 20000)
