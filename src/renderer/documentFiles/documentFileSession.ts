import type { DocumentFilePort, DocumentFileRef, DocumentFileVersion, OpenDocumentResult } from '../../shared/document/ports'
import type { AuthoringRecoveryClaim, DocumentFileObservation, DocumentHostAPI, SourceConflictRecovery } from '../../shared/workbench/desktop'
import { isSourceDocumentModel, type DocumentSnapshot } from '../../shared/workbench/document'
import { TextDriver } from '../../core/drivers/TextDriver'
import { markdownRefPath, markdownSnapshotDocument } from '../../shared/workbench/markdownFileAdapter'
import { DocumentAckUnknownError, DocumentBlockedInputError, DocumentProjection } from '../documents/DocumentProjection'
import { documentSourceEdits, mergedDocumentSource, planDocumentSourceMerge, planSourceEditMerge, type DocumentConflictHunk, type DocumentSourceMerge, type SourceEdit } from './documentSourceMerge'
import { documentRelativePathSchema } from '../../shared/document/resources'
import { markdownResourceReferences } from '../../shared/document/markdownResourceReferences'
import { fileResourceMime } from '../../shared/document/fileResourceMime'

type PendingAttachment = { relativePath: string; bytes: Uint8Array }
type SourceAnswer = SourceEdit & { id: string; remote: string }
type SourceCandidate = { revision: number; localSource: string; source?: string; restored?: { base: string; answers: SourceAnswer[] } }
type SourceConflictCandidate = { value: SourceConflictRecovery; records: AuthoringRecoveryClaim[] }
type SourceInputFailure = { operationId: string; outcome: 'rejected' | 'unknown' | 'unsubmitted'; source?: string }
type SourceInputRecovery = { baseSource: string; failures: SourceInputFailure[] }
const sourceInputRecoveryKind = 'source-input-v1'
const restoredAnswerKind = 'restored-source-v1'
function restoredAnswers(value: SourceConflictRecovery, base: string): SourceAnswer[] | undefined {
  if (!value.hunks.length || !value.conflictBaseline) return
  try {
    const data = JSON.parse(value.conflictBaseline)
    if (data?.kind !== restoredAnswerKind || !Array.isArray(data.ranges) || data.ranges.length !== value.hunks.length) return
    const answers: SourceAnswer[] = []
    for (const [index, { id, text }] of value.hunks.entries()) {
      // Older records stored only answers that exactly restored the original.
      const { from, to, remote, original = text } = data.ranges[index]
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to || to > base.length ||
        typeof remote !== 'string' || base.slice(from, to) !== original) return
      answers.push({ id, from, to, text, remote })
    }
    return answers
  } catch { return }
}

function compareSource(base: string, local: string, remote: string, choices: SourceAnswer[]) {
  const plan = planDocumentSourceMerge(base, local, remote, choices)
  // Returning to the original leaves no local diff. Keep this explicit answer
  // separate from the current disk comparison, which can change at every poll.
  const restored = choices.filter(answer => answer.text === base.slice(answer.from, answer.to))
  if (restored.length) {
    const compared = planSourceEditMerge(base, restored, plan.edits.filter(edit => edit.remoteOnly))
    plan.edits = [...plan.edits.filter(edit => !edit.remoteOnly), ...compared.edits.filter(edit => edit.remoteOnly)]
    plan.conflicts.push(...compared.conflicts)
    plan.conflicts.sort((a, b) => a.from - b.from)
  }
  for (const answer of choices) {
    const hunk = plan.conflicts.find(item => item.id === answer.id)
    if (hunk && hunk.local === answer.text && hunk.remote === answer.remote) hunk.resolution = hunk.local
  }
  return plan
}
function sourceInputRecord(value: SourceConflictRecovery): { source: string; failures: SourceInputFailure[] } | undefined {
  if (value.hunks.length !== 1 || value.hunks[0]?.id !== sourceInputRecoveryKind || !value.conflictBaseline) return
  try {
    const metadata: unknown = JSON.parse(value.conflictBaseline)
    if (!metadata || typeof metadata !== 'object' || (metadata as { kind?: unknown }).kind !== sourceInputRecoveryKind) return
    const failures = (metadata as { failures?: unknown }).failures
    if (!Array.isArray(failures) || failures.some(item => !item || typeof item.operationId !== 'string'
      || !['rejected', 'unknown', 'unsubmitted'].includes(item.outcome))) return
    return { source: value.hunks[0].text, failures }
  } catch { return }
}
const conflictBaseline = (plan: DocumentSourceMerge) => JSON.stringify(plan.conflicts.map(({ resolution: _resolution, ...hunk }) => hunk))
const sameConflictInput = (left: SourceConflictRecovery, right: SourceConflictRecovery) => left.source === right.source
  && left.diskVersion === right.diskVersion && left.conflictBaseline === right.conflictBaseline
  && left.hunks.length === right.hunks.length && left.hunks.every((hunk, index) => hunk.id === right.hunks[index]!.id && hunk.text === right.hunks[index]!.text)
let sessionEpoch = Date.now()
export interface RecoverableDocumentFilePort extends DocumentFilePort {
  /** Required by the production editor. Missing host is an error, never a local writer fallback. */
  documents?: DocumentHostAPI
  readRecovery?(ref: DocumentFileRef): Promise<{ source: string; expectedVersion: DocumentFileVersion | null; baseSource?: string; attachments?: PendingAttachment[] } | null>
  preserveDraft?(ref: DocumentFileRef, source: string, expectedVersion: DocumentFileVersion | null, attachments?: PendingAttachment[]): Promise<void>
  readResource?(ref: DocumentFileRef, relativePath: string): Promise<{ bytes: Uint8Array; mime: string; filename: string }>
}
export interface DocumentFileSessionState {
  source: string; disk: OpenDocumentResult | null; dirty: boolean; saving: boolean; composing: boolean
  autoSave: boolean
  /** Keep the user's choice of Save As across a cancelled retry, without storing a writable path. */
  saveAsFailure?: { attempt: number; message: string }
  closeSuspended: boolean
  error: string | null; conflict: OpenDocumentResult | 'deleted' | null; recovery: boolean
  conflictHunks: DocumentConflictHunk[]
  conflictDrafts: Record<string, string>
  retainedSourceConflicts: SourceConflictRecovery[]
  /** A manual draft can still refer to a previous disk version while the file changes again. */
  conflictOrigin?: 'session' | 'earlier-disk'
}
export function mergeDocumentSources(base: string, local: string, remote: string): string | null {
  const plan = planDocumentSourceMerge(base, local, remote)
  return plan.conflicts.length ? null : mergedDocumentSource(plan)
}

/** Apply only teacher edits made while History was in flight to its confirmed result. */
function rebaseHistorySource(base: string, local: string, confirmed: string): string | null {
  const teacher = documentSourceEdits(base, local)
  const history = documentSourceEdits(base, confirmed)
  const conflicts = (a: SourceEdit, b: SourceEdit) => {
    if (a.from === a.to) return b.from === b.to ? a.from === b.from : a.from > b.from && a.from < b.to
    if (b.from === b.to) return b.from >= a.from && b.from <= a.to
    return a.from < b.to && b.from < a.to
  }
  if (teacher.some(edit => history.some(change => conflicts(edit, change)))) return null
  const mapped = teacher.map(edit => {
    const shift = history.filter(change => change.to <= edit.from).reduce((sum, change) => sum + change.text.length - (change.to - change.from), 0)
    return { from: edit.from + shift, to: edit.to + shift, text: edit.text }
  })
  let result = confirmed
  for (const edit of mapped.reverse()) result = result.slice(0, edit.from) + edit.text + result.slice(edit.to)
  return result
}

