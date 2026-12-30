import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { hasExpectedState, htmlActionToolSchemas, matchesViewActionTarget, type Expectation, type HtmlActionRevealInput,
  type HtmlActionToolName, type ViewGesture } from '../../../core/tools/ViewActionTools'
import type { ActionReceiptFacts, ObservationClip, ObservationImageResource, ObservationResult, ObservationViewport,
  PreviewDelta, PreviewInspect, PreviewInspection, PreviewQuickFacts } from '../../../shared/workbench/toolPorts'
import type { HtmlPreviewAutomationContext } from '../htmlPreview/HtmlPreviewService'
import type { DocumentBinding } from '../../../shared/workbench/document'
import { htmlPreviewBindingVersion } from '../../../shared/workbench/htmlPreview'
import { ObservationImageStore } from './ObservationImageStore'
import type { HtmlActionDiagnostic, HtmlActionFramePort } from './HtmlActionDesktopPort'
import type { PublishedActionAutomationContext } from './HtmlActionDesktopPort'
import { frozenCandidateObservationBindingSchema, sameFrozenCandidateObservation, sameObservationIdentity,
  sameObservationTarget, type FrozenCandidateObservationBinding, type ViewObservationIdentity,
  type ViewActionFrames, type ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { sameHtmlPreviewDocumentUrl, type HtmlPageElement, type HtmlPageInspect, type HtmlPageInspection, type HtmlPageState } from './HtmlActionPageScript'
import { htmlInspectionSources } from './htmlInspectionSource'
import { ObservationDeadline } from './observationDeadline'
import { previewQuickFacts } from './previewQuickFacts'

/** Keep private preview handles and bootstrap bytes out of model-visible reports. */
function reportUrl(value: string): string {
  try {
    const url = new URL(value)
    if (url.protocol === 'courseware-preview:' && /^[a-f0-9-]{36}$/.test(url.hostname)
      && /^\/[a-f0-9-]{36}\.html$/.test(url.pathname)) return 'courseware-preview://glx/original.html'
    if (url.protocol === 'glx-media:' && url.hostname === 'stream') return 'glx-media://glx/original'
    if (url.protocol !== 'courseware-editor:' || url.hostname !== 'app'
      || !/^\/_observation\/[^/]+\/bootstrap\//.test(url.pathname) || !url.searchParams.has('html')) return value
    url.searchParams.delete('html')
    return url.href
  } catch { return value }
}

const reportErrors = (session: ActionSession) => session.errors.map(error => {
  const sourceLine = session.kind === 'html' && session.context.sourceLine?.(error)
  return { ...error, source: reportUrl(error.source), ...(sourceLine && { sourceLine }) }
})
export function recordHtmlDiagnostic(errors: HtmlActionDiagnostic[], entry: HtmlActionDiagnostic) {
  errors.push(entry)
  if (errors.length > 32) errors.splice(Math.max(0, errors.findIndex(item => item.level === 'warning')), 1)
}
const sameViewport = (a?: ObservationViewport, b?: ObservationViewport) => a?.width === b?.width && a?.height === b?.height
function assertViewport(requested?: ObservationViewport, actual?: ObservationViewport): void {
  if (requested && (!actual || Math.abs(requested.width - actual.width) > 1 || Math.abs(requested.height - actual.height) > 1))
    throw new Error(`观察视口尚未达到请求尺寸 ${requested.width}×${requested.height}；实际 ${actual ? `${actual.width}×${actual.height}` : '未知'}，本次尺寸检查未完成`)
}

export type { ActionReceiptFacts } from '../../../shared/workbench/toolPorts'

type HtmlDocument = { documentId: string; epoch: string; revision: number; tabId?: string; binding?: DocumentBinding }
type HtmlPreviewRequest = HtmlDocument & { viewport?: ObservationViewport }
function matchesBinding(context: HtmlPreviewAutomationContext, binding: DocumentBinding) {
  return context.lease.bindingVersion === htmlPreviewBindingVersion(binding)
    && context.bindingPath === (binding.kind === 'file' ? binding.path : '')
}

export interface HtmlActionPreviewPort {
  automationContext(leaseId: string, loadId: string, revision: number): Promise<HtmlPreviewAutomationContext>
  automationContextForDocument(input: HtmlPreviewRequest & { runId?: string }): Promise<HtmlPreviewAutomationContext>
  releaseRun?(runId: string): void
}

export interface HtmlActionIdentity {
  runId: string
  documentId: string
  epoch: string
  revision: number
  bindingVersion: number
  leaseId: string
  loadId: string
  url: string
}

type HtmlErrorReport = { identity: HtmlActionIdentity; viewport?: ObservationViewport } & (
  | { errors: HtmlActionDiagnostic[] }
  | { status: 'unverified'; requestedViewport: ObservationViewport; message: string; currentErrors: HtmlActionDiagnostic[] })

interface HtmlPageObservation {
  actionReceipt?: ActionReceiptFacts
  inspection?: PreviewInspection
  identity: HtmlActionIdentity
  source: 'live-html-preview' | 'isolated-html-preview'
  generation: number
  currentUrl: string
  title: string
  readyState: string
  pageIndex: number
  pageCount: number
  structure: string[]
  diagnostics: string[]
  errors: HtmlActionDiagnostic[]
  quickFacts?: PreviewQuickFacts
  observationIssues?: HtmlPageState['observationIssues']
  scrollTargets?: HtmlPageState['scrollTargets']
  elements: Array<Omit<HtmlPageElement, 'path' | 'fingerprint' | 'nodeId'> & { handle: string }>
  elementsPage?: { generation: number; query: string; offset: number; limit: number; total: number; nextCursor?: string; detail?: HtmlObservationInput['detail'] }
  observationScope?: HtmlPageState['observationScope']
  viewport?: ObservationViewport
  coverage?: ObservationResult['coverage']
  image?: ObservationImageResource
}
export interface HtmlActionObservation extends HtmlPageObservation {
  image: ObservationImageResource
}
export type PublishedActionIdentity = ViewObservationIdentity & { projectId: string }
export interface PublishedActionTarget {
  identity: PublishedActionIdentity
  snapshot: ViewObservationSnapshot
  /** Only the host's frozen-review grant supplies this binding. */
  frozenCandidate?: FrozenCandidateObservationBinding
  viewport?: ObservationViewport
  signal?: AbortSignal
}
export interface PublishedActionPreviewPort {
  contextForTarget(input: PublishedActionTarget & { runId: string }): Promise<PublishedActionAutomationContext>
  currentContext(context: PublishedActionAutomationContext): Promise<PublishedActionAutomationContext>
  readState(context: PublishedActionAutomationContext): Promise<{ locationId: string; stateId: string | null; structure: string[]; diagnostics: string[];
    pageIndex?: number; pageCount?: number;
    runtimeDiagnostics?: import('../../../shared/componentRuntimeObservation').ComponentRuntimeObservation[];
    navigation?: import('../../../shared/navigationObservation').FormalNavigationObservation }>
  releaseContext?(context: PublishedActionAutomationContext): void
  releaseRun?(runId: string): void
}
interface PublishedPageObservation extends Omit<HtmlPageObservation, 'identity' | 'source'> {
  identity: PublishedActionIdentity
  frozenCandidate?: FrozenCandidateObservationBinding
  source: 'isolated-published'
  coverage: ObservationResult['coverage']
  runtimeDiagnostics?: ObservationResult['runtimeDiagnostics']
  navigation?: ObservationResult['navigation']
}
export interface PublishedActionObservation extends PublishedPageObservation {
  image: ObservationImageResource
}
type PublishedObservationInput = PublishedActionTarget & { detail?: 'state' }
type PublishedClickInput = { operationId: string; handle: string; detail?: 'state'; expect?: Expectation; gesture?: ViewGesture; frames?: ViewActionFrames }
type PublishedValueInput = PublishedClickInput & { value: string }
type PageActionObservation = HtmlPageObservation | PublishedPageObservation
type PreviousControls = { pageIndex: number; url: string; handles: Map<string, string> }
type ControlNode = Pick<HtmlPageElement, 'nodeId' | 'frameToken' | 'frameProcessId'>
const sameNode = (a: ControlNode, b: ControlNode) => !!a.nodeId && a.nodeId === b.nodeId
  && a.frameToken === b.frameToken && a.frameProcessId === b.frameProcessId
type AfterInput = Pick<Awaited<ReturnType<HtmlActionFramePort['act']>>, 'reloadedFrame' | 'motion'>
  & { previous?: PreviousControls; priorText?: string[]; clicked?: ControlNode; expect?: Expectation; receipt: ActionReceiptFacts; frames?: ViewActionFrames }
const controlKey = (element: HtmlPageElement) => JSON.stringify([element.frameProcessId, element.frameToken, element.path, element.fingerprint])
type VisualObservationInput = HtmlObservationInput & { cursor?: never; detail?: 'overview' | 'full' }
export interface HtmlObservationInput {
  viewport?: ObservationViewport
  inspect?: PreviewInspect
  clip?: ObservationClip
  purpose?: 'required' | 'diagnostic'
  query?: string
  offset?: number
  limit?: number
  cursor?: string
  detail?: 'state' | 'overview' | 'full'
}
interface ObservationCursor {
  generation: number
  query: string
  offset: number
  limit: number
  detail: NonNullable<HtmlObservationInput['detail']>
}

interface SessionState {
  previewViewport?: ObservationViewport
  runId: string
  frameToken: string
  generation: number
  handles: Map<string, HtmlPageElement>
  previousControl?: ControlNode & { handle: string }
  observationPageSize: number
  cursors: Map<string, ObservationCursor>
  errors: HtmlActionDiagnostic[]
  actionReceipts: Map<string, { digest: string; promise: Promise<PageActionObservation> }>
  unsubscribeErrors: () => void
  preview?: { id: string; page: string; identity: Pick<PreviewDelta, 'documentId' | 'epoch' | 'revision' | 'bindingVersion'>;
    viewport?: ObservationViewport; stop(): void; lastError?: string; lastChange?: string }
  lastAction?: { operationId: string; at: number }
  stopped: boolean
  busy: boolean
}
type ActionSession = SessionState & (
  | { kind: 'html'; identity: HtmlActionIdentity; context: HtmlPreviewAutomationContext; lastObservation?: HtmlPageObservation }
  | { kind: 'published'; identity: PublishedActionIdentity; context: PublishedActionAutomationContext; lastObservation?: Pick<HtmlPageObservation, 'elements'> })

/** Only the entry frame supplies probes. Child DOM cannot identify source in
 * the entry. Raw handlers, editor addresses and private DOM ids stay local. */
function reportInspection(session: Extract<ActionSession, { kind: 'html' }>, inspection: HtmlPageInspection): PreviewInspection {
  const { point, hits, selectedOutsideHits } = inspection
  const limitations = new Set(inspection.limitations)
  const handles = new Map<string, string>()
  for (const [handle, element] of session.handles)
    if (!element.frameToken && element.nodeId) handles.set(element.nodeId, handle)
  const all = selectedOutsideHits ? [...hits, selectedOutsideHits] : hits
  const candidates = all.filter(item => item.probe)
  const sources = new Map<string, PreviewInspection['hits'][number]['source']>()
  if (candidates.length) {
    try {
      const mapped = htmlInspectionSources(session.context, candidates)
      candidates.forEach((item, index) => sources.set(item.nodeId, mapped[index]))
    } catch { limitations.add('未能解析当前稿来源，保留实际命中和样式。') }
  }
  const report = ({ nodeId, probe, handlers: _handlers, ...hit }: HtmlPageInspection['hits'][number]) => {
    const handle = handles.get(nodeId), source = sources.get(nodeId)
    if (probe && !source?.element && !source?.linked?.length) limitations.add('部分对象没有可确认的原件对应位置。')
    return { ...hit, ...(handle && { handle }), ...(source && { source }) }
  }
  return { point, hits: hits.map(report), ...(selectedOutsideHits && { selectedOutsideHits: report(selectedOutsideHits) }),
    ...(limitations.size && { limitations: [...limitations] }) }
}

export class HtmlActionService {
  private readonly runs = new Map<string, ActionSession>()
  private readonly listeners = new Map<string, Set<(event: PreviewDelta) => void>>()
  private readonly opening = new Set<string>()
  private readonly runLifetimes = new Map<string, { controller: AbortController; frozenCandidateId?: string; livePublished?: true }>()
  private readonly stoppedRuns = new Set<string>()
  private disposed = false
  /** A host call ID remains spent across a source-revision restart, including unknown outcomes. */
  private readonly usedActionIds = new Map<string, Set<string>>()

  constructor(private readonly options: { preview: HtmlActionPreviewPort; frames: HtmlActionFramePort;
    images: ObservationImageStore; published?: PublishedActionPreviewPort; observationTimeoutMs?: number }) {}

  /** Subscribe before the run's first observation. A subscription never opens a preview. */
  subscribePreview(runId: string, receive: (event: PreviewDelta) => void): () => void {
    if (this.disposed || this.stoppedRuns.has(runId)) return () => {}
    const listeners = this.listeners.get(runId) ?? new Set()
    listeners.add(receive)
    this.listeners.set(runId, listeners)
    return () => {
      if (!listeners.delete(receive) || listeners.size) return
      this.listeners.delete(runId)
      const session = this.runs.get(runId)
      if (session) this.endPreview(session)
    }
  }

  private emitPreview(session: ActionSession, kind: PreviewDelta['kind'], text: string) {
    const { preview, lastAction } = session
    if (!preview) return
    const at = Date.now()
    const event: PreviewDelta = { sessionId: preview.id, ...preview.identity,
      viewport: preview.viewport, at, kind, text, ...(lastAction && { operationId: lastAction.operationId,
        elapsedMs: Math.max(0, at - lastAction.at) }) }
    for (const receive of this.listeners.get(session.runId) ?? []) {
      try { receive(event) } catch { /* A display failure cannot change an action receipt. */ }
    }
  }

  private endPreview(session: ActionSession, text = '预览观察已结束') {
    if (!session.preview) return
    session.preview.stop()
    this.emitPreview(session, 'closed', text)
    session.preview = undefined
  }

  /** The action's normal receipt owns synchronous facts. Later observations must
   * not rotate handles or cursors, capture pixels, or enter another document. */
  private lateFact(session: ActionSession, kind: 'change' | 'error', text: string) {
    const preview = session.preview
    const key = kind === 'change' ? 'lastChange' : 'lastError'
    const active = () => session.preview === preview && !session.stopped && !session.busy && !this.opening.has(session.runId)
    if (!preview || !active() || !text || preview[key] === text) return
    preview[key] = text
    void this.assertCurrent(session).then(() => {
      if (active()) this.emitPreview(session, kind, text)
    }, () => {
      if (active()) this.endPreview(session, '预览已切换，旧观察结束')
    })
  }

  private startPreview(session: ActionSession, state: HtmlPageState, pageIndex: number, viewport?: ObservationViewport) {
    if (!this.listeners.has(session.runId)) return
    const page = JSON.stringify([session.frameToken, pageIndex, state.url, session.kind === 'published' && session.identity])
    if (session.preview && (session.preview.page !== page || !sameViewport(session.preview.viewport, viewport)))
      this.endPreview(session, '预览已切换，旧观察结束')
    const previous = session.preview
    previous?.stop()
    const { documentId, epoch, revision } = session.identity
    const identity = { documentId, epoch, revision, ...(session.kind === 'html' && { bindingVersion: session.identity.bindingVersion }) }
    const preview = session.preview = { id: previous?.id ?? randomUUID(), page, viewport, identity, stop: () => {} }
    if (!previous) this.emitPreview(session, 'opened', '已观察当前预览 · 第 ' + (pageIndex + 1) + ' 页')
    try {
      // Task windows already own an error log. Listen to this exact loaded frame
      // only while its feedback is wanted, including after a same-entry reload.
      if (session.kind === 'html' && session.context.loadDiagnostics)
        preview.stop = this.options.frames.onDiagnostic(session.context, session.frameToken, entry => {
          if (session.preview === preview) this.diagnostic(session, entry)
        })
      const stopErrors = preview.stop
      const stop = this.options.frames.onChange?.(session.context, session.frameToken, state.observationScope, text => {
        if (session.preview !== preview) return
        if (text === null) this.endPreview(session, '预览已切换，旧观察结束')
        else this.lateFact(session, 'change', text.slice(0, 240))
      })
      if (stop) preview.stop = () => { stop(); stopErrors() }
    } catch { this.endPreview(session, '实时预览监听已停止') }
  }

  private diagnostic(session: ActionSession, entry: HtmlActionDiagnostic) {
    if (session.stopped) return
    // Isolated task frames already record into loadDiagnostics before first load.
    if (session.kind !== 'html' || !session.context.loadDiagnostics) recordHtmlDiagnostic(session.errors, entry)
    if (entry.level !== 'error' || !session.preview) return
    const line = entry.sourceLine ?? (session.kind === 'html' && session.context.sourceLine?.(entry))
    // A preview may contain thousands of injected lines absent from its source.
    const location = line ? '原件第 ' + line + ' 行 ' : entry.line ? '预览第 ' + entry.line + ' 行 ' : ''
    this.lateFact(session, 'error', (location + entry.message).slice(0, 400))
  }

  /** The browser transport may never acknowledge a destroyed or hung frame. Stop
   * ends our wait, while frame validity checks prevent late input dispatch. An
   * issued action still keeps its unknown receipt; cancellation never retries it. */
  private waitForRun<T>(runId: string, operation: (signal: AbortSignal) => Promise<T>, releaseLate?: (value: T) => void): Promise<T> {
    if (this.disposed || this.stoppedRuns.has(runId)) return Promise.reject(new Error('页面观察已停止'))
    let lifetime = this.runLifetimes.get(runId)
    if (!lifetime) { lifetime = { controller: new AbortController() }; this.runLifetimes.set(runId, lifetime) }
    const { signal } = lifetime.controller
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(new Error('页面观察已停止'))
      signal.addEventListener('abort', stop, { once: true })
      const complete = () => signal.removeEventListener('abort', stop)
      try {
        operation(signal).then(value => {
          complete()
          if (signal.aborted) { releaseLate?.(value); return }
          resolve(value)
        }, error => { complete(); reject(error) }).catch(reject)
      } catch (error) { complete(); reject(error) }
    })
  }

  /** Both Engine and Gateway bind the document and action ID before calling
   * this same service. Input actions always require a current observation. */
  executeDocumentAction(runId: string, document: HtmlDocument,
    action: { name: 'html.observe'; input: VisualObservationInput; operationId?: string }): Promise<HtmlActionObservation>
  executeDocumentAction(runId: string, document: HtmlDocument,
    action: { name: HtmlActionToolName; input: unknown; operationId?: string }): Promise<HtmlPageObservation | HtmlErrorReport>
  async executeDocumentAction(runId: string,
    document: HtmlDocument,
    action: { name: HtmlActionToolName; input: unknown; operationId?: string },
  ): Promise<HtmlPageObservation | HtmlErrorReport> {
    if (this.runLifetimes.get(runId)?.frozenCandidateId) throw new Error('冻结候选检查不能切换到其他 HTML 文档')
    const input = htmlActionToolSchemas[action.name].parse(action.input) as HtmlObservationInput & {
      index?: number; handle?: string; value?: string; expect?: Expectation; gesture?: ViewGesture; frames?: ViewActionFrames; openIfNeeded?: true }
    const current = this.runs.get(runId)
    const changedDocument = current && (current.kind !== 'html' || current.identity.documentId !== document.documentId
      || current.identity.epoch !== document.epoch || document.binding && !matchesBinding(current.context, document.binding))
    if (action.name === 'html.observe' && input.cursor) {
      if (input.viewport) throw new Error('改变观察尺寸需要新捕获，请省略 cursor')
      const query = current?.cursors.get(input.cursor)?.query ?? input.query ?? ''
      if (!current || changedDocument || current.identity.revision !== document.revision)
        throw this.cursorExpired(query)
      return this.observe(runId, input)
    }
    const openForErrors = action.name === 'html.errors' && input.openIfNeeded
      && (!current || changedDocument || current.identity.revision !== document.revision)
    const observing = action.name === 'html.observe' || openForErrors
    if (current?.kind === 'published') {
      if (!observing) throw new Error('当前观察是课件页面，请使用对应的课件页面动作')
      if (current.busy) throw new Error('页面操作尚未完成')
      this.retire(current)
    }
    const session = this.runs.get(runId)
    if (changedDocument && !observing)
      throw new Error('HTML 任务目标已变化，不能沿用其他文档的观察会话')
    if (observing) {
      const viewport = input.viewport ?? (!changedDocument ? session?.previewViewport : undefined)
      const request = { ...document, ...(viewport ? { viewport } : {}) }
      if (!session) await this.beginDocumentRun(runId, request)
      else if (changedDocument || session.identity.revision !== document.revision || !sameViewport(viewport, session.previewViewport)
        || session.kind === 'html' && session.context.resourcesChanged?.()) await this.restartDocumentRun(runId, request)
      const result = await this.observe(runId, openForErrors ? { detail: 'state', viewport } : input)
      assertViewport(viewport, result.viewport ?? result.observationScope?.viewport)
      if (openForErrors) return { identity: result.identity, viewport: result.viewport, errors: result.errors }
      return result
    }
    if (!session || session.identity.revision !== document.revision)
      throw new Error('请先观察当前 HTML 源码版本，再执行页面动作')
    if (action.name === 'html.navigate') return this.navigate(runId, input.index!, action.operationId)
    if (action.name === 'html.reload') {
      if (!action.operationId) throw new Error('HTML 操作缺少宿主执行身份')
      return this.navigate(runId, 'reload', action.operationId, input.detail === 'state' ? 'state' : undefined)
    }
    if (action.name === 'html.errors') {
      // A diagnostic read must not resize or reload a live preview. Its log
      // cannot establish the absence of errors at a different viewport.
      const { identity, viewport, errors } = await this.errors(runId)
      if (input.viewport && !sameViewport(input.viewport, viewport)) return {
        identity, status: 'unverified', requestedViewport: input.viewport, viewport,
        message: '未切换视口。currentErrors 仅为当前预览已有日志。要检查指定尺寸，用同一目标和 viewport 将 view.observe 改为 detail=state。',
        currentErrors: errors }
      return { identity, viewport, errors }
    }
    if (!action.operationId) throw new Error('HTML 操作缺少宿主执行身份')
    return this.action(runId, action.operationId, input.handle!, action.name === 'html.click'
      ? { type: 'click', gesture: input.gesture } : { type: 'input', value: input.value! }, input.detail, input.expect, input.frames) as Promise<HtmlPageObservation>
  }

  async beginRun(runId: string, input: { leaseId: string; loadId: string; revision: number }): Promise<HtmlActionIdentity> {
    if (!runId || !input.leaseId || !input.loadId || !Number.isSafeInteger(input.revision) || input.revision < 0)
      throw new Error('HTML 观察身份无效')
    return this.beginFromContext(runId, () => this.options.preview.automationContext(input.leaseId, input.loadId, input.revision))
  }

  private async documentContext(runId: string, input: HtmlPreviewRequest) {
    const context = await this.options.preview.automationContextForDocument({ ...input, runId })
    if (input.binding && !matchesBinding(context, input.binding)) throw new Error('HTML 文档绑定与本次观察不一致')
    return context
  }

  async beginDocumentRun(runId: string, input: HtmlPreviewRequest): Promise<HtmlActionIdentity> {
    if (!runId || !input.documentId || !input.epoch || !Number.isSafeInteger(input.revision) || input.revision < 0)
      throw new Error('HTML 文档观察身份无效')
    const identity = await this.beginFromContext(runId, () => this.documentContext(runId, input))
    this.requireHtml(runId).previewViewport = input.viewport
    return identity
  }

  /** Explicit observation captures the current authorized document or revision.
   * Old handles retire; action identities remain spent and Stop stays irreversible. */
  async restartDocumentRun(runId: string, input: HtmlPreviewRequest): Promise<HtmlActionIdentity> {
    const old = this.requireHtml(runId)
    if (old.busy || this.opening.has(runId)) throw new Error('HTML 操作尚未完成，不能重开观察')
    const sameDocument = input.documentId === old.identity.documentId && input.epoch === old.identity.epoch
    // Save As can change the page's origin without editing the source. Only a
    // fresh, authorized snapshot can replace the previous binding.
    const invalidateHandles = sameDocument && input.binding && !matchesBinding(old.context, input.binding)
      || !sameViewport(input.viewport, old.previewViewport) || old.context.resourcesChanged?.()
    if (!input.documentId || !input.epoch || !Number.isSafeInteger(input.revision) || input.revision < 0
      || sameDocument && input.revision === old.identity.revision && !invalidateHandles) throw new Error('HTML 重开需要当前文档的新观察')
    this.opening.add(runId)
    // Geometry or local resources may already have changed. Retire old input
    // handles even if the new observation later fails; action IDs remain spent.
    if (invalidateHandles) { old.handles.clear(); old.cursors.clear(); old.lastObservation = undefined }
    try {
      const context = await this.waitForRun(runId, () => this.documentContext(runId, input),
        () => this.options.preview.releaseRun?.(runId))
      const frameToken = await this.waitForRun(runId, () => this.options.frames.frameToken(context))
      if (this.stoppedRuns.has(runId)
        || this.runs.get(runId) !== old || old.stopped) throw new Error('HTML 观察已停止')
      if (context.lease.documentId !== input.documentId || context.lease.epoch !== input.epoch
        || context.lease.revision !== input.revision
        || sameDocument && !input.binding && (context.lease.bindingVersion !== old.identity.bindingVersion
          || context.bindingPath !== old.context.bindingPath)) throw new Error('HTML 文档绑定与本次观察不一致')
      const previous = { generation: old.generation, cursors: new Map(old.cursors) }
      this.retire(old)
      const identity = this.attach(runId, context, frameToken, previous)
      this.requireHtml(runId).previewViewport = input.viewport
      return identity
    } catch (error) { if (invalidateHandles && this.runs.get(runId) === old) this.retire(old); throw error }
    finally { this.opening.delete(runId) }
  }

  private async beginFromContext(runId: string,
    locate: () => Promise<HtmlPreviewAutomationContext>): Promise<HtmlActionIdentity> {
    if (this.disposed || this.stoppedRuns.has(runId)) throw new Error('HTML 观察已停止')
    if (this.runLifetimes.get(runId)?.frozenCandidateId) throw new Error('冻结候选检查不能切换到其他 HTML 文档')
    if (this.runs.has(runId) || this.opening.has(runId)) throw new Error('本次任务已有 HTML 观察会话')
    this.opening.add(runId)
    try {
      const context = await this.waitForRun(runId, locate, () => this.options.preview.releaseRun?.(runId))
      const frameToken = await this.waitForRun(runId, () => this.options.frames.frameToken(context))
      if (this.stoppedRuns.has(runId)) throw new Error('HTML 观察已停止')
      return this.attach(runId, context, frameToken)
    } finally { this.opening.delete(runId) }
  }

  private attach(runId: string, context: HtmlPreviewAutomationContext, frameToken: string,
    previous?: Pick<SessionState, 'generation' | 'cursors'>): HtmlActionIdentity {
    const identity: HtmlActionIdentity = { runId, documentId: context.lease.documentId,
      epoch: context.lease.epoch, revision: context.lease.revision, bindingVersion: context.lease.bindingVersion,
      leaseId: context.lease.leaseId, loadId: context.lease.loadId, url: context.lease.url }
    const session: ActionSession = { kind: 'html', runId, identity, context, frameToken, generation: previous?.generation ?? 0, handles: new Map(),
      cursors: previous?.cursors ?? new Map(), observationPageSize: 120,
      errors: context.loadDiagnostics ?? [], actionReceipts: new Map(), unsubscribeErrors: () => {}, stopped: false, busy: false }
    if (!context.loadDiagnostics)
      session.unsubscribeErrors = this.options.frames.onDiagnostic(context, frameToken, entry => this.diagnostic(session, entry))
    this.runs.set(runId, session)
    return identity
  }

  private retire(session: ActionSession): void {
    session.stopped = true
    this.endPreview(session)
    session.handles.clear()
    session.lastObservation = undefined
    session.cursors.clear()
    session.unsubscribeErrors()
    if (session.kind === 'published') this.options.published?.releaseContext?.(session.context)
    if (this.runs.get(session.runId) === session) this.runs.delete(session.runId)
  }

  private require(runId: string): ActionSession {
    const session = this.runs.get(runId)
    if (this.disposed || !session || session.stopped) throw new Error('HTML 观察会话已停止或不存在')
    return session
  }
  private requireHtml(runId: string): Extract<ActionSession, { kind: 'html' }> {
    const session = this.require(runId)
    if (session.kind !== 'html') throw new Error('当前任务没有HTML文档观察会话')
    return session
  }
  private requirePublished(runId: string): Extract<ActionSession, { kind: 'published' }> {
    const session = this.require(runId)
    if (session.kind !== 'published') throw new Error('请先观察当前课件页面，再执行页面动作')
    return session
  }

  private async assertCurrent(session: ActionSession, deadline?: ObservationDeadline): Promise<void> {
    const wait = <T>(work: () => Promise<T>) => deadline ? deadline.wait('identity', work) : this.waitForRun(session.runId, work)
    if (session.stopped || this.runs.get(session.runId) !== session) throw new Error('HTML 观察已停止')
    if (session.kind === 'published') {
      const current = await wait(() => this.options.published!.currentContext(session.context))
      if (current.runId !== session.runId || current.webContentsId !== session.context.webContentsId
        || current.frameProcessId !== session.context.frameProcessId
        || current.identity.projectId !== session.context.identity.projectId
        || !sameObservationIdentity(current.identity, session.context.identity)
        || !sameFrozenCandidateObservation(current.frozenCandidate, session.context.frozenCandidate)
        || await wait(() => this.options.frames.frameToken(current)) !== session.frameToken) throw new Error('课件观察载体已切换，请重新观察')
      if (session.stopped || this.runs.get(session.context.runId) !== session) throw new Error('课件观察已停止')
      return
    }
    const current = await wait(() => this.options.preview.automationContext(session.identity.leaseId,
      session.identity.loadId, session.identity.revision))
    if (current.webContentsId !== session.context.webContentsId || current.bindingPath !== session.context.bindingPath
      || await wait(() => this.options.frames.frameToken(current)) !== session.frameToken)
      throw new Error('HTML 预览页面已切换，请重新开始观察')
    if (current.resourcesChanged?.()) throw new Error('HTML 引用文件已变化，请用 view.observe 重新观察')
    if (session.stopped || this.runs.get(session.runId) !== session) throw new Error('HTML 观察已停止')
  }

  private cursorExpired(query: string, cause?: unknown): Error {
    const refresh = { tool: 'view.observe', input: { query } }
    return Object.assign(new Error(`HTML 观察游标已失效；请直接执行 view.observe ${JSON.stringify(refresh.input)} 重新捕获当前版本。${cause instanceof Error ? ` 原因：${cause.message}` : ''}`),
      { code: 'html-observation-cursor-expired', refresh })
  }

  private observationPage(session: Extract<ActionSession, { kind: 'html' }>, snapshot: HtmlPageObservation,
    input: Omit<HtmlObservationInput, 'cursor'> = {}): HtmlPageObservation {
    const query = input.query?.trim() ?? '', search = query.toLocaleLowerCase()
    const detail = input.detail ?? 'overview'
    // Filter before pagination. The live controls and their coordinates still
    // belong to the original viewport, even when an edge crosses the clip.
    const clip = snapshot.coverage?.clip
    const visible = clip ? snapshot.elements.filter(({ rect }) => rect.x < clip.x + clip.width && rect.y < clip.y + clip.height
      && rect.x + rect.width > clip.x && rect.y + rect.height > clip.y) : snapshot.elements
    const elements = search ? visible.filter(element => [element.tag, element.role, element.label, element.within ?? '', element.description ?? '', element.text, ...element.textRuns ?? [], element.value ?? '']
      .some(value => value.toLocaleLowerCase().includes(search))) : visible
    const offset = input.offset ?? 0, limit = input.limit ?? (detail === 'full' ? Math.max(1, elements.length) : session.observationPageSize)
    const page = elements.slice(offset, offset + limit)
    let nextCursor: string | undefined
    if (offset + page.length < elements.length) {
      nextCursor = randomUUID()
      session.cursors.set(nextCursor, { generation: snapshot.generation, query, offset: offset + page.length, limit, detail })
    }
    const { scrollTargets: _hints, ...frame } = snapshot
    const result = { ...frame, elements: page,
      structure: search ? snapshot.structure.filter(segment => segment.toLocaleLowerCase().includes(search)) : snapshot.structure,
      elementsPage: { generation: snapshot.generation, query, offset, limit, total: elements.length,
        ...(detail === 'full' && { detail }), ...(nextCursor ? { nextCursor } : {}) },
      // RunStore keeps the complete captured facts; the model projection owns
      // its ordinary window. The snapshot itself never points back to a page.
      fullObservation: snapshot }
    return result
  }

  /** Transitional samples are read-only. Only the final state publishes
   * handles and a generation, and the original observation deadline still wins. */
  private async samplePage(session: ActionSession, deadline: ObservationDeadline, visual: boolean, expect?: Expectation,
    clicked?: ControlNode, clip?: ObservationClip, inspect?: HtmlPageInspect) {
    const { frames, published } = this.options
    const read = async (pixels: boolean) => {
      await this.assertCurrent(session, deadline)
      const combined = pixels && frames.observeAndCapture
        ? await deadline.wait('dom-and-capture', () => frames.observeAndCapture!(session.context, session.frameToken, deadline.signal, clip, inspect)) : undefined
      if (pixels && clip && !combined?.capture.coverage?.clip) throw new Error('此预览没有返回局部截图')
      const state = combined?.state ?? await deadline.wait('dom', () => frames.observe(session.context, session.frameToken, deadline.signal, inspect))
      const capture = !pixels ? undefined : combined?.capture ?? await deadline.wait('capture', () => frames.capture(session.context, session.frameToken, deadline.signal))
      await this.assertCurrent(session, deadline)
      if (!sameHtmlPreviewDocumentUrl(state.url, session.kind === 'html' ? session.identity.url : session.context.url))
        throw new Error('HTML 页面来源已变化，请重新打开预览')
      const runtime = session.kind === 'published'
        ? await deadline.wait('runtime-state', () => published!.readState(session.context)) : undefined
      return { state, capture, runtime }
    }
    const until = performance.now() + 900
    let sample = await read(visual)
    if (!expect || ('locationId' in expect && session.kind === 'html')) return sample
    const matched = () => hasExpectedState(expect, sample.state.elements, sample.runtime)
    const pause = (ms: number) => deadline.wait('action-settle', () => delay(ms, undefined, { signal: deadline.signal }))
    // Do not wait for a whole page to become idle. Recheck only the requested
    // reading; the check owner compares it with the original state.
    for (const interval of [60, 100, 160, 240, 340]) {
      if (matched()) break
      const remaining = until - performance.now()
      if (remaining <= 0) break
      await pause(Math.min(interval, remaining))
      sample = await read(false)
    }
    // A control disabling itself on click can signal work still in progress.
    // Give that same live node one more reading, never a second input.
    const remaining = until + 400 - performance.now()
    if (clicked && remaining > 0 && !matched() && sample.state.elements.some(e => e.disabled && sameNode(clicked, e))) {
      await pause(remaining)
      return read(visual)
    }
    // For visual checks the final DOM and pixels must describe the same frame.
    return visual && !sample.capture ? read(true) : sample
  }

  /** Capture every candidate once; the HTML response window is applied only
   * after all handles exist. Published consumers receive the complete result. */
  private observeCurrent(session: Extract<ActionSession, { kind: 'html' }>): Promise<HtmlActionObservation>
  private observeCurrent(session: Extract<ActionSession, { kind: 'html' }>, input: HtmlObservationInput, signal?: AbortSignal, after?: AfterInput): Promise<HtmlPageObservation>
  private observeCurrent(session: Extract<ActionSession, { kind: 'published' }>, input: HtmlObservationInput, signal?: AbortSignal): Promise<PublishedPageObservation>
  private observeCurrent(session: ActionSession, input?: HtmlObservationInput, observationSignal?: AbortSignal, after?: AfterInput): Promise<PageActionObservation>
  private async observeCurrent(session: ActionSession, input?: HtmlObservationInput, observationSignal?: AbortSignal, after?: AfterInput): Promise<PageActionObservation> {
    return this.waitForRun(session.runId, async signal => {
    const deadline = new ObservationDeadline(observationSignal ? AbortSignal.any([signal, observationSignal]) : signal,
      this.options.observationTimeoutMs)
    const storedImages: ObservationImageResource[] = []
    try {
    let inspect: HtmlPageInspect | undefined
    const request = input?.inspect
    if (request && 'handle' in request) {
      const element = session.handles.get(request.handle)
      if (!element?.nodeId) throw new Error('检查位置的句柄已失效，请先重新观察当前 HTML 版本')
      if (element.frameToken) throw new Error('句柄属于子页面。请用视口坐标检查外层遮挡，无法解析子页面内部命中。')
      inspect = { nodeId: element.nodeId, fingerprint: element.fingerprint }
    } else inspect = request
    session.previousControl = undefined
    session.lastObservation = undefined
    session.handles.clear()
    // Keep the operation receipt, never handles or cursors from the old load.
    // Revalidate the original lease and source before sampling the new frame.
    const previous = after?.previous
    if (after?.reloadedFrame && session.kind === 'html' && session.context.source === 'isolated') {
      session.cursors.clear()
      session.frameToken = await deadline.wait('reload', () => after.reloadedFrame!(deadline.signal))
    }
    const motion = after?.motion
    if (after?.frames && motion) {
      // Start the feedback window at release. Read only the compositor in the
      // middle; DOM readiness and publishing handles belong to the last frame.
      const released = motion.startedAt + motion.durationMs
      const waitUntil = async (offset: number) => {
        const remaining = Math.ceil(released + offset - performance.now())
        if (remaining > 0) await deadline.wait('feedback', () => delay(remaining, undefined, { signal: deadline.signal }))
      }
      await waitUntil(after.frames.durationMs / 2)
      await this.assertCurrent(session, deadline)
      const frame = await deadline.wait('feedback-capture', () =>
        this.options.frames.capture(session.context, session.frameToken, deadline.signal, after.frames))
      motion.frames.push({ atMs: Math.round((frame.capturedAt ?? performance.now()) - motion.startedAt), capture: frame })
      await waitUntil(after.frames.durationMs)
    }
    const during = motion?.during
    const newlyVisible = during && [...new Set(during.text)].filter(value => value.length <= 160 && !after?.priorText?.includes(value))
    const requested = after?.expect && 'text' in after.expect && after.expect.text.replace(/\s+/gu, ' ').trim()
    // Once the pressed-state reading has appeared, release can remove it.
    // Capture the release immediately; matching remains a final-frame decision.
    const related = requested && newlyVisible?.find(value => value.includes(requested))
    const { state, capture, runtime } = await this.samplePage(session, deadline, input?.detail !== 'state',
      related ? undefined : after?.expect, after?.clicked, input?.clip, inspect)
    // The bitmap already depicts this instant. PNG encoding and publication
    // may finish much later, especially on high-density screens.
    const observedAt = capture?.capturedAt ?? performance.now()
    const store = async (frame: NonNullable<typeof capture>) => {
      const image = await deadline.wait('image-store', () => this.options.images.put(session.runId, frame.png, frame.width, frame.height),
        late => this.options.images.discard(session.runId, late.resourceId))
      storedImages.push(image)
      return image
    }
    const storedImage = capture && await store(capture)
    const keyframes: { atMs: number; image: ObservationImageResource }[] = []
    if (motion && storedImage) {
      for (const frame of motion.frames) keyframes.push({ atMs: frame.atMs, image: await store(frame.capture) })
      keyframes.push({ atMs: Math.round(observedAt - motion.startedAt), image: storedImage })
    }
    await this.assertCurrent(session, deadline)
    // No awaited work follows this check. A timed-out attempt cannot publish
    // handles, advance generation or overwrite a newer same-revision observation.
    deadline.check('publish')
    if (after && motion) {
      const transient = newlyVisible?.filter(value => !state.structure.includes(value))
      const text = related && transient?.includes(related)
        ? [related, ...transient.filter(value => value !== related).slice(0, 5)] : transient?.slice(0, 6)
      after.receipt.motion = { durationMs: motion.durationMs, frames: keyframes,
        ...(during && text?.length && { during: { atMs: during.atMs, text } }) }
    }
    session.generation += 1
    session.handles.clear()
    const frameElements = new Map<string, HtmlPageElement[]>()
    for (const element of state.elements) {
      const frame = `${element.frameProcessId ?? ''}:${element.frameToken ?? ''}`
      const entries = frameElements.get(frame) ?? []
      entries.push(element); frameElements.set(frame, entries)
    }
    // Keep the former first 120 candidates of every visible frame reachable in
    // the first overview, then continue through the remaining frame blocks.
    const ordered: HtmlPageElement[] = []
    for (let offset = 0; ordered.length < state.elements.length; offset += 120)
      for (const entries of frameElements.values()) ordered.push(...entries.slice(offset, offset + 120))
    session.observationPageSize = 120 * Math.max(1, frameElements.size,
      state.observationScope?.frames.filter(frame => frame.status === 'observed').length ?? 0)
    const unchanged = previous?.pageIndex === state.pageIndex && previous.url === reportUrl(state.url) ? previous.handles : undefined
    const elements = ordered.map(element => {
      // Opaque lookup keys stay scoped to the current preview. Page position
      // cannot identify a node after a rerender, reload or new observation.
      const handle = unchanged?.get(controlKey(element)) ?? randomBytes(9).toString('base64url')
      session.handles.set(handle, element)
      const { path: _path, fingerprint: _fingerprint, nodeId: _nodeId, frameToken: _frameToken, frameProcessId: _frameProcessId, ...report } = element
      return { ...report, handle }
    })
    const common = { generation: session.generation,
      currentUrl: reportUrl(state.url),
      title: state.title, readyState: state.readyState, pageIndex: runtime?.pageIndex ?? state.pageIndex, pageCount: runtime?.pageCount ?? state.pageCount,
      viewport: state.observationScope?.viewport ?? state.viewport,
      ...(storedImage ? { image: storedImage, quickFacts: previewQuickFacts({ readyState: state.readyState, issues: state.observationIssues,
        runtimeDiagnostics: runtime?.runtimeDiagnostics, errors: session.errors }) } : { detail: 'state' as const,
        ...(state.observationIssues?.length && { observationIssues: state.observationIssues }) }),
      structure: state.structure, diagnostics: storedImage ? state.diagnostics : [...state.diagnostics,
        '仅观察页面文字与控件状态，未截屏。画布内容与视觉效果需用 view.observe 的默认截图。'],
      errors: reportErrors(session), elements, observationScope: state.observationScope && { ...state.observationScope,
        frames: state.observationScope.frames.map(frame => ({ ...frame, url: reportUrl(frame.url) })),
        truncatedStructureSegments: 0, truncatedDiagnostics: 0 } }
    if (session.kind === 'html') {
      const snapshot: HtmlPageObservation = { ...common,
        ...(state.scrollTargets && { scrollTargets: state.scrollTargets }),
        ...(state.inspection && { inspection: reportInspection(session, state.inspection) }),
        ...(capture?.coverage && { coverage: capture.coverage }),
        identity: { ...session.identity, url: reportUrl(session.identity.url) },
        source: session.context.source === 'isolated' ? 'isolated-html-preview' : 'live-html-preview' }
      session.lastObservation = snapshot
      this.startPreview(session, state, common.pageIndex, common.viewport)
      return this.observationPage(session, snapshot, input)
    }
    session.identity = { ...session.identity, locationId: runtime!.locationId, stateId: runtime!.stateId }
    session.lastObservation = { elements }
    this.startPreview(session, state, common.pageIndex, common.viewport)
    return { ...common, source: 'isolated-published', identity: session.identity,
      ...(session.context.frozenCandidate ? { frozenCandidate: { ...session.context.frozenCandidate } } : {}),
      ...(runtime!.runtimeDiagnostics ? { runtimeDiagnostics: runtime!.runtimeDiagnostics } : {}),
      ...(runtime!.navigation ? { navigation: runtime!.navigation } : {}),
      structure: [...new Set([...runtime!.structure, ...common.structure])],
      diagnostics: [...new Set([...runtime!.diagnostics, ...common.diagnostics])],
      coverage: capture?.coverage ?? { width: capture?.width ?? common.viewport?.width ?? 0, height: capture?.height ?? common.viewport?.height ?? 0,
        ...(common.viewport ? { viewport: common.viewport } : {}) } }
    } catch (error) {
      for (const image of storedImages) void this.options.images.discard(session.runId, image.resourceId)
      throw error
    } finally { deadline.dispose() }
    })
  }

  observe(runId: string, value?: VisualObservationInput): Promise<HtmlActionObservation>
  observe(runId: string, value: HtmlObservationInput): Promise<HtmlPageObservation>
  async observe(runId: string, value: HtmlObservationInput = {}): Promise<HtmlPageObservation> {
    const input = htmlActionToolSchemas['html.observe'].parse(value)
    if (input.cursor && (input.clip || input.inspect)) throw new Error('改变观察区域需要新捕获，请省略 cursor')
    const session = this.requireHtml(runId)
    if (session.busy) throw new Error('HTML 操作尚未完成')
    session.busy = true
    try {
      if (!input.cursor) return await this.observeCurrent(session, input)
      const cursor = session.cursors.get(input.cursor), query = cursor?.query ?? input.query ?? ''
      try { await this.assertCurrent(session) } catch (cause) { throw this.cursorExpired(query, cause) }
      if (!cursor || !session.lastObservation || cursor.generation !== session.generation
        || cursor.generation !== session.lastObservation.generation) throw this.cursorExpired(query)
      if (input.query !== undefined && input.query.trim().toLocaleLowerCase() !== cursor.query.toLocaleLowerCase()
        || input.offset !== undefined && input.offset !== cursor.offset || input.limit !== undefined && input.limit !== cursor.limit
        || input.detail !== undefined && input.detail !== cursor.detail) throw this.cursorExpired(query)
      return this.observationPage(session, session.lastObservation, cursor)
    } finally { session.busy = false }
  }

  async reveal(runId: string, input: HtmlActionRevealInput): Promise<HtmlPageObservation | undefined> {
    const session = this.requireHtml(runId), { frames } = this.options
    if (!frames.reveal || session.context.source !== 'isolated') return
    if (session.busy || session.identity.loadId !== input.loadId || session.lastObservation?.generation !== input.generation)
      throw new Error('页面观察已变化，请先重新观察再定位控件')
    session.busy = true
    try {
      const nodeId = await this.waitForRun(runId, async signal => {
        const deadline = new ObservationDeadline(signal, this.options.observationTimeoutMs)
        try {
          const check = () => this.assertCurrent(session, deadline)
          await check()
          return await frames.reveal!(session.context, session.frameToken, input, deadline, check)
        } finally { deadline.dispose() }
      })
      if (!nodeId) return
      const observation = await this.observeCurrent(session, { detail: input.detail })
      if (![...session.handles.values()].some(element => element.nodeId === nodeId && element.interactive
        && (input.action !== 'input' || element.editable) && matchesViewActionTarget(element, input.target, input.action)))
        throw new Error('滚动后原控件仍不可见或已变化，未执行输入')
      return observation
    } finally { session.busy = false }
  }

  navigate(runId: string, index: number, operationId?: string): Promise<HtmlActionObservation>
  navigate(runId: string, index: 'reload', operationId: string, detail?: 'state'): Promise<HtmlPageObservation>
  async navigate(runId: string, index: number | 'reload', operationId?: string, detail?: 'state'): Promise<HtmlPageObservation> {
    if (index !== 'reload' && (!Number.isSafeInteger(index) || index < 0 || index > 10_000)) throw new Error('HTML 页码无效')
    const session = this.requireHtml(runId)
    const reload = this.options.frames.reload?.bind(this.options.frames)
    if (index === 'reload' && (session.context.source !== 'isolated' || !reload))
      throw new Error('只能刷新本次任务的隔离预览。')
    const digest = JSON.stringify({ type: 'navigate', index, detail })
    if (operationId) {
      if (operationId.length > 256) throw new Error('HTML 操作身份无效')
      const prior = session.actionReceipts.get(operationId)
      if (prior) {
        if (prior.digest !== digest) throw new Error('HTML 操作身份冲突')
        return prior.promise as Promise<HtmlActionObservation>
      }
      const used = this.usedActionIds.get(runId) ?? new Set<string>()
      if (used.has(operationId)) throw new Error('HTML 操作身份已在旧观察会话使用，不能重发')
    }
    if (session.busy) throw new Error('HTML 操作尚未完成')
    if (operationId) {
      const used = this.usedActionIds.get(runId) ?? new Set<string>()
      used.add(operationId)
      this.usedActionIds.set(runId, used)
    }
    session.busy = true
    session.handles.clear()
    session.lastObservation = undefined
    const facts: ActionReceiptFacts = { ...(operationId ? { operationId } : {}), dispatch: 'not_dispatched',
      application: 'not_applied', goal: 'unverified', observation: 'not_requested' }
    const promise = (async () => {
      try {
        await this.assertCurrent(session)
        facts.dispatch = 'dispatched'; facts.application = 'unknown'
        session.lastAction = operationId ? { operationId, at: Date.now() } : undefined
        if (index === 'reload') {
          const observation = await this.observeCurrent(session, { detail }, undefined, {
            receipt: facts,
            reloadedFrame: async signal => {
              const token = await reload!(session.context, session.frameToken, signal)
              facts.application = 'applied'
              facts.observation = 'failed'
              return token
            },
          })
          facts.observation = 'complete'
          return { ...observation, actionReceipt: { ...facts } }
        }
        await this.waitForRun(runId, () => this.options.frames.navigate(session.context, session.frameToken, index))
        facts.application = 'applied'
        facts.observation = 'failed'
        const observation = await this.observeCurrent(session)
        facts.observation = 'complete'
        // The existing navigation owner clamps the requested index to its pages.
        facts.goal = observation.pageIndex === Math.min(index, Math.max(0, observation.pageCount - 1)) ? 'achieved' : 'mismatch'
        return { ...observation, actionReceipt: { ...facts } }
      } catch (cause) { throw this.actionFailure(session, facts, cause) }
      finally { session.busy = false }
    })()
    if (operationId) session.actionReceipts.set(operationId, { digest, promise })
    return promise
  }

  private actionFailure(session: ActionSession, facts: ActionReceiptFacts, cause: unknown): Error {
    const family = session.kind === 'html' ? 'html' : 'view'
    const detail = cause instanceof Error ? ` 原因：${cause.message}` : ''
    const error = facts.application === 'unknown'
      ? Object.assign(new Error(`页面动作结果未知；动作已经发出，请先用 view.observe 查证当前页面，不要重新提交点击或输入。${detail}`),
        { code: `${family}-action-outcome-unknown` })
      : facts.application === 'applied' && facts.observation === 'failed'
        ? Object.assign(new Error(`页面动作已确认应用，但后续观察失败；请用 view.observe 继续查证，不要重复提交该动作。${detail}`),
          { code: `${family}-action-observation-failed` })
        : cause instanceof Error ? cause : new Error(String(cause))
    return Object.assign(error, { actionReceipt: { ...facts },
      ...(session.kind === 'published' && session.context.frozenCandidate
        ? { frozenCandidate: { ...session.context.frozenCandidate } } : {}) })
  }

  private action(runId: string, operationId: string, handle: string,
    input: { type: 'click'; gesture?: ViewGesture } | { type: 'input'; value: string }, detail?: HtmlObservationInput['detail'],
    expect?: Expectation, frames?: ViewActionFrames): Promise<PageActionObservation> {
    const session = this.require(runId)
    if (!operationId || operationId.length > 256) throw new Error('HTML 操作身份无效')
    const digest = JSON.stringify({ handle, input, detail, expect, frames })
    const prior = session.actionReceipts.get(operationId)
    if (prior) {
      if (prior.digest !== digest) throw new Error('HTML 操作身份冲突')
      return prior.promise
    }
    const used = this.usedActionIds.get(runId) ?? new Set<string>()
    if (used.has(operationId)) throw new Error('HTML 操作身份已在旧观察会话使用，不能重发')
    if (session.busy) throw new Error('HTML 操作尚未完成')
    const target = session.handles.get(handle)
    if (!target) throw new Error('HTML 元素句柄已过期，请重新观察')
    if (input.type === 'input' && input.value.length > 8192) throw new Error('HTML 输入超出允许范围')
    used.add(operationId)
    this.usedActionIds.set(runId, used)
    session.busy = true
    // A successful post-action observation can reissue unchanged siblings.
    // Never carry the consumed handle, a cursor or a handle into another load.
    const previous = session.kind === 'html' && session.lastObservation ? {
      pageIndex: session.lastObservation.pageIndex, url: session.lastObservation.currentUrl, handles: new Map<string, string>(),
    } : undefined
    const priorText = input.type === 'click' && input.gesture && session.kind === 'html'
      ? session.lastObservation?.structure : undefined
    if (previous) for (const [id, element] of session.handles) {
      if (id !== handle) previous.handles.set(controlKey(element), id)
    }
    session.handles.clear()
    session.lastObservation = undefined
    const promise = (async () => {
      const facts: ActionReceiptFacts = { operationId, dispatch: 'not_dispatched', application: 'not_applied',
        goal: 'unverified', observation: 'not_requested' }
      try {
        await this.assertCurrent(session)
        facts.dispatch = 'dispatched'; facts.application = 'unknown'
        session.lastAction = { operationId, at: Date.now() }
        const result = await this.waitForRun(runId, signal => this.options.frames.act(session.context, session.frameToken,
          { ...input, path: target.path, fingerprint: target.fingerprint, ...(target.frameToken ? { frameToken: target.frameToken, frameProcessId: target.frameProcessId } : {}) },
          () => !session.stopped && this.runs.get(runId) === session && (session.kind !== 'html' || !session.context.resourcesChanged?.()),
          { signal, visual: detail !== 'state', frames, ...(session.kind === 'published' ? { checkSource: () => this.assertCurrent(session),
            observedTarget: { locationId: session.identity.locationId, stateId: session.identity.stateId } } : {}) }))
        facts.application = result.applied ? 'applied' : 'not_applied'
        if (result.trustedInputDispatched !== undefined) facts.trustedInputDispatched = result.trustedInputDispatched
        if (result.resolvedOptionValue !== undefined) facts.resolvedOptionValue = result.resolvedOptionValue
        if (result.point) facts.hitPoint = result.point
        if (result.rect) facts.targetRect = result.rect
        if (!result.applied) {
          if (result.reason) facts.reason = result.reason
          if (result.blockedBy) facts.blockedBy = result.blockedBy
          if (result.blocker) facts.blocker = result.blocker
          if (result.reason === 'authoring-active' && session.kind === 'html') {
            this.retire(session)
            throw new Error('该页面已切到人工编辑，未发送输入。请用 view.observe 重新观察当前稿后操作。')
          }
          throw new Error(result.reason === 'stale-element'
            ? 'HTML 元素已变化，请重新观察' : `HTML 操作未应用：${result.reason ?? '未知原因'}`)
        }
        if (result.inputOutcome?.status === 'value-mismatch') {
          // The frame returned a terminal result with a measured value. This is
          // a failed input goal, not a lost action receipt. Keep the receipt so
          // the same operation cannot send its trusted events a second time.
          facts.goal = 'mismatch'
          throw Object.assign(new Error(`输入动作已完成，但控件未保留请求值（请求：${result.inputOutcome.requestedValue.slice(0, 180)}；当前值：${result.inputOutcome.actualValue.slice(0, 180)}）。请用 view.observe 重新观察后决定下一步。`),
            { code: `${session.kind === 'html' ? 'html' : 'view'}-input-value-mismatch` })
        }
        // The trusted input port measures retention before returning its ACK.
        if (input.type === 'input') facts.goal = 'achieved'
        facts.observation = 'failed'
        const observation = await this.observeCurrent(session, { detail, clip: frames?.clip }, undefined, {
          previous: result.reloadedFrame ? undefined : previous, reloadedFrame: result.reloadedFrame,
          clicked: input.type === 'click' && !input.gesture && !target.disabled && !result.reloadedFrame ? target : undefined,
          expect, priorText, motion: result.motion, receipt: facts, frames,
        })
        const { nodeId, frameToken, frameProcessId } = target
        if (nodeId && !result.reloadedFrame) session.previousControl = { handle, nodeId, frameToken, frameProcessId }
        facts.observation = 'complete'
        return { ...observation, actionReceipt: { ...facts } }
      } catch (cause) {
        throw this.actionFailure(session, facts, cause)
      } finally { session.busy = false }
    })()
    // Keep failed/unknown receipts: repeating an operation ID must not click twice.
    session.actionReceipts.set(operationId, { digest, promise })
    return promise
  }

  click(runId: string, input: { operationId: string; handle: string }): Promise<HtmlActionObservation> {
    this.requireHtml(runId)
    return this.action(runId, input.operationId, input.handle, { type: 'click' }) as Promise<HtmlActionObservation>
  }

  input(runId: string, input: { operationId: string; handle: string; value: string }): Promise<HtmlActionObservation> {
    this.requireHtml(runId)
    return this.action(runId, input.operationId, input.handle, { type: 'input', value: input.value }) as Promise<HtmlActionObservation>
  }

  async errors(runId: string) {
    const session = this.requireHtml(runId)
    await this.assertCurrent(session)
    return { identity: { ...session.identity, url: reportUrl(session.identity.url) },
      viewport: session.lastObservation?.viewport, errors: reportErrors(session) }
  }

  async readResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    // A captured frame belongs to the task even when its live preview has retired.
    if (this.disposed || !this.runLifetimes.has(runId)) throw new Error('页面观察已停止或不存在')
    return this.options.images.read(runId, resourceId)
  }

  /** The captured controls for a still-live handle. A fresh observation would retire it. */
  viewActionElements(runId: string, handle: string, viewport?: ObservationViewport) {
    const session = this.runs.get(runId)
    if (viewport && (session?.kind !== 'html' || !sameViewport(viewport, session.lastObservation?.viewport))) return
    return session?.handles.has(handle) ? session.lastObservation?.elements : undefined
  }

  /** Compare only the consumed target with a live node in its follow-up capture.
   * The previous handle is never restored to the dispatch table. */
  sameControl(runId: string, before: string, after: string): boolean {
    const session = this.runs.get(runId)
    const previous = session?.previousControl, current = session?.handles.get(after)
    return previous?.handle === before && !!current && sameNode(previous, current)
  }

  publishedIdentity(runId: string): PublishedActionIdentity & { frozenCandidate?: FrozenCandidateObservationBinding } {
    const session = this.requirePublished(runId)
    return { ...session.identity, ...(session.context.frozenCandidate ? { frozenCandidate: { ...session.context.frozenCandidate } } : {}) }
  }

  /** The Published adapter supplies only a trusted frame; handles, receipts and input share the HTML action owner. */
  observePublished(runId: string, input: PublishedObservationInput & { detail?: never }): Promise<PublishedActionObservation>
  observePublished(runId: string, input: PublishedObservationInput): Promise<PublishedPageObservation>
  async observePublished(runId: string, input: PublishedObservationInput): Promise<PublishedPageObservation> {
    if (this.disposed || this.stoppedRuns.has(runId) || input.signal?.aborted) throw new Error('课件观察已停止')
    if (!this.options.published) throw new Error('当前宿主没有可操作的课件观察载体')
    const frozenCandidate = input.frozenCandidate === undefined ? undefined : frozenCandidateObservationBindingSchema.parse(input.frozenCandidate)
    const previous = this.runs.get(runId)
    if (this.opening.has(runId) || previous?.busy) throw new Error('页面操作尚未完成')
    const lifetime = this.runLifetimes.get(runId) ?? { controller: new AbortController() }
    if (lifetime.frozenCandidateId && lifetime.frozenCandidateId !== frozenCandidate?.candidateId
      || frozenCandidate && (lifetime.livePublished || previous && (previous.kind !== 'published' || !previous.context.frozenCandidate)))
      throw new Error('同一检查运行不能更换冻结候选或改用当前正式文档')
    if (previous?.kind === 'published' && frozenCandidate && previous.context.frozenCandidate?.scope === frozenCandidate.scope
      && !sameFrozenCandidateObservation(previous.context.frozenCandidate, frozenCandidate))
      throw new Error('冻结候选范围版本不能在原检查运行内替换')
    if (frozenCandidate) lifetime.frozenCandidateId = frozenCandidate.candidateId
    else lifetime.livePublished = true
    this.runLifetimes.set(runId, lifetime)
    // Selection/resize may already have changed the real runtime before its ACK.
    // Retire handles before awaiting it, including failed or cancelled switches.
    if (previous) { previous.handles.clear(); previous.cursors.clear(); previous.lastObservation = undefined }
    this.opening.add(runId)
    try {
      const context = await this.waitForRun(runId, signal => this.options.published!.contextForTarget({ ...input, frozenCandidate, runId,
        // The existing carrier must receive Stop even before it is registered.
        signal: input.signal ? AbortSignal.any([signal, input.signal]) : signal }),
        late => { if (late.runId === runId) this.options.published!.releaseContext?.(late) })
      if (context.runId !== runId || context.identity.projectId !== input.identity.projectId
        || !sameObservationTarget(context.identity, input.identity)
        || !sameFrozenCandidateObservation(context.frozenCandidate, frozenCandidate))
        throw new Error('课件观察载体与原运行、候选或范围身份不符')
      const frameToken = await this.waitForRun(runId, () => this.options.frames.frameToken(context))
      if (this.stoppedRuns.has(runId) || input.signal?.aborted) throw new Error('课件观察已停止')
      let session: Extract<ActionSession, { kind: 'published' }>
      if (previous?.kind === 'published' && previous.context.webContentsId === context.webContentsId
        && previous.frameToken === frameToken && sameFrozenCandidateObservation(previous.context.frozenCandidate, context.frozenCandidate)) {
        previous.context = context
        previous.identity = context.identity
        session = previous
      } else {
        if (previous) this.retire(previous)
        session = { kind: 'published', runId, identity: context.identity, context, frameToken, generation: 0,
          handles: new Map(), cursors: new Map(), observationPageSize: 120,
          errors: [], actionReceipts: new Map(), unsubscribeErrors: () => {}, stopped: false, busy: false }
        session.unsubscribeErrors = this.options.frames.onDiagnostic(context, frameToken, entry => this.diagnostic(session, entry))
        this.runs.set(runId, session)
      }
      session.busy = true
      try {
        const result = await this.observeCurrent(session, { detail: input.detail }, input.signal)
        assertViewport(input.viewport, result.viewport ?? result.observationScope?.viewport)
        return result
      } finally { session.busy = false }
    } finally { this.opening.delete(runId) }
  }

  clickPublished(runId: string, input: PublishedClickInput & { detail?: never }): Promise<PublishedActionObservation>
  clickPublished(runId: string, input: PublishedClickInput): Promise<PublishedPageObservation>
  clickPublished(runId: string, input: PublishedClickInput): Promise<PublishedPageObservation> {
    this.requirePublished(runId)
    return this.action(runId, input.operationId, input.handle, { type: 'click', gesture: input.gesture }, input.detail, input.expect, input.frames) as Promise<PublishedPageObservation>
  }

  inputPublished(runId: string, input: PublishedValueInput & { detail?: never }): Promise<PublishedActionObservation>
  inputPublished(runId: string, input: PublishedValueInput): Promise<PublishedPageObservation>
  inputPublished(runId: string, input: PublishedValueInput): Promise<PublishedPageObservation> {
    this.requirePublished(runId)
    return this.action(runId, input.operationId, input.handle, { type: 'input', value: input.value }, input.detail, input.expect, input.frames) as Promise<PublishedPageObservation>
  }

  stopRun(runId: string): void {
    this.stoppedRuns.add(runId)
    this.runLifetimes.get(runId)?.controller.abort()
    this.runLifetimes.delete(runId)
    const session = this.runs.get(runId)
    if (session) this.retire(session)
    this.listeners.delete(runId)
    void this.options.images.clearRun(runId).catch(() => undefined)
    this.options.preview.releaseRun?.(runId)
    this.options.published?.releaseRun?.(runId)
  }

  dispose(): void {
    this.disposed = true
    for (const runId of new Set([...this.runs.keys(), ...this.opening, ...this.runLifetimes.keys()])) this.stopRun(runId)
    this.listeners.clear()
  }
}
