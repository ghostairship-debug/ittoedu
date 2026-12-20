import { documentSourceEdits, mergedDocumentSource, planDocumentSourceMerge, sequenceSourceEditRanges } from '../../shared/document/sourceMerge'
import type { EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'

type Paragraph = Extract<EmbeddedOfficeSnapshot['inspection'], { format: 'docx' }>['paragraphs'][number]

function unique(values: (string | undefined)[]) {
  const index = new Map<string, number>()
  values.forEach((value, at) => {
    if (value?.trim()) index.set(value, index.has(value) ? -1 : at)
  })
  return (value?: string) => {
    const at = value && index.get(value)
    return typeof at === 'number' && at >= 0 ? at : undefined
  }
}

// A surviving text fragment can rule out a unique match, never establish it.
function sharesText(before: string, after: string) {
  let start = 0
  for (const { from, to } of documentSourceEdits(before, after)) {
    if (/[\p{L}\p{N}]/u.test(before.slice(start, from))) return true
    start = to
  }
  return /[\p{L}\p{N}]/u.test(before.slice(start))
}

// Word processors can rebuild the entire package, including paragraph ids.
// Retained paragraph identities win over copies of the old text. Only fall
// back to the text when there is no contradictory identity evidence.
function align(original: Paragraph[], next: Paragraph[], returnedText?: (index: number) => string | undefined) {
  const before = original.map(p => p.text), after = next.map(p => p.text)
  const oldId = unique(original.map(p => p.paraId)), newId = unique(next.map(p => p.paraId))
  const oldText = unique(before), newText = unique(after)
  const at = new Map<number, number>(), used = new Set<number>()
  const assign = (i: number, j: number) => { at.set(i, j); used.add(j) }
  for (const [i, p] of original.entries()) {
    const byId = oldId(p.paraId) === i ? newId(p.paraId) : undefined
    if (byId !== undefined) assign(i, byId)
  }
  const retainedIds = at.size > 0
  const incompatible = (i: number, j: number) => retainedIds && (original[i].paraId || next[j].paraId)
  const ranges = sequenceSourceEditRanges(before, after)
  // A unique copy of the old wording elsewhere is not the original paragraph.
  // Anchor only unchanged runs in the common sequence, never a moved match
  // across a changed run. A neighbouring insertion may itself be the edited
  // original, with the old wording copied immediately before or after it.
  const ambiguous = new Set<number>()
  for (const { from, to, nextFrom, nextTo } of ranges) {
    if (from !== to) continue
    for (const i of [from - 1, from]) {
      if (!before[i] || at.has(i)) continue
      const returned = returnedText?.(i)
      for (let j = nextFrom; j < nextTo; j++) {
        if (used.has(j) || incompatible(i, j)) continue
        if (!sharesText(before[i], after[j]) && (!returned || !sharesText(returned, after[j]))) continue
        ambiguous.add(i)
        break
      }
    }
  }
  let start = 0
  for (const { from, to, nextFrom } of [...ranges, { from: before.length, to: before.length, nextFrom: after.length }]) {
    for (let i = start; i < from; i++) {
      const j = nextFrom - (from - i)
      if (at.has(i) || ambiguous.has(i) || used.has(j) || incompatible(i, j)) continue
      if (oldText(before[i]) === i && newText(before[i]) === j) assign(i, j)
    }
    start = to
  }
  const oldValues = new Set(before), newValues = new Set(after)
  for (const { from, to, nextFrom, nextTo } of ranges) {
    if (to !== from + 1 || nextTo !== nextFrom + 1 || at.has(from) || used.has(nextFrom)) continue
    if (oldText(before[from]) !== from || newText(after[nextFrom]) !== nextFrom ||
      newValues.has(before[from]) || oldValues.has(after[nextFrom]) || incompatible(from, nextFrom)) continue
    const left = from > 0 && at.get(from - 1) === nextFrom - 1 && before[from - 1] === after[nextFrom - 1]
    const right = to < before.length && at.get(to) === nextTo && before[to] === after[nextTo]
    if (!left && !right) continue
    // A common heading by itself cannot identify an entirely different document.
    if (!left || !right) {
      const edits = documentSourceEdits(before[from], after[nextFrom])
      const context = before[from].slice(0, edits[0].from) + before[from].slice(edits[edits.length - 1].to)
      if (!/[\p{L}\p{N}]/u.test(context)) continue
    }
    assign(from, nextFrom)
  }
  return { at, used }
}

function paragraphs(snapshot: EmbeddedOfficeSnapshot) {
  if (snapshot.inspection.format !== 'docx') throw new Error('请选择 Word 文档。')
  return snapshot.inspection.paragraphs
}

/** Only the returned body text is authoritative. Apply native inline edits
 * against the current Word file so its formatting and GLX fields survive. */
export function wordCopyEdits(base: EmbeddedOfficeSnapshot, returned: EmbeddedOfficeSnapshot, current: EmbeddedOfficeSnapshot) {
  const original = paragraphs(base), incoming = paragraphs(returned), local = paragraphs(current)
  const remote = align(original, incoming)
  const here = align(original, local, i => {
    const j = remote.at.get(i)
    return j === undefined ? undefined : incoming[j].text
  })
  let saved: ReturnType<typeof align> | undefined
  const edits: Extract<OfficeEditContent, { format: 'docx' }>['edits'] = []
  const notices: string[] = []
  for (const [i, before] of original.entries()) {
    const j = remote.at.get(i)
    if (j === undefined || before.text === incoming[j].text) continue
    const paragraph = here.at.get(i)
    // A nearby local insertion can put an already merged replacement in a
    // larger diff range. It needs no edit, nor a second manual resolution.
    if (paragraph === undefined) {
      saved ??= align(incoming, local)
      const existing = saved.at.get(j)
      if (existing !== undefined && !here.used.has(existing) && local[existing].text === incoming[j].text) continue
    }
    if (paragraph === undefined || !local[paragraph].editable || !incoming[j].editable) {
      notices.push('回件第 ' + (j + 1) + ' 段无法确定可编辑的原位置，已跳过。')
      continue
    }
    const text = local[paragraph].text
    const plan = planDocumentSourceMerge(before.text, text, incoming[j].text)
    for (const conflict of plan.conflicts)
      notices.push('第 ' + (paragraph + 1) + ' 段有冲突，保留工程「' + conflict.local + '」，回件为「' + conflict.remote + '」。')
    const fields = current.fieldInfo
    const id = fields?.paragraphs.find(p => p.paragraph === paragraph)?.id
    const changes = documentSourceEdits(text, mergedDocumentSource(plan))
    for (const { from, to, text: insert } of changes.reverse()) {
      if (fields?.fields.some(f => f.paragraphId === id && from <= f.start + f.value.length && to >= f.start)) {
        notices.push('第 ' + (paragraph + 1) + ' 段的改动触及关联字段，已保留关联文字。')
        continue
      }
      edits.push({ type: 'replaceRange', start: { paragraph, offset: from }, end: { paragraph, offset: to },
        paragraphs: [{ runs: [{ text: insert }] }] })
    }
  }
  if (remote.used.size !== incoming.length || remote.at.size !== original.length)
    notices.push('有增删、重复或无法对应的段落，未合入这些改动。请核对回件。')
  return { edits, notices }
}
