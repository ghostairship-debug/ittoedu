import { randomUUID } from 'node:crypto'
import type { DocumentSession, CommittedDocumentOperation } from '../../../core/documents/DocumentSession'
import type { DocumentModel, DocumentCommand, DocumentSnapshot, DocumentTextChanges } from '../../../shared/workbench/document'
import type { ElementChangeView, ElementRevertResult, ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { CardTextEdits, sourceTextCodec, type PeerTextOperation, type TextCodec } from './CardTextEdits'
import { mapHtmlAuthorFieldTarget, mapMarkdownRange, prepareHtmlAuthorFieldEdit, readHtmlAuthorField, readEditableTargetContent } from '../../../core/tools/ToolTargets'
import { documentSourceEdits } from '../../../shared/document/sourceMerge'
import { mapAcknowledgedRange } from '../../../core/tools/ToolReadCoverage'
import { documentDigest } from '../../../core/documents/documentDigest'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'

const htmlStringCodec: TextCodec<string> = { length: value => Array.from(value).length,
  slice: (value, from, to) => Array.from(value).slice(from, to).join(''), join: values => values.join(''), equal: (a, b) => a === b }
const UNTRACEABLE = '原修改的位置已被改写或无法确认；未改动其他位置，请查看文档历史。'
const UNSUPPORTED = '此对象没有可单独恢复的文本原件，请使用工程撤销。'

// A GLX model stores the manifest in source. A selected page or block owns
// its referenced file, never the manifest or unrelated files in the project.
function projectSource(model: DocumentModel, target: ExecutionSelectionTarget) {
  if (!model.resources.glx || target.kind !== 'course-surface' && target.kind !== 'course-instance') return
  const project = modelToProjectData(model)
  const page = project.deck.pages.find(page => page.id === target.surfaceId)
  if (!page || target.stateId && !project.canvas.states.some(state => state.pageId === page.id && state.id === target.stateId)) return
  const path = target.kind === 'course-surface' ? page.path
    : project.canvas.blocks.find(block => block.pageId === page.id && block.id === target.instanceId)?.path
  if (!path) return
  const source = project.files[path]
  if (typeof source === 'string') return { path, source }
}

const cardPeers = new WeakMap<DocumentSession, { trackers: Set<ElementChangeTracker>;
  inverses: Map<string, { tracker: ElementChangeTracker; direction: 'undo' | 'redo' }> }>()

/** A live card's derived inverse. Authoritative writes and history remain in DocumentSession. */
export class ElementChangeTracker {
  private runId?: string
  private finished = false
  private missing = false
  private missingMessage = UNTRACEABLE
  private revision: number
  private readonly epoch: string
  private readonly off: (() => void)[] = []
  private readonly inverses = new Set<string>()
  private readonly source?: CardTextEdits<string>
  private readonly sourceSelectionBaseline?: { source: string; target: Extract<ExecutionSelectionTarget, { kind: 'text-selection' }> }
  private sourceSelectionApplied?: { source: string; target: Extract<ExecutionSelectionTarget, { kind: 'text-selection' }> }
  private readonly htmlText?: CardTextEdits<string>
  private readonly file?: { path: string; edits: CardTextEdits<string> }

  constructor(readonly conversationId: string, readonly documentId: string,
    private target: ExecutionSelectionTarget, private readonly session: DocumentSession, snapshot: DocumentSnapshot) {
    this.revision = snapshot.revision; this.epoch = snapshot.epoch
    const model = snapshot.model
    if (model.resources.glx) {
      const file = projectSource(model, target)
      if (file) this.file = { path: file.path, edits: new CardTextEdits(sourceTextCodec, file.source, { from: 0, to: file.source.length }) }
    } else if (target.kind === 'text-selection') {
      const bounds = target.fragments.map(fragment => fragment.target)
      this.source = new CardTextEdits(sourceTextCodec, model.source, { from: Math.min(...bounds.map(t => t.from)), to: Math.max(...bounds.map(t => t.to)) })
      this.sourceSelectionBaseline = { source: model.source, target: structuredClone(target) }
    } else if (target.kind === 'markdown-range') {
      this.source = new CardTextEdits(sourceTextCodec, model.source, target)
    } else if (target.kind === 'html-author-field') {
      const { value } = readHtmlAuthorField(model, target)
      this.htmlText = new CardTextEdits(htmlStringCodec, value, { from: 0, to: Array.from(value).length })
    }
    if (!cardPeers.has(session)) cardPeers.set(session, { trackers: new Set(), inverses: new Map() })
    cardPeers.get(session)!.trackers.add(this)
    this.off.push(session.subscribeCommits(commit => {
      try { this.observe(commit) } catch { this.invalidate() }
    }), session.subscribeVersion(event => {
      if (event.type === 'closed') { this.invalidate(); this.dispose() }
      else if (event.epoch !== this.epoch || event.revision !== this.revision) this.invalidate()
    }))
  }
  private get text() { return this.source ?? this.htmlText ?? this.file?.edits }
  bindRun(runId: string): void { this.runId = runId }
  finish(): void {
    this.finished = true
    if (this.runId && this.text?.changed === false)
      for (const peer of cardPeers.get(this.session)!.trackers) if (peer.conversationId === this.conversationId)
        peer.text?.releaseUnchangedPeer(this.runId)
  }
  dispose(): void { for (const stop of this.off.splice(0)) stop(); cardPeers.get(this.session)?.trackers.delete(this) }
  private invalidate(message = UNTRACEABLE): void { this.missing = true; this.missingMessage = message; this.text?.invalidate() }
  private observe({ operation, result, before, after }: CommittedDocumentOperation): void {
    if (operation.epoch !== this.epoch || result.beforeRevision !== this.revision) { this.invalidate(); return }
    this.revision = result.revision
    const own = operation.actor === 'agent' && !!this.runId && operation.runId === this.runId
    const inverse = this.inverses.has(operation.operationId)
    const peers = cardPeers.get(this.session)!, reversing = peers.inverses.get(operation.operationId)
    const peer = reversing?.tracker ?? (operation.actor === 'agent'
      ? [...peers.trackers].find(value => value.runId === operation.runId) : undefined)
    const provenance: PeerTextOperation | undefined = peer && peer !== this && peer.conversationId === this.conversationId && peer.runId
      ? { id: peer.runId, direction: reversing?.direction ?? 'apply' } : undefined
    if (this.file) {
      const a = projectSource(before, this.target), b = projectSource(after, this.target)
      if (!a || !b || a.path !== this.file.path || b.path !== a.path) { this.invalidate(); return }
      if (own && !inverse) {
        let current = a.source
        for (const edit of documentSourceEdits(current, b.source).reverse()) {
          const next = current.slice(0, edit.from) + edit.text + current.slice(edit.to)
          this.file.edits.advance(current, next, true, false, { from: edit.from, to: edit.to, inserted: edit.text.length })
          current = next
        }
      } else this.file.edits.advance(a.source, b.source, false, inverse, undefined, provenance)
      return
    }
    if (before.resources.glx || after.resources.glx) { this.invalidate(); return }
    if (this.source) {
      const command = operation.mutation.type === 'command' ? operation.mutation.command : null
      // A single HTML element edit may also update a separate author record.
      // Track those changes independently so the intervening source stays unowned.
      const multipleSourceEdits = before.kind === 'text' && (own || inverse) && (operation.textChanges?.source.length ?? 0) > 1
      if (this.target.kind !== 'text-selection' && !multipleSourceEdits) {
        const exact = command?.type === 'markdown.splice' ? { from: command.from, to: command.to, inserted: command.text.length } : undefined
        this.source.advance(before.source, after.source, own, inverse, exact, provenance)
        return
      }
      // Session supplies canonical splice coordinates. Recover each inserted segment
      // from its final committed position; the gaps never become an owned inverse.
      const acknowledged = (own || inverse || !!provenance) && operation.textChanges?.aggregateMappings?.find(mapping => documentDigest(mapping.before) === documentDigest(this.target))
      // Authoring wrappers can be removed and reinserted in the same transaction.
      // Keep only the net changes for a single source range.
      const splices = this.target.kind === 'text-selection' ? operation.textChanges?.source : undefined
      const stages: { before: string; after: string; from: number; to: number; inserted: number }[] = []
      let current = before.source
      if (splices?.length) for (let index = 0; index < splices.length; index++) {
        const edit = splices[index]!, span = { kind: 'markdown-range' as const, from: edit.from, to: edit.from + edit.inserted }
        const final = mapAcknowledgedRange(span, splices.slice(index + 1))
        const next = current.slice(0, edit.from) + after.source.slice(final.from, final.to) + current.slice(edit.to)
        stages.push({ before: current, after: next, ...edit }); current = next
      }
      if (!stages.length || current !== after.source) {
        stages.length = 0; current = before.source
        const edits = command?.type === 'markdown.splice' ? [{ from: command.from, to: command.to, text: command.text }]
          : documentSourceEdits(before.source, after.source).reverse()
        for (const edit of edits) {
          const next = current.slice(0, edit.from) + edit.text + current.slice(edit.to)
          stages.push({ before: current, after: next, from: edit.from, to: edit.to, inserted: edit.text.length }); current = next
        }
      }
      if (provenance) this.source.advance(before.source, after.source, own, inverse, undefined, provenance)
      for (const [index, stage] of stages.entries()) {
        const selected = acknowledged ? acknowledged.sourceIndexes.includes(index) : this.target.kind !== 'text-selection' || this.target.fragments.some(fragment => fragment.target.from <= stage.from && stage.to <= fragment.target.to)
        if (!provenance) this.source.advance(stage.before, stage.after, own && selected, inverse, stage)
        if (!acknowledged && this.target.kind === 'text-selection') this.target = { ...this.target, fragments: this.target.fragments.map(fragment => ({ ...fragment,
          target: mapAcknowledgedRange(fragment.target, [stage]) })) }
      }
      if (acknowledged) this.target = structuredClone(acknowledged.after)
      return
    }
    if (this.htmlText && this.target.kind === 'html-author-field') {
      const a = readHtmlAuthorField(before, this.target)
      const target = this.target.source
        ? mapHtmlAuthorFieldTarget(before.source, after.source, this.target, true) : this.target
      const b = readHtmlAuthorField(after, target)
      // The source mapper proves the same node across its first software anchor.
      if (!this.target.source && documentDigest(a.identity) !== documentDigest(b.identity)) { this.invalidate(); return }
      this.target = target
      this.htmlText.advance(a.value, b.value, own, inverse, undefined, provenance)
      return
    }
    this.invalidate(UNSUPPORTED)
  }

  view(submissionId: string): ElementChangeView {
    if (!this.finished) return { submissionId, state: 'pending', fields: [] }
    const text = this.text
    if (!text) return { submissionId, state: 'none', fields: [], unavailable: UNSUPPORTED }
    const result: ElementChangeView = {
      submissionId, state: text.changed ? text.undone ? 'undone' : 'applied' : 'none',
      fields: text.changed ? [this.file ? '原件源码' : '文字'] : [], epoch: this.epoch, revision: this.revision,
      ...(this.missing || !text.traceable ? { unavailable: this.missing ? this.missingMessage : UNTRACEABLE } : {}),
    }
    if (this.file) return { ...result, target: structuredClone(this.target) }
    if (this.target.kind === 'text-selection') {
      const target = structuredClone(this.target)
      try { return { ...result, target, content: readEditableTargetContent(this.session.read().model, target).text } }
      catch { return { ...result, target, unavailable: result.unavailable ?? UNTRACEABLE } }
    }
    if (this.htmlText) return { ...result, target: structuredClone(this.target), content: this.htmlText.content }
    return this.target.kind === 'markdown-range' && text.range && text.range.to > text.range.from
      ? { ...result, target: { ...this.target, ...text.range }, content: text.content } : result
  }

  private prepareInverse(snapshot: DocumentSnapshot, direction: 'undo' | 'redo'): {
    command: DocumentCommand; textChanges?: DocumentTextChanges; accept(): void
  } | ElementRevertResult {
    let command: DocumentCommand, textChanges: DocumentTextChanges | undefined, accept: () => void
    if (this.file) {
      const current = projectSource(snapshot.model, this.target)
      if (!current || current.path !== this.file.path) return { status: 'unavailable', message: UNTRACEABLE }
      const inverse = this.file.edits.prepare(current.source, direction)
      if (!inverse) return { status: 'unavailable', message: UNTRACEABLE }
      const { source, resources } = snapshot.model
      command = { type: 'markdown.replace', source, resources: {
        ...resources, assets: { ...resources.assets, [current.path]: new TextEncoder().encode(inverse.value) },
      } }
      accept = inverse.accept
    } else if (this.source) {
      const inverse = this.source.prepare(snapshot.model.source, direction)
      if (!inverse) return { status: 'unavailable', message: UNTRACEABLE }
      command = { type: 'markdown.replace', source: inverse.value }; accept = inverse.accept
      textChanges = { source: documentSourceEdits(snapshot.model.source, inverse.value).reverse().map(edit => ({ from: edit.from, to: edit.to, inserted: edit.text.length })), flow: [] }
      if (this.target.kind === 'text-selection' && this.sourceSelectionBaseline) {
        const applied = { source: snapshot.model.source, target: structuredClone(this.target) }
        const original = direction === 'undo' ? this.sourceSelectionBaseline : this.sourceSelectionApplied
        if (!original) return { status: 'unavailable', message: UNTRACEABLE }
        try {
          const after = { ...original.target, fragments: original.target.fragments.map(fragment => ({ ...fragment,
            target: mapMarkdownRange(original.source, inverse.value, fragment.target) })) }
          textChanges.aggregateMappings = [{ before: applied.target, after, sourceIndexes: textChanges.source.map((_, index) => index) }]
        } catch { return { status: 'unavailable', message: UNTRACEABLE } }
        accept = () => { inverse.accept(); if (direction === 'undo') this.sourceSelectionApplied = applied }
      }
    } else if (this.htmlText && this.target.kind === 'html-author-field') {
      const { value } = readHtmlAuthorField(snapshot.model, this.target)
      const inverse = this.htmlText.prepare(value, direction)
      if (!inverse) return { status: 'unavailable', message: UNTRACEABLE }
      const edit = prepareHtmlAuthorFieldEdit(snapshot.model, this.target, inverse.value)
      command = { type: 'markdown.replace', source: edit.source }
      textChanges = { source: edit.splices, flow: [] }
      accept = inverse.accept
    } else return { status: 'unavailable', message: UNTRACEABLE }
    return { command, textChanges, accept }
  }

  async revert(submissionId: string, direction: 'undo' | 'redo', _force = false): Promise<ElementRevertResult> {
    const view = this.view(submissionId)
    if (view.state === 'none' || view.state === 'pending' || view.unavailable)
      return { status: 'unavailable', message: view.unavailable ?? '这次请求没有已完成的可撤销修改。' }
    const wasUndone = this.text?.undone
    if ((direction === 'undo') === wasUndone) return { status: 'unavailable', message: '这次修改已处于所选状态。' }
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await this.session.drain()
      if (this.missing || snapshot.epoch !== this.epoch) return { status: 'unavailable', message: this.missing ? this.missingMessage : UNTRACEABLE }
      const prepared = this.prepareInverse(snapshot, direction)
      if ('status' in prepared) return prepared
      const { command, textChanges, accept } = prepared
      const operationId = randomUUID(); this.inverses.add(operationId)
      cardPeers.get(this.session)!.inverses.set(operationId, { tracker: this, direction })
      try {
        const result = await this.session.execute({ documentId: this.documentId, epoch: snapshot.epoch,
          baseRevision: snapshot.revision, operationId, actor: 'human', ...(textChanges ? { textChanges } : {}), mutation: { type: 'command', command } })
        if (result.status === 'applied' || result.status === 'unchanged') {
          accept(); return { status: 'applied', change: this.view(submissionId) }
        }
        if (result.status !== 'conflict') return { status: 'unavailable', message: 'message' in result ? result.message : '未能确认本次修改。' }
      } finally { this.inverses.delete(operationId); cardPeers.get(this.session)!.inverses.delete(operationId) }
    }
    return { status: 'unavailable', message: '文档正在被修改，请稍后再试。' }
  }
}
