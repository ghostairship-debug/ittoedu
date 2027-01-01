import diff from 'fast-diff'
import { createHtmlSourceLocator, escapeHtmlText } from './htmlSourceLocator'
import { liveField } from './liveEdit'
import type { HtmlParagraph, HtmlPreviewTargetReport } from './preview/contracts'
import { splice, type Patch } from './programRouteSource'
import { speechSourcePatches } from './speechSource'

type RunChange = { run: HtmlPreviewTargetReport & Pick<HtmlParagraph['runs'][number], 'sourceTextIndex'>; value: string }

/** Unchanged islands retain their original styles and DOM addresses even
 * when the user edits both ends of the paragraph before committing. */
export function paragraphChanges(paragraph: HtmlParagraph, next: string): RunChange[] {
  const { runs, text } = paragraph
  const values = runs.map(() => '')
  let pos = 0, index = 0, deletion: number | undefined
  for (const [op, fragment] of diff(text, next)) {
    if (op === diff.INSERT) {
      // Replacements adopt the first replaced character's style. At a
      // boundary, prefer the word the insertion is extending.
      const at = deletion ?? pos
      let owner = runs.findIndex(run => run.end > at)
      if (owner < 0) owner = runs.length - 1
      else if (owner && deletion === undefined && runs[owner - 1]!.end === at
        && !/\s/.test(text[at - 1]!)) owner--
      values[owner] += fragment
      deletion = undefined
      continue
    }
    const end = pos + fragment.length
    deletion = op === diff.DELETE ? pos : undefined
    while (index < runs.length) {
      const run = runs[index]!
      if (run.start >= end) break
      if (op === diff.EQUAL) values[index] += text.slice(Math.max(pos, run.start), Math.min(end, run.end))
      if (run.end > end) break
      index++
    }
    pos = end
  }
  return runs.flatMap((run, i) => {
    // A soft space before <br> is in the source Text, but does not need
    // a second caret stop next to the newline shown by the input.
    const value = values[i] + run.rawText.slice(run.end - run.start)
    return value === run.rawText ? [] : [{ run, value }]
  })
}

/** The caller owns revision checks and commits once. Resolve every static
 * span against the same source, then let live writers update that draft. */
export function editParagraphSource(source: string, changes: RunChange[]): string {
  const locator = createHtmlSourceLocator(source)
  const patches: Patch[] = []
  const dynamic: RunChange[] = []
  const unavailable = '这段文字的来源已变化，请重新选择。'
  for (const { run, value } of changes) {
    if (run.rawText === value) continue
    const scope = run.authoring?.record.scope
    if (run.kind !== 'text' || run.attributeName !== null || run.observedText || scope?.['html:frame']
      || scope?.['document:path'] || scope?.['html:sources'] && scope['html:sources'] !== '[]') throw new Error(unavailable)
    if (run.scriptCreated) {
      dynamic.push({ run, value })
      continue
    }
    const index = run.sourceTextIndex ?? run.live?.index ?? run.authoring?.record.binding.textIndex
    const target = locator.locateTarget(run, { documentId: '', epoch: '', revision: 0, bindingVersion: 0 }, index)
    if (target.status !== 'editable' || !target.locator.valueSpan) throw new Error(unavailable)
    let text = escapeHtmlText(value)
    if (text.includes('\n') && (target.locator.expectedRaw.includes('\r\n') || source.includes('\r\n') && !/(^|[^\r])\n/.test(source)))
      text = text.replaceAll('\n', '\r\n')
    patches.push({ ...target.locator.valueSpan, text })
  }
  const patched = splice(source, [...patches, ...speechSourcePatches(source, patches)])
  if (patched === undefined) throw new Error(unavailable)
  let result = patched
  // Each live writer captures its input source. Resolve the next one again
  // so its replacement retains earlier changes and the existing redraw reader.
  for (const { run, value } of dynamic) {
    if (run.live?.text !== run.rawText) throw new Error(unavailable)
    const updated = liveField(result, run.live)?.replace(value)
    if (updated === undefined || updated === result) throw new Error(unavailable)
    result = updated
  }
  return result
}
