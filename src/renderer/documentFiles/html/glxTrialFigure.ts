import { anchorOwnedDocumentAuthoring } from '../../../components/web/ownedDocumentIdentity'
import { parseHtmlStartTag, scanHtmlSource, type HtmlSpan } from '../../../shared/html/htmlSourceScanner'
import { focusPathKey } from '../../workbench/officeFocus'
import { readXlsxLinks } from '../../workbench/xlsxSourceStorage'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'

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
}

export type GlxTrialFigurePatch = Partial<Pick<GlxTrialFigure, 'value' | 'color' | 'accent'>>

/** The frame contains the result series. Its local workbook name is never a playback dependency. */
export async function readGlxTrialOrigin(workspace: string | null | undefined, id: string): Promise<string | undefined> {
  if (!workspace || typeof indexedDB === 'undefined') return
  const links = await readXlsxLinks<{ label: string }>([focusPathKey(workspace), 'trial-attachment', id])
  return links.get(id)?.label
}

const colorIn = (key: 'color' | 'accent') => new RegExp('(--trial-' + key + '\\s*:\\s*)(#[a-f0-9]{6})\\b', 'i')
const replace = (html: string, span: HtmlSpan, value: string) => html.slice(0, span.start) + value + html.slice(span.end)

/** Only attachments created by the workbook owner. Never execute a script or guess from matching numbers. */
function locate(html: string) {
  const analysis = new HtmlSourceAnalysis(html)
  const figures = analysis.nodes.filter(n => n.name === 'figure' && n.attributes['data-trial-table'])
  if (figures.length !== 1) return
  const figure = figures[0], id = figure.attributes['data-trial-table']
  if (!figure.address || analysis.nodes.filter(n => n.name === 'table' && n.attributes.id === id).length !== 1) return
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
    const { data, number, style } = selection
    let { css } = selection
    for (const key of ['color', 'accent'] as const) {
      const value = patch[key]
      if (value === undefined) continue
      if (!/^#[a-f0-9]{6}$/i.test(value)) throw new Error('请选择有效的图表颜色。')
      css = css.replace(colorIn(key), '$1' + value)
    }
    if (patch.value !== undefined) {
      if (!Number.isSafeInteger(patch.value) || patch.value < data.minimum || patch.value > data.maximum)
        throw new Error('请输入 ' + data.minimum + ' 到 ' + data.maximum + ' 之间的整数。')
      child = replace(child, number, String(patch.value))
    }
    // The figure's opening style precedes its input. All other source spans stay intact.
    return css === selection.css ? child : replace(child, style, css)
  })
  if (changed === undefined) throw new Error(stale)
  return changed
}