/** View adapter only: canonical source, resources, receipt and History live in main. */
export class DocumentFileSession {
  readonly epoch = ++sessionEpoch
  private state: DocumentFileSessionState = { source: '', disk: null, dirty: false, saving: false, composing: false, autoSave: false, closeSuspended: false, error: null, conflict: null, recovery: false, conflictHunks: [], conflictDrafts: {}, retainedSourceConflicts: [] }
  private projection?: DocumentProjection
  private stopProjection?: () => void
  private timer?: ReturnType<typeof setTimeout>
  private watchTimer?: ReturnType<typeof setTimeout>
  private watchTask?: Promise<void>
  private watchGeneration = 0
  private pending?: Promise<boolean>
  private savingAs?: Promise<boolean>
  private historyTask?: Promise<void>
  private compositionResume?: Promise<void>
  private retainedSubmission?: Promise<void>
  private deferredHistoryInput = false
  private historyConflict = false
  private sourceInputRecovery?: SourceInputRecovery
  private sourceInputResolution?: Promise<boolean>
  private sessionConflictSource?: string
  private removedByHistory = new Set<string>()
  private disposed = false
  private get closeSuspended() { return this.state.closeSuspended }
  private closeTask?: Promise<boolean>
  private initialized = false
  private active = true
  private compositionWaiters: (() => void)[] = []
  private listeners = new Set<() => void>()
  private pendingAttachments = new Map<string, Uint8Array>()
  private conflictPlan: DocumentSourceMerge | null = null
  private observation?: DocumentFileObservation
  private diskSource: string | undefined
  private localSource = ''
  private sourceChangeHints?: { source: string; changes: Array<{ from: number; to: number; inserted: number }> }
  private conflictCandidate: SourceCandidate | null = null
  private conflictDraftTail: Promise<void> = Promise.resolve()
  private comparisonAck?: Promise<void>
  private sourceConflictCandidates: SourceConflictCandidate[] = []
  private deferredObservation?: DocumentFileObservation
  private saveCapture?: { documentId: string; epoch: string; revision: number; source: string }
  private hostSaving = false
  private lastEdit = 0
  private group?: { label: string; id: string }
  constructor(private currentRef: DocumentFileRef, private readonly port: RecoverableDocumentFilePort, private readonly existingDocumentId?: string) {}
  /** A task already holding a ref stays frozen; new tasks follow the host's current binding. */
  get ref(): DocumentFileRef { return this.currentRef }
  get documentId(): string | undefined { return this.projection?.documentId }
  get committedDocument(): DocumentSnapshot | undefined { return this.projection?.read().committed ?? undefined }
  private get documents(): DocumentHostAPI { if (!this.port.documents) throw new Error('主进程文档服务尚未连接'); return this.port.documents }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private update(patch: Partial<DocumentFileSessionState>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener() }
  private fail(error: unknown) { if (!this.disposed) this.update({ error: error instanceof Error ? error.message : String(error) }) }
  private project = () => {
    const view = this.projection?.read(), current = view?.committed
    if (this.disposed || !current || !isSourceDocumentModel(current.model)) return
    if (current.binding.kind === 'file'
      && markdownRefPath(this.currentRef).replace(/\\/g, '/') !== current.binding.path.replace(/\\/g, '/')) {
      this.currentRef = { kind: 'file', path: current.binding.path }
    }
    const shown = view.draft ?? current.model
    if (!isSourceDocumentModel(shown)) return
    // Main publishes saving=true in the same serialized step that freezes the save model.
    const finishedHostSave = this.hostSaving && !current.saving
    if (current.saving && !this.hostSaving) {
      this.saveCapture = { documentId: current.documentId, epoch: current.epoch, revision: current.revision, source: current.model.source }
      ++this.watchGeneration; clearTimeout(this.watchTimer); this.watchTimer = undefined
    }
    this.hostSaving = current.saving
    const keepInput = this.closeSuspended || this.state.composing || Boolean(this.conflictPlan) || this.deferredHistoryInput || Boolean(this.sourceInputRecovery)
    if (!keepInput) this.localSource = shown.source
    const disk = current.model.kind === 'markdown' ? markdownSnapshotDocument(this.ref, current)
      : { ref: this.ref, source: current.model.source, version: { contentVersion: String(current.revision), attachments: [] }, diagnostics: [] }
    this.update({ ...(!keepInput ? { source: shown.source } : {}), disk,
      dirty: current.dirty || Boolean(view.pending.length) || this.pendingAttachments.size > 0 || Boolean(this.sourceInputRecovery) || (keepInput && this.state.source !== current.model.source),
      saving: current.saving || Boolean(this.savingAs) || Boolean(this.pending), ...(view.error ? { error: view.error.message } : {}) })
    if (finishedHostSave) {
      if (!current.saveError) this.receiveSavedSource(current)
      this.poll()
    }
    this.schedule()
  }
  async open() {
    const documents = this.documents
    const changedWhileOpening = new Set<string>()
    const stopOpening = documents.subscribe(event => changedWhileOpening.add(event.type === 'changed' ? event.snapshot.documentId
      : event.type === 'state' || event.type === 'updated' ? event.head.documentId : event.documentId))
    try {
    const filename = markdownRefPath(this.ref).replace(/\\/g, '/')
    // Path equality here only finds recovery candidates; the host canonicalizes writer identity.
    const matches = (snapshot: Pick<DocumentSnapshot, 'binding'>) => snapshot.binding.kind === 'file' && snapshot.binding.path.replace(/\\/g, '/') === filename
    const existing = this.existingDocumentId ? await documents.read(this.existingDocumentId) : (await documents.list()).find(matches)
    const recovery = existing ? undefined : (documents.recoverySummaries ? await documents.recoverySummaries() : await documents.recoverable()).find(matches)
    const snapshot = existing ?? (recovery ? await documents.restore(recovery.documentId) : await documents.open(filename))
    const projection = await DocumentProjection.attach(documents, snapshot.documentId, snapshot.model.kind === 'text' ? new TextDriver() : undefined,
      changedWhileOpening.has(snapshot.documentId) ? undefined : snapshot)
    if (this.disposed) { projection.dispose(); return }
    this.projection = projection
    this.stopProjection = projection.subscribe(this.project)
    this.project()
    this.initialized = true
    this.update({ recovery: Boolean(recovery) })
    const auxiliary = await documents.readAuthoringDrafts(snapshot.documentId)
    if (this.disposed) return
    for (const value of auxiliary?.sourceConflicts ?? (auxiliary?.sourceConflict ? [auxiliary.sourceConflict] : [])) {
      const records = auxiliary?.recoveryRecords?.filter(record => record.kind === 'sourceConflict' && 'hunks' in record.value
        && record.value.documentId === value.documentId && record.value.epoch === value.epoch && sameConflictInput(record.value, value))
        .map(({ id, digest }) => ({ id, digest })) ?? []
      const existing = this.sourceConflictCandidates.find(candidate => sameConflictInput(candidate.value, value))
      if (existing) existing.records.push(...records)
      else this.sourceConflictCandidates.push({ value, records })
    }
    await this.restoreSourceInput()
    this.showRetainedSourceConflicts()
    if (snapshot.binding.kind === 'untitled') return
    // A new pristine open already observed disk and captured its resources. A
    // recovered/dirty session still needs the true saved source for merging.
    const current = this.committedDocument!
    const clean = !recovery && current.binding.kind === 'file' && !current.dirty && isSourceDocumentModel(current.model)
      ? { bindingVersion: current.binding.bindingVersion, version: current.binding.version, model: null, baseSource: current.model.source }
      : undefined
    const observation = clean && !existing
      ? clean
      : await documents.observeFile(snapshot.documentId, clean?.version)
    this.diskSource = observation.baseSource ?? (clean && clean.version === observation.version
      ? clean.baseSource
      : snapshot.binding.kind === 'file' && observation.version === snapshot.binding.version && observation.model && isSourceDocumentModel(observation.model)
        ? observation.model.source : undefined)
    await this.restoreAnswers(current)
    await this.observe(observation)
    await this.restoreConflictDrafts()
    this.poll()
    } finally { stopOpening() }
  }
  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    clearTimeout(this.watchTimer); this.watchTimer = undefined
    if (!active || this.disposed || !this.initialized || !this.projection || this.watchTask) return
    const binding = this.committedDocument?.binding
    if (binding?.kind !== 'file') return
    // Always check disk on return. Reuse only the accepted baseline already held
    // by this view, never a pending external change or an incomplete recovery.
    const known = this.diskSource !== undefined && this.observation?.bindingVersion === binding.bindingVersion
      && this.observation.version === binding.version && !this.observation.dependenciesChanged ? binding : undefined
    const generation = this.watchGeneration
    const task = this.documents.observeFile(this.projection.documentId, known?.version, known?.bindingVersion)
      .then(observation => this.observe(observation, generation)).catch(error => {
        if (generation === this.watchGeneration) this.fail(error)
      })
    this.watchTask = task
    void task.finally(() => { if (this.watchTask === task) this.watchTask = undefined; this.poll() })
  }
  private poll() {
    if (!this.active || this.disposed || this.closeSuspended || this.closeTask || this.savingAs || this.pending || this.hostSaving || this.watchTimer || this.watchTask || !this.projection || this.committedDocument?.binding.kind !== 'file') return
    const generation = this.watchGeneration
    this.watchTimer = setTimeout(async () => {
      this.watchTimer = undefined
      if (generation !== this.watchGeneration || this.disposed || this.savingAs || !this.projection) return
      const task = (async () => {
        const committed = this.committedDocument
        // An observed external version may still be waiting for composition or
        // conflict resolution. Only the accepted binding is an omission base.
        const knownVersion = committed?.binding.kind === 'file' ? committed.binding.version : undefined
        try { await this.observe(await this.documents.observeFile(this.projection!.documentId, knownVersion), generation) }
        catch (error) { if (generation === this.watchGeneration && !this.savingAs) this.fail(error) }
      })()
      this.watchTask = task
      void task.finally(() => {
        if (this.watchTask === task) this.watchTask = undefined
        if (generation === this.watchGeneration) this.poll()
      })
    }, 1000)
  }
  private async submit(source: string, historyGroup?: string, resolvedInput = false): Promise<unknown> {
    if (this.disposed || this.closeSuspended) return Promise.reject(new Error('文档输入已停止'))
    const projection = this.projection
    if (!projection) return Promise.reject(new Error('文档尚未连接'))
    if (projection.read().error?.kind === 'disconnected' && !projection.read().pending.length) {
      const current = projection.read().committed?.model
      if (!this.sourceInputRecovery && current && isSourceDocumentModel(current) && source !== current.source) {
        this.sourceInputRecovery = { baseSource: current.source, failures: [] }
        void this.persistConflictDrafts().catch(error => this.fail(error))
      }
    }
    if (this.sourceInputRecovery && !resolvedInput) {
      if (!await this.resolveSourceInput()) throw new Error(this.state.error ?? '原输入结果仍待核实，后续输入已保留')
      if (this.state.conflictHunks.length) throw new Error('这处正文有同时修改，请选择对应内容；原输入已保留')
      source = this.localSource
    }
    if (projection.read().error?.kind === 'disconnected' && !projection.read().pending.length)
      await projection.recoverConnectionIfIdle()
    const references = this.removedByHistory.size ? markdownResourceReferences(source) : []
    const missing = [...this.removedByHistory].find(path => references.includes(path) && !this.pendingAttachments.has(path))
    if (missing) {
      const current = projection.read().committed?.model
      if (!this.sourceInputRecovery && current && isSourceDocumentModel(current) && source !== current.source) {
        this.sourceInputRecovery = { baseSource: current.source, failures: [] }
        void this.persistConflictDrafts().catch(error => this.fail(error))
      }
      return Promise.reject(new Error(`撤销已移除素材 ${missing}，请移除对应引用或重新添加素材后继续`))
    }
    const view = projection.read(), model = view.draft ?? view.committed!.model
    const baseSource = isSourceDocumentModel(view.committed!.model) ? view.committed!.model.source : this.state.source
    const resources = structuredClone(model.resources)
    const attachments = [...this.pendingAttachments]
    for (const [relative, bytes] of attachments) resources.assets[relative] = new Uint8Array(bytes)
    const hints = this.sourceChangeHints
    try {
      const receipt = await projection.edit({ type: 'markdown.replace', source, resources }, { historyGroup,
        ...(hints?.source === source ? { sourceChangeHints: hints.changes } : {}) })
      if ('message' in receipt) {
        this.retainSourceInput(baseSource, { operationId: receipt.operationId, outcome: 'rejected', source })
        throw new Error(receipt.message)
      }
      if (this.sourceChangeHints === hints) this.sourceChangeHints = undefined
      for (const [relative, bytes] of attachments) if (this.pendingAttachments.get(relative) === bytes) this.pendingAttachments.delete(relative)
      if (this.removedByHistory.size) this.removedByHistory.clear()
      this.historyConflict = false
      if (this.sourceInputRecovery && !this.sourceInputRecovery.failures.length && source === this.localSource) {
        this.sourceInputRecovery = undefined
        this.sessionConflictSource = undefined
        void this.persistConflictDrafts().catch(error => this.fail(error))
        if (this.deferredObservation) {
          const observation = this.deferredObservation; this.deferredObservation = undefined
          queueMicrotask(() => { void this.observe(observation).catch(error => this.fail(error)) })
        }
      }
      this.project()
      return receipt
    } catch (error) {
      if (error instanceof DocumentAckUnknownError || error instanceof DocumentBlockedInputError)
        this.retainSourceInput(baseSource, { operationId: error.operationId,
          outcome: error instanceof DocumentBlockedInputError ? 'unsubmitted' : 'unknown', source })
      else if (!this.sourceInputRecovery && this.localSource !== baseSource) {
        this.sourceInputRecovery = { baseSource, failures: [] }
        void this.persistConflictDrafts().catch(reason => this.fail(reason))
      }
      throw error
    }
  }
  private retainSourceInput(baseSource: string, failure: SourceInputFailure): void {
    const recovery = this.sourceInputRecovery ??= { baseSource, failures: [] }
    if (!recovery.failures.some(value => value.operationId === failure.operationId)) recovery.failures.push(failure)
    this.update({ dirty: true })
    void this.persistConflictDrafts().catch(error => this.fail(error))
    // The visible source is already owned here. Release a definite failed
    // proposal now, rather than leaving an orphaned queue item until restart.
    void this.resolveSourceInput().catch(error => this.fail(error))
  }
  private async resolveSourceInput(): Promise<boolean> {
    if (this.sourceInputResolution) return this.sourceInputResolution
    const recovery = this.sourceInputRecovery, projection = this.projection
    if (!recovery || !projection) return true
    const work = (async () => {
      for (const failure of [...recovery.failures]) {
        if (failure.outcome === 'unknown') {
          const outcome = await projection.queryInputResolution(failure.operationId)
          if (outcome.status === 'pending' || outcome.status === 'missing') return false
          if (outcome.status === 'settled' && 'revision' in outcome.result) {
            if (failure.source !== undefined) recovery.baseSource = failure.source
            recovery.failures = recovery.failures.filter(value => value !== failure)
            continue
          }
          failure.outcome = outcome.status === 'unsubmitted' ? 'unsubmitted' : 'rejected'
        }
        if (failure.outcome === 'unsubmitted') await projection.releaseUnsubmittedOperation(failure.operationId)
        else await projection.releaseRejectedOperation(failure.operationId)
        recovery.failures = recovery.failures.filter(value => value !== failure)
      }
      if (recovery.failures.length) return false
      const current = await projection.drain()
      if (this.disposed || this.closeSuspended || this.sourceInputRecovery !== recovery || !isSourceDocumentModel(current.model)) return false
      if (this.sessionConflictSource !== undefined && this.state.conflictHunks.length) return true
      const plan = planDocumentSourceMerge(recovery.baseSource, this.localSource, current.model.source)
      if (plan.conflicts.length) {
        this.conflictPlan = plan
        this.sessionConflictSource = current.model.source
        this.update({ conflict: { ref: this.ref, source: current.model.source,
          version: { contentVersion: String(current.revision), attachments: [] }, diagnostics: [] },
          conflictOrigin: 'session', conflictHunks: plan.conflicts, source: mergedDocumentSource(plan), dirty: true,
          error: '这处正文同时有其他修改，请选择要保留的内容；本次输入已保留。' })
      } else {
        this.localSource = mergedDocumentSource(plan)
        recovery.baseSource = current.model.source
        if (this.localSource === current.model.source) this.sourceInputRecovery = undefined
        this.update({ source: this.localSource, dirty: current.dirty || Boolean(this.sourceInputRecovery), error: null })
      }
      await this.persistConflictDrafts()
      return true
    })()
    this.sourceInputResolution = work
    try { return await work } finally { if (this.sourceInputResolution === work) this.sourceInputResolution = undefined }
  }
  private submitVisible(source: string, historyGroup?: string): void {
    if (this.disposed || this.closeSuspended) return
    const request = this.submit(source, historyGroup)
    if (this.deferredHistoryInput) {
      const retained = request.then(() => {
        if (this.state.source === source) { this.deferredHistoryInput = false; this.project() }
      })
      const tracked = retained.finally(() => { if (this.retainedSubmission === tracked) this.retainedSubmission = undefined })
      this.retainedSubmission = tracked
      void this.retainedSubmission.catch(error => this.fail(error))
    } else void request.catch(error => this.fail(error))
  }
  edit(source: string, historyGroup?: string, sourceChangeHints?: Array<{ from: number; to: number; inserted: number }>) {
    if (!this.initialized || this.disposed || this.closeSuspended || this.state.conflictHunks.length || source === this.state.source) return
    this.sourceChangeHints = sourceChangeHints ? { source, changes: structuredClone(sourceChangeHints) } : undefined

    if (historyGroup) {
      if (this.group?.label !== historyGroup || Date.now() - this.lastEdit > 800) this.group = { label: historyGroup, id: crypto.randomUUID() }
    } else this.group = undefined
    this.lastEdit = Date.now()
    this.localSource = source
    this.update({ source, dirty: true, error: null })
    if (this.sourceInputRecovery) void this.persistConflictDrafts().catch(error => this.fail(error))
    if (this.historyTask) this.deferredHistoryInput = true
    else if (!this.state.composing) this.submitVisible(source, this.group?.id)
    this.schedule()
  }
  prepareAttachments(attachments: PendingAttachment[]) {
    if (this.disposed || this.closeSuspended) throw new Error('文档输入已停止')
    const model = this.projection?.read().draft ?? this.projection?.read().committed?.model
    for (const attachment of attachments) {
      documentRelativePathSchema.parse(attachment.relativePath)
      const existing = model?.resources.assets[attachment.relativePath]
      if (existing && (existing.length !== attachment.bytes.length || existing.some((value, index) => value !== attachment.bytes[index]))) throw new Error('附件路径已被其他内容使用')
      this.pendingAttachments.set(attachment.relativePath, new Uint8Array(attachment.bytes))
    }
    if (this.historyTask) this.deferredHistoryInput = true
    this.update({ dirty: true })
  }
  async readResource(relativePath: string) {
    documentRelativePathSchema.parse(relativePath)
    const model = this.projection?.read().draft ?? this.projection?.read().committed?.model
    let bytes = this.pendingAttachments.get(relativePath) ?? model?.resources.assets[relativePath]
    if (!bytes && model) for (const [directory, files] of Object.entries(model.resources.components)) if (relativePath.startsWith(`${directory}/`)) bytes = files[relativePath.slice(directory.length + 1)]
    if (!bytes && this.port.readResource) {
      try { return await this.port.readResource(this.ref, relativePath) }
      catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
    }
    if (!bytes) throw new Error('当前文档未包含该素材')
    const filename = relativePath.split('/').pop()!
    return { bytes: new Uint8Array(bytes), filename, mime: fileResourceMime(filename) }
  }
  setComposing(composing: boolean) {
    // During a comparison the body is inert. Composition belongs to the
    // manual merge field, whose input is already owned by setConflictDraft.
    if (this.disposed || this.state.composing === composing || (composing && this.state.conflictHunks.length)) return
    if (this.closeSuspended && composing) return
    this.update({ composing })
    if (composing) clearTimeout(this.timer)
    else {
      if (!this.closeSuspended) {
        if (this.historyTask) this.deferredHistoryInput = true
        else this.submitVisible(this.localSource, this.group?.id)
      }
      for (const resolve of this.compositionWaiters.splice(0)) resolve()
      if (this.observation && !this.closeSuspended) {
        const observation = this.observation
        const resume = this.projection!.drain().then(() => this.observe(observation)).catch(error => this.fail(error))
        this.compositionResume = resume
        void resume.finally(() => { if (this.compositionResume === resume) this.compositionResume = undefined })
      }
      this.schedule()
    }
  }
  private schedule() {
    clearTimeout(this.timer)
    if (this.disposed || this.closeSuspended || this.pending || this.state.saving || this.state.error || this.state.saveAsFailure || !this.state.autoSave) return
    if (!this.savingAs && this.committedDocument?.binding.kind === 'file' && this.state.dirty && !this.state.composing && !this.state.conflict && !this.state.recovery) this.timer = setTimeout(() => { if (this.state.autoSave && !this.closeSuspended && this.committedDocument?.binding.kind === 'file') void this.flush() }, 800)
  }
  setAutoSave(autoSave: boolean) {
    if (this.disposed || this.closeSuspended) return
    this.update({ autoSave })
    this.schedule()
  }
  /** Stop new input until Main closes the document or cancels the attempt. */
  suspendForClose() {
    if (this.disposed || this.closeSuspended) return
    this.update({ closeSuspended: true })
    this.projection?.suspendForClose()
    ++this.watchGeneration
    clearTimeout(this.timer); clearTimeout(this.watchTimer)
    this.watchTimer = undefined
    for (const resolve of this.compositionWaiters.splice(0)) resolve()
  }
  resumeAfterCloseCancelled() {
    if (this.disposed || !this.closeSuspended) return
    this.update({ closeSuspended: false })
    this.projection?.resumeAfterCloseCancelled()
    if (!this.state.composing && !this.state.conflictHunks.length) {
      if (this.historyTask) this.deferredHistoryInput = true
      else this.submitVisible(this.state.source, this.group?.id)
    }
    this.poll(); this.schedule()
  }
  /** Confirm pending human input without forcing a file save before an AI task. */
  async drain(skipHistoryTask = false): Promise<boolean> {
    return this.confirmInput(true, skipHistoryTask)
  }
  private async confirmInput(readCurrent: boolean, skipHistoryTask = false): Promise<boolean> {
    if (this.disposed || this.closeSuspended) return false
    if (this.state.composing) await new Promise<void>(resolve => this.compositionWaiters.push(resolve))
    if (this.disposed || this.closeSuspended || !this.projection) return false
    try {
      if (this.historyTask && !skipHistoryTask) await this.historyTask
      if (this.compositionResume) await this.compositionResume
      if (this.sourceInputRecovery) {
        if (!await this.resolveSourceInput() || this.state.conflictHunks.length) return false
        if (this.sourceInputRecovery) await this.submit(this.localSource, this.group?.id, true)
      }
      for (;;) {
        if (this.retainedSubmission) await this.retainedSubmission
        if (this.disposed || this.closeSuspended) return false
        if (this.deferredHistoryInput) {
          if (!skipHistoryTask || this.historyConflict) throw new Error('撤销未确认，在途输入已保留，请确认后继续')
          const source = this.state.source
          this.deferredHistoryInput = false
          try { await this.submit(source, this.group?.id) }
          catch (error) { this.deferredHistoryInput = true; throw error }
        } else if (this.pendingAttachments.size) await this.submit(this.state.source, this.group?.id)
        if (readCurrent) await this.projection.synchronize()
        else await this.projection.flushInput()
        if (!skipHistoryTask || !this.deferredHistoryInput) break
      }
      this.project()
      return !this.disposed && !this.closeSuspended && !this.state.conflict && !this.state.recovery
    } catch (error) { this.fail(error); return false }
  }
  flush(): Promise<boolean> {
    if (this.disposed || this.closeSuspended) return Promise.resolve(false)
    const previous = this.savingAs ?? this.pending
    if (previous) return previous.then(saved => saved && this.state.dirty ? this.flush() : saved && !this.state.error)
    clearTimeout(this.timer)
    clearTimeout(this.watchTimer); this.watchTimer = undefined
    ++this.watchGeneration
    const priorWatch = this.watchTask
    const operation = Promise.resolve().then(async () => {
      if (priorWatch) await priorWatch
      if (!await this.drain()) return false
      if (!this.state.dirty) return true
      this.update({ saving: true, error: null, saveAsFailure: undefined })
      try {
        this.saveCapture = undefined
        const current = this.committedDocument!
        const untitled = current.binding.kind === 'untitled'
        const saved = untitled ? await this.documents.saveWithDialog(current.documentId)
          : this.documents.saveKnownRevision ? await this.documents.saveKnownRevision(current.documentId, current.epoch, current.revision)
          : await this.documents.save(current.documentId)
        if (!saved) return false
        this.receiveSavedSource('model' in saved ? saved : { ...saved, model: current.model })
        if (untitled) this.poll()
        this.project()
        const disk = await this.documents.observeFile(this.projection!.documentId,
          saved.binding.kind === 'file' ? saved.binding.version : undefined)
        await this.observe(disk)
        this.schedule()
        return true
      } catch (error) {
        this.fail(error)
        try { await this.observe(await this.documents.observeFile(this.projection!.documentId)) } catch { /* Original save error remains visible. */ }
        return false
      }
    }).finally(() => {
      if (this.pending === operation) this.pending = undefined
      if (!this.disposed) { this.project(); this.poll() }
    })
    this.pending = operation
    return operation
  }
  /** Save the confirmed visible draft at a user-chosen location, even when the
   * old disk binding is unavailable. The host alone changes binding identity. */
  saveAs(): Promise<boolean> {
    if (this.disposed || this.closeSuspended) return Promise.resolve(false)
    if (this.savingAs) return this.savingAs
    if (this.state.conflictHunks.length) {
      this.fail(new Error('请先完成每处冲突选择，再另存当前稿。'))
      return Promise.resolve(false)
    }
    clearTimeout(this.timer); clearTimeout(this.watchTimer)
    this.watchTimer = undefined
    ++this.watchGeneration
    const priorWatch = this.watchTask
    const operation = Promise.resolve().then(async () => {
      if (priorWatch) await priorWatch
      if (this.pending) await this.pending
      if (this.disposed || !await this.preserveDraft()) return false
      this.saveCapture = undefined
      const saved = await this.documents.saveWithDialog(this.projection!.documentId, true).catch(error => {
        const message = error instanceof Error ? error.message : String(error)
        if (!this.disposed) this.update({ error: message, saveAsFailure: { attempt: (this.state.saveAsFailure?.attempt ?? 0) + 1, message } })
        return null
      })
      if (!saved) return false
      this.receiveSavedSource(saved)
      this.clearDiskComparison()
      this.observation = undefined
      this.update({ conflict: null, conflictHunks: [], recovery: false, error: null })
      await this.projection!.drain()
      this.project()
      const disk = await this.documents.observeFile(this.projection!.documentId)
      if (saved.binding.kind === 'file' && disk.version === saved.binding.version) {
        if (disk.model && isSourceDocumentModel(disk.model)) this.diskSource = disk.model.source
        this.observation = disk
      }
      return true
    }).catch(error => { this.fail(error); return false }).finally(() => {
      this.savingAs = undefined
      if (!this.disposed) { this.update({ saving: false }); this.poll(); this.schedule() }
    })
    this.savingAs = operation
    this.update({ saving: true })
    return operation
  }
  private async navigateHistory(action: 'undo' | 'undoLatestAgent' | 'redo') {
    if (this.disposed || this.closeSuspended) return
    if (this.historyTask) return this.historyTask
    const task = this.performHistory(action)
    this.historyTask = task
    try { await task }
    finally { if (this.historyTask === task) this.historyTask = undefined }
  }
  private async performHistory(action: 'undo' | 'undoLatestAgent' | 'redo') {
    try {
      if (!await this.drain(true)) return
      const projection = this.projection!
      const startingModel = projection.read().committed?.model
      let baseSource = startingModel && isSourceDocumentModel(startingModel) ? startingModel.source : this.state.source
      const result = await projection[action]()
      if ('message' in result) throw new Error(result.message)
      if (this.state.composing) await new Promise<void>(resolve => this.compositionWaiters.push(resolve))
      if (this.disposed || this.closeSuspended) return
      while (this.deferredHistoryInput) {
        const current = projection.read().committed?.model
        if (!current || !isSourceDocumentModel(current)) throw new Error('文档格式已改变，在途输入已保留')
        const source = rebaseHistorySource(baseSource, this.state.source, current.source)
        if (source === null) {
          this.historyConflict = true
          if (startingModel?.kind === 'markdown') this.removedByHistory = new Set(Object.keys(startingModel.resources.assets).filter(path => !current.resources.assets[path]))
          throw new Error('撤销与在途输入发生重叠；草稿已保留，请检查后继续编辑')
        }
        this.update({ source })
        this.deferredHistoryInput = false
        try { await this.submit(source, this.group?.id); baseSource = source }
        catch (error) { this.deferredHistoryInput = true; throw error }
      }
      this.project(); this.schedule()
    } catch (error) { this.fail(error) }
  }
  undo() { return this.navigateHistory('undo') }
  undoLatestAgent() { return this.navigateHistory('undoLatestAgent') }
  redo() { return this.navigateHistory('redo') }
  private receiveSavedSource(saved: DocumentSnapshot) {
    if (!isSourceDocumentModel(saved.model)) return
    if (this.state.saveAsFailure) this.update({ saveAsFailure: undefined, error: this.state.error === this.state.saveAsFailure.message ? null : this.state.error })
    const capture = this.saveCapture
    if (!saved.dirty) this.diskSource = saved.model.source
    else if (capture?.documentId === saved.documentId && capture.epoch === saved.epoch) this.diskSource = capture.source
    this.observation = undefined
  }
  private clearDiskComparison() {
    const claimed = this.conflictCandidate?.restored
    this.conflictPlan = null
    this.conflictCandidate = null
    // Disk convergence and Save As can finish the comparison without another
    // click in the conflict panel. Retire its answer from recovery as well.
    if (claimed && !Object.keys(this.state.conflictDrafts).length)
      void this.persistConflictDrafts().catch(error => this.fail(error))
  }
  private showMerge(local: SourceCandidate, observation: DocumentFileObservation) {
    if (!observation.model || !isSourceDocumentModel(observation.model)) throw new Error('磁盘文件格式已改变')
    const disk: OpenDocumentResult = { ref: this.ref, source: observation.model.source, version: { contentVersion: observation.version!, attachments: [] }, diagnostics: [] }
    // Compare an accepted answer as one range, even when the author only
    // kept part of a longer replacement. A new edit there needs a fresh choice.
    const kept = this.conflictCandidate?.restored
    const restored = kept?.base === this.diskSource ? kept : undefined
    const plan = compareSource(this.diskSource!, local.localSource, disk.source, restored?.answers ?? [])
    this.conflictPlan = plan
    this.conflictCandidate = { ...local, restored }
    this.update({ conflict: disk, conflictHunks: plan.conflicts.filter(hunk => hunk.resolution === null), source: mergedDocumentSource(plan), dirty: true })
    return plan
  }
  private showRetainedSourceConflicts() {
    this.update({ retainedSourceConflicts: this.sourceConflictCandidates.map(candidate => candidate.value),
      ...(this.sourceConflictCandidates.length ? { error: '手动合并恢复稿尚未匹配当前源文、磁盘版本及冲突基线，原文已保留，请比较后继续。' } : {}) })
  }
  private async restoreAnswers(current: DocumentSnapshot) {
    const base = this.diskSource
    if (base === undefined || current.binding.kind !== 'file' || !isSourceDocumentModel(current.model)) return
    const version = current.binding.version, source = current.model.source
    const matches = this.sourceConflictCandidates.flatMap(candidate => {
      const { value } = candidate
      if (value.source !== source || value.diskVersion !== version) return []
      const answers = restoredAnswers(value, base)
      return answers ? [{ candidate, answers }] : []
    })
    if (matches.length !== 1 || this.disposed) return
    const { candidate, answers } = matches[0]!
    if (candidate.records.length) await this.documents.claimAuthoringDrafts?.(current.documentId, current.epoch, candidate.records)
    this.conflictCandidate = { revision: current.revision, localSource: source, restored: { base, answers } }
    this.sourceConflictCandidates = this.sourceConflictCandidates.filter(value => value !== candidate)
    this.showRetainedSourceConflicts()
    if (!this.sourceConflictCandidates.length) this.update({ error: null })
  }
  private async restoreSourceInput(): Promise<void> {
    const current = this.committedDocument
    if (!current || !isSourceDocumentModel(current.model)) return
    const eligible = this.sourceConflictCandidates.flatMap(candidate => {
      const input = sourceInputRecord(candidate.value)
      return input ? [{ candidate, input }] : []
    })
    if (eligible.length !== 1) return
    const { candidate, input } = eligible[0]!
    // A cold view cannot own an old envelope. Query its original receipt; an
    // unresolved old input stays available in the existing retained-raw panel.
    for (const failure of input.failures) if (failure.outcome === 'unknown') {
      let receipt
      try { receipt = await this.documents.lookup(current.documentId, failure.operationId) }
      catch { return } // Retained raw remains visible; an unavailable lookup does not reject the file.
      if (!receipt) return
    }
    this.sourceInputRecovery = { baseSource: candidate.value.source, failures: [] }
    this.localSource = input.source
    this.update({ source: input.source, dirty: true })
    if (candidate.records.length) await this.documents.claimAuthoringDrafts?.(current.documentId, current.epoch, candidate.records)
    this.sourceConflictCandidates = this.sourceConflictCandidates.filter(value => value !== candidate)
    await this.resolveSourceInput()
  }
  private async restoreConflictDrafts(): Promise<void> {
    const current = this.committedDocument, plan = this.conflictPlan
    if (!current || !plan || !this.observation || !this.sourceConflictCandidates.length) return
    const eligible = this.sourceConflictCandidates.filter(({ value }) => value.source === this.state.source
      && value.diskVersion === this.observation!.version && value.conflictBaseline === conflictBaseline(plan)
      && value.hunks.every(hunk => plan.conflicts.some(currentHunk => currentHunk.id === hunk.id && currentHunk.resolution === null)))
    if (eligible.length !== 1) {
      if (eligible.length > 1) this.update({ error: '同一冲突有多份不同的手动合并恢复稿，原文均已保留，请比较后继续。' })
      return
    }
    const adopted = eligible[0]!
    if (Object.entries(this.state.conflictDrafts).some(([id, text]) => !adopted.value.hunks.some(hunk => hunk.id === id && hunk.text === text))) {
      this.update({ error: '当前已有不同的手动合并输入，恢复原文已保留，请比较后继续。' }); return
    }
    this.update({ conflictDrafts: Object.fromEntries(adopted.value.hunks.map(hunk => [hunk.id, hunk.text])), recovery: true })
    // Claim durably copies the selected raw into the current owner before consuming its old owner.
    // Publish remapped input afterwards so the exact claim identity remains available until that ACK.
    if (this.disposed || this.committedDocument?.epoch !== current.epoch) return
    if (adopted.records.length) await this.documents.claimAuthoringDrafts?.(current.documentId, current.epoch, adopted.records)
    this.sourceConflictCandidates = this.sourceConflictCandidates.filter(candidate => candidate !== adopted)
    await this.persistConflictDrafts()
    this.showRetainedSourceConflicts()
    if (!this.sourceConflictCandidates.length) this.update({ error: null })
  }
  private acceptedDisk(observation: DocumentFileObservation, current: DocumentSnapshot) {
    if (current.binding.kind !== 'file' || observation.version !== current.binding.version || observation.dependenciesChanged) return false
    if (observation.model && isSourceDocumentModel(observation.model)) this.diskSource = observation.model.source
    this.observation = observation
    if (!this.sourceInputRecovery && (this.conflictPlan || this.conflictCandidate?.restored || (observation.version !== null && this.state.conflict === 'deleted'))) {
      this.deferredObservation = undefined
      this.clearDiskComparison()
      this.update({ conflict: null, conflictHunks: [], conflictOrigin: undefined })
      this.project()
    }
    return true
  }
  private async observe(observation: DocumentFileObservation, generation = this.watchGeneration) {
    // Publish a disk version and its comparison together, between answers.
    while (this.comparisonAck) await this.comparisonAck.catch(() => undefined)
    const ack = this.compareDisk(observation, generation)
    this.comparisonAck = ack
    try { await ack } finally { this.comparisonAck = undefined }
  }
  private async compareDisk(observation: DocumentFileObservation, generation: number) {
    if (this.disposed || this.closeSuspended || this.savingAs || generation !== this.watchGeneration || !this.projection) return
    const current = this.projection.read().committed!
    // A disk publication preceding its own ACK is still owned by this save.
    if (current.saving) return
    if (current.binding.kind !== 'file' || observation.bindingVersion !== current.binding.bindingVersion) return
    if (this.conflictPlan && !this.sourceInputRecovery && Object.keys(this.state.conflictDrafts).length) {
      // Keep the comparison that the author is typing against. This includes a
      // return to the saved version, whose unchanged model the host may omit.
      this.deferredObservation = this.observation?.version === observation.version ? undefined : observation
      const conflictOrigin = this.deferredObservation ? 'earlier-disk' : undefined
      if (this.state.conflictOrigin !== conflictOrigin) this.update({ conflictOrigin })
      return
    }
    if (this.acceptedDisk(observation, current)) return
    if (this.sourceInputRecovery) { this.deferredObservation = observation; return }
    this.deferredObservation = undefined
    if (this.state.conflictOrigin === 'earlier-disk') this.update({ conflictOrigin: undefined })
    // A background reconciliation can advance the saved baseline without
    // saving or changing the local draft. Compare against the host's pair.
    const base = observation.baseSource ?? this.diskSource
    if (this.observation?.version === observation.version && this.state.conflict && this.diskSource === base) return
    if (!observation.model || this.state.composing) {
      this.diskSource = base
      this.observation = observation
      if (!observation.model) { this.conflictPlan = null; this.update({ conflict: 'deleted', dirty: true, conflictHunks: [] }) }
      return // Reconcile the final IME source, never a partial buffer.
    }
    if (!isSourceDocumentModel(observation.model) || observation.model.kind !== current.model.kind) throw new Error('磁盘文件格式已改变')
    const live = await this.projection.drain()
    if (this.disposed || this.closeSuspended || this.savingAs || generation !== this.watchGeneration) return
    if (live.binding.kind !== 'file' || live.binding.bindingVersion !== observation.bindingVersion) return
    // Keeping the local draft advances the disk version without a new edit.
    if (this.acceptedDisk(observation, live)) return
    if (!isSourceDocumentModel(live.model)) throw new Error('文档格式已改变')
    this.diskSource = base
    this.observation = observation
    const candidate = { revision: live.revision, localSource: this.state.composing ? this.localSource : live.model.source }
    if (!live.dirty && !this.state.composing) { await this.reconcile('disk', candidate, observation, generation); return }
    if (this.diskSource === undefined) {
      this.conflictCandidate = candidate
      this.update({ conflict: { ref: this.ref, source: observation.model.source, version: { contentVersion: observation.version!, attachments: [] }, diagnostics: [] },
        conflictHunks: [], error: '无法取得原保存基线；当前稿和磁盘稿均已保留，请比较完整正文后选择。', dirty: true })
      return
    }
    const plan = this.showMerge(candidate, observation)
    await this.restoreConflictDrafts()
    if (!plan.conflicts.some(hunk => hunk.resolution === null) && !this.state.composing) { await this.reconcile('local', { ...candidate, source: mergedDocumentSource(plan) }, observation, generation); this.schedule() }
  }
  private async reconcile(choice: 'disk' | 'local', candidate: SourceCandidate, observation = this.observation, generation?: number): Promise<boolean> {
    if (!this.projection || !observation) throw new Error('请先重新读取磁盘版本')
    const current = await this.projection.drain()
    if (this.disposed || this.closeSuspended || this.savingAs || (generation !== undefined && generation !== this.watchGeneration)) return false
    if (current.binding.kind !== 'file' || current.binding.bindingVersion !== observation.bindingVersion) throw new Error('文件位置已改变，请重新读取')
    if (generation !== undefined && this.acceptedDisk(observation, current)) return false
    if (!isSourceDocumentModel(current.model)) throw new Error('文档格式已改变')
    let source = candidate.source
    if (current.revision !== candidate.revision) {
      const selected = choice === 'disk' && observation.model && isSourceDocumentModel(observation.model) ? observation.model.source : source
      const rebased = selected === undefined ? null : rebaseHistorySource(candidate.localSource, current.model.source, selected)
      if (rebased === null) {
        const plan = this.showMerge({ revision: current.revision, localSource: current.model.source }, observation)
        if (plan.conflicts.some(hunk => hunk.resolution === null)) return false
        source = mergedDocumentSource(plan)
      } else source = rebased
      choice = 'local'
    }
    await this.documents.reconcileFile({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      bindingVersion: observation.bindingVersion, version: observation.version, choice, ...(source === undefined ? {} : { source }) })
    this.clearDiskComparison()
    this.diskSource = observation.model && isSourceDocumentModel(observation.model) ? observation.model.source : ''
    this.update({ conflict: null, conflictHunks: [], recovery: false, error: null })
    await this.projection.drain()
    this.project()
    return true
  }
  async resolveConflict(choice: 'disk' | 'local' | 'recovery') {
    if (this.state.conflictHunks.length) return
    const current = this.projection?.read().committed
    if (!current || !isSourceDocumentModel(current.model)) return
    if (this.state.conflictOrigin === 'session') {
      if (choice === 'disk') {
        this.sourceInputRecovery = undefined; this.sessionConflictSource = undefined; this.conflictPlan = null
        this.localSource = current.model.source
        this.update({ source: current.model.source, conflict: null, conflictOrigin: undefined, conflictHunks: [], error: null })
        await this.persistConflictDrafts(); this.project()
      } else await this.applySessionConflict(this.state.source)
      return
    }
    const candidate = this.conflictCandidate ?? { revision: current.revision, localSource: current.model.source }
    try { if (await this.reconcile(choice === 'disk' ? 'disk' : 'local', { ...candidate, ...(choice === 'disk' ? {} : { source: this.state.source }) }) && choice !== 'disk') await this.flush() }
    catch (error) { this.fail(error) }
  }
  async resolveConflictHunk(id: string, choice: 'local' | 'remote', customText?: string) {
    const selected = this.state.conflictHunks.find(item => item.id === id)
    if (!selected || selected.resolution !== null) return
    // A queued click only confirms the manual input visible at that click.
    const selectedDraft = this.state.conflictDrafts[id]
    while (this.comparisonAck) await this.comparisonAck.catch(() => undefined)
    let plan = this.conflictPlan
    if (!plan) return
    const current = this.committedDocument
    if (this.state.conflictOrigin !== 'session' && this.conflictCandidate && this.observation
      && current && isSourceDocumentModel(current.model) && current.model.source !== this.conflictCandidate.localSource) {
      // A card can undo a change while the conflict panel stays open.
      // Apply the choice to the latest draft, never submit the old preview.
      plan = this.showMerge({ revision: current.revision, localSource: current.model.source }, this.observation)
    }
    // The same range can now contain a different answer on either side.
    const hunk = plan.conflicts.find(item => item.id === id)
    if (this.state.conflictDrafts[id] !== selectedDraft || !hunk || hunk.resolution !== null
      || hunk.base !== selected.base || hunk.local !== selected.local || hunk.remote !== selected.remote) return
    hunk.resolution = customText ?? hunk[choice]
    const conflictDrafts = { ...this.state.conflictDrafts }; delete conflictDrafts[id]
    const remaining = plan.conflicts.filter(item => item.resolution === null)
    const preview = mergedDocumentSource(plan)
    if (this.state.conflictOrigin === 'session') {
      this.update({ source: preview, conflictHunks: remaining, conflictDrafts })
      this.localSource = preview
      await this.persistConflictDrafts()
      if (!remaining.length) await this.applySessionConflict(preview)
      return
    }
    if (!remaining.length && !this.deferredObservation && this.conflictCandidate) {
      // Only the host can accept the complete preview against its disk version.
      // On rejection leave the choice and its typed draft available for review.
      this.update({ conflictHunks: [hunk] })
      try {
        if (!await this.reconcile('local', { ...this.conflictCandidate, source: preview })) return
        this.update({ conflictDrafts })
        await this.persistConflictDrafts()
        await this.flush()
      } catch (error) {
        if (this.conflictPlan === plan) hunk.resolution = null
        this.fail(error)
      }
      return
    }
    // Only explicit choices belong in the author's draft while another
    // comparison is pending. A disk-only edit may be withdrawn at any poll.
    const source = mergedDocumentSource({ ...plan, edits: plan.edits.filter(edit => !edit.remoteOnly) })
    this.update({ source: remaining.length ? preview : source, conflictHunks: remaining, conflictDrafts })
    const { from, to, remote, resolution: text } = hunk
    // The choice spans a draft update and a recovery write. Closing during
    // the first one must wait for the second, even if the field is now empty.
    const ack = this.submit(source).then(async () => {
      const confirmed = await this.projection!.drain()
      const answers = (this.conflictCandidate?.restored?.answers ?? []).filter(answer =>
        !(from < answer.to && answer.from < to || from === answer.from && to === answer.to))
      answers.push({ id, from, to, text, remote })
      this.conflictCandidate = { revision: confirmed.revision, localSource: source,
        restored: { base: plan.base, answers: answers.sort((a, b) => a.from - b.from) } }
      await this.persistConflictDrafts()
    })
    this.comparisonAck = ack
    try { await ack } catch (error) { this.fail(error); return }
    finally { this.comparisonAck = undefined }
    if (!remaining.length && this.deferredObservation) {
      const observation = this.deferredObservation; this.deferredObservation = undefined
      // Let observe compare the confirmed answers before retiring this plan.
      const binding = this.committedDocument?.binding
      try {
        await this.observe(observation)
        if (binding?.kind === 'file' && binding.version === observation.version && !observation.dependenciesChanged) await this.flush()
      } catch (error) { this.fail(error) }
      return
    }
  }
  private async applySessionConflict(source: string): Promise<void> {
    if (!this.projection || !this.sourceInputRecovery || this.sessionConflictSource === undefined) return
    try {
      const current = await this.projection.drain()
      if (!isSourceDocumentModel(current.model)) throw new Error('原正文格式已改变，输入仍已保留')
      const plan = planDocumentSourceMerge(this.sessionConflictSource, source, current.model.source)
      if (plan.conflicts.length) {
        this.conflictPlan = plan; this.sessionConflictSource = current.model.source
        this.update({ source: mergedDocumentSource(plan), conflictHunks: plan.conflicts })
        return
      }
      this.localSource = mergedDocumentSource(plan)
      this.sourceInputRecovery.baseSource = current.model.source
      this.sessionConflictSource = undefined; this.conflictPlan = null
      this.update({ source: this.localSource, conflict: null, conflictOrigin: undefined, conflictHunks: [], error: null })
      await this.submit(this.localSource, this.group?.id, true)
      await this.persistConflictDrafts()
    } catch (error) { this.fail(error) }
  }
  setConflictDraft(id: string, text: string): void {
    this.update({ conflictDrafts: { ...this.state.conflictDrafts, [id]: text }, dirty: true })
    void this.persistConflictDrafts().catch(error => this.fail(error))
  }
  removeConflictDraft(id: string): void {
    const conflictDrafts = { ...this.state.conflictDrafts }; delete conflictDrafts[id]
    this.update({ conflictDrafts })
    void this.persistConflictDrafts().catch(error => this.fail(error))
  }
  private persistConflictDrafts(): Promise<void> {
    const current = this.committedDocument
    if (!current) return Promise.resolve()
    const drafts = Object.entries(this.state.conflictDrafts).map(([id, text]) => ({ id, text }))
    const source = this.state.source, observation = this.observation
    const candidate = this.conflictCandidate
    const answers = candidate?.restored?.answers ?? []
    const baseline = drafts.length && this.diskSource !== undefined && observation?.model && isSourceDocumentModel(observation.model)
      ? conflictBaseline(compareSource(this.diskSource, source, observation.model.source, answers)) : undefined
    const sourceConflicts: SourceConflictRecovery[] = drafts.length ? [{ documentId: current.documentId, epoch: current.epoch, source,
      diskVersion: observation?.version ?? null, ...(baseline === undefined ? {} : { conflictBaseline: baseline }), hunks: drafts }] : []
    if (answers.length && candidate && current.binding.kind === 'file') sourceConflicts.push({
      documentId: current.documentId, epoch: current.epoch, source: candidate.localSource, diskVersion: current.binding.version,
      conflictBaseline: JSON.stringify({ kind: restoredAnswerKind, ranges: answers.map(({ from, to, remote }) => ({
        from, to, remote, original: candidate.restored!.base.slice(from, to),
      })) }),
      hunks: answers.map(({ id, text }) => ({ id, text })),
    })
    if (this.sourceInputRecovery) sourceConflicts.push({ documentId: current.documentId, epoch: current.epoch,
      source: this.sourceInputRecovery.baseSource, diskVersion: current.binding.kind === 'file' ? current.binding.version : null,
      conflictBaseline: JSON.stringify({ kind: sourceInputRecoveryKind, failures: this.sourceInputRecovery.failures.map(({ operationId, outcome }) => ({ operationId, outcome })) }),
      hunks: [{ id: sourceInputRecoveryKind, text: this.localSource }] })
    const input = { retainedRecords: this.sourceConflictCandidates.flatMap(candidate => candidate.records), sourceConflicts }
    this.conflictDraftTail = this.conflictDraftTail.catch(() => undefined)
      .then(() => this.documents.writeAuthoringDrafts(current.documentId, input, current.epoch))
    return this.conflictDraftTail
  }
  async preserveDraft(mode: 'save' | 'preserve' = 'preserve'): Promise<boolean> {
    // More than one choice can already be queued behind the same input.
    while (this.comparisonAck) await this.comparisonAck.catch(() => undefined)
    // Main owns file saving. Its save decision needs confirmed authoring input,
    // whereas preserving recovery can keep raw input outside the document.
    if (mode === 'save') return this.confirmInput(false)
    if (this.disposed || this.closeSuspended) return false
    if (this.state.composing) await new Promise<void>(resolve => this.compositionWaiters.push(resolve))
    try {
      if (this.disposed || this.closeSuspended || !this.projection) return false
      if (this.sourceInputRecovery) {
        await this.persistConflictDrafts()
        if (this.pendingAttachments.size) throw new Error('正文原稿已保留，新增素材尚未提交，请保留当前窗口后重试')
        return true
      }
      // Even when the input box is empty, the last write may have failed to
      // record an accepted answer or clear an obsolete one. Retry before close.
      if (Object.keys(this.state.conflictDrafts).length) await this.persistConflictDrafts()
      else await this.conflictDraftTail.catch(() => this.persistConflictDrafts())
      const visible = this.projection.read().draft ?? this.projection.read().committed!.model
      // Each accepted choice already has its own input ACK. Closing or
      // cancelling must not promote the rest of the comparison to a user edit.
      if (!this.state.conflictHunks.length && isSourceDocumentModel(visible)
        && (visible.source !== this.state.source || (visible.kind === 'markdown' && this.pendingAttachments.size))) await this.submit(this.state.source)
      // The save/close owner reads the canonical document after this input ACK.
      // Do not return the entire source through IPC merely to confirm this view.
      await this.projection.flushInput()
      return true
    } catch (error) { this.fail(error); return false }
  }
  /** Explicit escape from a failed local draft; Main confirms before discarding an idle document. */
  async discardAndClose(): Promise<boolean> {
    if (!this.projection || this.disposed) return false
    this.suspendForClose()
    try {
      if (!await this.documents.closeWithDialog(this.projection.documentId, undefined, true)) { this.resumeAfterCloseCancelled(); return false }
      this.dispose()
      return true
    } catch (error) { this.resumeAfterCloseCancelled(); this.fail(error); return false }
  }
  async preserveAndClose(): Promise<boolean> { if (!await this.preserveDraft()) return false; this.dispose(); return true }
  close(): Promise<boolean> {
    if (this.closeTask) return this.closeTask
    clearTimeout(this.timer); clearTimeout(this.watchTimer)
    this.watchTimer = undefined
    ++this.watchGeneration
    const task = Promise.resolve().then(async () => {
      if (!this.projection || !this.documents.setInputOwner && !await this.confirmInput(false)) return false
      try {
        if (!await this.documents.closeWithDialog(this.projection.documentId)) return false
        this.dispose()
        return true
      } catch (error) { this.fail(error); return false }
    }).finally(() => {
      if (this.closeTask === task) this.closeTask = undefined
      if (!this.disposed) {
        this.poll(); this.schedule()
        // An observation started before close may finish after cancellation.
        // Its old generation cannot restart polling, so resume after it settles.
        if (this.watchTask) void this.watchTask.finally(() => this.poll()).catch(() => undefined)
      }
    })
    this.closeTask = task
    return task
  }
  dispose() { if (this.disposed) return; this.disposed = true; ++this.watchGeneration; clearTimeout(this.timer); clearTimeout(this.watchTimer); this.stopProjection?.(); this.projection?.dispose(); for (const resolve of this.compositionWaiters.splice(0)) resolve(); this.listeners.clear() }
}
