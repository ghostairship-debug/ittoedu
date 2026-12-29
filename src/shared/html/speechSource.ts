import type { DefaultTreeAdapterTypes } from 'parse5'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { parseHtmlSourceDocument } from './htmlSourceParser'
import { decodeHtmlEntities, parseHtmlStartTag } from './htmlSourceScanner'
import type { Patch } from './programRouteSource'
import { syncReadAloud } from './syncReadAloud'

/** Extra attribute splices for exact, HTML-encoded Text replacements. Use a
 * private tree so a later word sees the prior edits but cached reads do not. */
export function speechSourcePatches(source: string, text: readonly Patch[]): Patch[] {
  if (!text.length || !/data-/i.test(source)) return []
  const edits = new Map(text.map(patch => [patch.start, patch]))
  const attributes = new Map<number, Patch>()
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('childNodes' in node) {
      for (const child of 'content' in node ? node.content.childNodes : node.childNodes) visit(child)
      return
    }
    if (!('value' in node) || !node.sourceCodeLocation) return
    const { startOffset, endOffset } = node.sourceCodeLocation
    const change = edits.get(startOffset)
    if (!change || endOffset !== change.end) return
    const next = decodeHtmlEntities(change.text.replace(/\r\n?/g, '\n'))
    syncReadAloud(node, next, (target, name, value) => {
      const element = target as DefaultTreeAdapterTypes.Element
      const attr = element.attrs.find(a => a.name === name)
      const tag = element.sourceCodeLocation?.startTag
      const field = tag && parseHtmlStartTag(source, tag.startOffset)?.attributes.find(a => a.name === name)
      if (!attr || !field?.valueSpan) return
      attr.value = value
      const replacement = field.quote ? escapeHtmlAttribute(value, field.quote) : '"' + escapeHtmlAttribute(value, '"') + '"'
      // Multiple runs may change one speaker. Only emit its final value.
      attributes.set(field.valueSpan.start, { ...field.valueSpan, text: replacement })
    })
    node.value = next
  }
  visit(parseHtmlSourceDocument(source))
  return [...attributes.values()]
}
