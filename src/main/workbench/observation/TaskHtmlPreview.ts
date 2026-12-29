import { BrowserWindow, screen, session as sessions, WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { htmlPreviewBindingVersion, type TouchPreviewRequest, type TouchCapture } from '../../../shared/workbench/htmlPreview'
import { observePointerStream } from './observePointerStream'
import { shouldShowApplicationWindows } from '../../windowVisibility'
import { HTML_PREVIEW_SCHEME } from '../../protocols'
import { PreviewNetworkPolicy } from '../../previewNetworkPolicy'
import { configureRestrictedSession, hardenWebContents, isAllowedHtmlPreviewFrameUrl, isAllowedHtmlPreviewChildFrameUrl, registerHtmlPreviewFrameEntry } from '../../security'
import { HtmlPreviewService, HtmlPreviewUnavailableError, type HtmlPreviewAutomationContext } from '../htmlPreview/HtmlPreviewService'
import { parseHtmlPreviewProtocolUrl } from '../htmlPreview/htmlPreviewProtocol'
import { HtmlActionService, recordHtmlDiagnostic, type HtmlActionPreviewPort } from './HtmlActionService'
import { authoringViewport, HtmlActionDesktopPort, listenHtmlDiagnostics, type HtmlActionDiagnostic } from './HtmlActionDesktopPort'
import { ObservationImageStore } from './ObservationImageStore'
import { taskTargetViewport } from '../../../shared/workbench/taskTargetContext'
import { previewSandbox } from '../../../shared/html/localForms'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'
import { sizeMobileView } from './mobilePreview'
import { ObservationDeadline } from './observationDeadline'

interface OwnedPreview {
  documentId: string
  epoch: string
  key: string
  context: Promise<HtmlPreviewAutomationContext>
  preview: HtmlPreviewService
  window: BrowserWindow
  topLevelOwner?: WebContentsView
  leaseId?: string
  loadDiagnostics: HtmlActionDiagnostic[]
  stopDiagnostics?(): void
  releaseProtocol(): void
  rejectClosed(error: Error): void
  closed: boolean
  viewport?: ObservationViewport
  trial?: { revision: number; read: Awaited<ReturnType<typeof observePointerStream>> }
}
type DocumentRequest = Parameters<HtmlActionPreviewPort['automationContextForDocument']>[0]

/** Reuses live previews when available; otherwise owns one sandboxed, non-persistent preview per task.
 * It reads the canonical source, never saves it or changes the user's active tab. */
export class TaskHtmlPreview implements HtmlActionPreviewPort {
  private readonly owned = new Map<string, OwnedPreview>()
  private readonly byLease = new Map<string, OwnedPreview>()
  private readonly stopped = new Set<string>()
  private readonly unsubscribe?: () => void
  private disposed = false
  constructor(private readonly options: { live?: HtmlPreviewService;
    readDocument(documentId: string): Promise<DocumentSnapshot>; agentBundlePath: string;
    readOpenedSource?(filename: string): Promise<DocumentSnapshot | undefined>
    subscribeSourceChanges?(listener: (filename: string) => void): () => void
    taskTargetContext?(runId: string): Promise<unknown | null> }) {
    this.unsubscribe = options.subscribeSourceChanges?.(filename => {
      options.live?.sourceChanged(filename)
      for (const owner of this.owned.values()) owner.preview.sourceChanged(filename)
    })
  }

  async automationContext(leaseId: string, loadId: string, revision: number): Promise<HtmlPreviewAutomationContext> {
    if (this.disposed) throw new Error('HTML 观察已停止')
    const owner = this.byLease.get(leaseId)
    if (!owner) {
      if (!this.options.live) throw new HtmlPreviewUnavailableError('missing')
      return this.options.live.automationContext(leaseId, loadId, revision)
    }
    if (owner.closed) throw new Error('HTML 任务预览已关闭')
    return { ...await owner.preview.automationContext(leaseId, loadId, revision), source: 'isolated', loadDiagnostics: owner.loadDiagnostics }
  }

  async automationContextForDocument(input: DocumentRequest): Promise<HtmlPreviewAutomationContext> {
    if (this.disposed || input.runId && this.stopped.has(input.runId)) throw new Error('HTML 观察已停止')
    const targetViewport = input.runId && this.options.taskTargetContext
      ? taskTargetViewport(await this.options.taskTargetContext(input.runId)) : undefined
    if (this.disposed || input.runId && this.stopped.has(input.runId)) throw new Error('HTML 观察已停止')
    const existing = input.runId ? this.owned.get(input.runId) : undefined
    const file = input.binding?.kind === 'file' ? input.binding : undefined
    const key = JSON.stringify([input.documentId, input.epoch, input.revision, file?.bindingVersion, file?.path])
    let viewport = input.viewport ?? (existing?.documentId === input.documentId && existing.epoch === input.epoch
      ? existing.viewport : undefined) ?? targetViewport
    // Preserve this task's interaction state even if a live tab opens in the meantime.
    const current = existing?.key === key && !existing.closed ? await existing.context : undefined
    if (existing && current && !current.resourcesChanged?.()) {
      if (viewport && (existing.viewport?.width !== viewport.width || existing.viewport?.height !== viewport.height)) {
        try {
          existing.window.setContentSize(viewport.width, viewport.height)
          await existing.window.webContents.mainFrame.executeJavaScript(`(() => {
            const frame = document.querySelector('iframe'); if (!frame) throw new Error('HTML 任务预览不存在');
            frame.style.width = ${JSON.stringify(viewport.width + 'px')}; frame.style.height = ${JSON.stringify(viewport.height + 'px')};
          })()`)
          if (existing.closed || this.stopped.has(input.runId!)) throw new Error('HTML 观察已停止')
          existing.viewport = viewport
        } catch (error) { this.close(existing); throw error }
      }
      return current
    }
    // Keep an existing task frame isolated and render requested sizes independently.
    if (!current && !viewport) {
      try {
        if (!this.options.live) throw new HtmlPreviewUnavailableError('missing')
        const context = await this.options.live.automationContextForDocument(input)
        if (this.disposed || input.runId && this.stopped.has(input.runId)) throw new Error('HTML 观察已停止')
        // The user's editor consumes clicks as selections. Play the same
        // revision in the existing task preview without changing their mode.
        const editing = input.runId ? await authoringViewport(context) : null
        if (editing) {
          if (editing.width && editing.height) viewport = editing
        } else if (!context.resourcesChanged?.()) {
          if (existing) this.close(existing)
          return context
        }
      } catch (error) {
        if (!(error instanceof HtmlPreviewUnavailableError) || error.reason !== 'missing' || input.tabId) throw error
      }
    }
    if (!input.runId) throw new HtmlPreviewUnavailableError('missing')
    if (this.disposed || this.stopped.has(input.runId)) throw new Error('HTML 观察已停止')
    if (existing) this.close(existing)
    return this.openOwned(input, key, viewport).context
  }

  /** Use a separate top-level page. Mouse emulation affects the entire WebContents. */
  async showTouch(input: TouchPreviewRequest, parent: BrowserWindow): Promise<void> {
    if (this.disposed) throw new Error('HTML 预览已关闭')
    const area = screen.getDisplayMatching(parent.getBounds()).workAreaSize
    const viewport = { width: 390, height: Math.min(844, area.height - 80) }
    const owner = this.openOwned({ ...input, runId: randomUUID() }, '', viewport, { parent, bindingVersion: input.bindingVersion })
    const context = await owner.context
    const read = await observePointerStream(owner.window.webContents.debugger, context.lease.url)
      .catch(() => undefined)
    if (owner.closed) return
    owner.trial = { revision: input.revision, read }
    owner.window.setTitle(`触摸试用 · ${viewport.width} × ${viewport.height} · 修订 ${input.revision}`)
    if (shouldShowApplicationWindows()) owner.window.show()
  }

  async captureTouch(documentId: string, parent: BrowserWindow): Promise<TouchCapture> {
    const trials = [...this.owned.values()].filter(o => o.trial && o.documentId === documentId &&
      !o.closed && o.window.getParentWindow() === parent)
    const owner = trials[0]
    if (!owner?.trial || !owner.viewport) throw new Error('请先在当前网页的“预览更多操作”中打开触摸试用。')
    if (trials.length > 1) throw new Error('此网页打开了多个试用窗，请只保留要截取的一个。')
    const { width, height } = owner.viewport
    const [image, contact] = await Promise.all([owner.window.webContents.capturePage(),
      owner.trial.read?.().catch(() => undefined)])
    if (owner.closed || image.isEmpty()) throw new Error('没有截到试用画面。')
    return { dataUrl: image.toDataURL(), width, height, capturedAt: Date.now(),
      revision: owner.trial.revision, contact }
  }

  private openOwned(input: DocumentRequest, key: string, viewport?: ObservationViewport,
    touch?: { parent: BrowserWindow; bindingVersion: number }) {
    const partition = sessions.fromPartition(`html-task-${randomUUID()}`, { cache: false })
    const policy = new PreviewNetworkPolicy()
    configureRestrictedSession(partition, url => policy.allowsRequest(url))
    const topLevel = !!touch
    if (topLevel) {
      // The ordinary cross-origin iframe is not delegated the renderer's
      // clipboard or fullscreen permissions. Keep that boundary at top level.
      partition.setPermissionCheckHandler(() => false)
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    }
    const window = new BrowserWindow({ show: false, skipTaskbar: true,
      ...(touch && { parent: touch.parent, resizable: false, autoHideMenuBar: true }),
      width: Math.ceil(viewport?.width ?? 1280), height: Math.ceil(viewport?.height ?? 720),
      useContentSize: true, webPreferences: { session: partition, sandbox: true, contextIsolation: true,
        // Electron's offscreen view can crash the main process when trusted
        // input changes a numeric field on Windows. Use a normal hidden window.
        nodeIntegration: false, backgroundThrottling: false, ...(topLevel && { disableDialogs: true }) } })
    // Windows constrains the initial bounds to the monitor work area. Apply
    // the same content size on first load as on a later viewport change.
    if (viewport) window.setContentSize(viewport.width, viewport.height)
    if (touch) {
      window.removeMenu()
      window.on('page-title-updated', event => event.preventDefault())
    }
    // An opaque data: top frame blocks localStorage even in a same-origin-enabled
    // iframe. Keep the shell distinct from the page and private to this task's session.
    const shell = `${HTML_PREVIEW_SCHEME}://task-frame.app/`
    // The touch viewport must belong to the top-level page.
    // Keep the empty owner stable and load the page once in the task window.
    const topLevelOwner = topLevel ? new WebContentsView({ webPreferences: {
      session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
    } }) : undefined
    const contents = window.webContents, host = topLevelOwner?.webContents ?? contents
    if (topLevelOwner) hardenWebContents(host, url => url === shell)
    hardenWebContents(contents, url => topLevelOwner ? isAllowedHtmlPreviewFrameUrl(url, contents.id) : url === shell,
      (url, frame) => !topLevelOwner && isAllowedHtmlPreviewFrameUrl(url, contents.id)
        || isAllowedHtmlPreviewChildFrameUrl(url, contents.id, frame))
    const preview = new HtmlPreviewService({ readDocument: this.options.readDocument, readOpenedSource: this.options.readOpenedSource,
      ...(topLevelOwner && { registerFrameEntry: url => registerHtmlPreviewFrameEntry(url, contents.id) }),
      networkOwner: () => policy.currentDocumentOwner(), networkPolicy: policy,
      currentMainFrame: () => {
        if (window.isDestroyed() || host.isDestroyed() || host.mainFrame.detached) return null
        const frame = host.mainFrame
        return { webContentsId: host.id, processId: frame.processId, frameToken: frame.frameToken }
      }, agentBundlePath: this.options.agentBundlePath })
    // A failed module request can leave an empty, fully loaded document without
    // any console event. Report the failed resource, without starting project scripts.
    const loadDiagnostics: HtmlActionDiagnostic[] = []
    partition.protocol.handle(HTML_PREVIEW_SCHEME, async request => {
      if (request.url === shell) return new Response(
        '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;overflow:hidden"></body></html>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      const response = await preview.handleProtocolRequest(request)
      if (!response.ok) {
        const target = parseHtmlPreviewProtocolUrl(request.url)
        const path = target?.kind === 'file' ? target.relativePath : new URL(request.url).pathname
        if (/\.(?:tsx?|jsx)$/i.test(path)) {
          const source = path.slice(0, 240)
          recordHtmlDiagnostic(loadDiagnostics, { level: 'error', source, line: 0,
            message: `加载 ${source} 失败（${response.status}）。隔离预览不编译源码，请检查构建后的网页，或在可信工程中使用“预览当前稿”。` })
        }
      }
      return response
    })
    let rejectClosed!: (error: Error) => void
    const closed = new Promise<never>((_, reject) => { rejectClosed = reject })
    const owner: OwnedPreview = { documentId: input.documentId, epoch: input.epoch, key, viewport, preview, window, topLevelOwner, closed: false, rejectClosed,
      loadDiagnostics, releaseProtocol: () => partition.protocol.unhandle(HTML_PREVIEW_SCHEME),
      context: Promise.resolve(null as never) }
    this.owned.set(input.runId!, owner)
    window.once('closed', () => this.close(owner))
    window.webContents.once('render-process-gone', () => this.close(owner, new Error('HTML 任务预览宿主异常退出')))
    topLevelOwner?.webContents.once('render-process-gone', () => this.close(owner, new Error('HTML 隔离预览宿主异常退出')))
    owner.context = Promise.race([closed, (async () => {
      if (topLevelOwner) await Promise.all([host.loadURL(shell), contents.loadURL('about:blank')])
      else await window.loadURL(shell)
      if (owner.closed) throw new Error('HTML 观察已停止')
      // A hidden compositor drops rAF to 1 Hz even with timer throttling off.
      // Keep only this surface active. Electron's frame subscription can copy
      // the entire viewport on every change. Discard a 1px sample every 60
      // frames locally instead. Trusted actions share the same debugger until
      // the task closes its window. No samples enter the observation history.
      const transport = contents.debugger
      transport.attach('1.3')
      if (!touch) {
        transport.on('message', (_event, method, params) => {
          if (method === 'Page.screencastFrame' && !owner.closed)
            void transport.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
        })
        await transport.sendCommand('Page.startScreencast', { maxWidth: 1, maxHeight: 1, everyNthFrame: 60, quality: 1 })
      } else if (viewport) {
        await sizeMobileView(contents, viewport)
        await transport.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' })
      }
      if (owner.closed) throw new Error('HTML 观察已停止')
      const frame = host.mainFrame
      policy.activateDocument({ processId: frame.processId, frameToken: frame.frameToken, documentToken: randomUUID() })
      const snapshot = await this.options.readDocument(input.documentId)
      if (snapshot.epoch !== input.epoch || snapshot.revision !== input.revision)
        throw new Error('HTML 观察来源已变化，请重新读取')
      const lease = await preview.open({ type: 'html-preview.open', documentId: input.documentId, epoch: input.epoch,
        expectedBindingVersion: touch?.bindingVersion ?? htmlPreviewBindingVersion(input.binding ?? snapshot.binding), tabId: `task-html:${input.runId}` })
      if (owner.closed) throw new Error('HTML 观察已停止')
      owner.leaseId = lease.leaseId; this.byLease.set(lease.leaseId, owner)
      owner.stopDiagnostics = listenHtmlDiagnostics(contents, undefined, entry => recordHtmlDiagnostic(owner.loadDiagnostics, entry))
      if (topLevelOwner) {
        const deadline = new ObservationDeadline(undefined, 15_000)
        try { await deadline.wait('mobile-load', () => contents.loadURL(lease.url)) }
        finally { deadline.dispose() }
      }
      else await contents.mainFrame.executeJavaScript(`new Promise((resolve,reject)=>{
        const frame=document.createElement('iframe');frame.title='Task HTML preview';
        frame.setAttribute('sandbox',${JSON.stringify(previewSandbox)});frame.referrerPolicy='no-referrer';
        frame.style.cssText=${JSON.stringify(`display:block;border:0;width:${viewport ? `${viewport.width}px` : '100vw'};height:${viewport ? `${viewport.height}px` : '100vh'}`)};
        const faultWait=setTimeout(()=>{frame.remove();reject(new Error('HTML 任务预览无响应'))},15000);
        frame.onload=()=>{clearTimeout(faultWait);resolve(true)};frame.onerror=()=>{clearTimeout(faultWait);reject(new Error('HTML 任务预览加载失败'))};
        frame.src=${JSON.stringify(lease.url)};document.body.append(frame);
      })`)
      if (owner.closed || this.stopped.has(input.runId!)) throw new Error('HTML 观察已停止')
      return this.automationContext(lease.leaseId, lease.loadId, input.revision)
    })()]).catch(error => { this.close(owner, error instanceof Error ? error : new Error(String(error))); throw error })
    return owner
  }

  private close(owner: OwnedPreview, error = new Error('HTML 任务预览已关闭')): void {
    if (owner.closed) return
    owner.closed = true
    owner.stopDiagnostics?.()
    owner.rejectClosed(error)
    if (owner.leaseId) this.byLease.delete(owner.leaseId)
    for (const [runId, current] of this.owned) if (current === owner) this.owned.delete(runId)
    try { owner.preview.dispose() } catch { /* Ensure protocol and windows still tear down. */ }
    try { owner.releaseProtocol() } catch { /* Session may already be shutting down. */ }
    try { if (owner.topLevelOwner && !owner.topLevelOwner.webContents.isDestroyed()) owner.topLevelOwner.webContents.close() } catch { /* Ignore destroyed view. */ }
    if (!owner.window.isDestroyed()) owner.window.destroy()
  }
  releaseRun(runId: string): void { this.stopped.add(runId); const owner = this.owned.get(runId); if (owner) this.close(owner) }
  releaseDocument(documentId: string): void { for (const owner of this.owned.values()) if (owner.documentId === documentId) this.close(owner) }
  dispose(): void { this.disposed = true; this.unsubscribe?.(); for (const owner of this.owned.values()) this.close(owner) }
}

/** GUI and headless composition consume the same actions and canonical source
 * reader. The existing isolated preview is prepared only when a run needs it. */
export function createHtmlActionServices(options: ConstructorParameters<typeof TaskHtmlPreview>[0],
  automation: Partial<Pick<ConstructorParameters<typeof HtmlActionService>[0], 'images' | 'published'>> = {}) {
  const preview = new TaskHtmlPreview(options)
  const actions = new HtmlActionService({ preview, frames: new HtmlActionDesktopPort(),
    images: automation.images ?? new ObservationImageStore(), ...(automation.published ? { published: automation.published } : {}) })
  return { actions, preview, dispose: () => { actions.dispose(); preview.dispose() } }
}
