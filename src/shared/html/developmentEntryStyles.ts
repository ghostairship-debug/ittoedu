import { indexHtmlElements, type HtmlSourceScan } from './htmlSourceScanner'
import { scopeReaderEnd } from './liveStyleScope'
import type { HtmlEntryStylePatch } from '../workbench/htmlPreview'

/** null means this entry needs an explicit project refresh. Only style text may differ. */
export function entryStyleChanges(before: string, after: string, prior?: HtmlSourceScan, currentScan?: HtmlSourceScan): HtmlEntryStylePatch[] | null {
  if (before === after) return []
  const styles = (source: string, scan?: HtmlSourceScan) => indexHtmlElements(source, scan?.tokens).elements.filter(node => node.name === 'style' && node.endTag)
  const previous = styles(before, prior), current = styles(after, currentScan)
  if (before.includes('id="gl-live-style"') || after.includes('id="gl-live-style"')) {
    // A generated box has no editable start tag. Its first move adds one
    // sheet. Applying/removing just this sheet preserves live program state.
    const sheet = (source: string, list: typeof previous) => {
      const node = list.find(n => source.startsWith('<style id="gl-live-style">', n.startTag.start))
      return node ? { rest: source.slice(0, node.full.start) + source.slice(scopeReaderEnd(source, node.full.end)),
        css: source.slice(node.content.start, node.content.end).replace(/\r\n?/g, '\n') } : { rest: source, css: '' }
    }
    const a = sheet(before, previous), b = sheet(after, current)
    if (a.rest === b.rest) return [{ live: true, expected: a.css, css: b.css }]
  }
  if (previous.length !== current.length) return null
  const changes: HtmlEntryStylePatch[] = []
  const originals = new Map<string, number>()
  let left = 0, right = 0
  for (const [i, element] of previous.entries()) {
    const a = element.content, b = current[i]!.content
    if (before.slice(left, a.start) !== after.slice(right, b.start)) return null
    const expected = before.slice(a.start, a.end).replace(/\r\n?/g, '\n')
    const css = after.slice(b.start, b.end).replace(/\r\n?/g, '\n')
    originals.set(expected, (originals.get(expected) ?? 0) + 1)
    if (expected !== css) changes.push({ expected, css })
    left = a.end
    right = b.end
  }
  return before.slice(left) === after.slice(right) && changes.every(change => originals.get(change.expected) === 1) ? changes : null
}
