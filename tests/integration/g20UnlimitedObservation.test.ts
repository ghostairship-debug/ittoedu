// @vitest-environment node
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { afterEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { TaskHtmlPreview } from '../../src/main/workbench/observation/TaskHtmlPreview'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { HtmlPreviewUnavailableError } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'

const state = vi.hoisted(() => ({ windows: [] as any[], png: Buffer.from('png'), load: async () => undefined as void,
  handleProtocol: vi.fn<(_scheme: string, handler: (request: Request) => Promise<Response>) => void>(),
  execute: async (_source: string) => ({ locationId: 'page', stateId: null, structure: ['ready'], diagnostics: [] }) as unknown }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Window extends EventEmitter {
    destroyed = false
    webContents = Object.assign(new EventEmitter(), { id: 1, setWindowOpenHandler() {}, beginFrameSubscription() {}, endFrameSubscription() {}, isDestroyed: () => this.destroyed,
      debugger: Object.assign(new EventEmitter(), { attach: vi.fn(), sendCommand: vi.fn(async () => ({})) }),
      executeJavaScript: (source: string) => state.execute(source),
      mainFrame: { detached: false, processId: 1, frameToken: 'frame', frames: [],
        executeJavaScript: (source: string) => state.execute(source),
        framesInSubtree: [{ detached: false, executeJavaScript: async () => undefined }] },
      capturePage: async () => ({ getSize: () => ({ width: 1280, height: 720 }), isEmpty: () => false,
        toPNG: () => state.png }),
    })
    constructor(readonly options: unknown) { super(); state.windows.push(this) }
    setContentSize = vi.fn()
    loadURL() { return state.load() }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed') } }
  }
  return { BrowserWindow: Window, session: { fromPartition: () => ({ protocol: { handle: state.handleProtocol, unhandle() {} },
    clearStorageData: async () => undefined }) } }
})
vi.mock('../../src/main/protocols', () => ({ installEditorProtocol() {}, HTML_PREVIEW_SCHEME: 'courseware-html-preview' }))
vi.mock('../../src/main/security', () => ({ configureRestrictedSession() {}, hardenWebContents() {},
  isAllowedHtmlPreviewFrameUrl: () => true, isAllowedHtmlPreviewChildFrameUrl: () => true }))
vi.mock('../../src/main/workbench/htmlPreview/HtmlPreviewService', () => {
  class Unavailable extends Error { constructor(readonly reason: string) { super('missing') } }
  class Preview {
    async handleProtocolRequest() { return new Response(null, { status: 404 }) }
    async open() { return { leaseId: 'lease', loadId: 'load', url: 'courseware-html-preview://app/page' } }
    async automationContext() { return { lease: { leaseId: 'lease', loadId: 'load' }, webContentsId: 1, tabId: 'task', bindingPath: 'lesson.html' } }
    dispose() {}
  }
  return { HtmlPreviewService: Preview, HtmlPreviewUnavailableError: Unavailable }
})

afterEach(() => {
  state.handleProtocol.mockClear()
  for (const window of state.windows.splice(0)) window.destroy()
  state.load = async () => undefined
  state.execute = async () => ({ locationId: 'page', stateId: null, structure: ['ready'], diagnostics: [] })
  vi.useRealTimers()
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const identity = { documentId: 'document', epoch: 'epoch', revision: 0, locationId: 'page', viewGeneration: 'view-1' }
const { snapshot } = glxObservationFixture('Observation lifecycle', ['page'])
function candidateCapture() {
  const clip = { x: 20, y: 40, width: 100, height: 100 }
  const { snapshot: candidate } = glxObservationFixture('Candidate', ['page'], data => {
    data.deck.pages[0]!.width = 640
    data.deck.pages[0]!.height = 360
    data.files['card.html'] = '<button>Observe</button>'
    data.canvas.blocks.push({ pageId: 'page', id: 'card', path: 'card.html', shared: true,
      frame: { x: clip.x, y: clip.y, w: clip.width, h: clip.height, z: 1 } })
  })
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html' })
  const service = new ViewObservationService({ snapshot: async () => { throw new Error('No live document') },
    images: new ObservationImageStore(), captureIsolated: desktop.captureIsolated })
  state.execute = async source => source.includes('innerWidth') ? { width: 640, height: 360 }
    : { locationId: 'page', stateId: null, structure: ['card.html'], diagnostics: [] }
  const capture = () => service.observeFrozen({ runId: 'run', requestId: 'clip', locationId: 'page', snapshot: candidate, clip })
  return { service, capture }
}

it('lets an isolated observation finish after healthy loading within the local operation fault wait', async () => {
  const load = deferred<void>()
  state.load = () => load.promise
  vi.useFakeTimers()
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'http://localhost:5173/index.html' })
  let settled = false
  const work = service.captureIsolated({ identity, snapshot }).then(result => { settled = true; return result })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(settled).toBe(false)
  expect(state.windows[0].destroyed).toBe(false)
  load.resolve()
  expect(await work).toMatchObject({ identity, width: 1280, structure: ['ready'] })
  expect(state.windows[0].destroyed).toBe(true)
})

it('cancels an isolated observation promptly when its owning task aborts', async () => {
  state.load = () => new Promise(() => undefined)
  const controller = new AbortController()
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'http://localhost:5173/index.html' })
  const work = service.captureIsolated({ identity, snapshot, signal: controller.signal })
  const rejected = expect(work).rejects.toThrow('观察已取消')
  await vi.waitFor(() => expect(state.windows).toHaveLength(1))
  controller.abort()
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
})

