import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { equalComponentValue } from '../../shared/componentValue'
import type { SlideEditorView } from '../../core/tools/slideLayerView'
import { useSyncExternalStore } from 'react'
import type { DocumentContextSelection } from '../../shared/document/ports'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { ExecutionDocumentReference, ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import { containsTarget, readTarget, courseAuthorFieldTarget, prepareExecutionContentOutput, flowTextSelectionTarget,flowCellSelectionTargets } from '../../core/tools/ToolTargets'
import type { ExecutionContentOutput } from '../../shared/workbench/execution'
import { isCourseInstanceRange, type CourseInstanceTarget } from '../../core/tools/ToolTargets'
import type { UserQuestionView } from '../../shared/workbench/userQuestion'

export interface SelectionCapture {
  documentId: string
  epoch: string
  revision: number
  targets: ExecutionSelectionTarget[]
  programRoot?: boolean
  label: string
  /** Explicit user restriction, independent of the captured focus. */
  restrictToSelection?: boolean
  /** Only used to map a live Markdown highlight; never a writer or an authorization. */
  source?: string
  visibleContext?: string
  canvasPoint?: ExecutionDocumentReference['canvasPoint']
  textNeighbors?: ExecutionDocumentReference['textNeighbors']
}
export interface ContextualEditRequest { selection: SelectionCapture; instruction: string; contentOutput?: ExecutionContentOutput; draftOnly?: boolean }
export function captureSelection(snapshot: DocumentSnapshot, targets: readonly ExecutionSelectionTarget[], label: string, source?: string): SelectionCapture {
  if (!targets.length) throw new Error('没有选中内容，请先选择明确的修改范围。')
  for (const target of targets) {
    if ((target.kind === 'markdown-range' || target.kind === 'flow-range' || isCourseInstanceRange(target)) && target.from >= target.to) throw new Error('选区为空，不会扩大到整份文档。')
    readTarget(snapshot.model, target)
  }
  const { model } = snapshot
  const programRoot = model.kind === 'course-v10' && targets.every(target => target.kind === 'course-instance'
    && model.project.rootIds.includes(target.surfaceId) && !model.project.instances[target.surfaceId]?.container)
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, targets: structuredClone([...targets]), label,
    ...(programRoot && { programRoot }), ...(source !== undefined ? { source } : {}) }
}
/** The host owner determines whether an object can carry a named scene state. */
export function captureCourseObjectSelection(snapshot: DocumentSnapshot, locationId: string, itemIds: readonly string[], stateId?: string | null): SelectionCapture {
  return captureCourseInstanceSelection(snapshot, locationId, itemIds, `所选 ${itemIds.length} 个对象${stateId ? '（当前命名态）' : ''}`, stateId)
}
export function captureCourseInstanceSelection(snapshot: DocumentSnapshot, surfaceId: string, instanceIds: readonly string[], label = `所选 ${instanceIds.length} 个对象`, stateId?: string | null): SelectionCapture {
  return captureSelection(snapshot, instanceIds.map(instanceId => ({ kind: 'course-instance', surfaceId, instanceId, stateId: stateId ?? null })), label)
}
export function captureCourseAuthorField(snapshot: DocumentSnapshot, surfaceId: string, spot: ComponentAuthorField & { instanceId: string }, stateId?: string | null): SelectionCapture {
  const target = courseAuthorFieldTarget(surfaceId, spot, stateId)
  if (!equalComponentValue(readTarget(snapshot.model, target), spot.initialValue)) throw new Error('所选内部字段已改变，请重新选择')
  return captureSelection(snapshot, [target], spot.kind === 'text' ? '所选内部文字' : '所选内部图片')
}
export function captureCourseAuthorFields(snapshot: DocumentSnapshot, surfaceId: string,
  selection: { instanceId: string; fields: readonly ComponentAuthorField[] }, stateId?: string | null): SelectionCapture {
  const targets = selection.fields.flatMap(field =>
    captureCourseAuthorField(snapshot, surfaceId, { ...field, instanceId: selection.instanceId }, stateId).targets)
  return captureSelection(snapshot, targets, `所选 ${targets.length} 处内容`)
}
export function captureCourseInstanceRange(snapshot: DocumentSnapshot, surfaceId: string, instanceId: string, dataPath: readonly string[], from: number, to: number, label = '所选文字', stateId?: string | null, fieldScope: 'data' | 'flowLayout' | 'authoring' = 'data'): SelectionCapture {
  return captureSelection(snapshot, [{ kind: 'course-instance', surfaceId, instanceId, stateId: stateId ?? null, ...(fieldScope !== 'data' ? { fieldScope } : {}), dataPath: [...dataPath], from, to }], label)
}
/** Composition addresses belong to the software; an element card freezes only the selected subtree. */
export function captureCompositionSelection(snapshot: DocumentSnapshot, locationId: string, itemId: string, nodeId: string,
  stateId?: string | null, label = '所选内容'): SelectionCapture {
  if (snapshot.model.kind !== 'course-v10') throw new Error('当前文档不是 Project V10。')
  const root: CourseInstanceTarget = { kind: 'course-instance', surfaceId: locationId, instanceId: itemId, stateId: stateId ?? null }
  const target: CourseInstanceTarget = { ...root, instanceId: nodeId }
  if (!containsTarget(root, target, snapshot.model)) throw new Error('所选内部内容不是这个组件的正式子实例。')
  return captureSelection(snapshot, [target], label)
}
export function matchesCourseObjectState(target: Extract<ExecutionSelectionTarget, { kind: 'course-object' }>, locationId: string | null | undefined, stateId: string | null | undefined, sceneOwned: boolean): boolean {
  return target.locationId === locationId && target.stateId === (sceneOwned ? stateId ?? undefined : undefined)
}
/** SlideEditorView already contains the canonical materialized state, never its base source item. */
export function resolveSlideSelectionLayer(view: SlideEditorView | null | undefined, target: Extract<ExecutionSelectionTarget, { kind: 'course-object' }>) {
  const layer = view?.layers.find(value => value.selectionId === target.itemId)
  return view && layer && matchesCourseObjectState(target, view.locationId, view.presentation?.activeStateId, layer.source === 'scene') ? layer : undefined
}

