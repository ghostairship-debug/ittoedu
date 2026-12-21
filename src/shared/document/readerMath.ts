import { decodeHtmlEntities, scanHtmlSource } from '../html/htmlSourceScanner'
import { renderDocumentMath } from './render'

/** Only convert formula delimiters in ordinary text. Preserve source examples,
 * author scripts, attributes, existing MathML and unrecognised TeX verbatim. */
export function* readerMathFields(html: string) {
  if (!/\\[([]|\$\$/.test(html)) return
  const literal = new Set(['pre', 'code', 'kbd', 'samp', 'math', 'svg', 'template'])
  const stack: string[] = []
  for (const { kind, name, selfClosing, span } of scanHtmlSource(html).tokens) {
    if (name && literal.has(name)) {
      if (kind === 'start-tag' && !selfClosing) stack.push(name)
      if (kind === 'end-tag' && stack.at(-1) === name) stack.pop()
    }
    if (kind !== 'text' || stack.length) continue
    const text = html.slice(span.start, span.end)
    for (const match of text.matchAll(/(?<!\\)(?:\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$)/g)) {
      const start = span.start + match.index!
      yield { start, end: start + match[0].length, display: match[1] === undefined,
        latex: decodeHtmlEntities(match[1] ?? match[2] ?? match[3]!) }
    }
  }
}

export function renderReaderMath(html: string): string {
  let result = '', offset = 0
  for (const field of readerMathFields(html)) {
    let rendered: string
    try { rendered = renderDocumentMath(field.latex, field.display) }
    catch { continue }
    result += html.slice(offset, field.start) + rendered
    offset = field.end
  }
  return result + html.slice(offset)
}
