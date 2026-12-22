import type { TextRun, TextRunStyle } from '../../shared/contracts/native-v1/types'
import { flowRichTextSegments } from '../../shared/flowRichTextSegments'
import { escapeHtmlAttribute, escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { bindListItem, pickListItem } from '../../shared/html/v2/listItemBinding'
import { elementAt, type EditorHit, type Field } from './glxSourceEditing'

export function inlineFormatTarget(source: string, hit: EditorHit, field: Field) {
  const row = hit.list && pickListItem(source, hit.list)
  if (row) return { kind: 'record' as const, row }
  if (hit.origin || hit.latex !== undefined) return
  const element = elementAt(inspectHtmlSource(source), hit.path)
  if (!element?.address || ['script', 'style', 'textarea', 'option', 'title', 'select'].includes(element.name) ||
      hit.path.some(step => step.name === 'svg' || step.name === 'math')) return
  const run = element.children.find(n => n.kind === 'text' && n.address &&
    field.from >= n.address.from && field.to <= n.address.to)
  if (run?.address) return { kind: 'text' as const, element,
    isolated: element.children.length === 1 && field.from === run.address.from && field.to === run.address.to }
}

export function inlineCss(style: TextRunStyle) {
  const css: Record<string, string> = {}
  if (style.bold !== undefined) css['font-weight'] = style.bold ? '700' : '400'
  if (style.italic !== undefined) css['font-style'] = style.italic ? 'italic' : 'normal'
  if (style.underline !== undefined) css['text-decoration-line'] = style.underline ? 'underline' : 'none'
  if (style.fontFamily) css['font-family'] = style.fontFamily
  if (style.fontSize) css['font-size'] = style.fontSize + 'px'
  if (style.color) css.color = style.color
  if (style.highlightColor !== undefined) css['background-color'] = style.highlightColor || 'transparent'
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
    const result = applyHtmlSourceEdit(updated, { type: 'style', target: element.address, patch: inlineCss(pieces[0].style) })
    if (!result.ok) throw new Error(result.message)
    return result.source
  }
  const body = pieces.map(piece => {
    const style = Object.entries(inlineCss(piece.style)).map(([k, v]) => k + ': ' + v).join('; ')
    const text = escapeHtmlText(piece.text)
    return style ? '<span style="' + escapeHtmlAttribute(style, '"') + '">' + text + '</span>' : text
  }).join('')
  return source.slice(0, field.from) + body + source.slice(field.to)
}
