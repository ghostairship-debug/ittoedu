import { inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'
import { trialProjection, type TrialPresentation } from './trialPresentation'

export interface TrialReading { key: string; label: string; value: string }
export interface TrialTextEdit { from: number; key: string; text: string }

/** Only the original row of the calculated series is a fact about the workbook.
 * Neither the author's opening choice nor the reader's temporary value belongs here. */
export function trialReadings(view: TrialPresentation, series: XlsxTrialSeries,
  actual = trialProjection(view, series, series.original)): TrialReading[] {
  const decision = series.decision!
  const readings = [
    { key: 'result', label: '判定 ' + decision.cell, value: actual.result },
    { key: 'original', label: (decision.inputLabel || view.label) + ' ' + series.input, value: String(series.original) },
    { key: 'reference', label: decision.threshold.label + ' ' + decision.threshold.cell,
      value: actual.reference + (actual.percent ? '%' : '') },
  ]
  const numbers = { numerator: '分子合计', denominator: '分母合计', required: '分子分界值' }
  for (const key of Object.keys(numbers) as (keyof typeof numbers)[]) {
    if (actual[key] !== undefined) readings.push({ key, label: numbers[key], value: String(actual[key]) })
  }
  for (const { id, source } of view.points)
    readings.push({ key: id, label: source + ' ' + id, value: actual.labels[id] })
  return readings
}

// Surround only the explicitly chosen text node. Inline elements, CSS selectors,
// text-node indexes and the author's own IDs stay intact. A copied/moved cell
// carries its reference. An independent edit to the text wins on later refreshes.
const start = '<!--glx-trial:'
const end = '<!--/glx-trial-->'
const encode = (value: string) => encodeURIComponent(value).replaceAll('-', '%2D')
const marker = (id: string, key: string, value: string) => start + encode(id) + ':' + encode(key) + ':' + encode(value) + '-->'
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const lineAt = (html: string, from: number) => html.slice(0, from).split('\n').length

export function trialTextReference(html: string, from: number, to: number) {
  if (!html.startsWith(end, to) || !html.startsWith('-->', from - 3)) return
  const at = html.lastIndexOf('<!--', from - 3)
  if (at < 0 || !html.startsWith(start, at)) return
  const parts = html.slice(at + start.length, from - 3).split(':')
  if (parts.length !== 3) return
  try {
    const [id, key, value] = parts.map(decodeURIComponent)
    return { id, key, value, from: at, to: to + end.length }
  } catch { return }
}

type TextField = TrialTextEdit & { to: number; line: number; context: string; local: boolean }
export function trialTextFields(html: string, id: string) {
  const fields: TextField[] = []
  const walk = (node: HtmlSourceNode, context: HtmlSourceNode) => {
    if (node.kind === 'source' || /^(?:head|iframe|template|noscript|textarea|svg|select)$/.test(node.name)
      || node.attributes['data-trial-table'] || Object.hasOwn(node.attributes, 'hidden')) return
    if (node.kind === 'text' && node.address && node.value) {
      const { from, to } = node.address
      const link = trialTextReference(html, from, to)
      if (link && link.id !== id) return
      const label = (n: HtmlSourceNode): string => n.value ?? (n.kind === 'element' ? n.children.map(label).join('') : '')
      fields.push({ from: link?.from ?? from, to: link?.to ?? to, text: node.value, key: link?.key ?? '',
        line: lineAt(html, from), context: label(context).replace(/\s+/g, ' ').trim().slice(0, 70),
        local: !!link && node.value.trim() !== link.value })
      return
    }
    if (/^(?:div|header|section|p|h[1-6]|li|tr|figcaption)$/.test(node.name)) context = node
    for (const child of node.children) walk(child, context)
  }
  for (const root of inspectHtmlSource(html).roots) walk(root, root)
  return fields
}

function write(html: string, id: string, field: TextField, value: TrialTextEdit, readings: TrialReading[]) {
  let replacement = escape(value.text)
  if (value.key) {
    const reading = readings.find(item => item.key === value.key)
    if (!reading) throw Error('实报读数已变化，请重新选择。')
    const text = field.text.replace(/\S[\s\S]*?(?=\s*$)/, () => reading.value)
    replacement = marker(id, reading.key, reading.value) + escape(text) + end
  }
  return html.slice(0, field.from) + replacement + html.slice(field.to)
}

export function editTrialText(html: string, id: string, readings: TrialReading[], edits: TrialTextEdit[]) {
  const changes = new Map(edits.map(edit => [edit.from, edit]))
  for (const field of trialTextFields(html, id).reverse()) {
    const change = changes.get(field.from)
    if (change) html = write(html, id, field, change, readings)
    changes.delete(field.from)
  }
  if (changes.size) throw Error('页内文字已变化，请核对当前稿。')
  return html
}

export function refreshTrialText(html: string, id: string, readings: TrialReading[]) {
  const review: { line: number; text: string }[] = []
  if (!html.includes(start + encode(id) + ':')) return { html, review }
  for (const field of trialTextFields(html, id).reverse()) {
    if (!field.key) continue
    const reading = readings.find(item => item.key === field.key)
    if (field.local || !reading) {
      review.push({ line: field.line, text: field.text + (field.local ? '（保留手改）' : '（原读数已不存在）') })
    } else if (field.text.trim() !== reading.value) html = write(html, id, field, field, readings)
  }
  return { html, review }
}
