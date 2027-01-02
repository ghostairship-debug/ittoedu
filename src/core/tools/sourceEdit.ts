import type { DocumentSession } from '../documents/DocumentSession'
import { isSourceDocumentModel, type DocumentSnapshot } from '../../shared/workbench/document'
import { documentSourceEdits, mergedDocumentSource, planDocumentSourceMerge, planSourceEditMerge,
  sequenceSourceEditRanges, sourceEditsFromChanges, splitsSurrogate } from '../../shared/document/sourceMerge'
import { HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'
import { hasHtmlTextOverrides } from '../../shared/html/liveEdit'
import { reconcileHtmlRewrite } from '../../shared/html/htmlRewrite'
import { indexHtmlElements } from '../../shared/html/htmlSourceScanner'
import { applyTextPatches, matchPatchItems, matchTextPatch, mergeAuthorSource, nativeFrameEdit, type FilePatch, type LocatedEdit } from './textPatchMatch'
import { mapMarkdownRange } from './ToolTargets'
import { planVersionedPatch } from './patchCorrection'
import { mapAcknowledgedRange, type SourceSplice } from './ToolReadCoverage'

export type ObservedFragment = Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'> & { from: number; text: string }
export interface ObservedBaseline {
  text?: string
  fragments?: ObservedFragment[]
}

/** A revision can locate a quote, but only the exposed span can supply one. */
export function observedPatch(file: ObservedBaseline | undefined, doc: DocumentSnapshot, changes: { old: string; text: string }[],
  revisionSource: (revision: number) => string | undefined): FilePatch {
  const source = doc.model.source
  const conflict = () => new Error('已读原文与当前稿重叠或存在歧义，请重读目标并补充唯一上下文。')
  const normalize = (text: string) => text.replace(/\r\n/g, '\n')
  const edits = matchPatchItems(changes, ({ old: oldText, text: newText }) => {
    const edit = { oldText, newText }
    if (!file?.fragments || file.text === source) return edit
    const quote = normalize(oldText)
    let range: { from: number; to: number } | undefined
    for (const fragment of file.fragments) {
      if (!normalize(fragment.text).includes(quote)) continue
      const before = fragment.epoch === doc.epoch && fragment.documentId === doc.documentId
        ? fragment.revision === doc.revision ? source : revisionSource(fragment.revision) : undefined
      if (before === undefined || before.slice(fragment.from, fragment.from + fragment.text.length) !== fragment.text) throw conflict()
      try {
        const literal = matchTextPatch(fragment.text, oldText, newText)
        const from = fragment.from + literal.from, to = fragment.from + literal.to
        const mapped = mapMarkdownRange(before, source, { kind: 'markdown-range', from, to })
        if (before !== source) {
          const anchoredById = before.includes('<') && (() => {
            const els = indexHtmlElements(before).elements
            const owner = [...els].reverse().find(el => el.id && el.full.start <= from && el.full.end >= to)
            return !!owner && els.filter(el => el.id === owner.id).length === 1
          })()
          if (!anchoredById) {
            if (!before.includes('\n')) throw conflict()
            const oldLines = before.split('\n'), nextLines = source.split('\n')
            const startRow = before.slice(0, from).split('\n').length - 1
            const endRow = before.slice(0, Math.max(from, to - 1)).split('\n').length - 1
            const lo = startRow > 0 && oldLines[startRow - 1]!.trim() ? startRow - 1 : startRow
            const hi = endRow + 1 < oldLines.length && oldLines[endRow + 1]!.trim() ? endRow + 1 : endRow
            if (sequenceSourceEditRanges(oldLines, nextLines).some(e => e.from <= hi && (e.to > lo || e.from === e.to && e.from >= lo && e.from <= hi + 1)))
              throw conflict()
          }
        }
        if (range && (range.from !== mapped.from || range.to !== mapped.to)) throw conflict()
        range = { from: mapped.from, to: mapped.to }
      } catch { throw conflict() }
    }
    if (file.text !== undefined) {
      // Preserve the original planner for whole manuscripts, including HTML frames.
      if (!range) return edit
      if (normalize(file.text).includes(quote)) {
        const prior = matchTextPatch(file.text, oldText, newText)
        const mapped = mapMarkdownRange(file.text, source, { kind: 'markdown-range', from: prior.from, to: prior.to })
        if (mapped.from !== range.from || mapped.to !== range.to) throw conflict()
        return edit
      }
    }
    if (!range) throw conflict()
    return { ...edit, range }
  })
  return { edits, expectedVersion: String(doc.revision) }
}

/** Preserve the entire matched span when resolving a rejected patch against
 * later human edits. A character diff of the proposed text loses that scope. */
export function mergeCorrectedPatch(base: string, current: string, patch: ReturnType<typeof applySourceEdits>) {
  const edits = sourceEditsFromChanges(base, patch.source, patch.changes)
  if (!edits) throw new Error('无法还原补丁基稿，未提交。')
  const plan = planSourceEditMerge(base, documentSourceEdits(base, current), edits)
  if (plan.conflicts.length) throw new Error('当前稿同处已修改，未覆盖。请先读当前内容。')
  const source = mergedDocumentSource(plan)
  const changes = documentSourceEdits(patch.source, source).reverse().map(e => ({ ...e, inserted: e.text.length }))
  return { source, ranges: patch.ranges.map(range => mapAcknowledgedRange(range, changes, 'literal')) }
}

/** Only advance a complete manuscript the caller actually delivered. Project
 * this commit back onto that manuscript, excluding unrelated local changes. */
export function advanceAuthorSource(base: string, before: string, after: string) {
  if (base === before) return after
  const plan = planDocumentSourceMerge(before, base, after)
  if (plan.conflicts.length) throw new Error('当前稿同处已修改，请先读当前内容。')
  return mergedDocumentSource(plan)
}

/** Apply this author's committed edits to what they saw. Another person's
 * simultaneous change is preserved in the live document, not adopted as intent. */
export function authorSourceAfterEdits(session: DocumentSession, runId: string, revision: number, through: number, base?: string) {
  let acknowledged = revision
  for (const change of session.committedChangesSince(revision)) {
    if (change.result.revision > through) break
    if (change.runId === runId) {
      acknowledged = change.result.revision
      if (base === undefined) continue
    }
    const edit = change.sourceChange
    if (edit?.kind === 'unchanged') continue
    if (edit?.kind !== 'changed') throw new Error('无法取得写入依据，请重新读取当前稿。')
    if (change.runId !== runId) {
      base ??= edit.before
    } else {
      base = advanceAuthorSource(base!, edit.before, edit.after)
    }
  }
  return { source: base, acknowledged }
}

/** A change notice advances the comparison snapshot, not a whole-file read.
 * Carry only the difference still needed for a later three-way merge. */
export function pendingRewriteSource(session: DocumentSession, runId: string, revision: number, through: number, base?: string) {
  if (revision === through) return base
  try {
    return authorSourceAfterEdits(session, runId, revision, through, base).source
  } catch {
    // An overlapping edit cannot settle the earlier difference.
    const previous = session.readRevision(revision)
    return base ?? (previous && isSourceDocumentModel(previous.model) ? previous.model.source : undefined)
  }
}

export interface SourceEditRequest {
  filename: string
  operationId: string
  version: string
  source: string
  /** Last complete manuscript plus the author's own acknowledged changes.
   * A caller explicitly authorized to replace the current version may supply it. */
  base?: string
  edit: FilePatch | { content: string }
  inline?: (source: string, edits: LocatedEdit[]) => Promise<void>
}

/** Resolve against a single snapshot. A version or a patch ACK alone never
 * qualifies as a complete read. No document, tool menu or file access here. */
export async function planSourceEdit({ filename, operationId, version, source, base, edit, inline }: SourceEditRequest) {
  const html = /\.html?$/i.test(filename)
  const rebased = base !== undefined && base !== source
  const context = { base, rebased, html }
  if (!('content' in edit)) {
    const edits = planVersionedPatch(operationId, version, source, edit, html, base)
    if (html) await inline?.(source, edits)
    return { ...context, edits, replaceFile: false }
  }
  if (base === undefined) throw new Error('整稿替换前请先读取完整原件。')
  const whole = { from: 0, to: source.length, text: edit.content }
  if (html) {
    // Inline author HTML before encoding the nested JSON field.
    await inline?.(source, [whole])
    const frame = nativeFrameEdit(source, base, { mode: 'replace', content: whole.text })
    if (frame) return { ...context, edits: [frame], replaceFile: false }
  }
  whole.text = mergeAuthorSource(filename, base, source, whole.text)
  return { ...context, edits: [whole], replaceFile: !rebased }
}

export function hasSourceOverrides(source: string) {
  return source.includes(HTML_AUTHORING_DATA_ID) || hasHtmlTextOverrides(source)
}

type Range = { from: number; to: number }

/** Apply locations from the same snapshot, preserving the order of receipts.
 * Playback records can move other locations and must participate in the exact
 * changes used by the Session, including for a single visible hand edit. */
export function applySourceEdits(source: string, { edits, html, base, replaceFile }: {
  edits: readonly LocatedEdit[]; html: boolean; base?: string; replaceFile?: boolean
}) {
  const changes: SourceSplice[] = [], ranges: Range[] = []
  const advisories: { step: number; code: 'authoring-preserved'; message: string }[] = []
  for (const [i, { from, to, notice }] of edits.entries()) {
    if (notice) advisories.push({ step: i + 1, code: 'authoring-preserved', message: notice })
    if (splitsSurrogate(source, from) || splitsSurrogate(source, to))
      throw new Error('替换范围不能拆开 UTF-16 代理对')
  }
  if (!html || !hasSourceOverrides(source)) {
    // No secondary edits. Apply once and give Session exact right-to-left
    // splices, each in the coordinates of its immediate predecessor.
    const next = applyTextPatches(source, edits, (i, { from, to, text }, start) => {
      ranges[i] = { from: start, to: start + text.length }
      changes.push({ from, to, inserted: text.length })
    })
    return { source: next, ranges, changes: changes.reverse(), advisories }
  }
  for (const [i, edit] of edits.entries()) {
    const { from, to, text } = mapAcknowledgedRange(edit, changes, 'literal')
    const next = reconcileHtmlRewrite(source, source.slice(0, from) + text + source.slice(to), replaceFile ? 'replace-file' : { from, to }, base)
    const applied = [{ from, to, inserted: text.length }, ...next.changes]
    if (next.notice) advisories.push({ step: i + 1, code: 'authoring-preserved', message: next.notice })
    for (let j = 0; j < i; j++) ranges[j] = mapAcknowledgedRange(ranges[j]!, applied)
    ranges.push(from === 0 && to === source.length ? { from, to: next.source.length }
      : mapAcknowledgedRange({ from, to: from + text.length }, next.changes))
    changes.push(...applied)
    source = next.source
  }
  return { source, changes, ranges, advisories }
}
