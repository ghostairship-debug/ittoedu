// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { glxObservationTarget } from '../../src/shared/workbench/viewObservation'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'

const state = vi.hoisted(() => ({ windows: [] as any[], clearStorage: vi.fn(async () => undefined), unhandle: vi.fn(),
  load: () => new Promise<void>(() => undefined), execute: async (_source: string): Promise<unknown> => undefined,
  handlers: new Map<string, (request: Request) => Promise<Response>>(),
  resource: undefined as undefined | ((url: URL, request: Request) => Promise<Response | undefined>) }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Window extends EventEmitter {
    destroyed = false
    size: [number, number]
    readonly contents = Object.assign(new EventEmitter(), { id: 1, setWindowOpenHandler() {}, executeJavaScript: vi.fn((source: string) => state.execute(source)),
      capturePage: vi.fn(async () => ({ getSize: () => ({ width: 320, height: 180 }), isEmpty: () => false, toPNG: () => new Uint8Array([1, 2, 3]) })),
      mainFrame: { detached: false, processId: 1, frameToken: 'frame', frames: [], isDestroyed: () => false } })
    get webContents() {
      if (this.destroyed) throw new TypeError('Object has been destroyed')
      return this.contents
    }
    constructor(options: { width: number; height: number }) { super(); this.size = [options.width, options.height]; state.windows.push(this) }
    loadURL = vi.fn(() => state.load())
    getContentSize = vi.fn(() => [...this.size])
    setContentSize = vi.fn((width: number, height: number) => { this.size = [width, height] })
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed') } }
  }
  return { BrowserWindow: Window, session: { fromPartition: () => ({
    protocol: { unhandle: state.unhandle, handle: state.handlers.set.bind(state.handlers) }, clearStorageData: state.clearStorage,
  }) } }
})
vi.mock('../../src/main/protocols', () => ({ HTML_PREVIEW_SCHEME: 'courseware-preview', installEditorProtocol(_session: unknown, resource: typeof state.resource) { state.resource = resource } }))
vi.mock('../../src/main/security', () => ({ configureRestrictedSession() {} }))
vi.mock('../../src/main/workbench/observation/captureFramePaint', () => ({ waitForCaptureFramePaint: async () => undefined }))

afterEach(() => {
  state.windows.splice(0)
  state.clearStorage.mockClear()
  state.unhandle.mockClear()
  state.load = () => new Promise<void>(() => undefined)
  state.execute = async () => undefined
  state.handlers.clear()
  state.resource = undefined
  vi.useRealTimers()
})

async function interactive(renderOffice?: () => Promise<string>) {
  const { snapshot } = glxObservationFixture('Observation fault lifecycle', ['page', 'other'], data => {
    if (!renderOffice) return
    data.files['lesson.docx'] = new Uint8Array([1])
    data.canvas.blocks.push({ id: 'lesson', pageId: 'page', path: 'lesson.docx', shared: true,
      frame: { x: 30, y: 40, w: 100, h: 100, z: 1 } })
  })
  const identity = glxObservationTarget(snapshot)!
  state.load = async () => undefined
  state.execute = async () => ({ locationId: 'page', stateId: null, structure: ['ready'], diagnostics: [] })
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', renderOffice, snapshot: async () => snapshot })
  const context = await service.contextForTarget({ runId: 'run', snapshot, identity })
  return { service, context, snapshot, identity }
}

it('rejects an already pending read when its observation host closes, without waiting for the renderer promise', async () => {
  const { service, context } = await interactive()
  state.windows[0].contents.executeJavaScript.mockClear()
  state.execute = () => new Promise(() => undefined)
  const read = service.readState(context), rejected = expect(read).rejects.toThrow('观察宿主已关闭')
  await vi.waitFor(() => expect(state.windows[0].contents.executeJavaScript).toHaveBeenCalledWith('window.__COURSEWARE_OBSERVATION_READ__()'))
  service.releaseContext(context)
  await rejected
  expect(state.windows[0].isDestroyed()).toBe(true)
  expect(state.clearStorage).toHaveBeenCalledOnce()
})

it('ends an unresponsive page selection using the existing local operation fault wait', async () => {
  vi.useFakeTimers()
  const { service, snapshot, identity } = await interactive()
  state.execute = source => source.includes('__COURSEWARE_OBSERVATION_SELECT__') ? new Promise(() => undefined)
    : Promise.resolve({ locationId: 'page', stateId: null, structure: ['ready'], diagnostics: [] })
  const select = service.contextForTarget({ runId: 'run', snapshot, identity: { ...identity, locationId: 'other' } })
  const rejected = expect(select).rejects.toThrow('观察宿主切换无响应')
  await vi.waitFor(() => expect(state.windows[0].contents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('__COURSEWARE_OBSERVATION_SELECT__')))
  await vi.advanceTimersByTimeAsync(20_000)
  await rejected
  expect(state.windows[0].isDestroyed()).toBe(true)
})

