import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { decodeHtmlEntities } from '../../../shared/html/htmlSourceScanner'
import type { ComponentAuthorRecord, HtmlSelectedObject, VisualStyleEdit } from '../../../shared/html/preview/contracts'
import {
  acceptHtmlPreviewPageMessage, htmlPreviewPageMessageSchema, HTML_PREVIEW_TARGET_MAX,
  type FilmCommand, type FilmState, type HtmlElementProbe, type HtmlPointProbeRequest, type HtmlPreviewEditOutcome, type HtmlPreviewLease, type HtmlPreviewResolvedTarget, type HtmlPreviewRequest, type HtmlTextStyleRange,
} from '../../../shared/workbench/htmlPreview'
import { htmlPreviewBindingVersion, htmlPreviewTargetReportSchema } from '../../../shared/workbench/htmlPreview'
import type { z } from 'zod'
import { readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { htmlRunSpan, isTextRunStyle } from '../../../shared/html/htmlTextRunStyle'
import { textBlockAddress } from '../../../shared/html/preview/authoringDom'
import { equalComponentValue } from '../../../shared/componentValue'
import { componentAuthorGeometryObservationSchema, type HtmlWriterPatch, type HtmlWriterRequest } from '../../../shared/html/preview/contracts'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { PlacedImagePatch } from '../../../shared/workbench/htmlPreview'
import type { PictureLayers } from '../../../shared/html/pictureLayers'
import { readVideoTimeline } from '../../../shared/html/videoTimeline'

export type HtmlTargetReport = z.infer<typeof htmlPreviewTargetReportSchema>
const measuredFrame = componentAuthorGeometryObservationSchema.pick({ frame: true, parentToInstance: true })
type PendingSelection = {
  media: boolean
  handle: string
  selection?: HtmlTargetReport['selection']
  report: HtmlTargetReport
  revision: number
  bindingVersion: number
  response?: Promise<{ revision: number; targets: HtmlPreviewResolvedTarget[] }>
}
export type HtmlSelectedTarget = { report: HtmlTargetReport; resolved: HtmlPreviewResolvedTarget; intent?: 'select' | 'edit' }
type FormattedRun = { operationId: string; handle: string; elementStart: number; text: string }
export type HtmlReloadField = HtmlTargetReport | FormattedRun
export type HtmlPreviewGesture = Extract<import('../../../shared/workbench/htmlPreview').HtmlPreviewPageMessage, { event: 'gesture' }>
export type HtmlImageDragOrigin = Extract<import('../../../shared/workbench/htmlPreview').HtmlPreviewPageMessage, { event: 'image-drag' }>['origin']
type HtmlSourceChange = Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }>['change']
type HtmlEditIntent = Exclude<HtmlSourceChange, { kind: 'image' }>
  | (Omit<Extract<HtmlSourceChange, { kind: 'image' }>, 'bytes'> & { bytes: Uint8Array })
export interface HtmlPreviewControllerEvents {
  onTarget(target: HtmlSelectedTarget | null, issue?: string, probes?: HtmlElementProbe[], objects?: HtmlSelectedObject[]): void
  onInspectionLost?(): void
  onInspectionMoved?(rect: HtmlElementProbe['rect']): void
  onFilmStage?(state?: FilmState): void
  onReady(sectionCount: number, ambiguous: boolean): void
  onDiagnostics?(messages: string[]): void
  onEditModeReady(enabled: boolean): void
  onEditModeError?(message: string): void
  onPage(index: number, scroll: number): void
  onEditing(operationId: string): void
  onApplied(revision: number, patch: Extract<HtmlPreviewEditOutcome, { status: 'applied' }>['patch'], beforeValue: string, operationId: string): void
  onEditSettled(operationId: string): void
  onPatchMismatch(): void
  onSelection?(handle: string, selection: { anchor: number; focus: number; word?: boolean }): void
  onContentEditing?(editing: boolean): void
  beforeTargetChange?(target: HtmlSelectedTarget | null): Promise<boolean>
  hasProgramWriter?(target: HtmlSelectedTarget): boolean
  onGesture?(gesture: HtmlPreviewGesture, target: HtmlSelectedTarget): void
  onImageDrag?(origin: HtmlImageDragOrigin, cancelled?: boolean): void
  onImageFileDrag?(point: { x: number; y: number } | null, file?: File | null): void
}

// Unedited DOM fields get new author keys on each load. Require the page's
// unambiguous binding, including its context, scope and original value.
function sameReloadedField(before: HtmlTargetReport, after: HtmlTargetReport): boolean {
  const left = before.authoring?.record, right = after.authoring?.record
  if (!left || !right || after.bindingStatus !== 'bound' || before.kind !== after.kind
    || before.rawText !== after.rawText || before.scriptCreated !== after.scriptCreated
    || !equalComponentValue(before.observedText, after.observedText)) return false
  // A newly formatted run moves into its own span. Another direct text node
  // may inherit the old textIndex and even have the same exact value.
  const run = before.geometry?.textBlock?.runIndex
  if (run !== after.geometry?.textBlock?.runIndex) return false
  if (equalComponentValue(left.binding, right.binding)) return equalComponentValue(left.scope ?? {}, right.scope ?? {})
  if (run == null || before.kind !== 'text') return false
  const [parent, child] = left.binding.path.length < right.binding.path.length
    ? [left.binding, right.binding] : [right.binding, left.binding]
  const span = child.path.at(-1)
  const block = textBlockAddress(left.binding, left.scope)
  return span?.tag === 'span' && !span.attributes && !child.textIndex
    && equalComponentValue(parent, { ...child, path: child.path.slice(0, -1), textIndex: parent.textIndex })
    && !!block && equalComponentValue(block, textBlockAddress(right.binding, right.scope))
}

