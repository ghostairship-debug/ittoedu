import { parse, type DefaultTreeAdapterTypes } from 'parse5'

export type HtmlDocumentKind = 'document' | 'fragment'

// The parser always records a standard doctype in its initial insertion mode.
// Check this prefix without building a tree for the document's scripts or media.
const leadingHtmlDoctype = /^[\t\n\f\r ]*<!doctype[\t\n\f\r ]+html[\t\n\f\r ]*>/i

/** Read author syntax before resource projection adds implicit html/head/body elements. */
export function htmlDocumentKind(source: string | DefaultTreeAdapterTypes.Document): HtmlDocumentKind {
  if (typeof source === 'string' && leadingHtmlDoctype.test(source)) return 'document'
  const document = typeof source === 'string' ? parse(source, { sourceCodeLocationInfo: true }) : source
  const html = document.childNodes.find((node): node is DefaultTreeAdapterTypes.Element => 'tagName' in node)
  const authored = document.childNodes.some(node => node.nodeName === '#documentType')
    || html?.sourceCodeLocation?.startTag
    || html?.childNodes.some(node => 'tagName' in node && ['head', 'body'].includes(node.tagName) && node.sourceCodeLocation?.startTag)
  return authored ? 'document' : 'fragment'
}
