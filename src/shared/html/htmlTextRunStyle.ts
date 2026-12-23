import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/decode'
import { patchCompositionInlineStyle } from '../composition/inlineStyle'
import type { HtmlTextStyleRange } from '../workbench/htmlPreview'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import type { HtmlSourceEditResult } from './htmlSourceEdits'

export const runProperties = new Set(['color', '-webkit-text-fill-color', 'fill', 'font-family', 'font-size',
  'font-weight', 'font-style', 'text-decoration-line', 'background-color'])

export function isTextRunStyle(patch: Record<string, string | null>) {
  return Object.keys(patch).every(name => runProperties.has(name))
}

// A browser Range counts decoded UTF-16. Preserve the author's spelling of
// entities and line endings, and never split a surrogate pair or an entity.
export function htmlRunSpan(raw: string, base: number, { from, to }: HtmlTextStyleRange) {
  if (from < 0 || from >= to) return
  let offset = 0, start: number | undefined
  const decoder = new EntityDecoder(htmlDecodeTree, cp => { offset += cp > 0xffff ? 2 : 1 })
  for (let i = 0; i <= raw.length && offset <= to;) {
    if (offset === from) start = base + i
    if (offset === to && start !== undefined) return { start, end: base + i }
    if (i === raw.length) break
    if (raw[i] === '&') {
      decoder.startEntity(DecodingMode.Legacy)
      const consumed = decoder.write(raw, i + 1)
      const length = consumed < 0 ? decoder.end() : consumed
      if (length) { i += length; continue }
    }
    const units = raw.codePointAt(i)! > 0xffff ? 2 : 1
    offset += units
    i += raw.startsWith('\r\n', i) ? 2 : units
  }
}

export function prepareHtmlRunStyle(source: string, valueSpan: { start: number; end: number } | null,
  patch: Record<string, string | null>, svg: boolean, range?: HtmlTextStyleRange): HtmlSourceEditResult {
  const span = valueSpan && range ? htmlRunSpan(source.slice(valueSpan.start, valueSpan.end), valueSpan.start, range) : valueSpan
  if (!span || !isTextRunStyle(patch))
    return { ok: false, reason: 'not-editable', message: '请选择同一段文字内的字符。' }
  if (!Object.values(patch).some(value => value?.trim())) return { ok: true, source, changed: false, changes: [] }
  try { return { ok: true, changed: true, ...styleHtmlRun(source, span, patch, svg) } }
  catch (error) { return { ok: false, reason: 'not-editable', message: String(error) } }
}

export function styleHtmlRun(source: string, { start, end }: { start: number; end: number },
  patch: Record<string, string | null>, svg: boolean) {
  const tag = svg ? 'tspan' : 'span'
  const open = '<' + tag + ' style="' + escapeHtmlAttribute(patchCompositionInlineStyle('', patch), '"') + '">'
  const close = '</' + tag + '>'
  return { source: source.slice(0, start) + open + source.slice(start, end) + close + source.slice(end),
    changes: [{ from: end, to: end, inserted: close.length }, { from: start, to: start, inserted: open.length }] }
}
