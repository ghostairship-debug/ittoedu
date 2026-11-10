// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { setRootContainers } from '../helpers/glxWorkFixture'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import type { HtmlActionFramePort, PublishedActionAutomationContext } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { FrozenCandidateObservationBinding, ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

const native = vi.hoisted(() => ({ windows: [] as any[], sessions: [] as any[], nextId: 0 }))
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Window extends EventEmitter {
    readonly id = ++native.nextId
    destroyed = false
    locationId = ''
    stateId: string | null = null
    title = ''
    value = ''
    clicks = 0
    actions = 0
    selections = 0
    dropNextAck = false
    hangNextAck = false
    nextState: string | undefined
    nextLocation: string | undefined
    readonly webContents: any
    constructor(readonly options: any) {
      super()
      const frame = { processId: this.id + 100, frameToken: 'frame-' + this.id, url: '', detached: false,
        isDestroyed: () => this.destroyed }
      this.webContents = Object.assign(new EventEmitter(), { id: this.id, mainFrame: frame,
        setWindowOpenHandler() {}, executeJavaScript: (source: string) => this.execute(source) })
      native.windows.push(this)
    }
    async loadURL(url: string) { this.webContents.mainFrame.url = url }
    getContentSize() { return [this.options.width, this.options.height] }
    setContentSize(width: number, height: number) { this.options.width = width; this.options.height = height }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed') } }
    read() {
      return { locationId: this.locationId, stateId: this.stateId,
        structure: [this.title, 'clicks:' + this.clicks + ';value:' + this.value], diagnostics: [] }
    }
    async execute(source: string) {
      if (source.startsWith('window.__COURSEWARE_OBSERVATION_RUN__(')) {
        const url = JSON.parse(source.slice(source.indexOf('(') + 1, -1)) as string
        const response = await this.options.webPreferences.session.resource(new URL(url), new Request(url))
        const payload = await response.json()
        this.locationId = payload.locationId; this.stateId = payload.stateId ?? null
        this.title = payload.published.title
      } else if (source.startsWith('window.__COURSEWARE_OBSERVATION_SELECT__(')) {
        const [locationId, stateId] = JSON.parse('[' + source.slice(source.indexOf('(') + 1, -1) + ']')
        this.selections++; this.locationId = locationId; this.stateId = stateId
      }
      return this.read()
    }
  }
  return { BrowserWindow: Window, session: { fromPartition: (partition: string) => {
    const value = { partition, protocol: { unhandle: vi.fn() }, clearStorageData: vi.fn(async () => undefined),
      resource: undefined as any, allowsRequest: undefined as any }
    native.sessions.push(value)
    return value
  } } }
})
vi.mock('../../src/main/protocols', () => ({ installEditorProtocol(session: any, resource: any) { session.resource = resource } }))
vi.mock('../../src/main/security', () => ({ configureRestrictedSession(session: any, allowsRequest: any) { session.allowsRequest = allowsRequest } }))
vi.mock('../../src/main/workbench/observation/captureFramePaint', () => ({ waitForCaptureFramePaint: async () => undefined }))

const disposals: Array<() => void> = []
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose()
  for (const worker of native.windows.splice(0)) worker.destroy()
  native.sessions.splice(0)
})