/** Renderer broker. The opaque page only reports observations; all writes go through Main. */
export class HtmlPreviewController {
  private film?: FilmState
  private filmListeners = new Set<() => void>()
  readFilm = () => this.film
  subscribeFilm = (notify: () => void) => {
    this.filmListeners.add(notify)
    return () => this.filmListeners.delete(notify)
  }
  controlFilm(command: FilmCommand) {
    if (this.active && this.visible && !this.reloading && this.film)
      this.iframe.contentWindow?.postMessage({ type: 'html-preview.film', loadId: this.lease.loadId, ...command }, '*')
  }
  private updateFilm(state?: FilmState) {
    const previous = this.film
    this.film = state
    if (state?.width !== previous?.width || state?.height !== previous?.height) this.events.onFilmStage?.(state)
    for (const notify of this.filmListeners) notify()
  }
  private revision: number
  private bindingVersion: number
  private lastSeq = -1
  private active = true
  private visible = true
  private reloading = false
  private reloadFrameLoaded = false
  private selected: HtmlSelectedTarget | null = null
  private resumeField?: HtmlReloadField
  private formattedRun?: FormattedRun
  private resumeText?: { report: HtmlTargetReport; value: string }
  private contentEditing = false
  private writing = 0
  private pendingGesture: { start: HtmlPreviewGesture; latest: HtmlPreviewGesture; delivered: boolean } | null = null
  private geometryCommit?: { operationId: string; authorKey: string; baseRevision: number; frameStyle: boolean }
  private resolvingSelection: PendingSelection | null = null
  private requestSerial = 0
  private readonly inspections = new Map<string, (probes?: HtmlElementProbe[]) => void>()
  private modeRequest: { requestId: string; enabled: boolean } | null = null
  private editMode = false
  private acknowledgedEditMode = false
  private readonly cardKeys = new Map<string, number>()
  private readonly cardSources = new Map<string, { span: string; record: ComponentAuthorRecord }>()
  private requestedCards: string[] = []
  private cardViewport?: string
  private readonly cardTargets = new Map<string, HtmlTargetReport>()
  private modeSerial = 0
  private recordsSource: string | undefined
  private confirming = false
  private pendingConfirmation: { scanId: string; targets: HtmlTargetReport[] } | null = null
  constructor(
    private readonly iframe: HTMLIFrameElement,
    readonly lease: HtmlPreviewLease,
    private readonly events: HtmlPreviewControllerEvents,
  ) {
    this.revision = lease.revision
    this.bindingVersion = lease.bindingVersion
    window.addEventListener('message', this.onMessage)
  }

  updateCommitted(snapshot: DocumentSnapshot, analysis?: HtmlSourceAnalysis, patchedText = false): void {
    if (snapshot.documentId !== this.lease.documentId || snapshot.epoch !== this.lease.epoch) return
    // A reload or another edit can supersede the inline style handoff.
    // Child CSS arrives with the receipt, which can follow its own snapshot.
    const pending = this.geometryCommit
    if (pending && snapshot.revision > pending.baseRevision && (!pending.frameStyle || snapshot.undoHead?.operationId !== pending.operationId))
      this.previewGeometry(pending.authorKey, null)
    this.bindingVersion = htmlPreviewBindingVersion(snapshot.binding)
    const changed = snapshot.revision > this.revision
    if (changed) {
      this.resumeField = undefined
      this.pendingConfirmation = null
    }
    this.revision = Math.max(this.revision, snapshot.revision)
    if (snapshot.model.kind === 'text' && snapshot.model.source !== this.recordsSource) {
      const records = analysis?.source === snapshot.model.source ? analysis.authoring.authoringRecords : readHtmlAuthoringRecords(snapshot.model.source)
      this.recordsSource = snapshot.model.source
      this.iframe.contentWindow?.postMessage({ type: 'html-preview.authoring-records', loadId: this.lease.loadId, records }, '*')
    }
    // During a local edit the snapshot can precede the live DOM anchor patch.
    // Only edit() can request an up-to-date measurement after that patch.
    if (changed && this.editMode && !this.writing) this.refreshTargets()
    // After a precise text patch the same frame observes and re-resolves
    // its current selection. Clearing it here would discard that observation.
    const editingMedia = this.contentEditing && this.selected?.report.kind === 'image'
    if (changed && !((patchedText || editingMedia) && this.editMode) && !this.writing && this.selected && (this.selected.resolved.status !== 'editable'
      || this.selected.resolved.locator.revision !== snapshot.revision)) this.select(null)
  }

