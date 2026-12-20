import { indexHtmlElements } from './htmlSourceScanner'
import type { HtmlEntryStylePatch } from '../workbench/htmlPreview'

/** null means this entry needs an explicit project refresh. Only style text may differ. */
export function entryStyleChanges(before: string, after: string): HtmlEntryStylePatch[] | null {
  if (before === after) return []
  const styles = (source: string) => indexHtmlElements(source).elements.filter(node => node.name === 'style' && node.endTag)
  const previous = styles(before), current = styles(after)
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
