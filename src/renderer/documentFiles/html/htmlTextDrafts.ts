import { mapMarkdownRange } from '../../../core/tools/ToolTargets'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import type { ComponentAuthorRecord } from '../../../shared/html/preview/contracts'
import { inputText } from '../../../shared/html/preview/contracts'
import { analyzeHtmlAuthoringRecords, atTextRevision, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../../shared/html/htmlAuthoringRecords'
import { escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { liveField } from '../../../shared/html/liveEdit'
import { embeddedHtmlEdit } from '../../../shared/html/embeddedHtmlEdit'
import { documentSourceReplacement } from '../../../shared/document/sourceMerge'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { equalComponentValue } from '../../../shared/componentValue'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'

export interface HtmlTextDraft {
  readonly id: number
  readonly source: string
  readonly from: number
  readonly to: number
  readonly original: string
  readonly value: string
  readonly observedText?: HtmlSelectedTarget['report']['observedText']
  readonly program?: boolean
  readonly live?: HtmlSelectedTarget['report']['live']
  readonly issue?: string
  /** Different recovered alternatives are kept for a person to choose, never replayed together. */
  readonly alternative?: boolean
  readonly authoring?: { authorKey: string; record: ComponentAuthorRecord }
  readonly sourceAuthoring?: { authorKey: string; record: ComponentAuthorRecord }
}
type PreparedTextDrafts = { source: string; drafts: Array<{ id: number; value: string; from: number; to: number }> }
const sourceChanged = '原文字已变化，草稿仍保留。要保留这次修改，请复制草稿，重新选择文字并粘贴、应用，再点击“放弃这份草稿”移除旧草稿后保存；不需要这次修改可直接放弃。'
const alternativeIssue = '此处有多份未应用文字稿，均已保留；请选择需要的内容。'

function sameDraft(draft: HtmlTextDraft, other: Omit<HtmlTextDraft, 'id'>) {
  return draft.from === other.from && draft.to === other.to && draft.source === other.source
    && draft.original === other.original && draft.value === other.value
    && draft.program === other.program && equalComponentValue(draft.observedText, other.observedText)
    && equalComponentValue(draft.authoring ?? draft.sourceAuthoring ?? null, other.authoring ?? other.sourceAuthoring ?? null)
}

function distinctDrafts(drafts: readonly HtmlTextDraft[]) {
  const unique: HtmlTextDraft[] = []
  for (const draft of drafts) if (!unique.some(other => sameDraft(other, draft))) unique.push(draft)
  return unique
}

// Separate recovery snapshots can converge on one field only after mapping.
function withAlternatives(drafts: readonly HtmlTextDraft[]) {
  return drafts.map(draft => {
    const shared = drafts.some(other => other.id !== draft.id && (draft.authoring
      ? draft.authoring.authorKey === other.authoring?.authorKey
      : !other.authoring && draft.from === other.from && draft.to === other.to && draft.source === other.source)
      && equalComponentValue(draft.observedText, other.observedText) && !sameDraft(draft, other))
    if (shared) return draft.alternative && draft.issue === alternativeIssue ? draft
      : { ...draft, alternative: true, issue: alternativeIssue }
    return draft.alternative ? { ...draft, alternative: false, issue: draft.issue === alternativeIssue ? undefined : draft.issue } : draft
  })
}

function textRange(target: HtmlSelectedTarget, source: string) {
  if (target.report.kind !== 'text' || target.resolved.status !== 'editable') return null
  const { valueSpan, expectedRaw } = target.resolved.locator
  return valueSpan && source.slice(valueSpan.start, valueSpan.end) === expectedRaw
    ? { from: valueSpan.start, to: valueSpan.end } : null
}

// The stored baseline repeats the rendered text. Neither it nor a regenerated
// player is another candidate for the selected text node.
function mapSourceText(before: string, after: string, from: number, to: number) {
  if (before === after) return { from, to }
  const prior = analyzeHtmlAuthoringRecords(before), current = analyzeHtmlAuthoringRecords(after)
  let offset = 0
  for (const region of prior.omitted) {
    if (region.end <= from) offset += region.end - region.start
    else if (region.start < to) throw new Error(sourceChanged)
  }
  const mapped = mapMarkdownRange(prior.source, current.source,
    { kind: 'markdown-range', from: from - offset, to: to - offset })
  for (const region of current.omitted) {
    if (region.start > mapped.from) break
    mapped.from += region.end - region.start
    mapped.to += region.end - region.start
  }
  return mapped
}

function draftField(draft: HtmlTextDraft, source: string, text = draft.original) {
  if (!draft.live) return
  const live = { ...draft.live, text }
  // A new display fallback can be created for a visible caption. It does
  // not prove that a draft already landed in this revision.
  const existingOnly = text !== draft.original
  const route = draft.authoring?.record.scope?.['html:frame']
  if (!route) return liveField(source, live, { nativeOnly: existingOnly })
  const child = embeddedHtmlEdit(source, route)
  const field = child && draft.authoring && child.text(live, draft.authoring, existingOnly)
  if (field) return { replace(value: string) {
    const next = field.replace(value)
    return next === undefined ? undefined : child.replace(next)
  } }
}

function mapped(draft: HtmlTextDraft, source: string, records: () => ReturnType<typeof readHtmlAuthoringRecords>) {
  if (draft.live) {
    if (draft.live.text !== draft.original || !draftField(draft, source))
      throw new Error(sourceChanged)
    return { from: 0, to: 0 }
  }
  const address = draft.authoring ?? draft.sourceAuthoring
  const saved = address && records()[address.authorKey]
  const current = saved && draft.authoring ? atTextRevision(saved, draft.authoring.record.binding.baseline) : saved
  if (current && address) {
    const expected = structuredClone(draft.sourceAuthoring ? { ...address.record.binding, baseline: draft.original } : address.record.binding)
    if (draft.authoring && !current.binding.textOrigin) delete expected.textOrigin
    // The exact source adapter can anchor this same selected static element on its first geometry edit.
    const anchor = current.binding.path.at(-1)?.attributes?.['data-cw-author-key']
    const last = expected.path.at(-1)
    if (draft.sourceAuthoring && anchor === address.authorKey && last && !last.attributes?.['data-cw-author-key']) {
      expected.path = expected.path.map((step, index) => ({ tag: step.tag, index: step.index,
        ...(index === expected.path.length - 1 ? { attributes: { 'data-cw-author-key': anchor } } : {}) }))
    }
    if (current.kind !== address.record.kind || !equalComponentValue(current.scope ?? {}, address.record.scope ?? {})
      || !equalComponentValue(current.binding, expected)) throw new Error(sourceChanged)
  }
  if (draft.authoring) {
    const record = current
    const value = record?.overrides.text ?? record?.binding.baseline ?? draft.authoring.record.binding.baseline
    if (value !== draft.original) throw new Error(sourceChanged)
    return { from: 0, to: 0 }
  }
  return mapSourceText(draft.source, source, draft.from, draft.to)
}

function encoded(value: string, source: string, previous: string): string {
  const text = escapeHtmlText(value)
  return previous.includes('\r\n') || source.includes('\r\n') && !/(^|[^\r])\n/.test(source)
    ? text.replace(/\r?\n/g, '\r\n') : text
}

// Current saves replace the old literal in the source. Subsequent input must
// target that new literal, even if it arrived before the save acknowledgment.
function afterSubmission(draft: HtmlTextDraft, source: string, submitted: PreparedTextDrafts['drafts'][number]): HtmlTextDraft {
  const next = { ...draft, source, from: submitted.from, to: submitted.to, original: submitted.value, issue: undefined }
  if (draft.live) next.live = { ...draft.live, text: submitted.value }
  if (!draft.authoring) return next
  const { authorKey, record } = draft.authoring
  return { ...next, authoring: { authorKey, record: { ...record, overrides: {},
    binding: { ...record.binding, baseline: submitted.value } } } }
}

/** Unapplied input belongs to this document, not to a frame handle or a visible popover.
 * Preparing a save returns source to the existing document session; it never writes by itself. */
export class HtmlTextDrafts {
  private drafts: readonly HtmlTextDraft[] = []
  private sequence = 0
  private readonly listeners = new Set<() => void>()
  private readonly submitting = new Set<number>()
  private prepared: PreparedTextDrafts[] = []
  private analysis: HtmlSourceAnalysis | undefined
  setAnalysis(value: HtmlSourceAnalysis) { this.analysis = value }
  private recordsSource: string | undefined
  private records: ReturnType<typeof readHtmlAuthoringRecords> | undefined
  private completeText(source: string, { from, to }: { from: number; to: number }) {
    // The preview edits a whole text node. A prefix or suffix of a longer
    // value (including the empty substring) is not an applied edit.
    const { tokens } = this.analysis?.source === source ? this.analysis.scan : scanHtmlSource(source)
    if (from === to) return tokens.some((token, index) => token.span.end === from
      && token.kind !== 'text' && tokens[index + 1]?.kind !== 'text')
    return tokens.some(token => token.kind === 'text' && token.span.start === from && token.span.end === to)
  }
  private mapped(draft: HtmlTextDraft, source: string) {
    const range = mapped(draft, source, () => {
      if (source !== this.recordsSource || !this.records) {
        this.records = this.analysis?.source === source ? this.analysis.authoring.authoringRecords : readHtmlAuthoringRecords(source)
        this.recordsSource = source
      }
      return this.records
    })
    if (!draft.authoring && draft.source !== source && !this.completeText(source, range)) throw new Error(sourceChanged)
    return range
  }
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly read = () => this.drafts
  private publish(drafts: readonly HtmlTextDraft[]) {
    this.drafts = withAlternatives(drafts)
    if (!drafts.length) { this.recordsSource = undefined; this.records = undefined }
    for (const listener of this.listeners) listener()
  }
  private wasPrepared(id: number): boolean { return this.prepared.some(value => value.drafts.some(draft => draft.id === id)) }

  restore(records: readonly Omit<HtmlTextDraft, 'id'>[]): void {
    const drafts = [...this.drafts]
    for (const record of records) {
      if (drafts.some(draft => sameDraft(draft, record))) continue
      drafts.push({ ...record, id: ++this.sequence })
    }
    if (drafts.length !== this.drafts.length) this.publish(drafts)
  }

  /** A repeated flush can receive the optimistic source of an earlier submission.
   * Use that known span without treating its projection as a committed receipt. */
  private draftForSave(draft: HtmlTextDraft, source: string) {
    for (let index = this.prepared.length - 1; index >= 0; index--) {
      const prepared = this.prepared[index]!
      const submitted = prepared.drafts.find(value => value.id === draft.id)
      if (!submitted) continue
      if (draft.authoring && prepared.source !== source) continue
      const next = afterSubmission(draft, prepared.source, submitted)
      try { return { ...next, ...this.mapped(next, source) } }
      catch { /* This source does not contain that submitted span; try an earlier baseline. */ }
    }
    return { ...draft, ...this.mapped(draft, source) }
  }

  find(target: HtmlSelectedTarget, source: string): HtmlTextDraft | undefined {
    const authoring = target.resolved.status === 'editable' ? target.resolved.locator.authoring : undefined
    const matches = (draft: HtmlTextDraft) => equalComponentValue(draft.observedText, target.report.observedText)
      && (!draft.observedText || draft.original === target.report.rawText && draft.source === source)
    if (authoring) return this.drafts.find(draft => draft.authoring?.authorKey === authoring.authorKey && matches(draft))
    const range = textRange(target, source)
    if (!range) return undefined
    return this.drafts.find(draft => {
      if (!matches(draft)) return false
      try { const next = this.mapped(draft, source); return next.from === range.from && next.to === range.to }
      catch { return false }
    })
  }

  change(target: HtmlSelectedTarget, source: string, value: string, submitting = false): void {
    const authoring = target.resolved.status === 'editable' ? target.resolved.locator.authoring : undefined
    const liveText = target.resolved.status === 'editable' && target.resolved.locator.liveText
    const range = textRange(target, source)
    if (!range && !authoring) return
    const previous = this.find(target, source)
    const original = inputText(target.report)
    if (!submitting && value === original && (!previous || !this.wasPrepared(previous.id))) { if (previous) this.discard(previous.id); return }
    const next: HtmlTextDraft = { id: previous?.id ?? ++this.sequence, source, ...(range ?? { from: 0, to: 0 }),
      ...(target.report.observedText && { observedText: target.report.observedText }),
      // Only the active editor has every address. Recovery must never put
      // a whole paragraph into the one source span under the initial click.
      ...((liveText === 'program' || target.report.paragraph) && { program: true }),
      ...(authoring && target.report.live && (liveText === 'source' || liveText === 'display') && { live: target.report.live }),
      ...(authoring ? { authoring } : target.report.authoring ? { sourceAuthoring: target.report.authoring } : {}), original, value }
    if (previous?.value === value && equalComponentValue(previous, next)) return
    this.publish(previous ? this.drafts.map(draft => draft.id === previous.id ? next : draft) : [...this.drafts, next])
  }

  changeRetained(id: number, value: string): void {
    const draft = this.drafts.find(item => item.id === id)
    if (!draft || draft.value === value) return
    if (value === draft.original && !this.wasPrepared(id)) this.discard(id)
    else this.publish(this.drafts.map(item => item.id === id ? { ...item, value } : item))
  }
  discard(id: number): void { this.publish(this.drafts.filter(draft => draft.id !== id)) }
  applied(target: HtmlSelectedTarget, source: string, value: string): void {
    const draft = this.find(target, source)
    if (draft?.value === value) this.discard(draft.id)
  }

  // The committed snapshot can arrive before the editor receives its write
  // receipt. Only that editor can retire the submitted value or continue typing.
  async submitInline<T>(target: HtmlSelectedTarget, source: string, submit: () => Promise<T>): Promise<T> {
    const draft = target.report.live && this.find(target, source)
    if (!draft?.live) return submit()
    this.submitting.add(draft.id)
    try { return await submit() } finally { this.submitting.delete(draft.id) }
  }

  reconcile(source: string): void {
    let drafts = this.drafts
    // Called with committed source only. Typing after Save remains a new draft
    // against the acknowledged text, including when another save is already queued.
    const acknowledged = this.prepared.findIndex(value => value.source === source)
    if (acknowledged >= 0) {
      const prepared = this.prepared[acknowledged]!
      drafts = drafts.flatMap(draft => {
        const submitted = prepared.drafts.find(item => item.id === draft.id)
        if (!submitted) return [draft]
        return draft.value === submitted.value ? [] : [afterSubmission(draft, source, submitted)]
      })
      this.prepared.splice(0, acknowledged + 1)
    }
    const next = distinctDrafts(drafts.flatMap(draft => {
      if (draft.observedText || draft.program) return [draft]
      if (draft.live && (draft.source === source || this.submitting.has(draft.id))) return [draft]
      // Alternatives stay pending, but their addresses must follow disjoint
      // edits so they still compete with newer snapshots of the same field.
      if (draft.alternative && draft.source === source) return [draft]
      // Recovery can outlive the input's successful commit. Compare against the
      // exact intended value before treating that own change as a conflict.
      if (!draft.alternative) try {
        if (draft.live && draftField(draft, source, draft.value)) return []
        if (draft.authoring) {
          const records = this.analysis?.source === source ? this.analysis.authoring.authoringRecords : readHtmlAuthoringRecords(source)
          const record = records[draft.authoring.authorKey]
          if (record?.overrides.text === draft.value && equalComponentValue(record.binding, draft.authoring.record.binding)
            && equalComponentValue(record.scope ?? {}, draft.authoring.record.scope ?? {})) return []
        } else if (draft.source !== source) {
          const value = encoded(draft.value, draft.source, draft.source.slice(draft.from, draft.to))
          const intended = draft.source.slice(0, draft.from) + value + draft.source.slice(draft.to)
          if (intended === source) return []
          const range = mapSourceText(intended, source, draft.from, draft.from + value.length)
          if (source.slice(range.from, range.to) === value && this.completeText(source, range)) return []
        }
      } catch { /* The intended value is not in the current source; retain the original input. */ }
      try {
        const range = this.mapped(draft, source)
        return [draft.source === source && !draft.issue ? draft : { ...draft, source, from: range.from, to: range.to, issue: undefined }]
      } catch {
        return [draft.issue ? draft : { ...draft, issue: sourceChanged }]
      }
    }))
    if (next.length !== this.drafts.length || next.some((draft, index) => draft !== this.drafts[index])) this.publish(next)
  }

  prepare(source: string, sourceChangeHints?: Array<{ from: number; to: number; inserted: number }>, retained = false): { ready: boolean; source: string } {
    const located = withAlternatives(this.drafts.map(draft => {
      // Only the inline owner can recheck a live writer. A retained program
      // draft must never turn into a DOM override or a matching static caption.
      if (draft.observedText || draft.program) return { ...draft, issue: '请在原处确认程序文字，输入已保留。' }
      try { return { ...this.draftForSave(draft, source), source, issue: undefined } }
      catch { return { ...draft, issue: sourceChanged } }
    }))
    const next = this.drafts.map((draft, index) => draft.issue === located[index]!.issue
      ? draft : { ...draft, issue: located[index]!.issue })
    if (next.some((draft, index) => draft !== this.drafts[index])) this.publish(next)
    if (!retained && located.some(draft => draft.issue)) return { ready: false, source }
    const applicable = distinctDrafts(located.filter(draft => !draft.issue))
    const sorted = applicable.filter(draft => !draft.authoring).sort((a, b) => a.from - b.from)
    const submitted: PreparedTextDrafts['drafts'] = []
    const staticChanges: Array<{ from: number; to: number; inserted: number }> = []
    let result = '', position = 0
    for (const draft of sorted) {
      const text = encoded(draft.value, source, source.slice(draft.from, draft.to))
      staticChanges.push({ from: draft.from, to: draft.to, inserted: text.length })
      result += source.slice(position, draft.from)
      const from = result.length
      result += text
      submitted.push({ id: draft.id, value: draft.value, from, to: result.length })
      position = draft.to
    }
    result += source.slice(position)
    staticChanges.reverse()
    const dynamic = applicable.filter(draft => draft.authoring && !draft.live)
    if (dynamic.length || sorted.some(draft => draft.sourceAuthoring)) {
      const records = readHtmlAuthoringRecords(result)
      let changed = false
      for (const draft of sorted) {
        const key = draft.sourceAuthoring?.authorKey, previous = key && records[key]
        if (key && previous) {
          records[key] = { ...previous, binding: { ...previous.binding, baseline: draft.value } }
          changed = true
        }
      }
      for (const draft of dynamic) {
        const authoring = draft.authoring!
        const previous = atTextRevision(records[authoring.authorKey] ?? authoring.record, authoring.record.binding.baseline)
        const textOrigin = authoring.record.binding.textOrigin
        records[authoring.authorKey] = { ...previous, ...(textOrigin && { binding: { ...previous.binding, textOrigin } }), overrides: { ...previous.overrides, text: draft.value } }
        changed = true
        submitted.push({ id: draft.id, value: draft.value, from: 0, to: 0 })
      }
      if (changed) {
        for (;;) {
          try { result = patchHtmlAuthoringRecords(result, records, {}, staticChanges); break }
          catch (error) {
            if (!(error instanceof UnresolvedHtmlAuthoringEdit)) throw error
            const key = error.authorKey
            const index = key && dynamic.findIndex(draft => draft.authoring!.authorKey === key)
            if (!retained || !key || typeof index !== 'number' || index < 0) return { ready: false, source }
            // The recovery owner already persisted this input. Leave its
            // original record untouched and retry only the independent edits.
            const [failed] = dynamic.splice(index, 1)
            submitted.splice(sorted.length + index, 1)
            const original = readHtmlAuthoringRecords(result)[key]
            if (original) records[key] = original
            else delete records[key]
            this.publish(this.drafts.map(draft => draft.id === failed!.id ? { ...draft, issue: error.message } : draft))
          }
        }
      }
    }
    for (const draft of applicable) {
      if (!draft.live) continue
      const updated = draftField(draft, result)?.replace(draft.value)
      if (updated === undefined) {
        if (!retained) return { ready: false, source }
        this.publish(this.drafts.map(item => item.id === draft.id ? { ...item, issue: sourceChanged } : item))
        continue
      }
      const edit = documentSourceReplacement(result, updated)
      if (edit) staticChanges.push({ from: edit.from, to: edit.to, inserted: edit.text.length })
      submitted.push({ id: draft.id, value: draft.value, from: 0, to: 0 })
      result = updated
    }
    // Receipts refer to the final source, including shifts introduced by
    // frame attributes, legacy wrappers and changed program literals.
    for (const span of submitted.slice(0, sorted.length)) {
      for (const { from, to, inserted } of staticChanges.slice(sorted.length)) {
        if (to > span.from) continue
        const shift = inserted - (to - from)
        span.from += shift
        span.to += shift
      }
    }
    sourceChangeHints?.push(...staticChanges)
    if (submitted.length) {
      const prepared = { source: result, drafts: submitted }
      if (this.prepared.at(-1)?.source === result) this.prepared[this.prepared.length - 1] = prepared
      else this.prepared.push(prepared)
    }
    return { ready: true, source: result }
  }
}