function fixture() {
  const project = createBlankCourseProjectV10('Original frozen bytes')
  setRootContainers(project, ['first', 'second'].map(id => ({ id, kind: 'slide' as const, title: id, childIds: [],
    presentation: { states: [{ id: 'revealed', title: 'Revealed', overrides: {} }] } })))
  project.logic = { courseState: [], navigationGuards: [], network: { connectOrigins: ['https://example.invalid'] } }
  const snapshot: ViewObservationSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'frozen.glx' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const live = structuredClone(snapshot)
  const readLive = vi.fn(async () => live)
  const images = new ObservationImageStore()
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', snapshot: readLive })
  const windowFor = (context: { webContentsId: number }) => native.windows.find(worker => worker.id === context.webContentsId)!
  const frames: HtmlActionFramePort = {
    async frameToken(context) { return (context as PublishedActionAutomationContext).frameToken },
    async observe(context) {
      const worker = windowFor(context)
      return { url: worker.webContents.mainFrame.url, title: worker.title, readyState: 'complete', pageIndex: 0, pageCount: 2,
        viewport: { width: worker.options.width, height: worker.options.height }, structure: [], diagnostics: [], elements: [
          { path: [0], fingerprint: 'button', tag: 'button', role: 'button', label: 'Advance', text: 'Advance',
            editable: false, rect: { x: 0, y: 0, width: 80, height: 30 } },
          { path: [1], fingerprint: 'input', tag: 'input', role: 'textbox', label: 'Answer', text: '',
            editable: true, value: worker.value, rect: { x: 0, y: 40, width: 80, height: 30 } },
        ] }
    },
    async act(context, _frame, input, isCurrent) {
      if (!isCurrent?.()) throw new Error('Stopped before dispatch')
      const worker = windowFor(context)
      worker.actions++
      if (input.type === 'click') worker.clicks++
      else worker.value = input.value
      if (worker.nextState) { worker.stateId = worker.nextState; worker.nextState = undefined }
      if (worker.nextLocation) { worker.locationId = worker.nextLocation; worker.nextLocation = undefined }
      if (worker.dropNextAck) { worker.dropNextAck = false; throw new Error('Lost original ACK') }
      if (worker.hangNextAck) return new Promise(() => undefined)
      return { applied: true }
    },
    async capture() { return { png, width: 1, height: 1 } },
    async navigate() { throw new Error('No synthetic navigation') },
    onDiagnostic() { return () => {} },
  }
  const actions = new HtmlActionService({ preview: { async automationContext() { throw new Error('No HTML authority') },
    async automationContextForDocument() { throw new Error('No HTML authority') } }, frames, published: desktop, images })
  const views = new ViewObservationService({ snapshot: readLive, images, captureIsolated: desktop.captureIsolated,
    observeInteractive: input => actions.observePublished(input.runId, { ...input, identity: { ...input.identity, projectId: input.projectId } }) })
  disposals.push(() => { actions.dispose(); desktop.dispose() })
  const binding = (scope = 'first', candidateId = 'candidate:original'): FrozenCandidateObservationBinding =>
    ({ candidateId, scope: '/' + scope, scopeVersion: 'sha256:' + scope })
  const observe = (runId: string, locationId = 'first', candidateId = 'candidate:original', source = snapshot) =>
    views.observeFrozen({ runId, requestId: runId + ':' + locationId, snapshot: source, locationId, frozenCandidate: binding(locationId, candidateId) })
  const target = (locationId = 'first') => ({ snapshot, identity: { documentId: snapshot.documentId, epoch: snapshot.epoch,
    revision: snapshot.revision, projectId: project.id, locationId }, frozenCandidate: binding(locationId) })
  const worker = (observation: { identity: { viewGeneration?: string } }) => {
    const owned = (desktop as any).owned as Map<string, { context: PublishedActionAutomationContext; host: { worker: any } }>
    return [...owned.values()].find(value => value.context.identity.viewGeneration === observation.identity.viewGeneration)!.host.worker
  }
  return { snapshot, live, readLive, images, desktop, actions, views, observe, target, binding, worker }
}

it('uses two independent child runtimes and retains original bytes while the formal document advances', async () => {
  const f = fixture(), original = structuredClone(f.snapshot)
  const [left, right] = await Promise.all([f.observe('left'), f.observe('right')])
  expect(left.identity.viewGeneration).not.toBe(right.identity.viewGeneration)
  expect(f.worker(left)).not.toBe(f.worker(right))
  f.live.revision = 9; f.live.model.project.title = 'Unrelated current document'
  const filled = await f.actions.inputPublished('left', { operationId: 'left-input', handle: left.elements![1]!.handle, value: 'kept only on left' })
  const untouched = await f.observe('right')
  expect(filled.structure).toContain('clicks:0;value:kept only on left')
  expect(untouched.structure).toContain('clicks:0;value:')
  expect(untouched.structure).toContain('Original frozen bytes')
  expect(filled).toMatchObject({ frozenCandidate: f.binding(), identity: { revision: 1 },
    actionReceipt: { operationId: 'left-input', dispatch: 'dispatched', application: 'applied', goal: 'achieved', observation: 'complete' } })
  expect(f.readLive).not.toHaveBeenCalled()
  expect(f.snapshot).toEqual(original)
})

