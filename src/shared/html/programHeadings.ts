import type { DefaultTreeAdapterTypes } from 'parse5'
import { parseHtmlSourceDocument } from './htmlSourceParser'
import type { HtmlSpan } from './htmlSourceScanner'

type Element = DefaultTreeAdapterTypes.Element
export function* programElements(node: DefaultTreeAdapterTypes.ParentNode): Generator<Element> {
  for (const child of node.childNodes) {
    if (!('tagName' in child)) continue
    yield child
    yield* programElements(child)
  }
}

export function isProgramHeading(node: Element) {
  return /^h[1-6]$/.test(node.tagName) || node.attrs.some(a => a.name === 'role' && a.value === 'heading')
}

// The player resolves heading: by the entire element's textContent, including
// inline markup. A name is usable only when exactly one heading has that text.
function text(node: DefaultTreeAdapterTypes.Node): string {
  return 'value' in node ? node.value : 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function headingAt(html: string, span: HtmlSpan) {
  const headings = [...programElements(parseHtmlSourceDocument(html))].filter(isProgramHeading)
  const matches = headings.filter(({ sourceCodeLocation: loc }) =>
    loc?.startTag && loc.startTag.endOffset <= span.start && loc.endOffset >= span.end)
  if (matches.length !== 1) return
  const title = (node: Element) => text(node).replace(/\s+/g, ' ').trim()
  const value = title(matches[0])
  return { start: matches[0].sourceCodeLocation!.startOffset, value, count: headings.filter(h => title(h) === value).length }
}

/** Only a checked text splice can prove that the two headings share a source
 * element. Do not infer a rename from matching indices in arbitrary documents. */
export function renamedProgramHeading(html: string, next: string, span: HtmlSpan) {
  const before = headingAt(html, span)
  if (!before?.value) return
  const after = headingAt(next, { start: span.start, end: span.end + next.length - html.length })
  if (after?.start !== before.start || after.value === before.value) return
  // A surviving namesake cannot inherit the old stop. The same applies to a
  // new collision: a different heading can later take the vacated name.
  const unique = before.count === 1 && after.count === 1 && after.value !== ''
  return { from: before.value, to: unique ? after.value : null }
}