it('reports a genuinely unresponsive isolated observation operation', async () => {
  state.load = () => new Promise(() => undefined)
  vi.useFakeTimers()
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'http://localhost:5173/index.html' })
  const work = service.captureIsolated({ identity, snapshot })
  const rejected = expect(work).rejects.toThrow('观察宿主准备或截图无响应')
  await vi.waitFor(() => expect(state.windows).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(20_000)
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
})

it.each(['closed', 'render-process-gone'])('ends pending observation on actual %s', async event => {
  state.load = () => new Promise(() => undefined)
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'http://localhost:5173/index.html' })
  const work = service.captureIsolated({ identity, snapshot })
  const rejected = expect(work).rejects.toThrow(event === 'closed' ? '已关闭' : '异常退出')
  await vi.waitFor(() => expect(state.windows).toHaveLength(1))
  if (event === 'closed') state.windows[0].destroy()
  else state.windows[0].webContents.emit(event)
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
})

it('keeps one hidden input-capable preview clock across resizes without retaining full frames', async () => {
  const preview = new TaskHtmlPreview({ readDocument: async () => ({ ...snapshot, ...identity,
    binding: { kind: 'file', bindingVersion: 1, version: null, path: 'index.html' } }), agentBundlePath: 'fixture' })
  try {
    const request = { ...identity, runId: 'resize' }
    const original = await preview.automationContextForDocument(request)
    const { options, webContents } = state.windows[0]
    expect(options.show).toBe(false)
    expect(options.webPreferences.offscreen).not.toBe(true)
    const capture = vi.spyOn(webContents, 'capturePage')
    const transport = webContents.debugger
    const resized = { ...request, viewport: { width: 1050, height: 810 } }
    expect(await preview.automationContextForDocument(resized)).toBe(original)
    expect(await preview.automationContextForDocument(resized)).toBe(original)
    expect(capture).not.toHaveBeenCalled()
    expect(transport.attach).toHaveBeenCalledOnce()
    expect(transport.sendCommand).toHaveBeenCalledOnce()
    expect(transport.sendCommand).toHaveBeenCalledWith('Page.startScreencast', expect.objectContaining({ maxWidth: 1, maxHeight: 1 }))
    transport.emit('message', {}, 'Page.screencastFrame', { sessionId: 1 })
    expect(transport.sendCommand).toHaveBeenLastCalledWith('Page.screencastFrameAck', { sessionId: 1 })
    preview.releaseRun('resize')
    expect(state.windows[0].destroyed).toBe(true)
    transport.emit('message', {}, 'Page.screencastFrame', { sessionId: 2 })
    expect(transport.sendCommand).toHaveBeenCalledTimes(2)
  } finally { preview.dispose() }
})