it('keeps live canonical checks and forbids external network only for the frozen review carrier', async () => {
  const f = fixture(), frozen = await f.observe('checker')
  expect(f.worker(frozen).options.webPreferences.session.allowsRequest('https://example.invalid/submit')).toBe(false)
  const live = await f.views.observe({ runId: 'live', requestId: 'live-view', documentId: 'doc', epoch: 'epoch', revision: 1,
    projectId: f.live.model.project.id, locationId: 'first' })
  expect(f.worker(live).options.webPreferences.session.allowsRequest('https://example.invalid/submit')).toBe(true)
  f.live.revision++
  await expect(f.actions.clickPublished('live', { operationId: 'stale-live', handle: live.elements![0]!.handle })).rejects.toThrow('来源版本已改变')
  expect(f.worker(live).actions).toBe(0)
  expect(f.worker(frozen).options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
})

it('rejects cross-run handles, forged contexts, changed candidates and changed frozen bytes', async () => {
  const f = fixture(), first = await f.observe('first'), other = await f.observe('other')
  expect(() => f.actions.clickPublished('other', { operationId: 'cross-run', handle: first.elements![0]!.handle })).toThrow('过期')
  const context = await f.desktop.contextForTarget({ runId: 'first', ...f.target() })
  await expect(f.desktop.currentContext({ ...context, runId: 'other' })).rejects.toThrow('载体已停止或切换')
  await expect(f.desktop.currentContext({ ...context, frozenCandidate: { ...f.binding(), scopeVersion: 'forged' } })).rejects.toThrow('载体已停止或切换')
  await expect(f.observe('first', 'first', 'candidate:other')).rejects.toThrow('不能更换冻结候选')
  const forged = structuredClone(f.snapshot); forged.model.project.title = 'Different bytes, same claimed identity'
  await expect(f.observe('first', 'first', 'candidate:original', forged)).rejects.toThrow('原身份或字节不能替换')
  expect(f.worker(other).destroyed).toBe(false)
  expect(f.readLive).not.toHaveBeenCalled()
})

it('retires handles and spent action authority when switching this candidate to another frozen scope', async () => {
  const f = fixture(), first = await f.observe('checker')
  const clicked = await f.actions.clickPublished('checker', { operationId: 'spent', handle: first.elements![0]!.handle })
  const oldWorker = f.worker(first), second = await f.observe('checker', 'second')
  expect(oldWorker.destroyed).toBe(true)
  expect(second.identity.viewGeneration).not.toBe(first.identity.viewGeneration)
  expect(second.frozenCandidate).toEqual(f.binding('second'))
  expect(() => f.actions.clickPublished('checker', { operationId: 'old-handle', handle: clicked.elements[0]!.handle })).toThrow('过期')
  expect(() => f.actions.clickPublished('checker', { operationId: 'spent', handle: second.elements![0]!.handle })).toThrow('不能重发')
  expect(f.worker(second).actions).toBe(0)
})

it('preserves unknown original action receipts and never redispatches them, including after a scope switch', async () => {
  const f = fixture(), observed = await f.observe('checker'), worker = f.worker(observed)
  worker.dropNextAck = true
  const input = { operationId: 'lost-ack', handle: observed.elements![0]!.handle }
  let failure: any
  try { await f.actions.clickPublished('checker', input) } catch (error) { failure = error }
  expect(failure).toMatchObject({ code: 'view-action-outcome-unknown', frozenCandidate: f.binding(),
    actionReceipt: { operationId: 'lost-ack', dispatch: 'dispatched', application: 'unknown', observation: 'not_requested' } })
  await expect(f.actions.clickPublished('checker', input)).rejects.toBe(failure)
  const checked = await f.observe('checker')
  expect(checked.structure).toContain('clicks:1;value:')
  await expect(f.actions.clickPublished('checker', input)).rejects.toBe(failure)
  expect(worker.actions).toBe(1)
  const second = await f.observe('checker', 'second')
  expect(() => f.actions.clickPublished('checker', { ...input, handle: second.elements![0]!.handle })).toThrow('不能重发')
})

it('stops an in-flight unknown action and its carrier without closing another child or reviving the stopped run', async () => {
  const f = fixture(), [stopped, survivor] = await Promise.all([f.observe('stop-me'), f.observe('survivor')])
  const worker = f.worker(stopped)
  worker.hangNextAck = true
  const work = f.actions.clickPublished('stop-me', { operationId: 'in-flight', handle: stopped.elements![0]!.handle })
  const rejected = expect(work).rejects.toMatchObject({ frozenCandidate: f.binding(),
    actionReceipt: { dispatch: 'dispatched', application: 'unknown' } })
  await vi.waitFor(() => expect(worker.actions).toBe(1))
  f.actions.stopRun('stop-me')
  await Promise.all([rejected, f.views.stopRun('stop-me')])
  expect(worker.destroyed).toBe(true)
  expect(f.worker(survivor).destroyed).toBe(false)
  await expect(f.observe('stop-me')).rejects.toThrow('取消')
  const usable = await f.actions.inputPublished('survivor', { operationId: 'still-active', handle: survivor.elements![1]!.handle, value: 'survived' })
  expect(usable.structure).toContain('clicks:0;value:survived')
})

it('retains legal runtime state, and reports actual navigation without relabelling the originating frozen scope', async () => {
  const f = fixture(), first = await f.observe('checker'), worker = f.worker(first)
  worker.nextState = 'revealed'
  const changed = await f.actions.clickPublished('checker', { operationId: 'state', handle: first.elements![0]!.handle })
  expect(changed.identity.stateId).toBe('revealed')
  const reobserved = await f.observe('checker')
  expect(reobserved.identity.stateId).toBe('revealed')
  expect(worker.selections).toBe(0)
  worker.nextLocation = 'second'; worker.nextState = undefined
  const navigated = await f.actions.clickPublished('checker', { operationId: 'navigate', handle: reobserved.elements![0]!.handle })
  expect(navigated).toMatchObject({ identity: { locationId: 'second', stateId: 'revealed' }, frozenCandidate: f.binding('first') })
  expect(f.actions.publishedIdentity('checker')).toMatchObject({ locationId: 'second', frozenCandidate: f.binding('first') })
  const explicit = await f.observe('checker', 'second')
  expect(explicit).toMatchObject({ identity: { locationId: 'second' }, frozenCandidate: f.binding('second') })
})
