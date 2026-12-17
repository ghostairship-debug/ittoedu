import { componentSurface, type ComponentContainerReadModel } from '../../../shared/contracts/component-platform/project'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { BrowserWindow, session } from 'electron'
import { installEditorProtocol } from '../../protocols'
import { configureRestrictedSession } from '../../security'
import { PreviewNetworkPolicy } from '../../previewNetworkPolicy'
import type { ViewObservationCapture, ViewObservationIdentity, ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { buildPublishedCourseV3 } from '../../../core/publish/componentPlatform'
import { InMemoryComponentCompilation } from '../../../core/components/compilation/InMemoryComponentCompilation'
import { createEsbuildComponentCompiler } from '../contentApply/compilation/esbuildComponentCompiler'
import { ObservationBootstrapService } from './ObservationBootstrapService'
import type { PublishedCourseV3 } from '../../../shared/contracts/component-platform/published'
import { waitForCaptureFramePaint } from './captureFramePaint'
import { frozenCandidateObservationBindingSchema, observationEntryState, observationSnapshotMatches, sameFrozenCandidateObservation,
  sameObservationIdentity } from '../../../shared/workbench/viewObservation'
import { observationDocumentIdentityMatches, type ViewObservationDocumentIdentity } from './observationSourceIdentity'
import type { PublishedActionPreviewPort, PublishedActionTarget } from './HtmlActionService'
import type { PublishedActionAutomationContext } from './HtmlActionDesktopPort'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'
import { captureRenderedContent } from './HtmlActionDesktopPort'
import { measureProgramLayout, type ProgramLayoutInput } from './programLayout'
type ObservationWorkerResult = Awaited<ReturnType<PublishedActionPreviewPort['readState']>> & { rect?: { x: number; y: number; width: number; height: number } }

export interface ViewObservationDesktopOptions {
  rendererEntryUrl: string
  /** The app supplies its DocumentHost owner; standalone capture compiles lazily when needed. */
  compilation?: Pick<InMemoryComponentCompilation, 'compile'>
  /** Interactive contexts recheck their canonical document before any input. */
  snapshot?(documentId: string): Promise<import('../../../shared/workbench/document').DocumentSnapshot>
  currentIdentity?(documentId: string): Promise<ViewObservationDocumentIdentity>
  /** Main supplies a trusted mounted-host capture that returns null unless its identity matches. */
  liveCapture?(input: { identity: ViewObservationIdentity; signal?: AbortSignal }): Promise<ViewObservationCapture | null>
}

interface PublishedCaptureTarget {
  locationId: string; stateId?: string | null; instanceId?: string; spatialFrameId?: string; staticExport?: true; signal?: AbortSignal; interactive?: true
  viewport?: ObservationViewport
  /** A local checker may exercise runtime state, but cannot submit to external endpoints. */
  frozenReview?: true
}
type PublishedCapture = Omit<ViewObservationCapture, 'identity'>

function observationViewport(project: ComponentContainerReadModel, locationId: string) {
  return componentSurface(project, locationId)?.designSize ?? { width: 1280, height: 720 }
}

/** A no-preload, isolated Published playback host. It never navigates the user's editor. */
interface PreparedObservationHost {
  token: string
  worker: BrowserWindow
  initial: ObservationWorkerResult
  capture(): Promise<PublishedCapture>
  read(): Promise<ObservationWorkerResult>
  select(locationId: string, stateId: string | null, viewport: { width: number; height: number }): Promise<ObservationWorkerResult>
  reset(input: PublishedCaptureTarget, publication: { payload: PublishedCourseV3; diagnostics: string[] }): Promise<void>
  close(): Promise<void>
}

export interface PublishedObservationCaptureJob {
  capture(input: Omit<PublishedCaptureTarget, 'signal' | 'interactive'> & { published: PublishedCourseV3 }): Promise<PublishedCapture>
  close(): Promise<void>
}

export class ViewObservationDesktopService implements PublishedActionPreviewPort {
  private readonly owned = new Map<string, { context: PublishedActionAutomationContext; host: PreparedObservationHost;
    viewport?: ObservationViewport; snapshot?: ViewObservationSnapshot }>()
  private readonly stopped = new Set<string>()
  private readonly compilation: Pick<InMemoryComponentCompilation, 'compile'>
  constructor(private readonly options: ViewObservationDesktopOptions) {
    let standalone: InMemoryComponentCompilation | undefined
    this.compilation = options.compilation ?? { compile: input =>
      (standalone ??= new InMemoryComponentCompilation(createEsbuildComponentCompiler())).compile(input) }
  }

  captureLive = async (input: { identity: ViewObservationIdentity; signal?: AbortSignal }): Promise<ViewObservationCapture | null> =>
    this.options.liveCapture ? this.options.liveCapture(input) : null

  /** Each revision gets a local-only Player, independent of the user's viewport and live interaction state. */
  compareProgramLayout(input: ProgramLayoutInput) {
    return measureProgramLayout(input, ({ project, resources }, target) =>
      this.openPrepared({ ...target, interactive: true, frozenReview: true }, async resource => {
        const publication = await buildPublishedCourseV3({ project, assetBytes: resources.assets, componentFiles: resources.components }, {
          compilation: this.compilation, assetUrl: (asset, content) => resource(content, asset.mimeType ?? 'application/octet-stream').url })
        return { payload: publication.payload, diagnostics: publication.diagnostics.map(item => item.message) }
      }))
  }

  captureIsolated = async (input: { identity: ViewObservationIdentity; snapshot: ViewObservationSnapshot;
    viewport?: ObservationViewport; signal?: AbortSignal }): Promise<ViewObservationCapture> => {
    const { project, resources } = input.snapshot.model
    const capture = await this.capturePrepared({ ...input.identity, viewport: input.viewport, signal: input.signal }, async resource => {
      const publication = await buildPublishedCourseV3({ project, assetBytes: resources.assets, componentFiles: resources.components }, { compilation: this.compilation,
        assetUrl: (asset, content) => resource(content, asset.mimeType ?? 'application/octet-stream').url })
      return { payload: publication.payload, diagnostics: publication.diagnostics.map(diagnostic => diagnostic.message) }
    })
    return { ...capture, identity: input.identity }
  }

  /** Frozen export payloads use the same isolated host as view.observe. */
  capturePublished = (input: PublishedCaptureTarget & { published: PublishedCourseV3 }): Promise<PublishedCapture> =>
    this.capturePrepared(input, async () => ({ payload: input.published, diagnostics: [] }))

  /** One export owns one hidden window. Each image still starts a new Player. */
  createPublishedCaptureJob(signal?: AbortSignal): PublishedObservationCaptureJob {
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const owner: { host?: PreparedObservationHost } = {}
    const takeHost = (): PreparedObservationHost | undefined => {
      const current = owner.host; owner.host = undefined
      return current
    }
    let closed = false, closing: Promise<void> | undefined
    let queue = Promise.resolve()
    return {
      capture: input => {
        const work = queue.then(async () => {
          if (closed || controller.signal.aborted) throw new Error('输出捕获已结束')
          const { published, ...target } = input
          const publication = { payload: published, diagnostics: [] }
          try {
            let current = owner.host
            if (current) await current.reset({ ...target, signal: controller.signal }, publication)
            else { current = await this.openPrepared({ ...target, signal: controller.signal }, async () => publication); owner.host = current }
            if (closed || controller.signal.aborted) throw new Error('输出捕获已结束')
            return await current.capture()
          } catch (error) {
            const failed = takeHost()
            await failed?.close()
            throw error
          }
        })
        queue = work.then(() => {}, () => {})
        return work
      },
      close: () => {
        if (closing) return closing
        closed = true; controller.abort(); signal?.removeEventListener('abort', abort)
        closing = (async () => {
          const current = takeHost()
          await current?.close()
          await queue
          const late = takeHost()
          await late?.close()
        })()
        return closing
      },
    }
  }

  async contextForTarget(input: PublishedActionTarget & { runId: string }): Promise<PublishedActionAutomationContext> {
    if (this.stopped.has(input.runId) || input.signal?.aborted) throw new Error('课件观察已停止')
    const frozenCandidate = input.frozenCandidate === undefined ? undefined : frozenCandidateObservationBindingSchema.parse(input.frozenCandidate)
    const snapshot = frozenCandidate ? structuredClone(input.snapshot) : input.snapshot
    if (!observationSnapshotMatches(snapshot, input.identity, input.identity.projectId)) throw new Error('课件观察来源与正式文档不符')
    const previous = this.owned.get(input.runId)
    if (previous && (previous.context.frozenCandidate || frozenCandidate)
      && previous.context.frozenCandidate?.candidateId !== frozenCandidate?.candidateId)
      throw new Error('同一检查运行不能更换冻结候选或改用当前正式文档')
    if (frozenCandidate && previous?.context.frozenCandidate?.scope === frozenCandidate.scope) {
      if (!sameFrozenCandidateObservation(previous.context.frozenCandidate, frozenCandidate)
        || !sameObservationIdentity({ ...previous.context.identity, stateId: undefined, viewGeneration: undefined },
          { ...input.identity, stateId: undefined, viewGeneration: undefined })
        || previous.context.identity.projectId !== input.identity.projectId
        || !previous.snapshot || !isDeepStrictEqual(previous.snapshot.model, snapshot.model))
        throw new Error('冻结候选范围的原身份或字节不能替换')
    }
    if (!frozenCandidate) {
      if (!this.options.snapshot && !this.options.currentIdentity) throw new Error('课件观察缺少当前文档读取端口')
      await this.assertCurrentSource(input.identity)
    }
    const viewport = input.viewport ?? (previous?.context.identity.documentId === input.identity.documentId
      && previous.context.identity.epoch === input.identity.epoch ? previous.viewport : undefined)
    const sameSource = previous && previous.context.identity.documentId === input.identity.documentId
      && previous.context.identity.epoch === input.identity.epoch && previous.context.identity.revision === input.identity.revision
      && previous.context.identity.projectId === input.identity.projectId
      && sameFrozenCandidateObservation(previous.context.frozenCandidate, frozenCandidate) && !previous.host.worker.isDestroyed()
    const { project, resources } = snapshot.model
    const entryStateId = observationEntryState(project, input.identity.locationId, input.identity.stateId)
    let host: PreparedObservationHost
    if (sameSource) host = previous.host
    else {
      // A closed frozen carrier retains its original candidate binding until
      // this run releases it; a failed switch cannot authorize another candidate.
      if (previous) { if (!previous.context.frozenCandidate) this.owned.delete(input.runId); await previous.host.close() }
      host = await this.openPrepared({ ...input.identity, stateId: entryStateId, viewport, interactive: true, signal: input.signal,
        ...(frozenCandidate ? { frozenReview: true as const } : {}) }, async resource => {
        const publication = await buildPublishedCourseV3({ project, assetBytes: resources.assets, componentFiles: resources.components }, {
          compilation: this.compilation, assetUrl: (asset, content) => resource(content, asset.mimeType ?? 'application/octet-stream').url })
        return { payload: publication.payload, diagnostics: publication.diagnostics.map(item => item.message) }
      })
    }
    try {
      if (this.stopped.has(input.runId) || input.signal?.aborted) throw new Error('课件观察已停止')
      const current = await host.read()
      const stateId = frozenCandidate && input.identity.stateId === undefined && current.locationId === input.identity.locationId
        ? current.stateId : entryStateId
      const locationChanged = current.locationId !== input.identity.locationId || current.stateId !== stateId
      const [width, height] = host.worker.getContentSize()
      const size = viewport ?? (sameSource && !locationChanged ? { width, height }
        : observationViewport(snapshot.model.project, input.identity.locationId))
      if (locationChanged || width !== size.width || height !== size.height) {
        host.worker.setContentSize(Math.ceil(size.width), Math.ceil(size.height))
        await host.select(input.identity.locationId, stateId, size)
      }
      const frame = host.worker.webContents.mainFrame
      const context: PublishedActionAutomationContext = { kind: 'published', runId: input.runId,
        ...(frozenCandidate ? { frozenCandidate } : {}),
        identity: { ...input.identity, viewGeneration: host.token }, webContentsId: host.worker.webContents.id,
        frameProcessId: frame.processId, frameToken: frame.frameToken, url: frame.url }
      this.owned.set(input.runId, { context: structuredClone(context), host, viewport, ...(frozenCandidate ? { snapshot } : {}) })
      await this.currentContext(context)
      return context
    } catch (error) { if (!frozenCandidate) this.owned.delete(input.runId); await host.close(); throw error }
  }

  async currentContext(context: PublishedActionAutomationContext): Promise<PublishedActionAutomationContext> {
    const owned = this.owned.get(context.runId)
    if (this.stopped.has(context.runId) || !owned || owned.host.worker.isDestroyed()
      || owned.context.webContentsId !== context.webContentsId || owned.host.token !== context.identity.viewGeneration
      || owned.context.identity.projectId !== context.identity.projectId
      || !sameObservationIdentity(owned.context.identity, context.identity)
      || !sameFrozenCandidateObservation(owned.context.frozenCandidate, context.frozenCandidate))
      throw new Error('课件观察载体已停止或切换，请重新观察')
    const frame = owned.host.worker.webContents.mainFrame
    if (frame.detached || frame.isDestroyed() || frame.processId !== context.frameProcessId || frame.frameToken !== context.frameToken)
      throw new Error('课件观察页面已重新载入，请重新观察')
    if (owned.context.frozenCandidate) {
      if (!owned.snapshot || !observationSnapshotMatches(owned.snapshot, context.identity, context.identity.projectId))
        throw new Error('冻结观察载体与原快照身份不一致')
    } else await this.assertCurrentSource(context.identity)
    return context
  }

  private async assertCurrentSource(identity: PublishedActionAutomationContext['identity']): Promise<void> {
    const current = this.options.currentIdentity
      ? observationDocumentIdentityMatches(await this.options.currentIdentity(identity.documentId), identity)
      : this.options.snapshot && observationSnapshotMatches(await this.options.snapshot(identity.documentId), identity, identity.projectId)
    if (!current) throw new Error('课件来源版本已改变，请重新观察')
  }

  async readState(context: PublishedActionAutomationContext): Promise<ObservationWorkerResult> {
    await this.currentContext(context)
    const owned = this.owned.get(context.runId)!, result = await owned.host.read()
    await this.currentContext(context)
    if (context.frozenCandidate && (!owned.snapshot || !observationSnapshotMatches(owned.snapshot,
      { ...context.identity, locationId: result.locationId, stateId: result.stateId }, context.identity.projectId)))
      throw new Error('冻结观察运行状态不属于原候选快照')
    return result
  }

  releaseRun(runId: string): void {
    this.stopped.add(runId)
    const owned = this.owned.get(runId)
    this.owned.delete(runId)
    if (owned) void owned.host.close()
  }

  releaseContext(context: PublishedActionAutomationContext): void {
    const owned = this.owned.get(context.runId)
    if (owned?.context.webContentsId !== context.webContentsId || owned.host.token !== context.identity.viewGeneration
      || !sameFrozenCandidateObservation(owned.context.frozenCandidate, context.frozenCandidate)) return
    if (!owned.context.frozenCandidate) this.owned.delete(context.runId)
    void owned.host.close()
  }

  releaseDocument(documentId: string): void {
    for (const [runId, owned] of this.owned) if (owned.context.identity.documentId === documentId) {
      if (!owned.context.frozenCandidate) this.owned.delete(runId)
      void owned.host.close()
    }
  }

  dispose(): void { for (const runId of this.owned.keys()) this.releaseRun(runId) }

  private capturePrepared = async (input: PublishedCaptureTarget,
    prepare: (resource: (content: Uint8Array, mime: string) => { url: string; byteLength: number }) =>
      Promise<{ payload: PublishedCourseV3; diagnostics: string[] }>): Promise<PublishedCapture> => {
    const host = await this.openPrepared(input, prepare)
    try { return await host.capture() } finally { await host.close() }
  }

  private openPrepared = async (input: PublishedCaptureTarget,
    prepare: (resource: (content: Uint8Array, mime: string) => { url: string; byteLength: number }) =>
      Promise<{ payload: PublishedCourseV3; diagnostics: string[] }>): Promise<PreparedObservationHost> => {
    if (input.signal?.aborted) throw new Error('观察已取消')
    const token = randomUUID()
    const binarySources = new Map<string, { bytes: Uint8Array; mime: string }>()
    const resource = (content: Uint8Array, mime: string) => {
      const pathname = `/_observation/${token}/${binarySources.size}`
      binarySources.set(pathname, { bytes: content, mime })
      return { url: `courseware-editor://app${pathname}`, byteLength: content.byteLength }
    }
    const publication = await prepare(resource)
    let project = publication.payload, target = input
    const entry = new URL('observation.html', this.options.rendererEntryUrl).toString()
    const entryUrl = new URL(entry), entryOrigin = entryUrl.origin === 'null' ? `${entryUrl.protocol}//${entryUrl.host}` : entryUrl.origin
    const connectOrigins = () => target.frozenReview ? [] : project.logic?.network?.connectOrigins ?? []
    const bootstrap = new ObservationBootstrapService({ token, entryOrigin, connectOrigins })
    const payloadPath = `/_observation/${token}/payload/${randomUUID()}`
    const payloadUrl = `courseware-editor://app${payloadPath}`
    const workerInput = (diagnostics: string[]) => ({ published: project, locationId: target.locationId, stateId: target.stateId ?? null,
      viewport: target.viewport ?? observationViewport(project, target.locationId),
      bootstrapBaseUrl: bootstrap.baseUrl, diagnostics,
      instanceId: target.instanceId, spatialFrameId: target.spatialFrameId, staticExport: target.staticExport, interactive: target.interactive })
    let payload = workerInput(publication.diagnostics)
    const isolatedSession = session.fromPartition(`observation-${randomUUID()}`)
    let closed = false
    installEditorProtocol(isolatedSession, async (url, request) => {
      if (url.hostname === 'app' && url.pathname === payloadPath) {
        const headers = { 'Access-Control-Allow-Origin': entryOrigin, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Vary': 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }
        const reply = (status: number, body?: string) => new Response(body ?? null, { status, headers })
        if (closed) return reply(410, 'Observation closed')
        if (url.search) return reply(400, 'Invalid observation payload')
        const origin = request.headers.get('Origin')
        if (origin && origin !== entryOrigin) return reply(403, 'Invalid observation origin')
        const method = request.method.toUpperCase()
        if (method === 'OPTIONS') return reply(204)
        if (method !== 'GET' && method !== 'HEAD') return reply(405, 'Method not allowed')
        return reply(200, method === 'HEAD' ? undefined : JSON.stringify(payload))
      }
      const bootstrapResponse = await bootstrap.handle(url, request)
      if (bootstrapResponse) return bootstrapResponse
      const entry = url.hostname === 'app' ? binarySources.get(url.pathname) : undefined
      if (!entry) return undefined
      const body = entry.bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.byteLength) : Uint8Array.from(entry.bytes)
      return new Response(body, { headers: { 'Content-Type': entry.mime, 'Cache-Control': 'no-store' } })
    })
    const network = new PreviewNetworkPolicy(), base = new URL(this.options.rendererEntryUrl)
    network.replaceBaseOrigins(['http:', 'https:'].includes(base.protocol) ? [base.origin] : [])
    const owner = { processId: 0, frameToken: token, documentToken: token }
    network.activateDocument(owner)
    network.replacePreviewLease({ leaseId: token, connectOrigins: connectOrigins(), remoteAssetUrls: [] }, owner)
    configureRestrictedSession(isolatedSession, url => network.allowsRequest(url))
    const size = input.viewport ?? observationViewport(project, input.locationId)
    const worker = new BrowserWindow({ width: size.width, height: size.height, useContentSize: true, frame: false, show: false,
      ...(input.interactive !== true ? { transparent: true, backgroundColor: '#00000000' } : {}),
      skipTaskbar: true, webPreferences: { session: isolatedSession, contextIsolation: true, sandbox: true,
        // Trusted OOPIF input uses the ordinary hidden-window path, as TaskHtmlPreview does.
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false, offscreen: input.interactive !== true } })
    const contents = worker.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event, url) => { if (url !== entry) event.preventDefault() })
    let rejectStop!: (error: Error) => void
    const stopped = new Promise<never>((_, reject) => { rejectStop = reject })
    void stopped.catch(() => undefined)
    let closing: Promise<void> | undefined
    const close = (reason = new Error('观察宿主已关闭')): Promise<void> => {
      if (closing) return closing
      closed = true
      rejectStop(reason)
      input.signal?.removeEventListener('abort', onAbort)
      worker.removeListener('closed', onClosed)
      contents.removeListener('render-process-gone', onGone)
      if (!worker.isDestroyed()) worker.destroy()
      binarySources.clear(); bootstrap.dispose()
      isolatedSession.protocol.unhandle('courseware-editor')
      closing = isolatedSession.clearStorageData()
      return closing
    }
    const fail = (message: string) => { void close(new Error(message)) }
    const onAbort = () => fail('观察已取消')
    const onGone = () => fail('观察宿主异常退出')
    const onClosed = () => fail('观察宿主已关闭')
    input.signal?.addEventListener('abort', onAbort, { once: true })
    contents.once('render-process-gone', onGone); worker.once('closed', onClosed)
    if (input.signal?.aborted) onAbort()
    const withFaultWait = async <T>(work: () => Promise<T>, message: string): Promise<T> => {
      if (closed || input.signal?.aborted) throw new Error('观察宿主已关闭')
      const faultWait = setTimeout(() => fail(message), 20_000)
      try { return await Promise.race([stopped, work()]) }
      finally { clearTimeout(faultWait) }
    }
    try {
      const run = async () => {
        const outcome = await contents.executeJavaScript(`window.__COURSEWARE_OBSERVATION_RUN__(${JSON.stringify(payloadUrl)})`) as ObservationWorkerResult
        if (input.signal?.aborted || closed) throw new Error('观察已取消')
        if (outcome.locationId !== target.locationId || !target.interactive && (outcome.stateId ?? null) !== (target.stateId ?? null))
          throw new Error('观察宿主加载了错误页面或状态')
        if (target.interactive) {
          // Start native capture after mount so the hidden interactive host is
          // compositing at normal speed before its first observation waits on rAF.
          // The action port owns the paint-ready DOM and screenshot capture.
          await contents.capturePage()
        } else await waitForCaptureFramePaint(contents.mainFrame, token)
        return outcome
      }
      let initial = await withFaultWait(async () => {
        await worker.loadURL(entry)
        return run()
      }, '观察宿主准备或截图无响应')
      const read = () => withFaultWait(() => contents.executeJavaScript('window.__COURSEWARE_OBSERVATION_READ__()') as Promise<ObservationWorkerResult>, '观察宿主读取无响应')
      return { token, worker, get initial() { return initial }, close, read,
        reset: (next, publication) => withFaultWait(async () => {
          target = next; project = publication.payload; binarySources.clear(); bootstrap.clear()
          payload = workerInput(publication.diagnostics)
          network.replacePreviewLease({ leaseId: token, connectOrigins: connectOrigins(), remoteAssetUrls: [] }, owner)
          const size = target.viewport ?? observationViewport(project, target.locationId)
          worker.setContentSize(Math.ceil(size.width), Math.ceil(size.height))
          initial = await run()
        }, '观察宿主准备或截图无响应'),
        select: (locationId, stateId, viewport) => withFaultWait(() => contents.executeJavaScript(`window.__COURSEWARE_OBSERVATION_SELECT__(${JSON.stringify(locationId)},${JSON.stringify(stateId)},${JSON.stringify(viewport)})`) as Promise<ObservationWorkerResult>, '观察宿主切换无响应'),
        capture: () => withFaultWait(async () => {
          const current = target.interactive ? await read() : initial, rect = current.rect
          if (rect && !target.interactive) {
            // capturePage clips to the hidden window's viewport. A local Flow
            // picture can be taller than its author viewport: expand only this
            // owned window, leaving the renderer's explicitly sized root and
            // the captured instance's local viewport unchanged.
            const [width, height] = worker.getContentSize()
            const captureWidth = Math.max(width, Math.ceil(rect.x + rect.width))
            const captureHeight = Math.max(height, Math.ceil(rect.y + rect.height))
            if (captureWidth !== width || captureHeight !== height) worker.setContentSize(captureWidth, captureHeight)
          }
          await waitForCaptureFramePaint(contents.mainFrame, randomUUID())
          const renderedContent = await captureRenderedContent(contents.mainFrame, input.signal)
          const bitmap = await contents.capturePage(rect ? { x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) } : undefined)
          const size = bitmap.getSize()
          if (size.width < 1 || size.height < 1 || bitmap.isEmpty()) throw new Error('观察宿主未生成真实画面')
          return { png: new Uint8Array(bitmap.toPNG()), width: size.width, height: size.height, structure: current.structure, diagnostics: current.diagnostics, renderedContent,
            ...(current.runtimeDiagnostics ? { runtimeDiagnostics: current.runtimeDiagnostics } : {}),
            ...(current.navigation ? { navigation: current.navigation } : {}) }
        }, '观察宿主准备或截图无响应') }
    } catch (error) { await close(); throw error }
  }
}
