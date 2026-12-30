import { useSyncExternalStore } from 'react'
import type { ConversationRecord } from '../../../shared/workbench/conversations'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import { readRunDisplay, disclosedExecutionSettings, type ElementChangeView, type ElementRevertResult, type ExecutionDesktopAPI, type ExecutionDocumentReference, type ExecutionSelectionTarget, type ExecutionSendInput, type ExecutionSendResult, type ExecutionSubmissionRecord } from '../../../shared/workbench/executionDesktop'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent, type ExecutionProjection } from '../../../shared/workbench/executionEvents'
import { DEFAULT_PERMISSION_MODE, type ApprovalDecision, type ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import type { ExecutionSettingsAPI } from '../../../shared/workbench/executionSettingsDesktop'
import type { UserAnswer } from '../../../shared/workbench/userQuestion'
import { pendingApproval, pendingQuestion, type PendingApproval, type PendingQuestion } from '../executionTimelineModel'
import { captureSelection, selectionReference, workbenchSelection, type SelectionCapture } from '../SelectionContextController'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { executionInputMessages, isExecutionInputError, type ExecutionInputErrorCode } from '../../../shared/workbench/executionInputMessages'
import type { ExecutionFileContext } from '../../../shared/workbench/fileContext'
import type { InputAttachmentReference } from '../../../shared/workbench/attachments'
import type { AttachmentsDesktopAPI } from '../../../shared/workbench/attachmentsDesktop'
import type { MediaEditContext, MediaEvidence } from '../../editing/media/MediaEditContext'
import { attachmentDraftChange, sameAttachments } from '../attachments/attachmentDraftChange'
import { pinReferences, referenceIdentity } from '../composerReferences'
import { prepareStudioEvidence } from './studioEvidence'

/**
 * Element AI cards (M15): every element has its own card with its requests and replies. A card is backed by an
 * unlisted conversation that Main clears when the document closes; requests to one element queue in that
 * conversation, different elements run side by side. Only an explicit restriction narrows the write scope.
 */
export type ElementCardEntryState = 'sending' | 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'stopped' | 'cancelled'
export interface ElementCardEntry {
  submissionId: string
  text: string
  attachments?: InputAttachmentReference[]
  mediaNotice?: string
  state: ElementCardEntryState
  runId?: string
  reply?: string
  failure?: string
  /** What the request changed on the object, once it ended (M15). */
  change?: ElementChangeView
  queuePausedReason?: ExecutionSubmissionRecord['queuePausedReason']
}
/** The request the card's undo (or redo) would take back (or repeat), and what it changed. */
export interface ElementCardStep { submissionId: string; fields: readonly string[] }
interface ElementCardViewFields {
  key: string
  regionOwner: string
  regionBusy: boolean
  attachments: InputAttachmentReference[]
  references: readonly ExecutionDocumentReference[]
  canReceiveImage: boolean
  group?: readonly ExecutionSelectionTarget[]
  /** An element's card lives while its document is open; a text card while it is open on screen. */
  /** Unsent cards may be folded without ending their conversation or discarding input. */
  dismissed: boolean
  /** Where a text card floats (viewport coordinates). */
  anchor: { left: number; top: number } | null
  /** Why a text card cannot send again: its text is no longer where the card left it. */
  textLost: string | null
  documentId: string
  workspaceId: string | null
  epoch?: string
  revision?: number
  label: string
  entries: readonly ElementCardEntry[]
  /** Only entries from the most recent re-selection describe the current text. */
  textStart: number
  /** Something is queued or running. */
  busy: boolean
  question: PendingQuestion | null
  approval: PendingApproval | null
  error: string
  /** A failed read leaves task state intact and can be retried. */
  refreshError: string
  draft: string
  restrictToSelection: boolean
  closing: boolean
  unconfirmed: boolean
  undo: ElementCardStep | null
  redo: ElementCardStep | null
  projection: ExecutionProjection
  /** Why the latest request cannot be undone in the card (components and Runtime); the editor's undo still can. */
  undoUnavailable: string | null
}
export type ElementCardView = ElementCardViewFields & { kind: 'element' | 'text'; target: ExecutionSelectionTarget }
export type AnyElementCardView = ElementCardView | (ElementCardViewFields & { kind: 'office' | 'studio' | 'html-location'; target: null })
type HtmlCardReference = Pick<ExecutionDocumentReference, 'documentId' | 'epoch' | 'revision'> & {
  htmlFocus: NonNullable<ExecutionDocumentReference['htmlFocus']>
}
export function keptCurrentText(card: AnyElementCardView, entry: ElementCardEntry) {
  return card.projection.items.some(item => item.runId === entry.runId && item.data.question?.compareText
    && item.data.answer?.choices[0] === 0)
}
export interface OfficeCardCapture { fileContext: ExecutionFileContext; selectionInstruction: string }
export interface ElementCardPorts {
  execution(): ExecutionDesktopAPI | undefined
  settings(): ExecutionSettingsAPI | undefined
  attachments?(): Pick<AttachmentsDesktopAPI, 'receive'> | undefined
  documents?(): Pick<DocumentHostAPI, 'subscribe'> & Partial<Pick<DocumentHostAPI, 'read'>> | undefined
  /** The document as it is now, for a text card's next request. */
  snapshot?(documentId: string): Promise<DocumentSnapshot>
}

interface PendingSend { cancelled: boolean; invoked: boolean; request?: ExecutionSendInput; done: Promise<void>; settle(): void }
/** Title for a verbatim text selection. Keep whole code points at the cutoff. */
export function textCardLabel(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const prefix = flat.match(/^.{1,16}/u)?.[0]
  if (!prefix) return '空白文字'
  return `“${prefix}${prefix.length < flat.length ? '…' : ''}”`
}

export interface TextCardStart {
  target: ExecutionSelectionTarget
  capture: SelectionCapture
  contentOutput?: ExecutionSendInput['contentOutput']
  label: string
  content: string | null
}
type OpenText = TextCardStart & { documentId: string; anchor: { left: number; top: number } }
interface CardRecord {
  key: string
  regionOwner: string
  regionBusy?: boolean
  attachments: InputAttachmentReference[]
  references?: ExecutionDocumentReference[]
  group?: readonly ExecutionSelectionTarget[]
  kind: AnyElementCardView['kind']
  htmlReference?: HtmlCardReference
  anchor: { left: number; top: number } | null
  /** A text card: what its range held after the last request (undefined before the first check, null once lost). */
  content?: string | null
  capture?: SelectionCapture
  contentOutput?: ExecutionSendInput['contentOutput']
  dismissed?: boolean
  foldedTask?: boolean
  documentId: string
  label: string
  target: ExecutionSelectionTarget | null
  prepareOffice?(restrictToSelection: boolean): Promise<OfficeCardCapture>
  studioContext?(submissionId: string, instruction: string): string
  evidence?: MediaEditContext['capture']
  confirmOffice?(): Promise<void> | void
  workspaceId: string | null
  conversation: ConversationRecord | null
  entries: ElementCardEntry[]
  /** Requests before an explicit re-selection must never restore that older selection. */
  textStart: number
  projection: ExecutionProjection
  error: string
  draft: string
  restrictToSelection?: boolean
  closing: boolean
  unconfirmed?: ExecutionSendInput
  sends: Map<string, PendingSend>
  sending: Promise<void>
  catchUp: Promise<void>
  catchingUp?: boolean
  catchUpPending?: boolean
  refreshTicket?: number
  refreshError?: string
}

function submissionIdentity({ workspaceId, conversationId, submissionId }: Pick<ExecutionSendInput, 'workspaceId' | 'conversationId' | 'submissionId'>) {
  return { workspaceId, conversationId, submissionId }
}
function sendRefused(error: unknown) {
  return Object.keys(executionInputMessages).some(code => isExecutionInputError(error, code as ExecutionInputErrorCode))
}

/** Original fields are independent even when the same text appears twice. */
export function elementCardKey(documentId: string, target: ExecutionSelectionTarget, group?: readonly ExecutionSelectionTarget[]): string {
  if (group && group.length > 1) {
    if (target.kind !== 'course-instance' || !group.every(item => item.kind === 'course-instance' && item.surfaceId === target.surfaceId)
      || group[0]?.kind !== target.kind || group[0].instanceId !== target.instanceId) throw new Error('请选择同一页的对象。')
    return JSON.stringify([documentId, 'blocks', group.map(item => elementCardKey(documentId, item)).sort()])
  }
  if (target.kind === 'html-author-field') return JSON.stringify([documentId, target.kind, target.authorKey, target.field, target.record.scope])
  if (target.kind === 'course-surface' || target.kind === 'course-instance')
    return JSON.stringify([documentId, target.kind, target.surfaceId, target.stateId, target.kind === 'course-instance' ? target.instanceId : null])
  throw new Error('请先选择页面或原件字段。')
}

/** Undo takes back the latest applied request; redo repeats the earliest undone one after it. */
function steps(entries: readonly ElementCardEntry[]): Pick<ElementCardView, 'undo' | 'redo' | 'undoUnavailable'> {
  let lastApplied = -1, latest: ElementCardEntry | undefined
  entries.forEach((entry, index) => {
    if (entry.change?.state === 'applied') lastApplied = index
    if (entry.change && entry.change.state !== 'pending') latest = entry
  })
  const undone = entries.find((entry, index) => index > lastApplied && entry.change?.state === 'undone')
  const step = (entry: ElementCardEntry | undefined) => entry?.change ? { submissionId: entry.submissionId, fields: entry.change.fields } : null
  return { undo: step(entries[lastApplied]), redo: step(undone), undoUnavailable: latest?.change?.unavailable ?? null }
}
/**
 * A request's reply: what the conversation records, or, until Main has recorded it there (just after the run ends),
 * the last text its run showed.
 */
const TERMINAL: ReadonlySet<ElementCardEntryState> = new Set(['completed', 'partial', 'failed', 'stopped', 'cancelled'])
const TEXT_LOST = '这段文字已找不到，请重新选中后再打开 AI 卡。'

const RUN_STATE: Partial<Record<ExecutionRunRecord['status'], ElementCardEntryState>> = {
  queued: 'running', running: 'running', stopping: 'running', completed: 'completed', partial: 'partial',
  failed: 'failed', interrupted: 'failed', stopped: 'stopped',
}

export class CardModelRequired extends Error {
  constructor() { super('尚未配置可用的对话模型。要求未发送，输入已保留。') }
}

export class ElementCardController {
  private readonly cards = new Map<string, CardRecord>()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private workspace: { workspaceId: string } | null = null
  private permission: ExecutionPermissionMode = DEFAULT_PERMISSION_MODE
  private canReceiveImage = true
  private events: { api: ExecutionDesktopAPI; stop(): void } | null = null
  private documents: { api: Pick<DocumentHostAPI, 'subscribe'>; stop(): void } | null = null
  private views = new Map<string, AnyElementCardView>()
  private readonly openRequests = new Set<string>()
  private readonly captures = new Map<string, () => Promise<SelectionCapture>>()
  private preserving?: Promise<void>
  private readonly pendingPreservation = new Set<CardRecord>()
  private focus: { documentId: string | null; surfaceId: string | null } = { documentId: null, surfaceId: null }
  private regionDocuments: readonly ExecutionDocumentReference[] = []
  private readonly referenceViews = new Map<string, { snapshot: DocumentSnapshot; project: ProjectData }>()

  constructor(private readonly ports: ElementCardPorts) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readVersion = () => this.version
  openModelSettings?: () => void
  private notify() { this.version += 1; this.views.clear(); for (const listener of this.listeners) listener() }

  /** The space the cards' conversations belong to and the permission level the assistant shows (the same for cards). */
  setWorkspace(workspaceId: string | null) { if (this.workspace?.workspaceId === workspaceId) return; this.workspace = workspaceId ? { workspaceId } : null; this.notify() }
  get focusedDocuments() { return this.regionDocuments }
  /** Borrow the open editor's view for display only. Never prepare or flush a document to name a pin. */
  referenceView(id: string) { return this.referenceViews.get(id) }
  setReferenceView(id: string, view?: { snapshot: DocumentSnapshot; project: ProjectData }) {
    if (view) this.referenceViews.set(id, view)
    else this.referenceViews.delete(id)
    if ([...this.cards.values()].some(card => card.documentId === id && card.references?.length)) this.notify()
  }
  setFocus(documentId: string | null, surfaceId: string | null, documents: readonly ExecutionDocumentReference[] = []) {
    if (this.focus.documentId === documentId && this.focus.surfaceId === surfaceId && this.regionDocuments.length === documents.length &&
      documents.every((doc, i) => {
        const previous = this.regionDocuments[i]!
        return doc.documentId === previous.documentId && doc.epoch === previous.epoch && doc.revision === previous.revision
          && referenceIdentity(doc) === referenceIdentity(previous) && doc.displayLabel === previous.displayLabel
      })) return
    this.regionDocuments = documents
    this.focus = { documentId, surfaceId }; this.notify()
  }
  inFocus(card: AnyElementCardView) {
    const target = card.target
    const surfaceId = target?.kind === 'course-surface' || target?.kind === 'course-instance' ? target.surfaceId : null
    return (!card.workspaceId || card.workspaceId === this.workspace?.workspaceId)
      && (this.focus.documentId === null || this.focus.documentId === card.documentId)
      && (!surfaceId || !this.focus.surfaceId || surfaceId === this.focus.surfaceId)
  }
  setPermission(mode: ExecutionPermissionMode) {
    if (this.permission === mode) return
    this.permission = mode; this.notify()
  }
  setImageSupport(supported: boolean) {
    if (this.canReceiveImage === supported) return
    this.canReceiveImage = supported; this.notify()
  }
  setSelectionRestriction(key: string, restricted: boolean) {
    const card = this.cards.get(key)
    if (card) { card.restrictToSelection = restricted; this.notify() }
  }

  view(key: string): AnyElementCardView | null {
    const card = this.cards.get(key)
    if (!card) return null
    const cached = this.views.get(key)
    if (cached) return cached
    const view: AnyElementCardView = {
      regionOwner: card.regionOwner, regionBusy: !!card.regionBusy, attachments: card.attachments, references: card.references ?? [], canReceiveImage: this.canReceiveImage,
      ...(card.kind === 'element' || card.kind === 'text' ? { kind: card.kind, target: card.target! } : { kind: card.kind, target: null } as const),
      key, group: card.group, dismissed: Boolean(card.dismissed), anchor: card.anchor, textLost: card.kind === 'text' && card.content === null ? TEXT_LOST : null, documentId: card.documentId, workspaceId: card.workspaceId, epoch: card.capture?.epoch, revision: card.capture?.revision, label: card.label,
      entries: card.entries, textStart: card.textStart, projection: card.projection, restrictToSelection: card.restrictToSelection === true,
      busy: Boolean(card.sends.size || card.closing || card.unconfirmed || card.entries.some(entry => entry.state === 'sending' || entry.state === 'queued' || entry.state === 'running')),
      question: pendingQuestion(card.projection), approval: pendingApproval(card.projection), error: card.error, refreshError: card.refreshError ?? '', draft: card.draft, closing: card.closing, unconfirmed: Boolean(card.unconfirmed), ...steps(card.entries),
    }
    this.views.set(key, view)
    return view
  }
  /** Element cards with work to show in the top bar: running, or waiting for an answer or an approval. */
  active(): ElementCardView[] {
    return [...this.cards.keys()].map(key => this.view(key)!).filter((view): view is ElementCardView => view.target !== null && Boolean(view.busy || view.question || view.approval))
  }
  texts(): ElementCardView[] { return [...this.cards.keys()].map(key => this.view(key)!).filter((view): view is ElementCardView => view.kind === 'text') }
  visible(includePageTabs = false): ElementCardView[] {
    const result: ElementCardView[] = []
    for (const key of this.cards.keys()) {
      const view = this.view(key)!
      if (view.kind !== 'element' && view.kind !== 'text') continue
      const keep = view.draft.trim() || view.regionBusy || view.attachments.length || view.references.length || this.cards.get(key)?.foldedTask
      if (view.dismissed && !keep) continue
      if (this.inFocus(view)) result.push(view)
      // Only the canvas tab strip may advertise an unsent draft from another page.
      // Do not change the actual fold state, draft, or write scope on page navigation.
      else if (includePageTabs && keep && view.documentId === this.focus.documentId
        && (!view.workspaceId || view.workspaceId === this.workspace?.workspaceId)
        && (view.target.kind === 'course-instance' || view.target.kind === 'course-surface'))
        result.push({ ...view, dismissed: true })
    }
    return result
  }
  reveal(key: string) { const card = this.cards.get(key); if (card) { card.dismissed = false; card.foldedTask = false; this.notify() } }
  registerCapture(key: string, capture?: () => Promise<SelectionCapture>) { if (capture) this.captures.set(key, capture); else this.captures.delete(key) }
  async captureCurrent(key: string) {
    const registered = this.captures.get(key); if (registered) return registered()
    const card = this.cards.get(key), snapshot = card && await this.ports.snapshot?.(card.documentId)
    if (!card?.target || !snapshot) throw new Error('原文档尚未就绪，请重新打开目标后发送。')
    return captureSelection(snapshot, card.group ?? [card.target], card.label)
  }
  dismiss(key: string, explicit = false) {
    const card = this.cards.get(key), view = this.view(key)
    // Folding leaves the submitted request, including its one-time grant, with Main.
    if (explicit && view?.busy && !card?.closing && (card?.target?.kind === 'course-instance' || card?.target?.kind === 'course-surface')) {
      card.foldedTask = true; card.dismissed = true; this.notify()
      return
    }
    if (!card || !view || card.sends.size || card.closing || card.unconfirmed
      || (card.kind !== 'element' || !card.refreshError) && (view.busy || view.question || view.approval)) return
    card.dismissed = true; this.notify(); this.saveFolded(card)
  }

  /** Opens (or finds) the card of an element; its label and place follow the element. Call it outside rendering. */
  ensure(input: { documentId: string; target: ExecutionSelectionTarget; label: string; group?: readonly ExecutionSelectionTarget[] }): string {
    const key = elementCardKey(input.documentId, input.target, input.group)
    const group = input.group && input.group.length > 1 ? structuredClone(input.group) : undefined
    const card = this.cards.get(key)
    if (card) {
      if (card.label !== input.label || JSON.stringify(card.target) !== JSON.stringify(input.target) || JSON.stringify(card.group) !== JSON.stringify(group)) {
        card.label = input.label; card.target = structuredClone(input.target); card.group = group; this.notify()
      }
      return key
    }
    this.cards.set(key, { key, group, kind: 'element', anchor: null, dismissed: true, documentId: input.documentId, label: input.label, target: structuredClone(input.target), workspaceId: this.workspace?.workspaceId ?? null,
      regionOwner: 'card:' + crypto.randomUUID(), attachments: [],
      conversation: null, entries: [], textStart: 0, projection: emptyExecutionProjection(''), error: '', draft: '', closing: false, sends: new Map(), sending: Promise.resolve(), catchUp: Promise.resolve() })
    this.observeDocuments()
    this.notify()
    return key
  }
  openOffice(label: string, prepareOffice: (restrictToSelection: boolean) => Promise<OfficeCardCapture>, confirmOffice: () => Promise<void> | void): string {
    return this.openLocalCard(label, { kind: 'office', prepareOffice, confirmOffice })
  }
  openStudio(label: string, studioContext: NonNullable<CardRecord['studioContext']>, evidence?: MediaEditContext['capture']): string {
    return this.openLocalCard(label, { kind: 'studio', studioContext, evidence })
  }
  /** A live DOM hit identifies a place in a document, not a writable field. */
  openHtmlLocation(label: string, reference: HtmlCardReference, anchor: { left: number; top: number }) {
    for (const card of this.cards.values()) {
      if (card.documentId !== reference.documentId) continue
      if (card.kind === 'html-location' && JSON.stringify(card.htmlReference) === JSON.stringify(reference)) {
        card.anchor = anchor; this.reveal(card.key)
        return card.key
      }
      if (card.kind === 'text' || card.kind === 'html-location') this.dismiss(card.key)
    }
    this.observeDocuments()
    return this.openLocalCard(label, { kind: 'html-location', htmlReference: structuredClone(reference), anchor })
  }
  htmlLocations() {
    return [...this.cards.values()].filter(card => card.kind === 'html-location')
      .map(card => this.view(card.key)!).filter(card => this.inFocus(card)
        && (!card.dismissed || card.draft.trim() || card.attachments.length || card.regionBusy))
  }
  private openLocalCard(label: string, input: { kind: 'office'; prepareOffice: CardRecord['prepareOffice']; confirmOffice: CardRecord['confirmOffice'] }
    | { kind: 'html-location'; htmlReference: HtmlCardReference; anchor: { left: number; top: number } }
    | { kind: 'studio'; studioContext: NonNullable<CardRecord['studioContext']>; evidence?: MediaEditContext['capture'] }) {
    const key = `${input.kind}:${crypto.randomUUID()}`
    this.cards.set(key, { key, anchor: null, ...input,
      documentId: input.kind === 'html-location' ? input.htmlReference.documentId : key, label, target: null,
      regionOwner: 'card:' + crypto.randomUUID(), attachments: [],
      workspaceId: this.workspace?.workspaceId ?? null, conversation: null, entries: [], textStart: 0,
      projection: emptyExecutionProjection(''), error: '', draft: '', closing: false, sends: new Map(), sending: Promise.resolve(), catchUp: Promise.resolve() })
    this.notify()
    return key
  }
  /** A folded text card has the same document lifetime as an element card. */
  private observeDocuments() {
    const documents = this.ports.documents?.()
    if (documents && this.documents?.api !== documents) {
      this.documents?.stop()
      this.documents = { api: documents, stop: documents.subscribe(event => { if (event.type === 'closed') this.forgetDocument(event.documentId) }) }
    }
  }

  /**
   * Opens a card from the input owner's confirmed capture. Existing submitted cards keep their controls;
   * an unsent card folds and keeps its draft in the same record.
   */
  openText(input: OpenText): string {
    for (const card of [...this.cards.values()]) if (card.kind === 'text' || card.kind === 'html-location') this.dismiss(card.key)
    const key = `${input.documentId}:text:${crypto.randomUUID()}`
    this.cards.set(key, { key, kind: 'text', anchor: input.anchor, content: input.content ?? undefined, documentId: input.documentId, label: input.label,
      regionOwner: 'card:' + crypto.randomUUID(), attachments: [],
      restrictToSelection: input.capture.restrictToSelection,
      target: structuredClone(input.target), capture: structuredClone(input.capture), contentOutput: structuredClone(input.contentOutput), workspaceId: this.workspace?.workspaceId ?? null, conversation: null, entries: [], textStart: 0, projection: emptyExecutionProjection(''), error: '', draft: '', closing: false, sends: new Map(), sending: Promise.resolve(), catchUp: Promise.resolve() })
    this.observeDocuments()
    this.notify()
    return key
  }
  /** Explicit user re-selection keeps this card's draft and conversation while replacing only its live text target. */
  rebindText(key: string, input: OpenText): void {
    const card = this.cards.get(key)
    if (!card || card.kind !== 'text') throw new Error('原文字卡已关闭，请重新打开。')
    if (card.documentId !== input.documentId || card.capture?.epoch !== input.capture.epoch) throw new Error('只能在原文档中重新选择文字。')
    if (card.entries.some(entry => entry.state === 'sending' || entry.state === 'queued' || entry.state === 'running')
      || pendingQuestion(card.projection) || pendingApproval(card.projection)) throw new Error('当前请求尚未结束，请稍后重新选择。')
    if (input.content === null) throw new Error('新选区内容无法确认，请重新选中后再试。')
    card.target = structuredClone(input.target)
    card.capture = structuredClone(input.capture)
    card.contentOutput = structuredClone(input.contentOutput)
    if (input.capture.restrictToSelection) card.restrictToSelection = true
    card.dismissed = false
    card.content = input.content
    card.label = input.label
    card.anchor = { ...input.anchor }
    card.textStart = card.entries.length
    card.error = ''
    this.notify()
  }
  /** Folding is only for an unsent card; submitted work keeps its controls visible. */
  dismissText(key: string): void {
    const card = this.cards.get(key)
    if (!card || card.kind !== 'text') return
    this.dismiss(key)
  }
  revealText(key: string, anchor: { left: number; top: number }): void {
    const card = this.cards.get(key)
    if (!card || card.kind !== 'text') return
    card.dismissed = false; card.anchor = { ...anchor }; this.notify()
  }
  matchesTextCapture(key: string, capture: SelectionCapture, htmlElement?: true): boolean {
    const card = this.cards.get(key), original = card?.capture
    return Boolean(original && card?.contentOutput?.htmlElement === htmlElement && original.documentId === capture.documentId && original.epoch === capture.epoch
      && original.revision === capture.revision && JSON.stringify(original.targets) === JSON.stringify(capture.targets))
  }
  setDraft(key: string, draft: string): void {
    const card = this.cards.get(key)
    if (card) { card.draft = draft; this.notify() }
  }
  /** The card's original object owns its write scope. Additional context is
   * local to this card and strictly read-only even with the object locked. */
  pinReference(key: string, reference: ExecutionDocumentReference) {
    const card = this.cards.get(key)
    if (!card || card.documentId !== reference.documentId ||
      card.target?.kind !== 'course-instance' && card.target?.kind !== 'course-surface') return
    card.references = pinReferences(card.references ?? [], [{ ...reference, writable: [], canvasPoint: undefined }])
    this.notify()
  }
  removeReference(key: string, id: string) {
    const card = this.cards.get(key)
    if (!card?.references) return
    card.references = card.references.filter(reference => referenceIdentity(reference) !== id)
    this.notify()
  }
  // A dismissed card can finish receiving its image. A new card for the same
  // canvas object has a different owner and must never inherit that result.
  setRegionBusy(key: string, owner: string, busy: boolean) {
    const card = this.cards.get(key)
    if (!card || card.regionOwner !== owner || !!card.regionBusy === busy) return
    card.regionBusy = busy; this.notify()
  }
  updateRegions(key: string, owner: string, next: InputAttachmentReference[], previous: readonly InputAttachmentReference[]) {
    const card = this.cards.get(key)
    if (!card || card.regionOwner !== owner || card.closing) return
    card.attachments = attachmentDraftChange(card.attachments, previous, next)
    this.notify()
    if (card.dismissed) this.saveFolded(card)
  }
  private saveFolded(card: CardRecord) {
    // The shared promise rejects on any failed card. Only the individual
    // save knows which card should display that error.
    void this.preserveDrafts([card]).catch(() => undefined)
  }
  /** Preserve only the closing tab's cards, or all cards on window exit. */
  flushDrafts(ids?: readonly string[]): Promise<void> {
    if (!ids) return this.preserveDrafts(this.cards.values())
    const cards = [...this.cards.values()].filter(card => ids.includes(card.documentId))
    return cards.length ? this.preserveDrafts(cards) : Promise.resolve()
  }
  private preserveDrafts(cards: Iterable<CardRecord>): Promise<void> {
    for (const card of cards) this.pendingPreservation.add(card)
    if (this.preserving) return this.preserving
    const settled = new Map<CardRecord, Pick<CardRecord, 'draft' | 'attachments' | 'references'>>()
    const remember = (card: CardRecord) => {
      settled.set(card, { draft: card.draft, attachments: card.attachments, references: card.references })
    }
    const preserve = async (card: CardRecord) => {
      settled.delete(card)
      await card.sending
      if (this.cards.get(card.key) !== card || card.closing) return
      if (!card.draft && !card.attachments.length && !card.references?.length && !card.conversation?.inputDraft && !card.conversation?.inputAttachments.length) return remember(card)
      const api = this.ports.execution(), workspaceId = card.workspaceId ?? this.workspace?.workspaceId
      if (!api || !workspaceId) throw new Error('AI 卡草稿尚未保存：执行服务或工作空间尚未就绪。')
      if (!card.conversation) {
        card.conversation = await api.createConversation(workspaceId, card.label, undefined,
          { kind: 'element', documentId: card.documentId, label: card.label })
        card.workspaceId = workspaceId
        card.projection = emptyExecutionProjection(card.conversation.conversationId); this.listen(api)
      }
      // Folding a GLX card is not a send. The committed head already supplies
      // the identity needed for a draft, without flushing a foreground editor.
      const glx = card.target?.kind === 'course-instance' || card.target?.kind === 'course-surface'
      const snapshot = card.target && (card.draft || card.attachments.length || card.references?.length) && !card.capture
        ? glx ? this.regionDocuments.find(item => item.documentId === card.documentId) ?? card.references?.[0]
          ?? await this.ports.documents?.()?.read?.(card.documentId)
          : await this.ports.snapshot?.(card.documentId)
        : undefined
      const capture = card.capture ?? (snapshot && card.target ? { documentId: card.documentId, epoch: snapshot.epoch,
        revision: snapshot.revision, targets: structuredClone([...(card.group ?? [card.target])]), label: card.label } : undefined)
      for (let attempt = 0; ; attempt++) {
        const references = card.references
        const documents = card.htmlReference ? [this.htmlDocument(card.htmlReference, this.permission)]
          : capture ? [selectionReference(capture, this.permission !== 'read-only', card.restrictToSelection === true), ...(references ?? [])] : []
        const current = await api.conversation(workspaceId, card.conversation.conversationId) ?? card.conversation
        const sameContext = current.frozenContextRefs.length === documents.length && current.frozenContextRefs.every((ref, index) => {
          const document = documents[index]!
          return ref.documentId === document.documentId && ref.epoch === document.epoch && ref.revision === document.revision
            && ref.referenceId === document.referenceId && ref.displayLabel === document.displayLabel
            && JSON.stringify(ref.htmlFocus) === JSON.stringify(document.htmlFocus)
            && JSON.stringify(ref.selection) === JSON.stringify(document.selection) && JSON.stringify(ref.writeScope) === JSON.stringify(document.writable)
        })
        if (current.inputDraft === card.draft && references === card.references && sameContext && sameAttachments(current.inputAttachments, card.attachments)) {
          card.conversation = current; return remember(card)
        }
        try {
          const { draft, attachments } = card
          card.conversation = await api.draft({ workspaceId, conversationId: current.conversationId,
            expectedRevision: current.revision, text: draft, documents, attachments })
          if (draft === card.draft && attachments === card.attachments && references === card.references) return remember(card)
        } catch (error) {
          if (!isExecutionInputError(error, 'conversation-draft-changed') || attempt >= 3) throw error
        }
      }
    }
    // A visible card can still receive text or a screenshot after its own save
    // while another card is pending. Only revisit cards whose inputs changed.
    this.preserving = (async () => {
      let failure: PromiseRejectedResult | undefined
      try {
        do {
          const batch = [...this.pendingPreservation]
          this.pendingPreservation.clear()
          const results = await Promise.allSettled(batch.map(card => {
            const saved = preserve(card)
            card.sending = saved.catch(error => {
              if (this.cards.get(card.key) === card) {
                card.error = error instanceof Error ? error.message : String(error)
                this.notify()
              }
            })
            return saved
          }))
          failure ??= results.find(result => result.status === 'rejected')
          for (const [card, saved] of settled) {
            if (card.draft !== saved.draft || card.attachments !== saved.attachments || card.references !== saved.references)
              this.pendingPreservation.add(card)
          }
        } while (this.pendingPreservation.size)
        if (failure) throw failure.reason
      } finally { this.preserving = undefined }
    })()
    return this.preserving
  }
  private cancelPreparing(card: CardRecord): void {
    for (const [id, pending] of card.sends) {
      pending.cancelled = true
      if (!pending.invoked) this.patchEntry(card, id, { state: 'cancelled' }, false)
    }
    this.notify()
  }
  private async deleteCardConversation(card: CardRecord): Promise<void> {
    const api = this.ports.execution(), conversation = card.conversation
    if (!api || !conversation) return
    const latest = await api.conversation(conversation.workspaceId, conversation.conversationId)
    if (latest) await api.deleteConversation({ workspaceId: latest.workspaceId, conversationId: latest.conversationId, expectedRevision: latest.revision })
  }
  /** Preparation can be cancelled immediately; an invoked request keeps its control until settled. */
  closeText(key: string): Promise<void> { return this.closeTransient(key) }
  detachOffice(key: string): void {
    const card = this.cards.get(key)
    if (card?.kind !== 'office') return
    if (!card.conversation && !card.sends.size && !card.draft.trim() && !card.attachments.length && !card.regionBusy) this.cards.delete(key)
    else card.dismissed = true
    this.notify()
  }
  async closeTransient(key: string): Promise<void> {
    const card = this.cards.get(key)
    if (!card || card.kind === 'element') return
    card.closing = true; this.cancelPreparing(card)
    const invoked = [...card.sends.values()].some(value => value.invoked)
    if (!invoked && !card.conversation && !this.preserving) { this.cards.delete(key); this.notify(); return }
    try {
      await this.preserving
      await Promise.all([...card.sends.values()].map(value => value.done))
      if (card.unconfirmed) throw new Error('发送结果尚未确认，请先核对原提交再关闭。')
      await this.deleteCardConversation(card)
      if (this.cards.get(key) === card) this.cards.delete(key)
      this.notify()
    } catch (error) {
      card.closing = false
      card.error = error instanceof Error ? error.message : '关闭尚未完成，请重试；任务入口保留。'
      this.notify(); throw error
    }
  }

  private htmlDocument(reference: HtmlCardReference, permission: ExecutionPermissionMode): ExecutionDocumentReference {
    return { ...structuredClone(reference), writable: permission === 'read-only' ? [] : [{ kind: 'document' }] }
  }

  /** All asynchronous preparation stays inside the card's cancellation lifetime. */
  async send(key: string, instruction: string, selected?: SelectionCapture | (() => Promise<SelectionCapture>)): Promise<void> {
    const card = this.cards.get(key), text = instruction.trim(), api = this.ports.execution()
    const workspaceId = card?.workspaceId ?? this.workspace?.workspaceId
    if (!card || !text) return
    if (card.closing) throw new Error('这张卡正在关闭。')
    if (card.regionBusy) throw new Error('选区正在准备，请稍候再发送。')
    if (card.attachments.length && !this.canReceiveImage) throw new Error('当前内置模型不能接收图片，选区已保留。')
    if (card.unconfirmed) throw new Error('请先核对上次发送结果；原请求和输入仍保留。')
    if (!api || !workspaceId) throw new Error('AI 执行服务或工作空间尚未就绪。')
    card.workspaceId = workspaceId
    if (card.kind !== 'element' && this.view(key)?.busy) throw new Error('请等 AI 改完这一次再继续追问。')
    const submissionId = crypto.randomUUID(), previous = card.sending
    // Studio drafts are owned by the renderer. The model can propose a change,
    // never write files or run a node on the user's behalf from this card.
    const permission = card.kind === 'studio' ? 'read-only' as const : this.permission
    const studioContext = card.studioContext?.(submissionId, text)
    const restrictToSelection = card.restrictToSelection === true
    let settle!: () => void
    const done = new Promise<void>(resolve => { settle = resolve })
    const pending: PendingSend = { cancelled: false, invoked: false, done, settle }
    card.sends.set(submissionId, pending); card.sending = done
    const attachments = card.attachments, references = card.references ?? []
    card.entries = [...card.entries, { submissionId, text, attachments, state: 'sending' }]; card.error = ''; this.notify()
    const alive = () => {
      if (this.cards.get(key) !== card || card.closing || pending.cancelled) throw new Error('发送已取消；未发送的输入保留。')
      if (card.evidence && this.workspace?.workspaceId !== workspaceId) throw new Error('工作空间已切换，请回到原工作空间后再发送。')
    }
    // Capture now, before another send finishes. Queuing and subsequent browsing never retarget this request.
    const prepared = (async (): Promise<(SelectionCapture & { contentOutput?: ExecutionSendInput['contentOutput'] }) | OfficeCardCapture | MediaEvidence | undefined> =>
      card.kind === 'office' ? card.prepareOffice?.(restrictToSelection) : card.kind === 'text' ? this.textCapture(card)
        : card.evidence ? card.evidence()
        : typeof selected === 'function' ? selected() : selected)()
      .then(capture => ({ capture }), error => ({ error }))
    try {
      await previous; alive()
      const preparation = await prepared
      if ('error' in preparation) throw preparation.error
      const capture = preparation.capture
      const office = capture && 'fileContext' in capture ? capture : undefined
      const project = office?.fileContext.officeCard?.project
      const document = capture && 'targets' in capture ? capture : undefined
      alive()
      const html = card.htmlReference
      if (html) {
        const snapshot = await this.ports.snapshot?.(html.documentId)
        alive()
        if (!snapshot || snapshot.documentId !== html.documentId || snapshot.epoch !== html.epoch || snapshot.revision !== html.revision)
          throw new Error('网页已变化，请重新选择对象。')
      } else if (card.kind === 'studio' ? !studioContext : card.kind === 'office' ? !office : !document || document.documentId !== card.documentId
        || document.targets.length !== (card.group?.length ?? 1)
        || card.kind === 'element' && elementCardKey(document.documentId, document.targets[0]!, document.targets) !== key)
        throw new Error('选中的对象已改变，请重新选择后发送。')
      const settings = await this.ports.settings()?.read(); alive()
      const role = settings?.profile.roles.conversation
      const connection = settings?.connections.find(value => value.connection.id === role?.connectionId)
      if (!settings || !role || !connection?.hasCredential || connection.revoked) throw new CardModelRequired()
      // Automatic media belong only to this request. Keep the composer's reference
      // array and displayed instruction intact for edits made before the receipt.
      const media = capture && 'instruction' in capture ? await prepareStudioEvidence(capture, {
        api: this.ports.attachments?.(), settings, canReceiveImage: this.canReceiveImage,
        manualImages: attachments.some(item => item.delivery !== 'source'), alive,
      }) : undefined
      if (media) {
        alive()
        if (media.notice) this.patchEntry(card, submissionId, { mediaNotice: media.notice })
      }
      if (document) {
        card.target = structuredClone(document.targets[0]!)
        card.capture = structuredClone(document)
      }
      let current = card.conversation
      if (!current) {
        current = await api.createConversation(workspaceId, card.label, undefined, { kind: 'element', documentId: card.documentId, label: card.label })
        card.conversation = current
        card.projection = emptyExecutionProjection(current.conversationId); this.listen(api); alive()
      }
      const contentOutput = card.kind === 'text' ? document?.contentOutput : undefined
      const request = { workspaceId, conversationId: current.conversationId, submissionId,
        text: studioContext ? [studioContext, media?.instruction].filter(Boolean).join('\n\n')
          : [text, office?.selectionInstruction, document?.visibleContext && card.target?.kind.startsWith('course-')
          ? '选中位置（画面数据）' + JSON.stringify(document.visibleContext) : undefined].filter(Boolean).join('\n\n'),
        documents: html ? [this.htmlDocument(html, permission)] : document ? [selectionReference(document, permission !== 'read-only', restrictToSelection), ...references]
          : project ? [{ ...project, writable: permission === 'read-only' ? [] : [{ kind: 'document' as const }] }] : [],
        attachments: structuredClone(media ? [...attachments, ...media.attachments] : attachments), mode: 'queue' as const,
        ...(office ? { fileContext: office.fileContext } : {}),
        ...(contentOutput ? { contentOutput } : {}),
        permission, disclosedSettings: disclosedExecutionSettings(settings) }
      let result: ExecutionSendResult
      for (let attempt = 0; ; attempt++) {
        current = await api.conversation(current.workspaceId, current.conversationId) ?? current; alive()
        try { pending.request = { ...request, expectedRevision: current.revision }; pending.invoked = true; result = await api.send(pending.request); break }
        catch (error) {
          if (sendRefused(error)) pending.invoked = false
          if (!isExecutionInputError(error, 'conversation-draft-changed') || attempt >= 3) throw error
          alive()
        }
      }
      card.conversation = result.conversation
      this.applySubmission(card, result.submission, result.run)
      if (pending.cancelled && !card.closing) {
        if (result.submission.runId) await api.stop(result.submission.runId)
        else if (result.submission.state === 'queued') this.applySubmission(card, await api.deleteSubmission(submissionIdentity(request)))
      }
      this.notify()
    } catch (error) {
      // A lost send ACK is queried with the original submission identity, never resent with a new one.
      const known = pending.invoked && pending.request && api.submission
        ? await api.submission(submissionIdentity(pending.request)).catch(() => null) : null
      if (known) {
        this.applySubmission(card, known, known.runId ? await readRunDisplay(api, known.runId).catch(() => null) : undefined)
        if (pending.cancelled && !card.closing) {
          if (known.runId) await api.stop(known.runId)
          else if (known.state === 'queued') this.applySubmission(card, await api.deleteSubmission(submissionIdentity(known)))
        }
        this.notify(); return
      }
      if (error instanceof CardModelRequired) {
        // The draft never left the editor. Show setup once, outside the run history.
        card.entries = card.entries.filter(entry => entry.submissionId !== submissionId)
      } else if (pending.invoked && pending.request) {
        // Keep this entry nonterminal until a receipt or a definite refusal arrives.
        card.unconfirmed = pending.request
        this.patchEntry(card, submissionId, { failure: '发送结果尚未确认；请核对原提交，勿重复发送。' })
      } else this.patchEntry(card, submissionId, { state: pending.cancelled ? 'cancelled' : 'failed',
        failure: error instanceof Error ? error.message : '请求没有发送。' })
      throw error
    } finally {
      card.sends.delete(submissionId); settle(); this.notify()
      // The document/card can close during createConversation. It may leave an empty conversation, never an orphan run.
      if (this.cards.get(key) !== card && card.conversation) void this.deleteCardConversation(card).catch(() => undefined)
    }
  }

  /** User-requested confirmation reuses the original idempotent submission, including a lost ACK. */
  async confirmSend(key: string): Promise<void> {
    const card = this.cards.get(key), api = this.ports.execution(), request = card?.unconfirmed
    if (!card || !api || !request) return
    if (card.closing) throw new Error('卡片正在关闭，请等待。')
    card.error = ''; this.notify()
    try {
      const known = await api.submission(submissionIdentity(request))
      if (known) this.applySubmission(card, known, known.runId ? await readRunDisplay(api, known.runId) : undefined)
      else {
        // Main either finds the existing acceptance or accepts the original payload once.
        const result = await api.send(request)
        card.conversation = result.conversation; this.applySubmission(card, result.submission, result.run)
      }
    } catch (error) {
      card.error = error instanceof Error ? error.message : '原发送仍未确认，请稍后核对。'
      if (card.unconfirmed === request && sendRefused(error)) {
        card.unconfirmed = undefined
        this.patchEntry(card, request.submissionId, { state: 'failed', failure: card.error }, false)
      }
      this.notify(); throw error
    }
  }

  /** A text card's range as it is now; refused while a request runs or when the text is no longer where the card left it. */
  private async textCapture(card: CardRecord): Promise<SelectionCapture & { contentOutput?: ExecutionSendInput['contentOutput'] }> {
    const latest = this.latestTextEntry(card), api = this.ports.execution()
    if (latest && api?.elementChange) {
      const start = card.textStart, change = await api.elementChange(latest.submissionId)
      if (start === card.textStart && this.latestTextEntry(card)?.submissionId === latest.submissionId) {
        this.followText(card, change); this.patchEntry(card, latest.submissionId, { change })
      }
    }
    if (card.content === null) throw new Error(TEXT_LOST)
    const snapshot = await this.ports.snapshot?.(card.documentId)
    if (!snapshot) throw new Error('文档尚未就绪，请稍后再发送。')
    const capture = card.capture
    if (!capture || snapshot.documentId !== capture.documentId || snapshot.epoch !== capture.epoch) throw new Error('原文档身份已改变，请重新选中文字后再发送。')
    // The input owner has drained above. Offsets remain tied to the captured revision; Main maps them through
    // that Session's commits. Equal text at today's old offset is not proof of the original selection.
    return { ...structuredClone(capture), ...(card.contentOutput ? { contentOutput: structuredClone(card.contentOutput) } : {}) }
  }
  /** A text card follows its text: each ended request, undo or redo says where it is now. */
  private followText(card: CardRecord, change: ElementChangeView) {
    if (card.kind !== 'text' || change.state === 'pending') return
    if (!change.unavailable && change.target && change.content !== undefined && change.epoch !== undefined && change.revision !== undefined) {
      // Follow a quoted selection through edits and undo. Named objects keep their own labels.
      if (card.content != null && card.content !== change.content && card.label === textCardLabel(card.content)) {
        card.label = textCardLabel(change.content)
      }
      card.target = structuredClone(change.target); card.content = change.content
      card.capture = { documentId: card.documentId, epoch: change.epoch, revision: change.revision,
        targets: [structuredClone(change.target)], label: card.label }
      if (card.contentOutput) card.contentOutput = { ...card.contentOutput, target: structuredClone(change.target) as typeof card.contentOutput.target }
    }
    else card.content = null
  }
  private latestTextEntry(card: CardRecord): ElementCardEntry | undefined {
    return [...card.entries.slice(card.textStart)].reverse().find(entry => entry.runId && TERMINAL.has(entry.state))
  }

  async answer(key: string, runId: string, callId: string, answer: UserAnswer): Promise<void> {
    const api = this.ports.execution()
    if (!api?.answer) throw new Error('当前版本不能在卡片中回答。')
    const question = this.view(key)?.question?.question
    const currentDraft = question?.currentDraft ? await workbenchSelection.prepareQuestion(question) : undefined
    await api.answer({ runId, callId, answer, ...(currentDraft ? { currentDraft } : {}) })
    this.refresh(key)
  }
  async approve(key: string, runId: string, callId: string, decision: ApprovalDecision): Promise<void> {
    const api = this.ports.execution()
    if (!api?.approve) throw new Error('当前版本不能在卡片中批准。')
    if (decision !== 'deny') await this.cards.get(key)?.confirmOffice?.()
    await api.approve({ runId, callId, decision })
    this.refresh(key)
  }
  /**
   * Undoes or redoes one request on the object as one ordinary edit. A `conflict` names the fields changed again
   * since; nothing was written, and `force` overwrites them.
   */
  async revert(key: string, submissionId: string, direction: 'undo' | 'redo', force = false): Promise<ElementRevertResult> {
    const api = this.ports.execution(), card = this.cards.get(key)
    if (!api?.revertElement || !card) throw new Error('当前版本不能在卡片中撤销。')
    const result = await api.revertElement({ submissionId, direction, ...(force ? { force } : {}) })
    if (result.status === 'applied') {
      if (card.entries.findIndex(entry => entry.submissionId === submissionId) >= card.textStart) this.followText(card, result.change)
      this.patchEntry(card, submissionId, { change: result.change })
    }
    return result
  }
  /** Stops the element's running request; queued ones stay. */
  async stop(key: string, pauseFollowing = false): Promise<void> {
    const api = this.ports.execution(), card = this.cards.get(key)
    if (!api || !card) return
    const runId = card.entries.find(entry => entry.state === 'running' && entry.runId)?.runId
    if (pauseFollowing && card.conversation) {
      await api.pauseQueue({ workspaceId: card.conversation.workspaceId, conversationId: card.conversation.conversationId, reason: 'user', onlyIfPending: true })
    }
    if (runId) { await api.stop(runId); this.refresh(key); return }
    if (pauseFollowing) { this.refresh(key); return }
    if (card.sends.size) { this.cancelPreparing(card); return }
    const queued = card.entries.find(entry => entry.state === 'queued')
    if (queued && card.conversation) this.applySubmission(card, await api.deleteSubmission({ workspaceId: card.conversation.workspaceId,
      conversationId: card.conversation.conversationId, submissionId: queued.submissionId }))
  }

  async resumeQueue(key: string): Promise<void> {
    const api = this.ports.execution(), card = this.cards.get(key)
    if (!api || !card?.conversation) return
    await api.resumeQueue({ workspaceId: card.conversation.workspaceId, conversationId: card.conversation.conversationId })
    this.refresh(key)
  }

  /** The top bar asks for a card to be shown when its element's quick bar appears (a jump to it). */
  requestOpen(key: string) { this.openRequests.add(key); this.notify() }
  /** One-shot: true once after a request, for the button that shows the card. */
  takeOpenRequest(key: string): boolean { return this.openRequests.delete(key) }

  /** The document closed: Main clears its cards' conversations; nothing of them stays here either. */
  forgetDocument(documentId: string) {
    this.referenceViews.delete(documentId)
    let changed = false
    for (const [key, card] of this.cards) if (card.documentId === documentId) { this.cancelPreparing(card); this.cards.delete(key); changed = true }
    if (changed) this.notify()
  }

  private listen(api: ExecutionDesktopAPI) {
    if (this.events?.api === api) return
    this.events?.stop()
    this.events = { api, stop: api.subscribe(event => this.onEvent(event)) }
  }
  private cardFor(conversationId: string): CardRecord | undefined {
    for (const card of this.cards.values()) if (card.conversation?.conversationId === conversationId) return card
    return undefined
  }
  private onEvent(event: ExecutionEvent) {
    const card = this.cardFor(event.conversationId)
    if (!card) return
    this.catchUp(card)
    if (event.type === 'run.state' || event.type === 'run.end') this.refresh(card.key, event.runId)
  }
  /** Folds the conversation's new events into the card, one page after another. */
  private catchUp(card: CardRecord) {
    const api = this.ports.execution(), conversationId = card.conversation?.conversationId
    const current = () => this.cards.get(card.key) === card && card.conversation?.conversationId === conversationId
    if (!api || !conversationId || !current()) return
    card.catchUpPending = true
    if (card.catchingUp) return
    card.catchingUp = true
    card.catchUp = (async () => {
      while (card.catchUpPending) {
        card.catchUpPending = false
        for (;;) {
          const page = await api.events(conversationId, card.projection.cursor, 5000)
          if (!current()) return
          card.projection = foldExecutionEvents(card.projection, page.events)
          if (!page.hasMore) break
        }
      }
      this.notify()
    })().catch(() => {
      if (!current()) return
      card.error = '任务过程暂不可读取，已有内容保留。'
      this.notify()
    }).finally(() => {
      if (!current()) return
      card.catchingUp = false
      if (card.catchUpPending) this.catchUp(card)
    })
  }
  /** Re-reads the card's submissions, runs and replies after a run changed. */
  retryRefresh(key: string) { this.refresh(key) }
  private refresh(key: string, changedRunId?: string) {
    const api = this.ports.execution(), card = this.cards.get(key)
    const conversation = card?.conversation
    if (!api || !card || !conversation) return
    const ticket = (card.refreshTicket ?? 0) + 1; card.refreshTicket = ticket
    void (async () => {
      const [submissions, latest] = await Promise.all([
        api.submissions({ workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }),
        api.conversation(conversation.workspaceId, conversation.conversationId),
      ])
      if (this.cards.get(key) !== card || card.refreshTicket !== ticket || card.conversation?.conversationId !== conversation.conversationId) return
      if (latest && latest.revision >= card.conversation.revision) card.conversation = latest
      for (const submission of submissions) {
        const previous = card.entries.find(entry => entry.submissionId === submission.submissionId)
        // This ticket supersedes earlier run events. The same queue transition can
        // finish one run and fail the next submission before it has a run ID.
        if (changedRunId && !card.refreshError && previous && TERMINAL.has(previous.state)
          && submission.runId !== changedRunId && previous.runId === submission.runId
          && previous.queuePausedReason === submission.queuePausedReason
          && (submission.state === 'accepted' && submission.runId
            ? !submission.failure && previous.reply === this.reply(card, submission.runId)
            : previous.state === submission.state && previous.failure === submission.failure?.message)) continue
        const run = submission.runId ? await readRunDisplay(api, submission.runId) : null
        if (this.cards.get(key) !== card || card.refreshTicket !== ticket) return
        this.applySubmission(card, submission, run ?? undefined, false)
      }
      card.refreshError = undefined
      this.notify()
      if (card.target) await this.readChanges(card, ticket, conversation.conversationId)
    })().catch(() => {
      if (this.cards.get(key) !== card || card.refreshTicket !== ticket) return
      card.refreshError = '任务状态暂不可读取，显示的是上次读取结果；任务可能仍在运行。'
      this.notify()
    })
  }
  /** Asks Main what each ended request changed; Main records it just after the run ends, so a pending answer is asked again. */
  private async readChanges(card: CardRecord, ticket: number, conversationId: string, attempt = 0): Promise<void> {
    const api = this.ports.execution()
    if (!api?.elementChange) return
    const current = () => this.cards.get(card.key) === card && card.refreshTicket === ticket
      && card.conversation?.conversationId === conversationId && this.ports.execution() === api
    if (!current()) return
    try {
      let pending = false
      for (const entry of card.entries) {
        if (!TERMINAL.has(entry.state) || entry.change && entry.change.state !== 'pending') continue
        const change = await api.elementChange(entry.submissionId)
        if (!current()) return
        const latest = card.entries.find(value => value.submissionId === entry.submissionId)
        if (!latest || latest.change && latest.change.state !== 'pending') continue
        pending ||= change.state === 'pending'
        if (this.latestTextEntry(card)?.submissionId === entry.submissionId) this.followText(card, change)
        this.patchEntry(card, entry.submissionId, { change }, false)
      }
      this.notify()
      if (pending && attempt < 20) setTimeout(() => { void this.readChanges(card, ticket, conversationId, attempt + 1) }, 150)
    } catch {
      if (!current()) return
      card.refreshError = '修改结果暂不可读取，任务和已有内容保留；请重试读取任务状态。'
      this.notify()
    }
  }
  private reply(card: CardRecord, runId: string) {
    return card.conversation?.messages.find(message => message.role === 'assistant' && message.runId === runId)?.text
  }
  private applySubmission(card: CardRecord, submission: ExecutionSubmissionRecord, run?: Pick<ExecutionRunRecord, 'runId' | 'status' | 'failure'> | null, notify = true) {
    const confirmed = card.unconfirmed?.submissionId === submission.submissionId
    const pending = card.sends.get(submission.submissionId)
    if (submission.state === 'starting' && pending?.request) card.unconfirmed = pending.request
    if ((confirmed || pending) && (submission.state === 'accepted' || submission.state === 'queued')) {
      // Match the displayed instruction, not the request decorated with selection context.
      // Draft updates replace the attachment array. A late ACK must leave newer input alone.
      const sent = card.entries.find(entry => entry.submissionId === submission.submissionId)
      if (sent && card.attachments === sent.attachments) {
        if (card.draft.trim() === sent.text) card.draft = ''
        card.attachments = []
      }
      if (card.target?.kind === 'course-instance' || card.target?.kind === 'course-surface'
        || submission.fileContext?.officeCard?.project) card.restrictToSelection = false
    }
    if (confirmed && submission.state !== 'starting') {
      card.unconfirmed = undefined
      card.error = ''
    }
    const state: ElementCardEntryState = submission.state === 'failed' ? 'failed' : submission.state === 'cancelled' ? 'cancelled'
      : submission.state === 'queued' || submission.state === 'starting' ? 'queued'
        : run ? RUN_STATE[run.status] ?? 'running' : 'running'
    const reply = run && this.reply(card, run.runId)
    this.patchEntry(card, submission.submissionId, {
      state, queuePausedReason: submission.queuePausedReason, ...(submission.runId ? { runId: submission.runId } : {}), ...(reply ? { reply } : {}),
      ...(submission.failure ? { failure: submission.failure.message } : run?.failure ? { failure: run.failure.message } : confirmed ? { failure: undefined } : {}),
    }, notify)
  }
  private patchEntry(card: CardRecord, submissionId: string, patch: Partial<ElementCardEntry>, notify = true) {
    card.entries = card.entries.map(entry => entry.submissionId === submissionId ? { ...entry, ...patch,
      ...(TERMINAL.has(entry.state) && patch.state && ['sending', 'queued', 'running'].includes(patch.state) ? { state: entry.state } : {}),
    } : entry)
    if (notify) this.notify()
  }
}

export const elementCards = new ElementCardController({
  execution: () => window.desktopAPI?.execution,
  settings: () => window.desktopAPI?.executionSettings,
  attachments: () => window.desktopAPI?.attachments,
  documents: () => window.desktopAPI?.documents,
  snapshot: documentId => workbenchSelection.prepare(documentId),
})
/** The open text cards, for the layer that floats them. */
export function useTextCards(): ElementCardView[] {
  useSyncExternalStore(elementCards.subscribe, elementCards.readVersion)
  return elementCards.texts()
}
export function useVisibleCards(): ElementCardView[] {
  useSyncExternalStore(elementCards.subscribe, elementCards.readVersion)
  return elementCards.visible(true)
}

export function useElementCard(key: string | null): AnyElementCardView | null {
  useSyncExternalStore(elementCards.subscribe, elementCards.readVersion)
  return key ? elementCards.view(key) : null
}
export function useActiveElementCards(): ElementCardView[] {
  useSyncExternalStore(elementCards.subscribe, elementCards.readVersion)
  return elementCards.active()
}
