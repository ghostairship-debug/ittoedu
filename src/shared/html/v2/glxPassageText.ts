import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource } from '../htmlSourceScanner'

export type Passage = { source: string; from: number; to: number }

/** Keep the displayed quotation and its authored source offsets together.
 * An inline annotation owns a separate popup, not part of the quoted term. */
export function selectedPassage({ source, from, to }: Passage) {
  const text = source.slice(from, to)
  if (!text.includes('<')) return decodeHtmlEntities(text)
  const { tokens } = scanHtmlSource(text)
  const hidden = new Set(tokens.filter(t => t.kind === 'start-tag' &&
    t.attributes?.some(a => a.name === 'popover' || a.name === 'hidden')).map(t => t.span.start))
  const skip = new Map<number, number>()
  if (hidden.size) for (const { startTag, full } of indexHtmlElements(text, tokens).elements)
    if (hidden.has(startTag.start)) skip.set(full.start, full.end)
  let result = '', resume = 0
  for (const { span, kind } of tokens) {
    if (span.start < resume) continue
    if (kind === 'start-tag') resume = skip.get(span.start) ?? resume
    if (kind === 'text') result += decodeHtmlEntities(text.slice(span.start, span.end))
  }
  return result
}
