import { patchCompositionInlineStyle } from '../composition/inlineStyle'
import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { isTextRunStyle } from './htmlTextRunStyle'
import { liveLiteral } from './liveLiteral'
import type { LiveTarget } from './liveTarget'

export type GeneratedFormat = {
  selector: string
  index: number
  frame?: string
  before: string
  pieces: { text: string; style?: string }[]
  reverse?: boolean
}

// Split only a literal that is itself emitted as HTML. A data field, an
// escaped substitution and textContent must never receive markup as data.
export function generatedFormatField(source: string, target?: LiveTarget) {
  if (!target?.text || target.text.trim() !== target.text || target.index === undefined ||
    /^(option|textarea|title|style|script|select|math)$/i.test(target.tag)) return
  const { tag, selector, text, index } = target
  const literal = liveLiteral(source, { tag, selector, text })
  if (!literal?.replaceMarkup && !literal?.factory) return
  const replace = literal.replaceMarkup
  const factory = literal.factory
  const svg = /^(text|tspan|textpath)$/i.test(tag)
  const part = svg ? 'tspan' : 'span'
  return { svg, from: literal.from, to: literal.to,
    format(runs: { text: string; patch?: Record<string, string | null> }[]) {
      const pieces = runs.filter(run => run.text).map(({ text, patch }) => {
        if (!patch) return { text }
        if (!isTextRunStyle(patch) || svg && 'background-color' in patch) throw new Error('无法将这种格式应用于所选文字。')
        const style = patchCompositionInlineStyle('', patch)
        if (/[<>]|url\s*\(|image-set\s*\(/i.test(style)) throw new Error('所选文字的样式含外部内容。')
        return style ? { text, style } : { text }
      })
      if (!pieces.some(p => p.style)) return
      const format = { selector, index, before: text, pieces } satisfies GeneratedFormat
      if (factory) {
        const encode = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')
        const children = runs.filter(run => run.text).map(({ text, patch }, index) => {
          if (!pieces[index]!.style || !patch) return encode(text)
          const style = Object.fromEntries(Object.entries(patch).map(([key, value]) =>
            [key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), value]))
          const props = { key: 'run-' + index, style }
          const args = factory.method === 'createElement' ? encode(props) + ',' + encode(text) :
            encode({ style, children: factory.method === 'jsxs' ? [text] : text }) + ',' + encode(props.key)
          return '(' + factory.callee + ')("' + part + '",' + args + ')'
        })
        return { source: source.slice(0, literal.from - 1) + '[' + children.join(',') + ']' + source.slice(literal.to + 1), format }
      }
      if (!replace) return
      const body = pieces.map(piece => {
        const value = escapeHtmlText(piece.text)
        return piece.style ? '<' + part + ' style="' + escapeHtmlAttribute(piece.style, '"') + '">' + value + '</' + part + '>' : value
      }).join('')
      return { source: replace(body), format }
    },
    range(start: number, end: number, patch: Record<string, string | null>) {
      // Browser Range offsets are UTF-16. Never split a surrogate pair.
      if (start < 0 || start >= end || end > text.length ||
        [start, end].some(i => /[\udc00-\udfff]/.test(text[i] ?? ''))) return
      return this.format([{ text: text.slice(0, start) }, { text: text.slice(start, end), patch }, { text: text.slice(end) }])
    } }
}
