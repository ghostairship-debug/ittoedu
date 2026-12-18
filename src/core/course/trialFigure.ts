import { anchorOwnedDocumentAuthoring } from '../../components/web/ownedDocumentIdentity'
import { parseHtmlStartTag, scanHtmlSource, type HtmlSpan } from '../../shared/html/htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { ChartData } from '../../components/chart/data'
import type { XlsxTrialDecision, XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'
import { applyTrialChart, checkedTrialChart, trialFeedback, trialProjection, refreshTrialPresentation, type TrialPresentation, type TrialSelection } from './trialPresentation'
import { refreshTrialText, trialReadings, trialTextReference, type TrialReading } from './trialFigureText'

export interface GlxTrialFigure {
  id: string
  source: string
  input: string
  label: string
  minimum: number
  maximum: number
  original: number
  value: number
  color: string
  accent: string
  chart?: ChartData
  feedback?: ReturnType<typeof trialFeedback>
  threshold?: XlsxTrialDecision['threshold']
  unit?: string
  unitCell?: string
  showThreshold?: boolean
  readings?: TrialReading[]
}

export type GlxTrialFigurePatch = Partial<Pick<GlxTrialFigure, 'value' | 'color' | 'accent' | 'chart' | 'showThreshold' | 'label'>> & {
  feedback?: { result: string; text: string }
}

export function trialFeedbackForField(trial: GlxTrialFigure, id: string) {
  const match = /^trial-feedback-(\d+)$/.exec(id)
  return match ? trial.feedback?.[Number(match[1])] : undefined
}

export const trialJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')

function professionalTrial(html: string, figure: HtmlSourceNode) {
  const slot = (name: string) => {
    const matches = figure.children.filter(n => n.name === 'script' && n.attributes.type === 'application/json'
      && Object.hasOwn(n.attributes, name))
    const span = matches.length === 1 && matches[0].contentSpan
    if (!span) throw Error('此处试算数据来源已变化。')
    return { span: { start: span.from, end: span.to }, value: JSON.parse(html.slice(span.from, span.to)) }
  }
  const input = slot('data-trial-data'), presentation = slot('data-trial-view')
  const series: XlsxTrialSeries = input.value, view: TrialPresentation = presentation.value
  const nodes = flattenHtmlSourceNodes(figure.children)
  const prompt = nodes.find(n => n.attributes.id === 'trial-label')
  const slider = nodes.find(n => n.attributes.id === 'trial-slider')
  const scriptedLabel = typeof view.label === 'string'
  if (!scriptedLabel) view.label = prompt?.children.find(c => c.kind === 'text')?.value ?? series.input
  const { minimum, maximum, original } = series, value = view.value ?? original
  if (!series.decision || ![minimum, maximum, original, value].every(Number.isSafeInteger)
    || minimum >= maximum || maximum - minimum > 100 || original < minimum || original > maximum
    || value < minimum || value > maximum || series.input !== figure.attributes['data-trial-input'])
    throw Error('试算输入或范围已变化。')
  const data: GlxTrialFigure = {
    id: figure.attributes['data-trial-table'], source: 'Excel 选区 ' + figure.attributes['data-trial-range'],
    input: series.input, minimum, maximum, original, value, label: view.label, color: view.series.color, accent: view.accent,
    chart: checkedTrialChart(view, series), feedback: trialFeedback(view, series),
    threshold: series.decision.threshold, showThreshold: view.showThreshold, readings: trialReadings(view, series),
    unit: series.decision.unit, unitCell: series.decision.unitCell,
  }
  function update(next?: XlsxTrialSeries) {
    const { label, ...display } = view
    const edits = [{ span: presentation.span, text: trialJson(scriptedLabel ? view : display) }]
    if (!scriptedLabel && label !== data.label) {
      const aria = slider?.address && parseHtmlStartTag(html, slider.address.from)?.attributes.find(a => a.name === 'aria-label')?.valueSpan
      if (!prompt?.contentSpan || prompt.children.length !== 1 || !aria) throw Error('输入名称格式已变化，请重新选择。')
      const text = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
      edits.push({ span: { start: prompt.contentSpan.from, end: prompt.contentSpan.to }, text },
        { span: aria, text: '调整' + text })
    }
    if (next) edits.push({ span: input.span, text: trialJson(next) })
    // Old exports inline the inclusive minimum. Preserve every other part
    // of the author's projection, including custom labels and point formatting.
    if (next?.decision?.strict) for (const child of figure.children) {
      if (child.name !== 'script' || child.attributes.type || !child.contentSpan) continue
      const { from, to } = child.contentSpan
      const script = html.slice(from, to)
      const start = script.search(/\)\(function\s*[\w$]*\s*\([^)]*\)\s*\{[^{}]*\.decision\b/)
      if (start < 0) continue
      const end = script.indexOf('},(function', start)
      if (end < 0) continue
      const projection = script.slice(start + 2, end + 1)
      const minimum = /Math\.ceil\((Number\(\(([\w$]+)\s*\*\s*([\w$]+)\)\.toPrecision\(12\)\))\)/.exec(projection)
      if (!minimum || projection.includes('.strict')) continue
      const [, target, threshold, total] = minimum
      const compact = projection.replace(/\s/g, '')
      const owner = /([\w$]+)\.threshold\.value\b/.exec(compact)?.[1]
      if (!owner || !compact.includes(threshold + '=' + owner + '.threshold.value')
        || !compact.includes(total + '=' + owner + '.denominator')) continue
      const offset = from + start + 2
      const at = offset + minimum.index
      edits.push({ span: { start: at, end: at + minimum[0].length },
        text: '(' + owner + '.strict?Math.floor(' + target + ')+1:' + minimum[0] + ')' })
      const label = owner + '.threshold.label'
      const field = projection.search(/\breferenceLabel\s*:/)
      const index = field < 0 ? -1 : projection.indexOf(label, field)
      if (index >= 0) {
        const position = offset + index + label.length
        edits.push({ span: { start: position, end: position }, text: '+(' + owner + '.strict?" >":"")' })
      }
    }
    return edits.sort((a, b) => b.span.start - a.span.start).reduce((s, e) => replace(s, e.span, e.text), html)
  }
  return { data, view, series, update, viewOffset: presentation.span.start }
}

const colorIn = (key: 'color' | 'accent') => new RegExp('(--trial-' + key + '\\s*:\\s*)(#[a-f0-9]{6})\\b', 'i')
const replace = (html: string, span: HtmlSpan, value: string) => html.slice(0, span.start) + value + html.slice(span.end)

/** Only attachments created by the workbook owner. Never execute a script or guess from matching numbers. */
function locate(html: string) {
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(html).roots)
  const figures = nodes.filter(n => n.name === 'figure' && n.attributes['data-trial-table'])
  if (figures.length !== 1) return
  const figure = figures[0], id = figure.attributes['data-trial-table']
  if (figure.children.some(n => Object.hasOwn(n.attributes, 'data-trial-view'))) return professionalTrial(html, figure)
  if (!figure.address || nodes.filter(n => n.name === 'table' && n.attributes.id === id).length !== 1) return
  const group = figure.children.find(n => n.name === 'div' && n.children.some(c => c.name === 'script'))
  const label = group?.children.find(n => n.name === 'label')
  const field = label?.children.find(n => n.name === 'input' && n.attributes.type === 'number')
  const script = group?.children.find(n => n.name === 'script')?.contentSpan
  if (!field?.address || !script) return
  const call = /\}\)\(\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*\[/.exec(html.slice(script.from, script.to))
  if (!call) return
  const [minimum, maximum, original] = call.slice(1).map(Number)
  const value = Number(field.attributes.value), input = figure.attributes['data-trial-input']
  if (!input || ![minimum, maximum, original, value].every(Number.isSafeInteger)
    || minimum >= maximum || maximum - minimum > 100 || original < minimum || original > maximum
    || value < minimum || value > maximum) return
  const attribute = (at: number, name: string) => parseHtmlStartTag(html, at)?.attributes.find(a => a.name === name)?.valueSpan
  const number = attribute(field.address.from, 'value'), style = attribute(figure.address.from, 'style')
  if (!number || !style) return
  const css = html.slice(style.start, style.end)
  const color = colorIn('color').exec(css)?.[2], accent = colorIn('accent').exec(css)?.[2]
  if (!color || !accent) return
  const data: GlxTrialFigure = {
    id, input, minimum, maximum, original, value, color, accent,
    source: 'Excel 选区 ' + figure.attributes['data-trial-range'],
    label: label?.children.find(n => n.kind === 'text')?.value?.trim() || input,
  }
  return { data, number, style, css }
}

function visit(html: string, path: string, change: (document: string) => string) {
  if (!html.includes('data-trial-table')) return
  if (path) return anchorOwnedDocumentAuthoring(html, path, change).html
  // The user selected the whole program. Offer direct editing when it has one trial.
  const tags = scanHtmlSource(html).tokens.filter(token => token.kind === 'start-tag')
  const here = tags.some(tag => tag.name === 'figure' && tag.attributes?.some(a => a.name === 'data-trial-table'))
  const children = tags.flatMap(tag => tag.name === 'iframe'
    ? tag.attributes?.filter(a => a.name === 'srcdoc' && a.decodedValue?.includes('data-trial-table')) ?? [] : [])
  if (here && !children.length) return change(html)
  if (here || children.length !== 1) return
  const { decodedValue, valueSpan, quote } = children[0]
  if (!decodedValue || !valueSpan) return
  const child = change(decodedValue)
  if (child === decodedValue) return html
  const encoded = child.replaceAll('&', '&amp;').replaceAll(quote || '"', quote === "'" ? '&#39;' : '&quot;')
  return replace(html, valueSpan, quote ? encoded : '"' + encoded + '"')
}

export function readGlxTrialFigure(html: string, documentPath: string): GlxTrialFigure | undefined {
  let result: GlxTrialFigure | undefined
  try { visit(html, documentPath, child => { result = locate(child)?.data; return child }) }
  catch { return undefined }
  return result
}

export function editGlxTrialFigure(html: string, documentPath: string, id: string, patch: GlxTrialFigurePatch): string {
  const stale = '试算来源或控件已变化，请重新选择。'
  const changed = visit(html, documentPath, child => {
    const selection = locate(child)
    if (!selection || selection.data.id !== id) throw new Error(stale)
    if (patch.value !== undefined && (!Number.isSafeInteger(patch.value)
      || patch.value < selection.data.minimum || patch.value > selection.data.maximum))
      throw new Error('请输入 ' + selection.data.minimum + ' 到 ' + selection.data.maximum + ' 之间的整数。')
    for (const color of [patch.color, patch.accent])
      if (color !== undefined && !/^#[a-f0-9]{6}$/i.test(color)) throw new Error('请选择有效的图表颜色。')
    if ('view' in selection) {
      const { view, series } = selection
      if (patch.chart) applyTrialChart(view, series, patch.chart)
      if (patch.label !== undefined) {
        if (!patch.label.trim()) throw Error('请输入读者看到的名称。')
        view.label = patch.label
      }
      if (patch.color !== undefined) view.series.color = patch.color
      if (patch.accent !== undefined) view.accent = patch.accent
      if (patch.value === selection.data.original) delete view.value
      else if (patch.value !== undefined) view.value = patch.value
      if (patch.showThreshold !== undefined) view.showThreshold = patch.showThreshold
      if (patch.feedback) {
        const entry = view.feedback.find(item => item.result === patch.feedback?.result)
        if (!entry) throw Error(stale)
        entry.text = patch.feedback.text
      }
      return selection.update()
    }
    if (patch.chart || patch.showThreshold !== undefined || patch.feedback || patch.label !== undefined) throw Error(stale)
    const { data, number, style } = selection
    let { css } = selection
    for (const key of ['color', 'accent'] as const) {
      const value = patch[key]
      if (value === undefined) continue
      css = css.replace(colorIn(key), '$1' + value)
    }
    if (patch.value !== undefined) {
      child = replace(child, number, String(patch.value))
    }
    // The figure's opening style precedes its input. All other source spans stay intact.
    return css === selection.css ? child : replace(child, style, css)
  })
  if (changed === undefined) throw new Error(stale)
  return changed
}

type ReviewNumbers = Pick<ReturnType<typeof trialProjection>, 'reference' | 'percent' | 'required' | 'difference'>
  & Partial<Pick<ReturnType<typeof trialProjection>, 'result' | 'numerator' | 'denominator' | 'value' | 'labels'>>

/** Return independently authored text for review, never a search-and-replace.
 * Inline formatting within one paragraph may split the number and its unit. */
export function trialReview(html: string, previous: ReviewNumbers, current: ReviewNumbers,
  explanations?: { line: number; entries: TrialPresentation['feedback'] }) {
  const review: { line: number; text: string; branch?: string }[] = []
  const percentages = new Set<number>()
  const amounts = new Set<number>()
  const result = previous.result !== current.result && previous.result
  if (previous.reference !== current.reference) (previous.percent ? percentages : amounts).add(previous.reference)
  for (const key of ['required', 'difference', 'numerator', 'denominator', 'value'] as const)
    if (previous[key] !== undefined && previous[key] !== current[key]) amounts.add(previous[key])
  for (const [ref, label] of Object.entries(previous.labels ?? {})) {
    if (label === current.labels?.[ref]) continue
    const n = Number(label.replace(/[%％]$/, ''))
    if (Number.isFinite(n)) (/[%％]$/.test(label) ? percentages : amounts).add(n)
  }
  if (!result && !percentages.size && !amounts.size) return review
  const containsOldValue = (text: string) => !!(result && text.includes(result))
    || [...text.matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*([%％]?)/g)].some(m =>
      (m[2] ? percentages : amounts).has(Number(m[1])))
  const check = (phrase: string, from: number) => {
    const text = phrase.replace(/\s+/g, ' ').trim()
    if (!containsOldValue(text)) return
    review.push({ line: html.slice(0, from).split('\n').length, text })
  }
  const block = /^(?:body|main|header|footer|section|article|aside|p|div|h[1-6]|ul|ol|li|blockquote|figure|figcaption|tr|td|th|text)$/
  const walk = (node: HtmlSourceNode): string => {
    if (node.kind === 'text') {
      // A bound cell may now equal a different stale number. Its own refresh
      // already handled both successful updates and manual exceptions.
      if (node.address && trialTextReference(html, node.address.from, node.address.to)) return ' '
      return node.value ?? ''
    }
    if (node.kind === 'source' || /^(?:head|iframe|template|noscript)$/.test(node.name)
      || node.attributes['data-trial-table'] || Object.hasOwn(node.attributes, 'hidden')) return ''
    const text = node.children.map(walk).join('')
    if (!block.test(node.name)) return text
    check(text, node.address?.from ?? 0)
    return ''
  }
  inspectHtmlSource(html).roots.forEach(walk)
  // The current example only renders one outcome. Check the author's own
  // explanations for all outcomes, without reporting recalculated numbers.
  if (explanations) for (const { result, text } of explanations.entries) {
    if (containsOldValue(text)) review.push({ line: explanations.line, branch: result, text })
  }
  return review
}

export function refreshGlxTrialFigure(html: string, documentPath: string, id: string, incoming: TrialSelection, series: XlsxTrialSeries) {
  const stale = '试算来源或控件已变化，请重新选择。'
  let previous: ReturnType<typeof trialProjection> | undefined, current: typeof previous
  let explanations: Parameters<typeof trialReview>[3]
  let readings: TrialReading[] = []
  const changed = visit(html, documentPath, child => {
    const selection = locate(child)
    if (!selection || !('view' in selection) || selection.data.id !== id) throw Error(stale)
    const { view, series: before } = selection
    explanations = { line: child.slice(0, selection.viewOffset).split('\n').length, entries: view.feedback.slice() }
    previous = trialProjection(view, before, before.original)
    refreshTrialPresentation(view, before, incoming, series)
    current = trialProjection(view, series, series.original)
    readings = trialReadings(view, series, current)
    return selection.update(series)
  })
  if (changed === undefined || !previous || !current) throw Error(stale)
  const linked = refreshTrialText(changed, id, readings)
  return { html: linked.html, review: [...linked.review, ...trialReview(linked.html, previous, current, explanations)] }
}
