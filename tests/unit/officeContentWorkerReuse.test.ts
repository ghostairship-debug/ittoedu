// @vitest-environment node
import { getEventListeners } from 'node:events'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOfficeContentOffThread, inspectOfficeContentOffThread, inspectOfficeFieldsOffThread, projectEmbeddedOfficeOffThread,
  projectEmbeddedWorkbookOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { createPptx } from '../../src/main/workbench/office/pptxContent'
import { embeddedWorkbookCell } from '../../src/shared/workbench/embeddedWorkbook'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function observeWorkers() {
  const post = vi.spyOn(Worker.prototype, 'postMessage')
  return () => post.mock.contexts.at(-1) as Worker
}

it('shares the inspected presentation worker across edits without retaining the edited document', async () => {
  const original = await createPptx({ format: 'pptx', operation: 'create', slides: [{ title: '原题' }] })
  const lastWorker = observeWorkers()
  const title = async (bytes: Uint8Array) => {
    const result = await inspectOfficeContentOffThread(bytes, 'pptx')
    return result.format === 'pptx' && result.slides[0].shapes.find(shape => shape.name === 'title')?.text
  }
  expect(await title(original)).toBe('原题')
  const worker = lastWorker()
  const edited = await applyOfficeContentOffThread(original, { format: 'pptx', operation: 'edit',
    edits: [{ type: 'text', slide: 0, shape: 'title', text: '讨论题' }] })
  expect(lastWorker()).toBe(worker)
  expect(await title(edited.bytes)).toBe('讨论题')
  expect(await title(original)).toBe('原题')
}, 20000)

it('keeps the formula worker through workbook creation, readback and first edit', async () => {
  const lastWorker = observeWorkers()
  const sheet = '成绩'
  const original = await applyOfficeContentOffThread(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [[71, 76, 80, { formula: 'SUM(A1:C1)' }]] }] })
  const worker = lastWorker()
  const total = async (bytes: Uint8Array) => {
    const result = await inspectOfficeContentOffThread(bytes, 'xlsx')
    expect(lastWorker()).toBe(worker)
    return result.format === 'xlsx' && result.sheets[0].cells.find(cell => cell.cell === 'D1')?.value
  }
  expect(await total(original.bytes)).toBe(227)
  const edited = await applyOfficeContentOffThread(original.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet, cell: 'A1', value: 95 }] })
  expect(lastWorker()).toBe(worker)
  expect(await total(edited.bytes)).toBe(251)
  expect(await total(original.bytes)).toBe(227)
}, 20000)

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