it('does not deliver a late Office preview after its isolation window closed', async () => {
  let finish!: (html: string) => void
  const { service, context } = await interactive(() => new Promise(resolve => { finish = resolve }))
  const payloadUrl = /__COURSEWARE_OBSERVATION_RUN__\("([^"]+)"\)/.exec(state.windows[0].contents.executeJavaScript.mock.calls[0][0])![1]
  const payload = await (await state.resource!(new URL(payloadUrl), new Request(payloadUrl)))!.json()
  const request = new Request(payload.frames.find((frame: { blockId?: string }) => frame.blockId === 'lesson').url)
  const preview = state.handlers.get('courseware-preview')!
  const pending = preview(request)
  service.releaseContext(context)
  finish('<!doctype html><p>late source</p>')
  expect((await pending).status).toBe(410)
  expect((await preview(request)).status).toBe(410)
})

it('keeps the observation timeout after destroying its window and still releases its isolated session', async () => {
  vi.useFakeTimers()
  const { snapshot } = glxObservationFixture('Cleanup')
  const service = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html' })
  const work = service.captureIsolated({ snapshot, identity: glxObservationTarget(snapshot)! })
  const rejected = expect(work).rejects.toThrow('观察宿主准备或截图无响应')
  await vi.advanceTimersByTimeAsync(20_000)
  await rejected
  const worker = state.windows[0]
  expect(worker.isDestroyed()).toBe(true)
  expect(worker.contents.listenerCount('render-process-gone')).toBe(0)
  expect(worker.listenerCount('closed')).toBe(0)
  expect(state.unhandle).toHaveBeenCalledWith('courseware-editor')
  expect(state.clearStorage).toHaveBeenCalledOnce()
})

it('reads the private payload by nonce URL without putting publication content into evaluated JavaScript', async () => {
  const { service, context, snapshot } = await interactive()
  const source = state.windows[0].contents.executeJavaScript.mock.calls[0][0] as string
  const payloadUrl = /__COURSEWARE_OBSERVATION_RUN__\("([^"]+)"\)/.exec(source)![1]
  expect(source.length).toBeLessThan(512)
  expect(source).not.toContain(JSON.parse(snapshot.model.source).title)
  expect((await state.resource!(new URL(payloadUrl), new Request(payloadUrl, { headers: { Origin: 'https://foreign.invalid' } })))!.status).toBe(403)
  const response = (await state.resource!(new URL(payloadUrl), new Request(payloadUrl)))!
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const payload = await response.json()
  expect(payload.manifest.projectId).toBe(context.identity.projectId)
  expect(payload.files).toBeUndefined()
  const preview = state.handlers.get('courseware-preview')!
  const page = await preview(new Request(payload.frames[0].url))
  expect(page.headers.get('Cache-Control')).toContain('no-store')
  expect(await page.text()).toContain('<button>page</button>')
  service.releaseContext(context)
  expect((await state.resource!(new URL(payloadUrl), new Request(payloadUrl)))!.status).toBe(410)
})

it('keeps one isolated window when switching pages and releases it between runs', async () => {
  const { service, snapshot, identity, context } = await interactive()
  const other = { locationId: 'other', stateId: null, structure: ['Other'], diagnostics: [] }
  state.execute = async source => source.includes('__COURSEWARE_OBSERVATION_SELECT__')
    ? other : { ...other, locationId: 'page' }
  const next = await service.contextForTarget({ runId: 'run', snapshot, identity: { ...identity, locationId: 'other' } })
  expect(next.identity.viewGeneration).toBe(context.identity.viewGeneration)
  expect(state.windows).toHaveLength(1)
  expect(state.windows[0].loadURL).toHaveBeenCalledOnce()
  expect(state.windows[0].setContentSize).toHaveBeenLastCalledWith(640, 360)
  expect(state.windows[0].contents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('SELECT__("other",null,'))
  service.releaseRun('run')
  expect(state.windows[0].isDestroyed()).toBe(true)
  const fresh = await service.contextForTarget({ runId: 'other', snapshot, identity })
  expect(fresh.identity.viewGeneration).not.toBe(context.identity.viewGeneration)
  expect(state.windows).toHaveLength(2)
  service.dispose()
})

it('stops a pending read and prevents another capture from starting on a released run', async () => {
  const { service, snapshot, identity, context } = await interactive()
  state.execute = () => new Promise(() => undefined)
  state.windows[0].contents.executeJavaScript.mockClear()
  const pending = service.readState(context)
  const rejected = expect(pending).rejects.toThrow('观察宿主已关闭')
  await vi.waitFor(() => expect(state.windows[0].contents.executeJavaScript).toHaveBeenCalledOnce())
  service.releaseRun('run')
  await rejected
  await expect(service.contextForTarget({ runId: 'run', snapshot, identity })).rejects.toThrow('观察已停止')
  expect(state.windows).toHaveLength(1)
  expect(state.windows[0].isDestroyed()).toBe(true)
  expect(state.clearStorage).toHaveBeenCalledOnce()
})
