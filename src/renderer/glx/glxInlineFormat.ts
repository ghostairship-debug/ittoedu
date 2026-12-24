import type { TextRun, TextRunStyle } from '../../shared/contracts/native-v1/types'
import { flowRichTextSegments } from '../../shared/flowRichTextSegments'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { inlineTextBreakStyle } from '../../shared/html/liveEdit'
import { patchCompositionInlineStyle } from '../../shared/composition/inlineStyle'
import { bindListItem, pickListItem } from '../../shared/html/v2/listItemBinding'
import { elementAt, type EditorHit, type Field } from './glxSourceEditing'

// A word styled by the user may be inside a span. Reopen the same surrounding
// text box without changing the span or applying the layout to an entire page.
export function inlineBoxPath(hit: EditorHit) {
  let end = hit.path.length
  while (end && /^(span|strong|em|b|i|u|mark|small|sub|sup)$/.test(hit.path[end - 1].name)) end--
  const tag = hit.path[end - 1]?.name
  if (tag && (/^(p|h[1-6]|li|blockquote|pre|aside)$/.test(tag) || tag === 'div' && end === hit.path.length))
    return hit.path.slice(0, end)
}

export function formatInlineBox(source: string, hit: EditorHit, patch: Record<string, string>, breaks?: 'pre' | 'pre-line' | 'remove') {
  const path = inlineBoxPath(hit)
  const box = path && elementAt(inspectHtmlSource(source), path)
  if (!box?.address) throw new Error('文字框位置已变化，请重新选择。')
  const style = breaks ? inlineTextBreakStyle(box.attributes.style, breaks) : undefined
  if (style === box.attributes.style && !Object.keys(patch).length) return source
  const result = applyHtmlSourceEdit(source, style !== undefined && style !== box.attributes.style
    ? { type: 'attributes', target: box.address, patch: { style: patchCompositionInlineStyle(style ?? '', patch) || null } }
    : { type: 'style', target: box.address, patch })
  if (!result.ok) throw new Error(result.message)
  return result.source
}

export function inlineFormatTarget(source: string, hit: EditorHit, field: Field) {
  const row = hit.list && pickListItem(source, hit.list)
  if (row) return { kind: 'record' as const, row }
  if (hit.origin || hit.latex !== undefined) return
  const element = elementAt(inspectHtmlSource(source), hit.path)
  if (!element?.address || ['script', 'style', 'textarea', 'option', 'title', 'select'].includes(element.name) ||
      hit.path.some(step => step.name === 'math')) return
  const root = hit.path.map(step => step.name).lastIndexOf('svg')
  const svg = root >= 0
  if (svg && (!['text', 'tspan', 'textPath'].includes(element.name) ||
      hit.path.slice(root).some(step => step.name === 'foreignObject'))) return
  const run = element.children.find(n => n.kind === 'text' && n.address &&
    field.from >= n.address.from && field.to <= n.address.to)
  if (run?.address) return { kind: 'text' as const, element, svg,
    isolated: element.children.length === 1 && field.from === run.address.from && field.to === run.address.to }
}

export function inlineCss(style: TextRunStyle, svg = false) {
  const css: Record<string, string> = {}
  if (style.bold !== undefined) css['font-weight'] = style.bold ? '700' : '400'
  if (style.italic !== undefined) css['font-style'] = style.italic ? 'italic' : 'normal'
  if (style.underline !== undefined) css['text-decoration-line'] = style.underline ? 'underline' : 'none'
  if (style.fontFamily) css['font-family'] = style.fontFamily
  if (style.fontSize) css['font-size'] = style.fontSize + 'px'
  if (style.color) css[svg ? 'fill' : 'color'] = style.color
  if (svg && style.highlightColor) throw new Error('图形文字不支持背景高亮。')
  if (!svg && style.highlightColor !== undefined) css['background-color'] = style.highlightColor || 'transparent'
  return css
}

// Only the original text run is split. Keep adjacent links, inline elements,
// markup, event handlers and the author's paragraph structure in the source.
export function formatInlineSource(source: string, hit: EditorHit, field: Field, value: string, runs: TextRun[]) {
  if (!runs.length) return field.replace(value)
  const target = inlineFormatTarget(source, hit, field)
  if (!target) throw new Error('当前文字没有可单独修改的格式。')
  const pieces = flowRichTextSegments(value, runs)
  if (target.kind === 'record' && hit.list) {
    if (pieces.length !== 1) throw new Error('数据字段的格式只作用于整条文字。')
    const { fields, selection } = target.row
    const document = { id: hit.list.host, source, version: source, kind: 'html' as const }
    const style = Object.fromEntries(Object.entries(inlineCss(pieces[0].style)).map(([key, to]) => {
      const old = fields.get('style.' + key)
      if (!old) throw new Error('这项格式来自共享模板，未改动其他记录。')
      return [key, { from: old.value, to }]
    }))
    const binding = bindListItem(document, selection, { style,
      ...(field.value !== value && { text: { from: field.value, to: value } }) })
    const result = binding.status === 'bound' ? binding.apply(document) : binding
    if (result.status === 'rejected') throw new Error(result.reason)
    return result.source
  }
  if (target.kind !== 'text') throw new Error('文字的来源已变化。')
  if (pieces.length === 1 && target.isolated) {
    const updated = value === field.value ? source : field.replace(value)
    const element = elementAt(inspectHtmlSource(updated), hit.path)
    if (!element?.address) throw new Error('格式目标已变化。')
    const result = applyHtmlSourceEdit(updated, { type: 'style', target: element.address, patch: inlineCss(pieces[0].style, target.svg) })
    if (!result.ok) throw new Error(result.message)
    return result.source
  }
  // A tspan inherits the original SVG text cursor. Keep coordinates, text
  // anchors and transforms on the author's original positioning element.
  const tag = target.svg ? 'tspan' : 'span'
  const body = pieces.map(piece => {
    const style = Object.entries(inlineCss(piece.style, target.svg)).map(([k, v]) => k + ': ' + v).join('; ')
    const text = escapeHtmlText(piece.text)
    return style ? '<' + tag + ' style="' + escapeHtmlAttribute(style, '"') + '">' + text + '</' + tag + '>' : text
  }).join('')
  return source.slice(0, field.from) + body + source.slice(field.to)
}