export function captureMarkdownSelection(snapshot: DocumentSnapshot, value: DocumentContextSelection): SelectionCapture {
  if (typeof value.source !== 'string' || snapshot.model.kind !== 'markdown' || snapshot.model.source !== value.source) throw new Error('正文输入尚未确认或选区已改变，请重新选择。')
  if (!value.ranges?.length) throw new Error(value.message ?? '正文选区无法定位。')
  return captureSelection(snapshot, value.ranges.map(range => ({ kind: 'markdown-range', from: range.from, to: range.to })), value.label, value.source)
}
/** Literal source selections in TXT and HTML source mode retain UTF-16 source ranges. */
export function capturePlainTextSelection(snapshot: DocumentSnapshot, value: DocumentContextSelection): SelectionCapture {
  if (typeof value.source !== 'string' || snapshot.model.kind !== 'text' || snapshot.model.source !== value.source || !value.ranges?.length) throw new Error('文本输入尚未确认或选区已改变，请重新选择。')
  return captureSelection(snapshot, value.ranges.map(range => ({ kind: 'markdown-range', from: range.from, to: range.to })), value.label, value.source)
}
/** One block of a Flow document as a whole, found by its identity whatever else changed (an element AI card, M15). */
export function captureFlowBlock(snapshot: DocumentSnapshot, surfaceId: string, blockId: string, label: string): SelectionCapture {
  return captureCourseInstanceSelection(snapshot, surfaceId, [blockId], label)
}
export function captureFlowSelection(snapshot: DocumentSnapshot, surfaceId: string, value: DocumentContextSelection, stateId?: string | null): SelectionCapture {
  if (snapshot.model.kind !== 'course-v10' || !value.selection) throw new Error('请在正文中选择要修改的内容。')
  const selected = value.selection
  if (selected.revision !== String(snapshot.revision)) throw new Error('正文选区已改变，请重新选择。')
  if (selected.kind === 'object') return captureFlowBlock(snapshot, surfaceId, selected.blockId, value.label)
  if(selected.kind==='cells')return captureSelection(snapshot,flowCellSelectionTargets(snapshot.model,surfaceId,selected,stateId),value.label)
  if (selected.kind !== 'text') throw new Error('请选择一个明确的正文或文字范围。')
  return captureSelection(snapshot, [flowTextSelectionTarget(snapshot.model, surfaceId, selected, stateId)], value.label)
}