  private refreshTargets() {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.refresh-targets', loadId: this.lease.loadId, revision: this.revision }, '*')
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.active || event.source !== this.iframe.contentWindow) return
    if (this.reloading && !this.reloadFrameLoaded) return
    if (event.data?.event === 'html-preview.hello' && event.data?.protocol === 1) { this.init(); return }
    if (event.data?.event === 'html-preview.patch-result' && event.data?.protocol === 1
      && event.data.leaseId === this.lease.leaseId && event.data.loadId === this.lease.loadId
      && event.data.ok === false) { this.events.onPatchMismatch(); return }
    const parsed = htmlPreviewPageMessageSchema.safeParse(event.data)
    if (!parsed.success) return
    const message = parsed.data
    if (this.reloading && message.event !== 'ready') return
    if (!acceptHtmlPreviewPageMessage(message, { leaseId: this.lease.leaseId, loadId: this.lease.loadId, lastSeq: this.lastSeq }).accept) return
    if (message.event !== 'ready') this.lastSeq = message.seq
    if (message.event === 'film') { this.updateFilm(message.state); return }
    if (message.event === 'ready') { this.updateFilm(); this.lastSeq = -1; this.reloading = false; this.events.onReady(message.sectionCount, message.sectionsAmbiguous) }
    if (message.event === 'element-probes') this.inspections.get(message.requestId)?.(message.probes)
    if (this.visible && message.event === 'image-drag') this.events.onImageDrag?.(message.origin, message.cancelled)
    if (this.visible && message.event === 'image-file-drag') this.events.onImageFileDrag?.(message.point, message.file)
    if (message.event === 'inspection-lost') this.events.onInspectionLost?.()
    if (message.event === 'inspection-moved') this.events.onInspectionMoved?.(message.rect)
    if (message.event === 'diagnostics') this.events.onDiagnostics?.(message.messages)
    if (message.event === 'page') this.events.onPage(message.pageIndex, message.perPageScroll)
    if (message.event === 'card-targets') {
      this.cardTargets.clear()
      for (const target of message.targets) if (target.authoring && this.requestedCards.includes(target.authoring.authorKey))
        this.cardTargets.set(target.authoring.authorKey, target)
      window.dispatchEvent(new Event('guoling:text-card-anchor-changed'))
    }
    if (message.event === 'edit-mode-ready' && this.modeRequest?.requestId === message.requestId
      && this.modeRequest.enabled === message.enabled) {
      this.modeRequest = null
      this.acknowledgedEditMode = message.enabled
      this.events.onEditModeReady(message.enabled)
    }
    if (message.event === 'edit-mode-error' && this.modeRequest?.requestId === message.requestId
      && this.modeRequest.enabled === message.enabled) {
      this.modeRequest = null
      this.editMode = this.acknowledgedEditMode
      this.pendingConfirmation = null
      this.events.onEditModeError?.(message.message)
    }
    // An observation sent before the frame received its patch can arrive even
    // after Main renewed the selection. Never bind that old text to a new revision.
    if ((message.event === 'edit-targets' || message.event === 'targets' && message.intent === 'observe') &&
        (message.revision ?? this.lease.revision) !== this.revision) return
    if (this.visible && message.event === 'targets') {
      // A video can finish loading while the source of this same selection is
      // being resolved. Keep the newer dimensions without dropping edit intent.
      const observed = message.targets[0], pending = this.resolvingSelection
      if (message.intent === 'observe' && observed?.video && pending?.report.video &&
        pending.handle === observed.handle && pending.report.rawText === observed.rawText && pending.revision === this.revision) {
        pending.report = observed
        return
      }
      if (message.intent !== 'observe' || !this.resolvingSelection && message.targets[0]?.handle === this.selected?.report.handle) {
        void this.resolve(message.targets, message.intent === 'observe' ? undefined : message.intent,
          this.editMode && message.intent === 'select' ? message.probes : undefined,
          this.editMode && message.intent === 'select' ? message.objects : undefined)
      }
    }
    if (this.visible && message.event === 'gesture') this.receiveGesture(message)
    if (this.visible && this.editMode && message.event === 'selection') {
      const selection = { anchor: message.anchor, focus: message.focus, ...(message.word ? { word: true } : {}) }
      if (this.resolvingSelection?.handle === message.handle) this.resolvingSelection.selection = selection
      if (this.selected?.report.handle === message.handle) this.events.onSelection?.(message.handle, selection)
    }
    if (this.visible && this.editMode && message.event === 'edit-targets') {
      this.queueConfirmation(message.scanId, message.targets)
      const pending = this.resumeText
      if (pending && message.targets.some(item => item.kind === 'text' && item.rawText === pending.value
        && item.domPath.length === pending.report.domPath.length && item.domPath.every(({ name, index }, i) =>
          name === pending.report.domPath[i]!.name && index === pending.report.domPath[i]!.index)
        && JSON.stringify(item.authoring?.record.scope) === JSON.stringify(pending.report.authoring?.record.scope))) {
        this.resumeText = undefined
        this.selectSource(pending.report.domPath, 'text', pending.value)
      }
    }
  }

  placeImage(patch: PlacedImagePatch) {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.place-image', loadId: this.lease.loadId, patch }, '*')
  }
  async prepareRegion() {
    const regionPhoto = crypto.randomUUID()
    if (await this.requestInspection([], false, false, regionPhoto, true)) return regionPhoto
  }
  async checkRegion(regionPhoto: string) {
    return !!await this.requestInspection([], false, false, regionPhoto)
  }
  async inspect(points: HtmlPointProbeRequest['points'], includeAncestors: boolean, includeLayers = false, regionPhoto?: string) {
    if (!points.length) return []
    return await this.requestInspection(points, includeAncestors, includeLayers, regionPhoto) ?? []
  }
  private requestInspection(points: HtmlPointProbeRequest['points'], includeAncestors: boolean, includeLayers: boolean,
    regionPhoto?: string, startPhoto?: boolean): Promise<HtmlElementProbe[] | undefined> {
    if (!this.active || !this.visible || this.reloading || !this.iframe.contentWindow) return Promise.resolve(undefined)
    const revision = this.revision, requestId = crypto.randomUUID()
    return new Promise(resolve => {
      const finish = (probes?: HtmlElementProbe[]) => {
        window.clearTimeout(timer)
        this.inspections.delete(requestId)
        resolve(this.active && this.visible && !this.reloading && this.revision === revision ? probes : undefined)
      }
      const timer = window.setTimeout(() => finish(), 1000)
      this.inspections.set(requestId, finish)
      this.iframe.contentWindow?.postMessage({ type: 'html-preview.inspect-points', loadId: this.lease.loadId,
        requestId, points: points.slice(0, HTML_PREVIEW_TARGET_MAX), includeAncestors, includeLayers, regionPhoto, startPhoto } satisfies HtmlPointProbeRequest, '*')
    })
  }
  private cancelInspections(): void { for (const finish of this.inspections.values()) finish() }

  init(): void {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.init', leaseId: this.lease.leaseId, loadId: this.lease.loadId }, '*')
  }
  /** A pin and an open card can share the same observation. */
  retainCard(authorKey: string, text?: { from: number; to: number; record: ComponentAuthorRecord; source: string }) {
    const count = this.cardKeys.get(authorKey) ?? 0
    this.cardKeys.set(authorKey, count + 1)
    const span = text && text.from + ':' + text.to
    const changed = text && span && this.cardSources.get(authorKey)?.span !== span && text.to <= text.source.length
    if (changed) {
      // Resume only the acknowledged field, with its current decoded value.
      this.cardSources.set(authorKey, { span, record: { ...text.record, overrides: {}, binding: { ...text.record.binding,
        baseline: decodeHtmlEntities(text.source.slice(text.from, text.to).replace(/\r\n?/g, '\n')) } } })
    }
    if ((!count && this.cardKeys.size <= HTML_PREVIEW_TARGET_MAX) || (changed && this.requestedCards.includes(authorKey)))
      this.requestCardTargets(authorKey)
    return () => {
      const count = this.cardKeys.get(authorKey)
      if (!count) return
      if (count > 1) { this.cardKeys.set(authorKey, count - 1); return }
      this.cardKeys.delete(authorKey)
      this.cardSources.delete(authorKey)
      this.cardTargets.delete(authorKey)
      if (this.active && this.requestedCards.includes(authorKey)) this.requestCardTargets()
    }
  }
  private requestCardTargets(authorKey?: string) {
    // Each message replaces the entire subscription. Waiting keys enter in
    // registration order as earlier consumers leave, including the last clear.
    const authorKeys = [...this.cardKeys.keys()].slice(0, HTML_PREVIEW_TARGET_MAX)
    const key = authorKey ?? authorKeys.find(value => !this.requestedCards.includes(value))
    const source = key && !this.cardTargets.has(key) && this.cardSources.get(key)
    this.requestedCards = authorKeys
    this.cardViewport = this.iframe.clientWidth + 'x' + this.iframe.clientHeight
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.card-targets', loadId: this.lease.loadId,
      authorKeys, ...(source && { sourceText: { key, record: source.record } }) }, '*')
  }
  cardRect(authorKey: string): DOMRect | null {
    if (!this.requestedCards.includes(authorKey)) return null
    const width = this.iframe.clientWidth, height = this.iframe.clientHeight
    // Preview mode has no edit-mode discovery to report responsive reflow.
    if (!this.acknowledgedEditMode && this.cardViewport !== width + 'x' + height) this.requestCardTargets(authorKey)
    const target = this.cardTargets.get(authorKey)
    if (!target || !this.visible) return null
    const owner = this.iframe.getBoundingClientRect(), sx = width ? owner.width / width : 1, sy = height ? owner.height / height : 1
    return new DOMRect(owner.left + target.rect.x * sx, owner.top + target.rect.y * sy, target.rect.width * sx, target.rect.height * sy)
  }
  selectAuthor(authorKey: string): boolean {
    if (!this.cardTargets.has(authorKey) || !this.visible || !this.editMode) return false
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.select-author', loadId: this.lease.loadId, authorKey }, '*')
    return true
  }
  private cancelFramePreview() {
    if (this.geometryCommit?.frameStyle) this.previewGeometry(this.geometryCommit.authorKey, null)
  }
  clearSelection(): void {
    this.cancelFramePreview()
    this.resumeField = undefined
    this.requestSerial++
    this.select(null)
  }
  setContentEditing(editing: boolean): void {
    this.contentEditing = editing && this.selected?.resolved.status === 'editable'
    this.publishSelection()
    this.events.onContentEditing?.(this.contentEditing)
  }
  beginContentEditing(): void { if (this.selected) void this.resolve([this.selected.report], 'edit') }
  async refreshSelectedTarget(report: HtmlTargetReport): Promise<HtmlSelectedTarget | null> {
    if (this.selected?.report.handle !== report.handle) return null
    await this.resolve([report])
    return this.selected?.report.handle === report.handle ? this.selected : null
  }
  pickAt(point: { x: number; y: number } | HtmlSelectedObject['rect'], intent: 'select' | 'edit' | 'marquee', additive = false): void {
    if (!this.active || !this.visible || !this.editMode) return
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.pick', loadId: this.lease.loadId, ...point, intent, additive }, '*')
  }
  selectSource(domPath: HtmlTargetReport['domPath'], kind: HtmlTargetReport['kind'] | null, expectedText?: string): void {
    if (!this.active || !this.visible) return
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.select-source', loadId: this.lease.loadId, domPath, kind,
      ...(expectedText === undefined ? {} : { expectedText }) }, '*')
  }

  fieldForReload(operationId?: string): HtmlReloadField | undefined {
    if (!this.editMode || this.contentEditing || !this.selected) return
    if (this.resolvingSelection && this.resolvingSelection.handle !== this.selected.report.handle) return
    if (operationId && this.formattedRun?.operationId === operationId && this.formattedRun.handle === this.selected.report.handle)
      return this.formattedRun
    if (this.selected.resolved.status !== 'editable' || this.selected.report.bindingStatus !== 'bound') return
    return this.selected.report
  }

  beginReload(): void {
    this.reloading = true
    this.cancelInspections()
    this.reloadFrameLoaded = false
    this.lastSeq = -1
    this.modeRequest = null
    this.modeSerial++
    this.pendingConfirmation = null
    this.recordsSource = undefined
    this.clearSelection()
  }

  frameLoaded(): void {
    this.reloadFrameLoaded = true
    this.init()
  }

  setVisibility(visible: boolean): void {
    this.visible = visible
    if (!visible) { this.cancelFramePreview(); this.cancelInspections(); this.requestSerial++; this.pendingConfirmation = null; this.resumeField = undefined }
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.visibility', loadId: this.lease.loadId, active: visible }, '*')
  }

  navigate(index: number): void {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.navigate', loadId: this.lease.loadId, index }, '*')
  }

  restore(index: number, scroll: number): void {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.restore', loadId: this.lease.loadId, index, scroll }, '*')
  }

  setEditMode(enabled: boolean, resumeField?: HtmlReloadField): void {
    this.resumeText = undefined
    this.resumeField = enabled ? resumeField : undefined
    const requestId = crypto.randomUUID()
    this.modeRequest = { requestId, enabled }
    this.editMode = enabled
    this.modeSerial++
    this.requestSerial++
    this.pendingConfirmation = null
    this.select(null)
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.edit-mode', loadId: this.lease.loadId, revision: this.revision, requestId, enabled,
      locateOnly: !resumeField && !this.lease.development?.running }, '*')
  }

  // The component may mount after the frame is ready. Let its ordinary
  // discovery report locate the new text, then request a fresh JSX call site.
  resumeSourceText(report: HtmlTargetReport, value: string) {
    this.resumeText = { report, value }
  }

  patch(patch: Extract<HtmlPreviewEditOutcome, { status: 'applied' }>['patch'] & { expected: string }
    | { kind: 'text'; domPath: HtmlTargetReport['domPath']; attributes: Record<string, string>; expected: string; value: string }, previewKey?: string): void {
    if ('runs' in patch && patch.runs) {
      for (const run of patch.runs) this.patch({ kind: 'text', ...run })
      return
    }
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.patch', loadId: this.lease.loadId, ...patch, ...(previewKey && { previewKey }) }, '*')
    if (patch.kind === 'text' && this.cardKeys.size && !this.acknowledgedEditMode) {
      this.cardViewport = undefined
      window.dispatchEvent(new Event('guoling:text-card-anchor-changed'))
    }
  }

  private publishSelection(located = false, multiple = false): void {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.selection', loadId: this.lease.loadId,
      handle: this.selected?.report.handle ?? null, editable: this.selected?.resolved.status === 'editable',
      paragraph: !!this.selected?.report.paragraph, editing: this.contentEditing, located, multiple }, '*')
  }
  private select(value: HtmlSelectedTarget | null, issue?: string, probes?: HtmlElementProbe[], objects?: HtmlSelectedObject[]): void {
    if (value?.resolved.status === 'editable' && !value.report.paragraph && (value.resolved.locator.liveText === 'none' || value.resolved.locator.liveText === 'display')
      && this.events.hasProgramWriter?.(value))
      value.resolved.locator.liveText = 'program'
    if (value?.report.handle !== this.selected?.report.handle || !value || value.resolved.status !== 'editable') this.contentEditing = false
    this.selected = value
    if (!value) { this.resolvingSelection = null; this.pendingGesture = null }
    if (value?.intent === 'edit')
      this.contentEditing = value.report.kind === 'image' || value.resolved.status === 'editable' && value.resolved.locator.liveText !== 'none'
    this.publishSelection(probes?.some(probe => probe.renderedLocation), !!objects?.length)
    this.events.onTarget(value, issue, probes, objects)
    this.events.onContentEditing?.(this.contentEditing)
  }
  private receiveGesture(gesture: HtmlPreviewGesture): void {
    if (gesture.phase === 'start') this.pendingGesture = { start: gesture, latest: gesture, delivered: false }
    const pending = this.pendingGesture
    if (!pending || pending.start.handle !== gesture.handle || pending.start.pointerId !== gesture.pointerId) return
    pending.latest = gesture
    if (this.resolvingSelection?.handle === gesture.handle) return
    this.deliverGesture()
  }
  private deliverGesture(): void {
    const pending = this.pendingGesture, target = this.selected
    if (!pending || !target || target.report.handle !== pending.start.handle || target.resolved.status !== 'editable') return
    // A first drag may have ended before Main resolved its press. In playback
    // only a directly selected, static text object can own that gesture.
    if (!this.editMode && (this.contentEditing || target.intent !== 'select' || target.report.kind !== 'text'
      || target.report.scriptCreated || !target.report.geometry || target.report.geometry.control)) {
      this.pendingGesture = null
      return
    }
    if (!pending.delivered) {
      if (pending.latest.phase === 'cancel') { this.pendingGesture = null; return }
      pending.delivered = true
      this.events.onGesture?.(pending.start, target)
      if (pending.latest !== pending.start) this.events.onGesture?.(pending.latest, target)
    } else this.events.onGesture?.(pending.latest, target)
    if (pending.latest.phase === 'end' || pending.latest.phase === 'cancel') this.pendingGesture = null
  }

  /** Discovery is replaceable observation. Retain all chunks of the latest scan,
   * but never queue work for scans superseded before their first IPC. */
  private queueConfirmation(scanId: string, targets: HtmlTargetReport[]): void {
    if (this.pendingConfirmation?.scanId === scanId) this.pendingConfirmation.targets.push(...targets)
    else this.pendingConfirmation = { scanId, targets: [...targets] }
    if (!this.confirming) void this.drainConfirmations()
  }

  private async drainConfirmations(): Promise<void> {
    this.confirming = true
    try {
      while (this.active && this.visible && this.editMode && this.pendingConfirmation) {
        const pending = this.pendingConfirmation
        const targets = pending.targets.splice(0, HTML_PREVIEW_TARGET_MAX)
        if (!pending.targets.length) this.pendingConfirmation = null
        await this.confirmTargets(pending.scanId, targets)
      }
    } finally { this.confirming = false }
  }

  private async confirmTargets(scanId: string, targets: HtmlTargetReport[]): Promise<void> {
    const revision = this.revision, modeSerial = this.modeSerial
    if (!this.resumeField && targets.every(target => target.authoring?.record.scope?.['html:frame'])) {
      this.iframe.contentWindow?.postMessage({ type: 'html-preview.confirm-targets', loadId: this.lease.loadId, scanId,
        handles: targets.map(target => target.handle) }, '*')
      return
    }
    try {
      const response = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
        leaseId: this.lease.leaseId, loadId: this.lease.loadId, revision, targets })
      if (!this.active || !this.visible || !this.editMode || modeSerial !== this.modeSerial
        || revision !== this.revision || response.revision !== revision) return
      this.iframe.contentWindow?.postMessage({ type: 'html-preview.confirm-targets', loadId: this.lease.loadId, scanId,
        handles: response.targets.filter(target => target.status === 'editable').map(target => target.handle) }, '*')
      const prior = this.resumeField
      if (prior) {
        const matches = targets.filter((report, index) => {
          if (!('elementStart' in prior)) return sameReloadedField(prior, report)
          const resolved = response.targets[index]
          return report.kind === 'text' && report.rawText === prior.text && resolved?.status === 'editable'
            && resolved.locator.valueSpan && resolved.locator.elementSpan.start === prior.elementStart
        })
        if (!matches.length) return
        this.resumeField = undefined
        const report = matches[0]!
        const resolved = response.targets.find(target => target.handle === report.handle)
        if (matches.length === 1 && resolved?.status === 'editable') this.select({ report, resolved })
      }
    } catch { /* Discovery cannot block the existing click-to-resolve editor. */ }
  }

  private async resolve(targets: HtmlTargetReport[], intent?: 'select' | 'edit', probes?: HtmlElementProbe[], objects?: HtmlSelectedObject[]): Promise<void> {
    this.resumeText = undefined
    this.resumeField = undefined
    const serial = ++this.requestSerial
    if (targets.length !== 1) {
      if (this.events.beforeTargetChange && await this.events.beforeTargetChange(null) === false || serial !== this.requestSerial) return
      this.select(null, undefined, probes, objects); return
    }
    const report = targets[0]!
    // A development server owns its JSX writes. Keep its native field and
    // caret local until it can accept a multi-node edit in one transaction.
    if (report.paragraph && this.lease.development?.running) {
      const start = report.paragraph.runs.find(run => run.handle === report.handle)?.start ?? 0
      if (report.selection) {
        report.selection.anchor = Math.max(0, report.selection.anchor - start)
        report.selection.focus = Math.max(0, report.selection.focus - start)
      }
      delete report.paragraph
    }
    const revision = this.revision
    const previous = this.resolvingSelection
    const media = report.kind === 'image' && (intent === 'edit' || this.contentEditing)
    const selection: PendingSelection = { media, handle: report.handle, selection: report.selection, report, revision, bindingVersion: this.bindingVersion }
    this.resolvingSelection = selection
    try {
      // Both presses and the double click may arrive before the first
      // source lookup finishes. A caret move changes only the editor intent.
      // Every source, writer, geometry or revision change still rebinds.
      selection.response = previous?.response && previous.media === media && previous.revision === revision && previous.bindingVersion === this.bindingVersion
        && previous.handle === report.handle && equalComponentValue({ ...previous.report, selection: undefined }, { ...report, selection: undefined })
        ? previous.response
        : window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
          ...(media && { media: true }),
          leaseId: this.lease.leaseId, loadId: this.lease.loadId, revision, targets: [report] })
      const response = await selection.response
      if (!this.active || serial !== this.requestSerial) return
      if (selection.selection) report.selection = selection.selection
      if (revision !== this.revision || response.revision !== revision) {
        // A pending click on another field still wins over the earlier edit.
        if (intent && revision < this.revision) return this.resolve(targets, intent, probes)
        return
      }
      const resolved = response.targets[0]
      if (!resolved) { this.select(null); return }
      const next = { report: selection.report, resolved, intent }
      if (this.selected?.report.handle !== report.handle && this.events.beforeTargetChange
        && await this.events.beforeTargetChange(next) === false) return
      if (!this.active || serial !== this.requestSerial) return
      if (response.revision !== this.revision) return this.resolve(targets, intent, probes)
      this.resolvingSelection = null
      if (resolved.status !== 'editable') {
        if (report.jsxCall && this.lease.development?.running) {
          this.select(next, intent === 'edit' ? '请点“改源文字”查找对应的组件源码。' : undefined)
        } else this.select(next, undefined, probes)
        return
      }
      this.select(next, undefined, probes)
      this.deliverGesture()
    } catch (error) {
      if (!this.active || serial !== this.requestSerial) return
      // Main rejects stale requests. An older measurement must not clear a
      // renewed field. An explicit hit still needs its current address.
      if (revision < this.revision) return intent ? this.resolve(targets, intent, probes) : undefined
      if (!intent && this.writing) return
      this.select(null, error instanceof Error ? error.message : '未能读取此处编辑位置，可重新选择或在源码中继续。')
    } finally { if (this.resolvingSelection === selection) this.resolvingSelection = null }
  }

  private async writerRequest(request: HtmlWriterRequest) {
    const frame = this.iframe.contentWindow
    if (!frame || !this.active || this.reloading) return false
    const channel = new MessageChannel()
    return new Promise<boolean | { value: string; writer: HtmlTargetReport['observedText'] } | null>(resolve => {
      const timeout = setTimeout(() => resolve(false), 3000)
      channel.port1.onmessage = ({ data }) => {
        clearTimeout(timeout)
        resolve(this.active && !this.reloading && frame === this.iframe.contentWindow && data)
      }
      try { frame.postMessage({ type: 'html-preview.writer', loadId: this.lease.loadId, ...request }, '*', [channel.port2]) }
      catch { resolve(false) }
    }).finally(() => channel.port1.close())
  }

  // A program may replace the node or reuse it for another record while the
  // editor is open, without changing the document revision or visible text.
  async currentWriter({ report, resolved }: HtmlSelectedTarget) {
    if (!report.observedText || resolved.status !== 'editable') return false
    const data = await this.writerRequest({ handle: report.handle })
    return this.revision === resolved.locator.revision && this.selected?.report.handle === report.handle
      && typeof data === 'object' && data?.value === report.rawText && equalComponentValue(data.writer, report.observedText)
  }

  async patchWriter(patch: HtmlWriterPatch) { return await this.writerRequest({ patch }) === true }

  async editText(value: string, target?: HtmlSelectedTarget): Promise<HtmlPreviewEditOutcome> {
    return this.edit({ kind: 'text', value, ...((target ?? this.selected)?.report.paragraph && { paragraph: true as const }) }, target)
  }
  async editStyle(patch: Record<string, string | null>, target?: HtmlSelectedTarget, range?: HtmlTextStyleRange): Promise<HtmlPreviewEditOutcome> {
    const paragraph = target?.report.paragraph
    if (target && paragraph && isTextRunStyle(patch)) {
      const runs = paragraph.runs.filter(run => !range || run.end > range.from && run.start < range.to)
      // Use the same selector-based edit as multi-selection for a whole
      // paragraph or a selection of complete, independent inline marks.
      if (this.editMode && runs.length && runs.every(run => run.live && (!range ||
        range.from <= run.start && range.to >= run.end && run.live.isolated))) {
        const edits = new Map<string, VisualStyleEdit>()
        for (const run of runs) {
          const { selector, guard } = run.live!
          edits.set(selector, { target: { selector, guard }, patch })
        }
        return this.editVisual([...edits.values()], target)
      }
      if (range) {
        const run = runs[0]
        if (runs.length !== 1 || !run) throw new Error('这处格式暂时只支持整段文字或同一格式内的选区。')
        range = { from: Math.max(0, range.from - run.start), to: Math.min(run.end, range.to) - run.start }
        if (target.report.handle !== run.handle) {
          const { start, end, ...report } = run
          const response = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
            leaseId: this.lease.leaseId, loadId: this.lease.loadId, revision: this.revision, targets: [report] })
          const resolved = response.targets[0]
          if (resolved?.status !== 'editable') return { status: 'rejected', reason: 'not-editable' }
          target = { report, resolved }
        }
        if (target.resolved.status === 'editable' && !target.resolved.locator.valueSpan && !target.resolved.locator.liveRange)
          throw new Error('该文字由程序生成，请选中完整的分色词或整句来设置格式。')
      }
    }
    return this.edit({ kind: 'style', patch, ...(range && { range }) }, target)
  }
  private projectsInFrame(target: HtmlSelectedTarget) {
    if (!target.report.scriptCreated || target.resolved.status !== 'editable' || this.lease.development?.running) return false
    const locator = target.resolved.locator
    return Boolean(locator.authoring?.record.scope?.['html:frame'] && (locator.liveText || locator.liveImage !== undefined))
  }

  async editGeometry(geometry: NonNullable<NonNullable<HtmlTargetReport['authoring']>['record']['overrides']['geometry']>, target?: HtmlSelectedTarget,
    frame?: NonNullable<HtmlTargetReport['geometry']>['frame']): Promise<HtmlPreviewEditOutcome> {
    const authorKey = target?.report.authoring?.authorKey
    const frameStyle = Boolean(target?.report.live && this.projectsInFrame(target))
    if (!authorKey || (target?.report.scriptCreated || target?.report.interactionFrame) && !frameStyle || this.lease.development?.running) {
      if (authorKey) this.previewGeometry(authorKey, null)
      return this.edit({ kind: 'geometry', geometry }, target, frame)
    }
    // The snapshot and the IPC receipt can arrive in either order. Keep the
    // preview painted until the matching source patch takes ownership.
    if (this.geometryCommit) this.previewGeometry(this.geometryCommit.authorKey, null)
    const pending = { operationId: crypto.randomUUID(), authorKey, baseRevision: this.revision, frameStyle }
    this.geometryCommit = pending
    let result: HtmlPreviewEditOutcome | undefined
    try {
      result = await this.edit({ kind: 'geometry', geometry }, target, frame, pending.operationId)
      return result
    } finally {
      if (this.geometryCommit === pending && (frameStyle || result?.status !== 'applied')) this.previewGeometry(authorKey, null)
    }
  }
  takeGeometryPreview(operationId?: string) {
    if (!this.geometryCommit || this.geometryCommit.operationId !== operationId) return
    const { authorKey } = this.geometryCommit
    this.geometryCommit = undefined
    return authorKey
  }
  previewGeometry(authorKey: string, geometry: NonNullable<NonNullable<HtmlTargetReport['authoring']>['record']['overrides']['geometry']> | null,
    onLayout?: (value: z.infer<typeof measuredFrame>) => void): void {
    if (!this.active) return
    if (this.geometryCommit?.authorKey === authorKey) this.geometryCommit = undefined
    const message = { type: 'html-preview.authoring-preview', loadId: this.lease.loadId, authorKey, geometry }
    if (!onLayout) return this.iframe.contentWindow?.postMessage(message, '*')
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      port1.close()
      const parsed = measuredFrame.safeParse(data)
      if (this.active && parsed.success) onLayout(parsed.data)
    }
    this.iframe.contentWindow?.postMessage(message, '*', [port2])
  }
  previewVisual(edits: VisualStyleEdit[] | null) {
    this.iframe.contentWindow?.postMessage({ type: 'html-preview.visual-preview', loadId: this.lease.loadId, edits }, '*')
  }
  async editVisual(edits: VisualStyleEdit[], target?: HtmlSelectedTarget): Promise<HtmlPreviewEditOutcome> {
    if (!this.active || !this.editMode || !this.visible || (target && this.selected?.report.handle !== target.report.handle))
      return { status: 'rejected', reason: 'stale-revision' }
    if (!edits.length) { this.previewVisual(null); return { status: 'unchanged', revision: this.revision } }
    this.writing++
    try {
      const result = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.edit-source',
        operationId: crypto.randomUUID(), documentId: this.lease.documentId, epoch: this.lease.epoch,
        baseRevision: this.revision, bindingVersion: this.bindingVersion, leaseId: this.lease.leaseId,
        loadId: this.lease.loadId, command: { type: 'visual', edits } })
      if (result.status === 'rejected') return { ...result, detail: result.message }
      if (result.status === 'unchanged') return result
      this.revision = Math.max(this.revision, result.revision)
      if (this.active) this.refreshTargets()
      return { ...result, patch: { handle: target?.report.handle ?? '', kind: target?.report.kind ?? 'image', value: target?.report.rawText ?? '' } }
    } finally {
      this.previewVisual(null)
      this.writing--
    }
  }
  editPictureLayers(layers: PictureLayers, target: HtmlSelectedTarget) {
    return this.edit({ kind: 'picture-layers', layers }, target)
  }
  async editImage(image: { name: string; mimeType: string; bytes: Uint8Array; all?: boolean; restore?: boolean; layers?: PictureLayers }, target?: HtmlSelectedTarget): Promise<HtmlPreviewEditOutcome> {
    return this.edit({ kind: 'image', ...image }, target)
  }
  editVideo(change: Extract<HtmlSourceChange, { kind: 'video' }>, target: HtmlSelectedTarget) {
    return this.edit(change, target)
  }
  async insertInlineImage(report: HtmlTargetReport, revision: number,
    image: Omit<Extract<HtmlSourceChange, { kind: 'inline-image' }>, 'kind'>): Promise<HtmlPreviewEditOutcome> {
    // Dropping in playback does not select a field or enter edit mode.
    const response = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
      leaseId: this.lease.leaseId, loadId: this.lease.loadId, revision, targets: [report] })
    const resolved = response.targets[0]
    if (resolved?.status !== 'editable') return { status: 'rejected', reason: 'not-editable' }
    return this.edit({ kind: 'inline-image', ...image }, { report, resolved })
  }

  private async edit(change: HtmlEditIntent, captured?: HtmlSelectedTarget, frame?: NonNullable<HtmlTargetReport['geometry']>['frame'],
    operationId = crypto.randomUUID()): Promise<HtmlPreviewEditOutcome> {
    const target = captured ?? this.selected
    if (!target || !this.active || target.resolved.status !== 'editable'
      || target.resolved.locator.revision !== this.revision) return { status: 'rejected', reason: 'stale-revision' }
    const request: Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }> = { type: 'html-preview.edit',
      operationId, documentId: this.lease.documentId, epoch: this.lease.epoch,
      baseRevision: this.revision, bindingVersion: this.bindingVersion,
      leaseId: this.lease.leaseId, loadId: this.lease.loadId, target: target.report.handle,
      change: change.kind === 'image' ? { ...change, bytes: Uint8Array.from(change.bytes) } : change }
    // Structural image edits are projected by the committed snapshot.
    if (change.kind === 'inline-image') return window.desktopAPI.workspaceFiles!(request)
    // A split creates a new DOM field. Its opening tag replaces the exact
    // start of the styled text, even if identical words surround it.
    const locator = target.resolved.locator
    if (change.kind === 'style' && locator.valueSpan && (change.range || locator.hasTextSiblings)
      && isTextRunStyle(change.patch)) {
      const span = change.range ? htmlRunSpan(locator.expectedRaw, locator.valueSpan.start, change.range) : locator.valueSpan
      if (span) this.formattedRun = { operationId: request.operationId, handle: target.report.handle, elementStart: span.start,
        text: change.range ? target.report.rawText.slice(change.range.from, change.range.to) : target.report.rawText }
    }
    // Native style changes use the same source-to-frame patch as undo and
    // redo. A second transient record would apply the drag twice.
    // A generated child's CSS lives inside its source container. Send the
    // child patch directly, just like a text edit, to keep the current scene.
    const embedded = this.projectsInFrame(target)
    const nativeStyle = !embedded && (change.kind === 'geometry' || change.kind === 'style' && !(change.range && locator.liveRange)
      || change.kind === 'picture-layers' || change.kind === 'image' && locator.styleImage)
    if (!nativeStyle) this.events.onEditing(operationId)
    this.writing++
    try {
      const result = await window.desktopAPI.workspaceFiles!(request) as HtmlPreviewEditOutcome
      if (result.status === 'applied' && this.active) {
        const superseded = this.revision > result.revision
        if (this.revision < result.revision) this.pendingConfirmation = null
        this.revision = Math.max(this.revision, result.revision)
        if (!superseded && !nativeStyle) {
          // Changing program data can affect several fields or calculated
          // values. Re-run the new program instead of patching a single label.
          if (result.patch.recompute) {
            if (change.kind === 'image') this.setContentEditing(false)
            this.events.onPatchMismatch()
            return result
          }
          const previewKey = result.patch.liveStyle ? this.takeGeometryPreview(operationId) : undefined
          this.patch({ ...result.patch, expected: target.report.rawText }, previewKey)
          if (result.patch.authoringRecords) this.iframe.contentWindow?.postMessage({ type: 'html-preview.authoring-records',
            loadId: this.lease.loadId, records: result.patch.authoringRecords }, '*')
          this.events.onApplied(result.revision, result.patch, target.report.rawText, operationId)
          // Splitting a template creates new text nodes with new addresses.
          // The frame reports the styled word directly after replacing it.
          if (result.patch.format) return result
        }
        // A resize can remeasure the selected field while Main applies the edit.
        // Keep its latest box only when the passive report still names the
        // same handle and the same Main-resolved address at the old revision.
        const current = this.selected
        if (!superseded && current && (current === target || (!current.intent &&
          current.report.handle === target.report.handle && current.resolved.status === 'editable' &&
          equalComponentValue(current.resolved.locator, target.resolved.locator)))) {
          const report = { ...current.report, rawText: result.patch.value }
          if (report.paragraph && result.patch.runs) {
            const edits = new Map(result.patch.runs.map(run => [run.handle, run.value]))
            const previous = report.paragraph
            let text = '', last = 0
            const runs = previous.runs.map(run => {
              text += previous.text.slice(last, run.start)
              last = run.end
              const start = text.length, rawText = edits.get(run.handle) ?? run.rawText
              text += rawText.slice(0, rawText.length - (run.rawText.length - (run.end - run.start)))
              return { ...run, rawText, start, end: text.length, ...(run.live && { live: { ...run.live, text: rawText } }) }
            })
            report.paragraph = { ...previous, runs, text }
            report.displayText = text.trim().replace(/\s+/g, ' ')
          }
          if (change.kind === 'image' && report.rawText.startsWith('data:image/')) report.pictureSource = report.rawText
          if (report.video && result.patch.video) {
            const attrs = result.patch.video
            report.video = { ...report.video }
            if ('src' in attrs) {
              report.video.currentSrc = attrs.src ?? undefined
              delete report.video.width
              delete report.video.height
              delete report.video.duration
            }
            if ('data-gl-video-timeline' in attrs) report.video.timeline = readVideoTimeline(attrs['data-gl-video-timeline'])
            if ('poster' in attrs) report.video.posterSrc = attrs.poster ?? undefined
            for (const name of ['controls', 'loop', 'autoplay', 'muted', 'playsinline', 'poster'] as const)
              if (name in attrs) report.video[name] = attrs[name] !== null
            if ('preload' in attrs) report.video.preload = attrs.preload === 'none' || attrs.preload === 'auto' ? attrs.preload : 'metadata'
          }
          if (report.live && change.kind === 'text') report.live = { ...report.live, text: result.patch.value }
          if (frame && report.geometry && change.kind === 'geometry') {
            // Another gesture can start before the page has reported its
            // post-commit layout. Advance the native CSS pivot and angle too.
            const previous = report.geometry, offset = previous.sourceOffset, linear = previous.linear
            const dw = frame.width - previous.frame.width, dh = frame.height - previous.frame.height
            const { scaleX = 1, scaleY = scaleX, rotation = 0 } = change.geometry
            const radians = rotation * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians)
            const fx = linear?.fractionX ?? 0, fy = linear?.fractionY ?? 0
            const ox = (linear?.originX ?? 0) + dw * fx, oy = (linear?.originY ?? 0) + dh * fy
            const turn = (x: number, y: number, cx: number, cy: number) => ({
              x: cx + c * scaleX * (x - cx) - s * scaleY * (y - cy),
              y: cy + s * scaleX * (x - cx) + c * scaleY * (y - cy),
            })
            report.geometry = { ...previous, frame, author: {},
              ...(linear && { linear: { ...linear, originX: ox, originY: oy, rotation: linear.rotation + rotation,
                scaleX: linear.scaleX * scaleX, scaleY: linear.scaleY * scaleY } }),
              ...(offset && { sourceOffset: {
                current: turn(offset.current.x + dw * offset.widthDelta.x + dh * offset.heightDelta.x,
                  offset.current.y + dw * offset.widthDelta.y + dh * offset.heightDelta.y, ox, oy),
                widthDelta: turn(offset.widthDelta.x, offset.widthDelta.y, fx, 0),
                heightDelta: turn(offset.heightDelta.x, offset.heightDelta.y, 0, fy),
              } }),
            }
          }
          if (result.patch.authoringRecords && report.authoring) {
            const record = result.patch.authoringRecords[report.authoring.authorKey]
            if (record) report.authoring = { ...report.authoring, record }
          } else if (report.authoring && !report.video) {
            report.authoring = { ...report.authoring, record: { ...report.authoring.record,
              binding: { ...report.authoring.record.binding, baseline: result.patch.value } } }
          }
          // Main's ephemeral handle belongs to one revision. Re-resolve this
          // same address after the canonical write so retained selection can
          // immediately edit or resize again without a new click.
          let retained: HtmlSelectedTarget = { report, resolved: { handle: report.handle, status: 'not-editable', reason: 'source-changed' } }
          try {
            const refreshed = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target',
              ...(this.contentEditing && report.kind === 'image' && { media: true }),
              leaseId: this.lease.leaseId, loadId: this.lease.loadId, revision: result.revision, targets: [report] })
            if (refreshed.revision === result.revision && refreshed.targets[0]) retained = { report, resolved: refreshed.targets[0] }
          } catch { /* The edit receipt remains applied; the next explicit hit can resolve its current address. */ }
          if (this.selected === current && this.revision === result.revision &&
              (!this.resolvingSelection || this.resolvingSelection.handle === report.handle)) this.select(retained)
        } else if (!superseded && current?.resolved.status === 'editable' &&
            current.report.handle !== target.report.handle && current.resolved.locator.revision < result.revision &&
            (!this.resolvingSelection || this.resolvingSelection.handle === current.report.handle)) {
          // A different click can finish before this receipt. Renew that
          // field's own text, never the value from the field we just edited.
          await this.resolve([current.report])
        }
        if (!superseded && this.active && this.editMode) this.refreshTargets()
      }
      return result
    } finally {
      this.writing--
      if (!nativeStyle) this.events.onEditSettled(operationId)
    }
  }

  dispose(): void {
    this.cancelFramePreview()
    this.active = false
    this.cancelInspections()
    this.requestSerial += 1
    window.removeEventListener('message', this.onMessage)
    this.selected = null
    this.pendingGesture = null
    this.pendingConfirmation = null
    this.recordsSource = undefined
  }
}