it('replaces the isolated HTML preview after Save As without a source revision change', async () => {
  let binding = { kind: 'file' as const, bindingVersion: 1, version: null, path: 'source.html' }
  const preview = new TaskHtmlPreview({ readDocument: async () => ({ ...snapshot, ...identity, binding }), agentBundlePath: 'fixture' })
  try {
    const request = () => preview.automationContextForDocument({ ...identity, binding, runId: 'save-as' })
    const first = await request()
    binding = { ...binding, bindingVersion: 2, path: 'offline.html' }
    const current = await request()
    expect(current).not.toBe(first)
    expect(state.windows[0].destroyed).toBe(true)
    expect(await request()).toBe(current)
  } finally { preview.dispose() }
})

it('reports a failed TSX request in an isolated preview even when the console stays silent', async () => {
  const preview = new TaskHtmlPreview({ readDocument: async () => ({ ...snapshot, ...identity,
    binding: { kind: 'file', bindingVersion: 1, version: null, path: 'index.html' } }), agentBundlePath: 'fixture' })
  const context = await preview.automationContextForDocument({ ...identity, runId: 'run', viewport: { width: 390, height: 1600 } })
  expect(state.windows[0].setContentSize).toHaveBeenCalledWith(390, 1600)
  const [, handle] = state.handleProtocol.mock.calls[0]!
  expect(context.loadDiagnostics).toEqual([])
  const response = await handle(new Request('courseware-html-preview://app/src/main.tsx?v=1'))
  expect(response.status).toBe(404)
  expect(context.loadDiagnostics).toEqual([expect.objectContaining({ level: 'error',
    source: '/src/main.tsx', message: expect.stringContaining('预览当前稿') })])
  preview.dispose()
})

it('reports isolated startup faults before iframe load and keeps a single listener until task release', async () => {
  const preview = new TaskHtmlPreview({ readDocument: async () => ({ ...snapshot, ...identity,
    binding: { kind: 'file', bindingVersion: 1, version: null, path: 'lesson.html' } }), agentBundlePath: 'fixture' })
  const frames = new HtmlActionDesktopPort()
  frames.frameToken = async () => 'page'
  const actions = new HtmlActionService({ preview, frames, images: new ObservationImageStore() })
  const emit = (level: string, message: string) => state.windows[0].webContents.emit('console-message',
    { level, message, sourceId: 'lesson.html', lineNumber: 4 })
  state.execute = async () => {
    emit('error', 'Uncaught Error: startup-failed')
    emit('error', 'Uncaught (in promise) Error: rejected')
    emit('info', 'normal log')
  }
  await actions.beginDocumentRun('run', identity)
  const contents = state.windows[0].webContents
  expect(contents.listenerCount('console-message')).toBe(1)
  expect((await actions.errors('run')).errors.map(item => item.message)).toEqual([
    'Uncaught Error: startup-failed', 'Uncaught (in promise) Error: rejected',
  ])
  for (let i = 0; i < 40; i++) emit('warning', 'later warning')
  const errors = (await actions.errors('run')).errors
  expect(errors).toHaveLength(32)
  expect(errors[0]).toMatchObject({ level: 'error', message: 'Uncaught Error: startup-failed', line: 4 })
  expect(errors.at(-1)?.level).toBe('warning')
  actions.dispose()
  preview.dispose()
  expect(contents.listenerCount('console-message')).toBe(0)
})