/** Renderer selection/pin projection. It cannot dispatch edits or widen host write grants. */
export class SelectionContextController {
  private manual = new Map<string, SelectionCapture>()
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
  private targetViews = new Map<string, { rect(target: ExecutionSelectionTarget): DOMRect | null; select(target: ExecutionSelectionTarget): boolean; root(): HTMLElement | null }>()
  constructor(private readonly readDocument = (id: string) => window.desktopAPI!.documents!.read(id)) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readVersion = () => this.version
  private notify() { ++this.version; for (const listener of this.listeners) listener() }
  getManual(id: string) { return this.manual.get(id) ?? null }
  getPinned(id: string) { return this.pinned.get(id) ?? null }
  subscribeDocumentClosed(listener: (documentId: string, epoch?: string) => void) {
    this.closedListeners.add(listener)
    return () => { this.closedListeners.delete(listener) }
  }
  /** Called only by the document lifecycle owner, never by a temporarily hidden view. */
  closeDocument(id: string, epoch?: string) {
    if (epoch && this.epochs.has(id) && this.epochs.get(id) !== epoch) return
    this.manual.delete(id); this.tickets.delete(id); this.epochs.delete(id); this.removed.delete(id)
    this.preparers.delete(id); this.clearers.delete(id); this.targetViews.delete(id)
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
  registerTargetView(id: string, view: { rect(target: ExecutionSelectionTarget): DOMRect | null; select(target: ExecutionSelectionTarget): boolean; root(): HTMLElement | null }) {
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
  async prepare(id: string) { return this.preparers.get(id)?.prepare() ?? this.fallback?.prepare(id) ?? this.readDocument(id) }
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
      next.set(reference.documentId, previous ? { ...capture, targets: [...previous.targets, ...capture.targets.filter(target => !previous.targets.some(value => JSON.stringify(value) === JSON.stringify(target)))] } : capture)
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
    ...(value.canvasPoint && { canvasPoint: value.canvasPoint }),
    ...(value.programRoot && { programRoot: true }), ...(value.textNeighbors && { textNeighbors: value.textNeighbors }),
    writable: writable ? restrictToSelection ? structuredClone(value.targets) : [{ kind: 'document' }] : [] }
}

export function captureDocumentReference(snapshot: DocumentSnapshot, writable: boolean, surfaceId?: string | null,
  manual = workbenchSelection.getManual(snapshot.documentId)): ExecutionDocumentReference {
  const current = manual && manual.epoch === snapshot.epoch && manual.revision === snapshot.revision ? manual : undefined
  const selection = current ? structuredClone(current.targets) : surfaceId ? [{ kind: 'course-surface' as const, surfaceId }] : undefined
  if (selection) for (const target of selection) readTarget(snapshot.model, target)
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    ...(current?.canvasPoint && { canvasPoint: current.canvasPoint }),
    ...(current?.programRoot && { programRoot: true }), ...(current?.textNeighbors && { textNeighbors: current.textNeighbors }),
    writable: writable ? [{ kind: 'document' }] : [], ...(selection ? { selection } : {}) }
}
/** Freeze the visible focus before draining pending edits; it is context, not a narrower write grant. */
export async function captureCourseDocumentReference(focus: { documentId: string; surfaceId: string | null }, writable: boolean,
  prepare: (documentId: string) => Promise<DocumentSnapshot>): Promise<ExecutionDocumentReference> {
  const { documentId, surfaceId } = focus, manual = workbenchSelection.getManual(documentId)
  const snapshot = await prepare(documentId)
  if (snapshot.documentId !== documentId) throw new Error('捕获的文档已改变，请重新发送。')
  // Draining human input can advance the revision. Keep the original focus and
  // its original coordinates so Main's existing Session history maps them; a
  // fresh page target would silently discard the user's selected text/object.
  if (manual && manual.documentId === documentId && manual.epoch === snapshot.epoch && manual.revision < snapshot.revision)
    return { documentId, epoch: manual.epoch, revision: manual.revision, selection: structuredClone(manual.targets),
      ...(manual.programRoot && { programRoot: true }),
      writable: writable ? [{ kind: 'document' }] : [] }
  return captureDocumentReference(snapshot, writable, surfaceId, manual)
}
