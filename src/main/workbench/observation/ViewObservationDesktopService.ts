import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { BrowserWindow, session } from 'electron'
import { HTML_PREVIEW_SCHEME, installEditorProtocol } from '../../protocols'
import { configureRestrictedSession } from '../../security'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { NavigationBinding } from '../../../shared/navigationObservation'
import type { GlxObservationInput, ViewObservationCapture, ViewObservationIdentity, ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { frozenCandidateObservationBindingSchema, glxObservationTarget, observationSnapshotMatches, sameFrozenCandidateObservation,
  sameObservationIdentity } from '../../../shared/workbench/viewObservation'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { backgroundForPage, blocksForPage, blockVisibleForReader, type ProjectData } from '../../../core/v2/guolingProject'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { renderGlxSource } from '../glx/GlxPreview'
import { glxPreviewHtmlResponse } from '../glx/GlxPreviewProtocol'
import { GLX_MEDIA_SCHEME, GlxMediaRangeProtocol } from '../media/GlxMediaRangeProtocol'
import { waitForCaptureFramePaint } from './captureFramePaint'
import { observationDocumentIdentityMatches, type ViewObservationDocumentIdentity } from './observationSourceIdentity'
import type { PublishedActionPreviewPort, PublishedActionTarget } from './HtmlActionService'
import type { PublishedActionAutomationContext } from './HtmlActionDesktopPort'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'
import { captureRenderedContent } from './HtmlActionDesktopPort'
import { measureProgramLayout, type ProgramLayoutInput } from './programLayout'

type ObservationWorkerResult = Awaited<ReturnType<PublishedActionPreviewPort['readState']>>

/** Runs only in the authored original. The GLX preview binds data-jump to real
 * pages. Arbitrary JavaScript, label text and host controls prove no binding. */
function authoredJumps(stateIds: string[]) {
  const links: { id: string; menu: boolean; x: number; y: number }[] = []
  for (const button of document.querySelectorAll<HTMLElement>('[data-jump]')) {
    if (!button.dataset.jump || button.closest('[hidden],[inert],:disabled')) continue
    if (button.dataset.jumpWhen !== undefined) {
      try {
        const when = JSON.parse(button.dataset.jumpWhen)
        if (!Array.isArray(when) || !stateIds.some(id => when.includes(id))) continue
      } catch { continue }
    }
    const summary = button.closest('details')?.querySelector(':scope > summary')
    const control = summary ?? button
    if (!control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const rect = control.getBoundingClientRect()
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2
    if (control.contains(document.elementFromPoint(x, y)))
      links.push({ id: button.dataset.jump, menu: !!summary, x: x / innerWidth, y: y / innerHeight })
  }
  return links
}

/** The canvas may crop a locally visible link or place another block over it.
 * Map the same hit point through the borderless, scaled original. */
function reachableJumps(sources: { url: string; links: ReturnType<typeof authoredJumps> }[]) {
  const frames = Array.from(document.querySelectorAll('iframe'))
  return sources.flatMap(({ url, links }) => {
    if (!links.length) return []
    const frame = frames.find(frame => frame.src === url)
    if (!frame || !frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return []
    const rect = frame.getBoundingClientRect()
    // An axis-aligned bounding box alone cannot map a point inside a rotated
    // placement. Its centre still maps to the frame's centre under affine transforms.
    const matrix = new DOMMatrix()
    for (let el: HTMLElement | null = frame; el; el = el.parentElement) {
      const transform = getComputedStyle(el).transform
      if (transform !== 'none') matrix.preMultiplySelf(new DOMMatrix(transform))
    }
    return links.filter(({ x, y }) => {
      const dx = (x - .5) * frame.clientWidth, dy = (y - .5) * frame.clientHeight
      return document.elementFromPoint(rect.x + .5 * rect.width + matrix.a * dx + matrix.c * dy,
        rect.y + .5 * rect.height + matrix.b * dx + matrix.d * dy) === frame
    })
  })
}

export interface ViewObservationDesktopOptions {
  rendererEntryUrl: string
  documentSession?(documentId: string): DocumentSession
  renderOffice?(path: string, bytes: Uint8Array, view?: ProjectData['canvas']['blocks'][number]['officeView']): Promise<string>
  /** Interactive contexts recheck their canonical document before any input. */
  snapshot?(documentId: string): Promise<import('../../../shared/workbench/document').DocumentSnapshot>
  currentIdentity?(documentId: string): Promise<ViewObservationDocumentIdentity>
  /** Main supplies a trusted mounted-host capture that returns null unless its identity matches. */
  liveCapture?(input: { identity: ViewObservationIdentity; signal?: AbortSignal }): Promise<ViewObservationCapture | null>
}

interface CaptureTarget {
  locationId: string
  stateId?: string | null
  viewport?: ObservationViewport
  signal?: AbortSignal
  responsive?: boolean
}

interface PreparedObservationHost {
  token: string
  worker: BrowserWindow
  viewport(locationId: string): ObservationViewport
  capture(): Promise<Omit<ViewObservationCapture, 'identity'>>
  read(includeNavigation?: boolean): Promise<ObservationWorkerResult>
  select(locationId: string, stateId: string | null, viewport: ObservationViewport): Promise<ObservationWorkerResult>
  close(): Promise<void>
}

export class ViewObservationDesktopService implements PublishedActionPreviewPort {
  private readonly owned = new Map<string, { context: PublishedActionAutomationContext; host: PreparedObservationHost;
    viewport?: ObservationViewport; snapshot?: ViewObservationSnapshot }>()
  private readonly stopped = new Set<string>()
  constructor(private readonly options: ViewObservationDesktopOptions) {}

  captureLive = async (input: { identity: ViewObservationIdentity; signal?: AbortSignal }): Promise<ViewObservationCapture | null> =>
    this.options.liveCapture ? this.options.liveCapture(input) : null

  compareProgramLayout(input: ProgramLayoutInput) {
    return measureProgramLayout(input, (snapshot, target) => this.openPrepared(snapshot, { ...target, responsive: true }))
  }

  captureIsolated = async (input: { identity: ViewObservationIdentity; snapshot: ViewObservationSnapshot;
    viewport?: ObservationViewport; signal?: AbortSignal }): Promise<ViewObservationCapture> => {
    const { snapshot, identity } = input
    const target = glxObservationTarget(snapshot, { pageId: identity.locationId, stateId: identity.stateId })
    if (!target || !observationSnapshotMatches(snapshot, identity, target.projectId)) throw new Error('工程观察身份已失效')
    const host = await this.openPrepared(snapshot, { ...target, viewport: input.viewport, signal: input.signal })
    try { return { ...await host.capture(), identity } }
    finally { await host.close() }
  }

  async contextForTarget(input: PublishedActionTarget & { runId: string }): Promise<PublishedActionAutomationContext> {
    if (this.stopped.has(input.runId) || input.signal?.aborted) throw new Error('工程观察已停止')
    const frozenCandidate = input.frozenCandidate === undefined ? undefined : frozenCandidateObservationBindingSchema.parse(input.frozenCandidate)
    const snapshot = frozenCandidate ? structuredClone(input.snapshot) : input.snapshot
    if (!observationSnapshotMatches(snapshot, input.identity, input.identity.projectId)) throw new Error('工程观察来源与正式文档不符')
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
      if (!this.options.snapshot && !this.options.currentIdentity) throw new Error('工程观察缺少当前文档读取端口')
      await this.assertCurrentSource(input.identity)
    }
    const viewport = input.viewport ?? (previous?.context.identity.documentId === input.identity.documentId
      && previous.context.identity.epoch === input.identity.epoch ? previous.viewport : undefined)
    const sameSource = previous && previous.context.identity.documentId === input.identity.documentId
      && previous.context.identity.epoch === input.identity.epoch && previous.context.identity.revision === input.identity.revision
      && previous.context.identity.projectId === input.identity.projectId
      && sameFrozenCandidateObservation(previous.context.frozenCandidate, frozenCandidate) && !previous.host.worker.isDestroyed()
    const entryStateId = glxObservationTarget(snapshot, { pageId: input.identity.locationId, stateId: input.identity.stateId })!.stateId
    let host: PreparedObservationHost
    if (sameSource) host = previous.host
    else {
      // A closed frozen carrier retains its original candidate binding until
      // this run releases it; a failed switch cannot authorize another candidate.
      if (previous) { if (!previous.context.frozenCandidate) this.owned.delete(input.runId); await previous.host.close() }
      host = await this.openPrepared(snapshot, { locationId: input.identity.locationId, stateId: entryStateId, viewport, signal: input.signal })
    }
    try {
      if (this.stopped.has(input.runId) || input.signal?.aborted) throw new Error('工程观察已停止')
      const current = await host.read()
      const stateId = frozenCandidate && input.identity.stateId === undefined && current.locationId === input.identity.locationId
        ? current.stateId : entryStateId
      const locationChanged = current.locationId !== input.identity.locationId || current.stateId !== stateId
      const [width, height] = host.worker.getContentSize()
      const size = viewport ?? (sameSource && !locationChanged ? { width, height }
        : host.viewport(input.identity.locationId))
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
      throw new Error('工程观察载体已停止或切换，请重新观察')
    const frame = owned.host.worker.webContents.mainFrame
    if (frame.detached || frame.isDestroyed() || frame.processId !== context.frameProcessId || frame.frameToken !== context.frameToken)
      throw new Error('工程观察页面已重新载入，请重新观察')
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
    if (!current) throw new Error('工程来源版本已改变，请重新观察')
  }

  async readState(context: PublishedActionAutomationContext): Promise<ObservationWorkerResult> {
    await this.currentContext(context)
    const owned = this.owned.get(context.runId)!, result = await owned.host.read(true)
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

  /** The private partition owns the view URLs, never a plaintext project copy or a live editor tab. */
  private async openPrepared(snapshot: ViewObservationSnapshot, input: CaptureTarget): Promise<PreparedObservationHost> {
    if (input.signal?.aborted) throw new Error('观察已取消')
    const project = modelToProjectData(snapshot.model)
    const { manifest, canvas, deck } = project
    const viewport = (locationId: string) => {
      const page = deck.pages.find(p => p.id === locationId)
      if (!page) throw new Error('观察页面已不存在')
      return { width: Math.ceil(page.width), height: Math.ceil(page.height) }
    }
    const size = input.viewport ?? viewport(input.locationId)
    const token = randomUUID()
    const entry = new URL('observation.html', this.options.rendererEntryUrl).toString()
    const entryUrl = new URL(entry)
    const entryOrigin = entryUrl.origin === 'null' ? `${entryUrl.protocol}//${entryUrl.host}` : entryUrl.origin
    const payloadPath = `/_observation/${token}/payload/${randomUUID()}`
    const payloadUrl = `courseware-editor://app${payloadPath}`
    const media = new GlxMediaRangeProtocol()
    const sources = new Map<string, { pageId: string; path: string; blockId?: string }>()
    const add = (pageId: string, path: string, blockId?: string) => {
      const url = `${HTML_PREVIEW_SCHEME}://${token}/${randomUUID()}.html`
      sources.set(url, { pageId, path, blockId })
      return { url, pageId, blockId }
    }
    const frames = deck.pages.flatMap(page => [add(page.id, page.path),
      ...blocksForPage(project, page.id).map(b => add(page.id, b.path, b.id))])
    const backgrounds = new Map<string, string>()
    const backgroundUrls: Record<string, string> = Object.create(null)
    for (const image of [...deck.pages.map(page => backgroundForPage(project, page).image),
      ...project.canvas.states.map(s => s.background?.image)]) {
      if (!image || backgroundUrls[image]) continue
      const address = `/_observation/${token}/image/${randomUUID()}`
      backgrounds.set(address, image)
      backgroundUrls[image] = 'courseware-editor://app' + address
    }
    const payload: GlxObservationInput = { manifest, canvas, deck, frames, backgroundUrls,
      locationId: input.locationId, stateId: input.stateId, viewport: size, responsive: input.responsive }
    const isolatedSession = session.fromPartition('observation-' + token, { cache: false })
    let closed = false
    installEditorProtocol(isolatedSession, async (url, request) => {
      const image = backgrounds.get(url.pathname)
      if (url.hostname === 'app' && (url.pathname === payloadPath || image)) {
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
        if (image) {
          const mime = /\.avif$/i.test(image) ? 'image/avif' : /\.ico$/i.test(image) ? 'image/x-icon' : fileResourceMime(image)
          if (!mime.startsWith('image/')) return reply(415)
          const data = project.files[image]
          return new Response(method === 'HEAD' ? null : typeof data === 'string' ? data : Buffer.from(data), {
            headers: { ...headers, 'Content-Type': mime,
              'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" },
          })
        }
        return reply(200, method === 'HEAD' ? undefined : JSON.stringify(payload))
      }
      return undefined
    })
    isolatedSession.protocol.handle(GLX_MEDIA_SCHEME, media.handle)
    const failures = new Map<string, string>()
    isolatedSession.protocol.handle(HTML_PREVIEW_SCHEME, async request => {
      const file = sources.get(request.url)
      if (closed || !file) return new Response(null, { status: closed ? 410 : 404 })
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
      try {
        const html = await renderGlxSource(project, file.path, {
          ...file,
          renderOffice: this.options.renderOffice ?? (async () => { throw new Error('观察宿主未连接 Office 预览') }),
          mediaMime: path => snapshot.model.resources.glx?.media[path]?.mime,
          mediaUrl: path => {
            const current = !closed && this.options.documentSession?.(snapshot.documentId)
            const expected = snapshot.model.resources.glx?.media[path]
            if (!current || !expected || !isDeepStrictEqual(current.readMediaRef(path), expected))
              throw new Error('当前工程的媒体原件不可用：' + path)
            return media.previewUrl(current, path)
          },
        })
        if (closed) return new Response(null, { status: 410 })
        failures.delete(request.url)
        return glxPreviewHtmlResponse(html, request.method)
      } catch (error) {
        if (closed) return new Response(null, { status: 410 })
        failures.set(request.url, file.path + '：' + (error instanceof Error ? error.message : '预览失败'))
        return new Response(null, { status: 422 })
      }
    })
    configureRestrictedSession(isolatedSession, new Set(['http:', 'https:'].includes(entryUrl.protocol) ? [entryOrigin] : []))
    const worker = new BrowserWindow({ ...size, useContentSize: true, frame: false, show: false, skipTaskbar: true,
      webPreferences: { session: isolatedSession, contextIsolation: true, sandbox: true,
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false } })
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
      sources.clear()
      media.close()
      for (const scheme of ['courseware-editor', HTML_PREVIEW_SCHEME, GLX_MEDIA_SCHEME]) isolatedSession.protocol.unhandle(scheme)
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
    const result = async (script: string) => {
      const reading = await contents.executeJavaScript(script) as ObservationWorkerResult
      if (!reading) throw new Error('工程预览尚未就绪')
      for (const [url, error] of failures) {
        if (sources.get(url)?.pageId === reading.locationId) throw new Error(error)
      }
      return reading
    }
    try {
      await withFaultWait(async () => {
        await worker.loadURL(entry)
        const initial = await result(`window.__COURSEWARE_OBSERVATION_RUN__(${JSON.stringify(payloadUrl)})`)
        if (initial.locationId !== input.locationId || input.stateId !== undefined && initial.stateId !== input.stateId)
          throw new Error('观察宿主加载了错误页面或状态')
        await contents.capturePage()
      }, '观察宿主准备或截图无响应')
      const read = (includeNavigation = false) => withFaultWait(async () => {
        const reading = await result('window.__COURSEWARE_OBSERVATION_READ__()')
        const { locationId, stateId } = reading
        // The worker document has one viewport regardless of deck length.
        const index = deck.pages.findIndex(page => page.id === locationId)
        const position = { pageIndex: index, pageCount: deck.pages.length }
        if (!includeNavigation || deck.pages.length < 2) return { ...reading, ...position }
        const state = canvas.states.find(s => s.pageId === locationId && s.id === stateId)
        const visible = new Set(blocksForPage(project, locationId).filter(block => blockVisibleForReader(block, state)).map(b => b.id))
        const originals = contents.mainFrame.frames.filter(frame => {
          const source = sources.get(frame.url.split(/[?#]/, 1)[0]!)
          return source?.pageId === locationId && (!source.blockId || visible.has(source.blockId))
        })
        const stateIds = state ? [state.id, ...state.sourceIds ?? []] : []
        const script = '(' + authoredJumps.toString() + ')(' + JSON.stringify(stateIds) + ')'
        const samples = await Promise.all(originals.map(async frame => ({ url: frame.url.split(/[?#]/, 1)[0]!,
          links: await frame.executeJavaScript(script) as ReturnType<typeof authoredJumps> })))
        const controls: ReturnType<typeof reachableJumps> = samples.some(entry => entry.links.length)
          ? await contents.executeJavaScript('(' + reachableJumps.toString() + ')(' + JSON.stringify(samples) + ')') : []
        const jumps = new Set(controls.filter(control => !control.menu).map(control => control.id))
        const menuPages = new Set(controls.filter(control => control.menu).map(control => control.id))
        const pageIds = deck.pages.filter(page => menuPages.has(page.id)).map(page => page.id)
        const bindings: NavigationBinding[] = []
        deck.pages.forEach((page, position) => {
          if (!jumps.has(page.id)) return
          if (position === index - 1) bindings.push({ type: 'scene.previous', targetPageId: page.id })
          else if (position === index + 1) bindings.push({ type: 'scene.next', targetPageId: page.id })
          else bindings.push({ type: 'scene.go', sceneId: page.id })
        })
        if (pageIds.length) bindings.push({ type: 'scene.open-picker', pageIds })
        const navigation: NonNullable<ObservationWorkerResult['navigation']> = {
          source: 'live-formal-bindings', locationId, hostFallback: { policy: 'intentionally-hidden', supplements: [] },
          journeyEvidence: 'unverified', formalBindings: bindings,
        }
        return { ...reading, ...position, navigation }
      }, '观察宿主读取无响应')
      return { token, worker, viewport, close, read,
        select: (locationId, stateId, size) => withFaultWait(
          () => result(`window.__COURSEWARE_OBSERVATION_SELECT__(${JSON.stringify(locationId)},${JSON.stringify(stateId)},${JSON.stringify(size)})`),
          '观察宿主切换无响应'),
        capture: () => withFaultWait(async () => {
          contents.beginFrameSubscription(true, () => {})
          try {
            await waitForCaptureFramePaint(contents.mainFrame, randomUUID())
            const renderedContent = await captureRenderedContent(contents.mainFrame, input.signal)
            const viewport = await contents.executeJavaScript('({ width: innerWidth, height: innerHeight })') as ObservationViewport
            const bitmap = await contents.capturePage()
            const size = bitmap.getSize()
            if (size.width < 1 || size.height < 1 || bitmap.isEmpty()) throw new Error('观察宿主未生成真实画面')
            const current = await read(true)
            if (current.locationId !== input.locationId || current.stateId !== input.stateId) throw new Error('截图时观察目标已变化')
            return { png: new Uint8Array(bitmap.toPNG()), width: size.width, height: size.height, viewport,
              structure: current.structure, diagnostics: current.diagnostics, navigation: current.navigation, renderedContent }
          } finally { if (!contents.isDestroyed()) contents.endFrameSubscription() }
        }, '观察宿主准备或截图无响应') }
    } catch (error) { await close(); throw error }
  }
}