it('keeps an awaiting task HTML preview alive within its load fault wait and closes it on explicit task release', async () => {
  const entered = deferred<void>()
  state.execute = () => { entered.resolve(); return new Promise(() => undefined) }
  const preview = new TaskHtmlPreview({ live: { automationContextForDocument: async () => { throw new HtmlPreviewUnavailableError('missing') } } as any,
    readDocument: async () => ({ documentId: 'document', epoch: 'epoch', revision: 0,
      binding: { kind: 'file', bindingVersion: 1, path: 'lesson.html' } }) as DocumentSnapshot,
    agentBundlePath: 'fixture' })
  vi.useFakeTimers()
  const work = preview.automationContextForDocument({ documentId: 'document', epoch: 'epoch', revision: 0, runId: 'run' })
  let settled = false
  void work.then(() => { settled = true }, () => { settled = true })
  await entered.promise
  await vi.advanceTimersByTimeAsync(10_000)
  expect(settled).toBe(false)
  expect(state.windows[0].destroyed).toBe(false)
  const rejected = expect(work).rejects.toThrow('HTML 任务预览已关闭')
  preview.releaseRun('run')
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
})

it('completes a slow frozen GLX block capture at the real display scale', async () => {
  const { service, capture } = candidateCapture(), load = deferred<void>()
  state.png = Buffer.from(await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#2266cc' } }).png().toBuffer())
  state.load = () => load.promise
  vi.useFakeTimers()
  let settled = false
  const work = capture().then(result => { settled = true; return result })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(settled).toBe(false)
  expect(state.windows[0].destroyed).toBe(false)
  load.resolve()
  const result = await work
  expect(result.coverage).toMatchObject({ width: 200, height: 200, scale: { x: 2, y: 2 },
    clip: { x: 20, y: 40, width: 100, height: 100 } })
  const { bytes } = await service.readResource({ runId: 'run', resourceId: result.image.resourceId })
  expect(await sharp(bytes).metadata()).toMatchObject({ width: 200, height: 200 })
  expect(state.windows[0].destroyed).toBe(true)
  await service.stopRun('run')
})

it('cancels a frozen block capture when its task explicitly stops', async () => {
  state.load = () => new Promise(() => undefined)
  const { service, capture } = candidateCapture()
  const rejected = expect(capture()).rejects.toThrow('观察已取消')
  await service.stopRun('run')
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
})

it('reports an unresponsive frozen block capture', async () => {
  state.load = () => new Promise(() => undefined)
  vi.useFakeTimers()
  const { service, capture } = candidateCapture()
  const rejected = expect(capture()).rejects.toThrow('观察宿主准备或截图无响应')
  await vi.advanceTimersByTimeAsync(20_000)
  await rejected
  expect(state.windows[0].destroyed).toBe(true)
  await service.stopRun('run')
})

it('reports an unresponsive task HTML iframe from its actual load callback script', async () => {
  const entered = deferred<void>()
  const frame = { title: '', referrerPolicy: '', style: { cssText: '' }, src: '', setAttribute() {},
    remove: vi.fn(), onload: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined }
  state.execute = source => {
    entered.resolve()
    return new Function('document', `return (${source})`)({ createElement: () => frame, body: { append() {} } })
  }
  const preview = new TaskHtmlPreview({ live: { automationContextForDocument: async () => { throw new HtmlPreviewUnavailableError('missing') } } as any,
    readDocument: async () => ({ documentId: 'document', epoch: 'epoch', revision: 0,
      binding: { kind: 'file', bindingVersion: 1, path: 'lesson.html' } }) as DocumentSnapshot,
    agentBundlePath: 'fixture' })
  vi.useFakeTimers()
  const work = preview.automationContextForDocument({ documentId: 'document', epoch: 'epoch', revision: 0, runId: 'run' })
  const rejected = expect(work).rejects.toThrow('HTML 任务预览无响应')
  await entered.promise
  await vi.advanceTimersByTimeAsync(15_000)
  await rejected
  expect(frame.remove).toHaveBeenCalledOnce()
  expect(state.windows[0].destroyed).toBe(true)
})
