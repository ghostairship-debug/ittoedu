import { useSyncExternalStore } from 'react'
import type { DocumentContextSelection } from '../../shared/document/ports'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { ExecutionDocumentReference, ExecutionSelectionTarget, HtmlFocus } from '../../shared/workbench/executionDesktop'
import { readTarget, prepareExecutionContentOutput } from '../../core/tools/ToolTargets'
import type { ExecutionContentOutput } from '../../shared/workbench/execution'
import type { UserQuestionView } from '../../shared/workbench/userQuestion'
import { foregroundFocus, type GlxAiFocus } from '../glx/glxAiFocus'

interface SelectionTargetView {
  rect(target: ExecutionSelectionTarget, group?: readonly ExecutionSelectionTarget[]): DOMRect | null
  select(target: ExecutionSelectionTarget, group?: readonly ExecutionSelectionTarget[]): boolean
  root(): HTMLElement | null
  matches?(epoch: string, revision: number): boolean
}

export interface SelectionCapture {
  /** Renderer projection only. These locations must never become write scopes. */
  pinnedPoints?: NonNullable<ExecutionDocumentReference['canvasPoint']>[]
  documentId: string
  epoch: string
  revision: number
  targets: ExecutionSelectionTarget[]
  label: string
  /** Explicit user restriction, independent of the captured focus. */
  restrictToSelection?: boolean
  /** Only used to map a live Markdown highlight; never a writer or an authorization. */
  source?: string
  visibleContext?: string
}
export type ContextualEditRequest = { selection: SelectionCapture; instruction: string; contentOutput?: ExecutionContentOutput; draftOnly?: boolean }
type HtmlView = Pick<DocumentSnapshot, 'epoch' | 'revision'> & HtmlFocus
export function captureSelection(snapshot: DocumentSnapshot, targets: readonly ExecutionSelectionTarget[], label: string, source?: string): SelectionCapture {
  if (!targets.length) throw new Error('没有选中内容，请先选择明确的修改范围。')
  for (const target of targets) {
    if (target.kind === 'markdown-range' && target.from >= target.to) throw new Error('选区为空，不会扩大到整份文档。')
    readTarget(snapshot.model, target)
  }
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, targets: structuredClone([...targets]), label,
    ...(source !== undefined ? { source } : {}) }
}
function sourceRanges(snapshot: DocumentSnapshot, { source, ranges, message, label }: DocumentContextSelection) {
  if (source === undefined || !ranges?.length) throw new Error(message ?? '正文选区无法定位。')
  const targets = ranges.map(({ from, to, before }) => {
    if (source.slice(from, to) !== before) throw new Error('选区已改变，请重新选择。')
    return { kind: 'markdown-range' as const, from, to }
  })
  return captureSelection(snapshot, targets, label, source)
}
export function captureMarkdownSelection(snapshot: DocumentSnapshot, value: DocumentContextSelection): SelectionCapture {
  if (typeof value.source !== 'string' || snapshot.model.kind !== 'markdown' || snapshot.model.source !== value.source) throw new Error('正文输入尚未确认或选区已改变，请重新选择。')
  return sourceRanges(snapshot, value)
}
/** Literal source selections in TXT and HTML source mode retain UTF-16 source ranges. */
export function capturePlainTextSelection(snapshot: DocumentSnapshot, value: DocumentContextSelection): SelectionCapture {
  if (typeof value.source !== 'string' || snapshot.model.kind !== 'text' || snapshot.model.resources?.glx || snapshot.model.source !== value.source || !value.ranges?.length) throw new Error('文本输入尚未确认或选区已改变，请重新选择。')
  return sourceRanges(snapshot, value)
}
/** Renderer selection/pin projection. It cannot dispatch edits or widen host write grants. */
export class SelectionContextController {
  private manual = new Map<string, SelectionCapture>()
  private htmlViews = new Map<string, HtmlView>()
  private pinned = new Map<string, SelectionCapture>()
  private version = 0
  private tickets = new Map<string, object>()
  private readonly epochs = new Map<string, string>()
  private readonly closedListeners = new Set<(documentId: string, epoch?: string) => void>()
  private listeners = new Set<() => void>()
  private requestHandler?: (request: ContextualEditRequest) => void
  private preparers = new Map<string, { prepare(): Promise<DocumentSnapshot>; flushInput?(): Promise<void> }>()
  private fallback?: { prepare(documentId: string): Promise<DocumentSnapshot>; flushInput?(documentId: string): Promise<void> }
  private clearers = new Map<string, Set<(targets?: readonly ExecutionSelectionTarget[]) => void>>()
  private removed = new Map<string, string>()
  private targetViews = new Map<string, SelectionTargetView>()
  private foreground = new Map<string, Set<GlxAiFocus>>()
  private appendReference?: (documentId: string, focus: GlxAiFocus) => Promise<void>
  constructor(private readonly readDocument = (id: string) => window.desktopAPI!.documents!.read(id)) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readVersion = () => this.version
  private notify() { ++this.version; for (const listener of this.listeners) listener() }
  /** GLX exposes the current page and blocks on its editor handle. Notify
   * subscribers to recapture that view without retaining a second selection. */
  glxFocusChanged() { this.notify() }
  registerGlxFocus(id: string, focus: GlxAiFocus) {
    const items = this.foreground.get(id) ?? new Set<GlxAiFocus>()
    this.foreground.set(id, items)
    items.add(focus); this.notify()
    return () => {
      items.delete(focus)
      if (!items.size && this.foreground.get(id) === items) this.foreground.delete(id)
      this.notify()
    }
  }
  getGlxFocus(id: string) { return foregroundFocus(this.foreground.get(id) ?? []) }
  onAppendGlxFocus(handler: (id: string, focus: GlxAiFocus) => Promise<void>) {
    this.appendReference = handler
    return () => { if (this.appendReference === handler) this.appendReference = undefined }
  }
  async appendGlxFocus(id: string, focus: GlxAiFocus) {
    if (!this.appendReference) throw new Error('创作助手尚未就绪。')
    if (JSON.stringify(this.getGlxFocus(id)) !== JSON.stringify(focus)) throw new Error('选择已改变，请再引用一次。')
    await this.appendReference(id, focus)
  }
  getManual(id: string) { return this.manual.get(id) ?? null }
  getHtmlFocus(id: string) { return this.htmlViews.get(id) }
  setHtmlFocus(id: string, view: HtmlView | null) {
    if (JSON.stringify(this.htmlViews.get(id) ?? null) === JSON.stringify(view)) return
    if (view) this.htmlViews.set(id, structuredClone(view))
    else this.htmlViews.delete(id)
    this.notify()
  }
  getPinned(id: string) { return this.pinned.get(id) ?? null }
  subscribeDocumentClosed(listener: (documentId: string, epoch?: string) => void) {
    this.closedListeners.add(listener)
    return () => { this.closedListeners.delete(listener) }
  }
  /** Called only by the document lifecycle owner, never by a temporarily hidden view. */
  closeDocument(id: string, epoch?: string) {
    if (epoch && this.epochs.has(id) && this.epochs.get(id) !== epoch) return
    this.manual.delete(id); this.htmlViews.delete(id); this.tickets.delete(id); this.epochs.delete(id); this.removed.delete(id)
    this.preparers.delete(id); this.clearers.delete(id); this.targetViews.delete(id)
    this.foreground.delete(id)
    // Frozen task pins retain their original authorization/session semantics.
    for (const listener of this.closedListeners) listener(id, epoch)
    this.notify()
  }
  setManual(id: string, value: SelectionCapture | null, explicit = true) {
    const identity = value ? JSON.stringify(value.targets) : null
    if (!explicit && identity && this.removed.get(id) === identity) return
    if (explicit || identity && this.removed.get(id) !== identity) this.removed.delete(id)
    // Explicit user/card navigation takes precedence over a read of an earlier canvas selection.
    this.tickets.set(id, {})
    if (value) this.epochs.set(id, value.epoch)
    if (JSON.stringify(this.manual.get(id) ?? null) === JSON.stringify(value)) return
    if (value) this.manual.set(id, structuredClone(value)); else this.manual.delete(id)
    this.notify()
  }
  registerSelectionClearer(id: string, clear: (targets?: readonly ExecutionSelectionTarget[]) => void) {
    const clearers = this.clearers.get(id) ?? new Set<(targets?: readonly ExecutionSelectionTarget[]) => void>()
    this.clearers.set(id, clearers); clearers.add(clear)
    return () => { clearers.delete(clear); if (!clearers.size && this.clearers.get(id) === clearers) this.clearers.delete(id) }
  }
  registerTargetView(id: string, view: SelectionTargetView) {
    this.targetViews.set(id, view)
    this.notify()
    return () => { if (this.targetViews.get(id) === view) { this.targetViews.delete(id); this.notify() } }
  }
  targetView(id: string) { return this.targetViews.get(id) }
  /** Remove only a currently selected target; an offscreen pin must not disturb another selection. */
  removeSelection(id: string, targets: readonly ExecutionSelectionTarget[]) {
    const current = this.manual.get(id)
    if (!current || !current.targets.some(target => targets.some(value => JSON.stringify(value) === JSON.stringify(target)))) return
    this.tickets.set(id, {})
    this.removed.set(id, JSON.stringify(current.targets))
    const remaining = current.targets.filter(target => !targets.some(value => JSON.stringify(value) === JSON.stringify(target)))
    if (remaining.length) this.manual.set(id, { ...current, targets: remaining }); else this.manual.delete(id)
    for (const clear of this.clearers.get(id) ?? []) clear(targets)
    this.notify()
  }
  async observe(id: string, revision: number, make: (snapshot: DocumentSnapshot) => SelectionCapture | null, active = () => true) {
    const ticket = {}; this.tickets.set(id, ticket)
    try {
      const snapshot = await this.readDocument(id)
      if (this.tickets.get(id) !== ticket || !active()) return
      this.epochs.set(id, snapshot.epoch)
      const value = snapshot.revision === revision ? make(snapshot) : null
      if (!value) this.removed.delete(id)
      this.setManual(id, value, false)
    } catch { if (this.tickets.get(id) === ticket && active()) this.setManual(id, null) }
  }
  /** The current renderer projection is enough to publish UI focus; formal requests still prepare below. */
  observeSnapshot(id: string, revision: number, snapshot: DocumentSnapshot | null | undefined,
    make: (snapshot: DocumentSnapshot) => SelectionCapture | null, active = () => true): void {
    this.tickets.set(id, {})
    if (!active() || !snapshot || snapshot.documentId !== id || snapshot.revision !== revision) return
    this.epochs.set(id, snapshot.epoch)
    try {
      const value = make(snapshot)
      if (!value) this.removed.delete(id)
      this.setManual(id, value, false)
    } catch { this.setManual(id, null) }
  }
  register(id: string, prepare: () => Promise<DocumentSnapshot>, flushInput?: () => Promise<void>) {
    const owner = { prepare, flushInput }; this.preparers.set(id, owner)
    return () => { if (this.preparers.get(id) === owner) this.preparers.delete(id) }
  }
  setFallback(prepare: (id: string) => Promise<DocumentSnapshot>, flushInput?: (id: string) => Promise<void>) {
    const owner = { prepare, flushInput }; this.fallback = owner
    return () => { if (this.fallback === owner) this.fallback = undefined }
  }
  async prepare(id: string) {
    const snapshot = await (this.preparers.get(id)?.prepare() ?? this.fallback?.prepare(id) ?? this.readDocument(id))
    if (snapshot.documentId !== id) throw new Error('准备期间文档已切换，请重新选择。')
    return snapshot
  }
  async flushInput(id: string): Promise<void> {
    const owner = this.preparers.get(id)
    if (owner) await (owner.flushInput?.() ?? owner.prepare())
  }
  async prepareQuestion(question: UserQuestionView) {
    const references = question.currentDraft ?? []
    const ids = [...new Set(references.map(reference => reference.documentId))]
    const snapshots = await Promise.all(ids.map(id => this.prepare(id)))
    return snapshots.map(snapshot => {
      const reference = references.find(value => value.documentId === snapshot.documentId)
      if (!reference || snapshot.epoch !== reference.epoch) throw new Error('确认的作品已关闭或重新打开，请重新核对当前稿。')
      // Main owns the captured handle and commit history. A renderer raw range
      // from the original question cannot map later human edits safely.
      return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision }
    })
  }
  setPinned(references: readonly ExecutionDocumentReference[]) {
    const next = new Map<string, SelectionCapture>()
    for (const reference of references) if (reference.pinned !== false && reference.selection?.length) {
      const old = this.pinned.get(reference.documentId), manual = this.manual.get(reference.documentId)
      const matching = [old, manual].find(value => value?.epoch === reference.epoch && value.revision === reference.revision && JSON.stringify(value.targets) === JSON.stringify(reference.selection))
      const previous = next.get(reference.documentId)
      const capture = matching ?? { documentId: reference.documentId, epoch: reference.epoch, revision: reference.revision, targets: structuredClone(reference.selection), label: `选中 ${reference.selection.length} 处内容` }
      const point = reference.canvasPoint
      const pinnedPoints = [...previous?.pinnedPoints ?? [], ...(point?.rendered ? [point] : [])]
      const merged = previous ? { ...capture, targets: [...previous.targets, ...capture.targets.filter(target =>
        !previous.targets.some(value => JSON.stringify(value) === JSON.stringify(target)))] } : capture
      if (merged.pinnedPoints || pinnedPoints.length) next.set(reference.documentId, { ...merged,
        pinnedPoints: pinnedPoints.length ? pinnedPoints : undefined })
      else next.set(reference.documentId, merged)
    }
    if (JSON.stringify([...next]) === JSON.stringify([...this.pinned])) return
    this.pinned = next; this.notify()
  }
  onRequest(handler: (request: ContextualEditRequest) => void) { this.requestHandler = handler; return () => { if (this.requestHandler === handler) this.requestHandler = undefined } }
  request(selection: SelectionCapture, instruction: string, contentOnly = false) {
    return this.deliver(selection, instruction, contentOnly ? 'content' : 'edit')
  }
  addToDraft(selection: SelectionCapture, instruction = '') {
    return this.deliver(selection, instruction, 'draft')
  }
  private async deliver(selection: SelectionCapture, instruction: string, intent: 'draft' | 'content' | 'edit') {
    if ((intent !== 'draft' && !instruction.trim()) || !selection.targets.length) throw new Error('请选择内容并输入修改要求。')
    const snapshot = await this.prepare(selection.documentId)
    if (snapshot.epoch !== selection.epoch || snapshot.revision !== selection.revision) throw new Error('选中的内容已改变，请重新选择后发送。')
    captureSelection(snapshot, selection.targets, selection.label)
    if (!this.requestHandler) throw new Error('统一创作助手尚未就绪。')
    const target = selection.targets.length === 1 ? selection.targets[0] : undefined
    const contentOutput = intent === 'content' && target ? prepareExecutionContentOutput(snapshot, target) : undefined
    this.requestHandler({ selection: structuredClone(selection), instruction, ...(intent === 'draft' ? { draftOnly: true } : {}), ...(contentOutput ? { contentOutput } : {}) })
  }
}
export const workbenchSelection = new SelectionContextController()
export function usePinnedSelection(documentId: string | null | undefined) {
  useSyncExternalStore(workbenchSelection.subscribe, workbenchSelection.readVersion)
  return documentId ? workbenchSelection.getPinned(documentId) : null
}
export function selectionReference(value: SelectionCapture, writable: boolean, restrictToSelection = value.restrictToSelection === true): ExecutionDocumentReference {
  return { documentId: value.documentId, epoch: value.epoch, revision: value.revision, selection: structuredClone(value.targets),
    writable: writable ? restrictToSelection ? structuredClone(value.targets.filter(target => target.kind !== 'source-asset')) : [{ kind: 'document' }] : [] }
}

/** Pin the selection seen before the editor drained. Main maps that revision through the actual edit history. */
export function captureDocumentReference(snapshot: DocumentSnapshot, writable: boolean,
  manual = workbenchSelection.getManual(snapshot.documentId),
  view = workbenchSelection.getHtmlFocus(snapshot.documentId)): ExecutionDocumentReference {
  // Page/DOM observations describe what was in view, never an editable source range.
  const visible = view && view.epoch === snapshot.epoch && view.revision === snapshot.revision
    && snapshot.model.kind === 'text' && !snapshot.model.resources.glx
    ? { htmlFocus: { ...(view.page && { page: view.page }), ...(view.element && { element: view.element }) } } : {}
  if (manual) {
    if (manual.documentId !== snapshot.documentId || manual.epoch !== snapshot.epoch || manual.revision > snapshot.revision)
      throw new Error('捕获的文档已改变，请重新选择后发送。')
    if (manual.revision === snapshot.revision) captureSelection(snapshot, manual.targets, manual.label)
    return { ...selectionReference(manual, writable), ...(manual.revision === snapshot.revision && visible) }
  }
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, ...visible,
    writable: writable ? [{ kind: 'document' }] : [] }
}
