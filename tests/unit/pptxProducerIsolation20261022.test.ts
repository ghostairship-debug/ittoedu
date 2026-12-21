// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { PptxCourseImportProducer } from '../../src/main/workbench/pptxImport/PptxCourseImportProducer'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
const windows = vi.hoisted(() => [] as any[])
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { BrowserWindow: class extends EventEmitter {
    gone = false
    webContents = Object.assign(new EventEmitter(), { mainFrame: {}, ipc: new EventEmitter(), send: vi.fn(), setWindowOpenHandler: vi.fn() })
    constructor() { super(); windows.push(this) }
    isDestroyed() { return this.gone }
    destroy() { this.gone = true; this.emit('closed') }
    async loadURL() {}
  } }
})
afterEach(() => { windows.splice(0); vi.restoreAllMocks() })
function ready(worker: any) { worker.webContents.ipc.emit('pptx-import:ready', { senderFrame: worker.webContents.mainFrame }); return worker.webContents.send.mock.calls[0][1] }
function result(worker: any, reply: object) { worker.webContents.ipc.emit('pptx-import:result', { senderFrame: worker.webContents.mainFrame }, reply) }

it('embeds only the frozen original in the reported canvas and never needs an intermediate archive', async () => {
  const producer = new PptxCourseImportProducer('http://127.0.0.1:5173/'), bytes = new Uint8Array([1, 2, 3])
  const pending = producer.prepare({ bytes, filename: 'D:/source.pptx' }), worker = windows[0], request = ready(worker)
  result(worker, { requestId: request.requestId, status: 'converted', mode: 'course', canvas: { width: 1024, height: 768 } })
  const value = await pending
  const project = modelToProjectData(value.model)
  expect(project.files['files/source.pptx']).toEqual(bytes)
  expect(project.canvas.blocks).toMatchObject([{ path: 'files/source.pptx', frame: { w: 1024, h: 768 } }])
  expect(value.suggestedName).toBe('source.glx')
  expect('archiveBytes' in value).toBe(false)
  expect(worker.isDestroyed()).toBe(true); expect([...bytes]).toEqual([1, 2, 3])
})
it('freezes input bytes and cancelling one conversion destroys only its own worker', async () => {
  const producer = new PptxCourseImportProducer('http://127.0.0.1:5173/'), stop = new AbortController(), bytes = new Uint8Array([4, 5])
  const first = producer.prepare({ bytes, filename: 'one.pptx' }, stop.signal), rejection = expect(first).rejects.toThrow('取消')
  const second = producer.prepare({ bytes, filename: 'two.pptx' })
  bytes[0] = 9
  const firstWindow = windows[0], secondWindow = windows[1], request = ready(secondWindow)
  expect([...request.bytes]).toEqual([4, 5])
  stop.abort(); await rejection
  expect(firstWindow.isDestroyed()).toBe(true); expect(secondWindow.isDestroyed()).toBe(false)
  result(secondWindow, { requestId: request.requestId, status: 'converted', mode: 'course', canvas: { width: 1280, height: 720 } })
  expect((await second).model.resources.assets['files/two.pptx']).toEqual(new Uint8Array([4, 5]))
})
it('rejects a missing original before any file writer is involved', async () => {
  const producer = new PptxCourseImportProducer('http://127.0.0.1:5173/'), pending = producer.prepare({ bytes: new Uint8Array(), filename: 'broken.pptx' })
  const rejected = expect(pending).rejects.toThrow('需要完整的 PPTX 原件'), worker = windows[0], request = ready(worker)
  result(worker, { requestId: request.requestId, status: 'converted', mode: 'course', canvas: { width: 1280, height: 720 } })
  await rejected; expect(worker.isDestroyed()).toBe(true)
})
