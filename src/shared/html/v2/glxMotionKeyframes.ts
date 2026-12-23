import { cssLanguage } from '@codemirror/lang-css'
import { revise, type FrameEdit, type MotionFrame, type MotionSheet, type Replacement, type Span } from './glxMotionTypes'

export type CssNode = ReturnType<typeof cssLanguage.parser.parse>['topNode']
type Stop = Span & MotionFrame & { siblings: Span[]; block: Span; fields: Map<string, Span & { value: Span }> }
export type Definition = Span & { name: string; nameSpan: Span; stops: Stop[]; editable: boolean; sheet?: MotionSheet }

// Both editors use the parser's UTF-16 selector/declaration spans. Commas in
// keyframe selectors introduce separate stops with a shared declaration block.
export function keyframeDefinition(css: string, rule: CssNode, base: number): Definition | undefined {
  const id = rule.getChild('KeyframeName'), list = rule.getChild('KeyframeList')
  if (!id || !list) return
  const text = (node: Span) => css.slice(node.from, node.to)
  const span = (node: Span) => ({ from: base + node.from, to: base + node.to })
  const stops: Stop[] = []
  let selectors: CssNode[] = [], editable = true
  for (let n = list.firstChild; n; n = n.nextSibling) {
    if (n.name === 'KeyframeSelector') selectors.push(n)
    if (n.name !== 'Block') continue
    const values: Record<string, string> = {}
    const fields: Stop['fields'] = new Map()
    for (const decl of n.getChildren('Declaration')) {
      const key = decl.firstChild, colon = decl.getChild(':')
      if (!key || !colon || !colon.nextSibling || decl.getChild('Important')) { editable = false; continue }
      const property = text(key), value = { from: colon.nextSibling.from, to: decl.to }
      values[property] = text(value)
      if (fields.has(property)) editable = false
      fields.set(property, { ...span(decl), value: span(value) })
    }
    const siblings = selectors.map(span)
    for (const sel of selectors) {
      const raw = text(sel).toLowerCase()
      const percent = raw === 'from' ? 0 : raw === 'to' ? 100 : raw.endsWith('%') ? Number(raw.slice(0, -1)) : NaN
      if (!(percent >= 0 && percent <= 100)) { editable = false; continue }
      if (stops.some(stop => stop.percent === percent)) editable = false
      stops.push({ ...span(sel), siblings, block: span(n), fields, percent, values })
    }
    selectors = []
  }
  rule.cursor().iterate(cursor => { if (cursor.type.isError) editable = false })
  return { ...span(rule), name: text(id), nameSpan: span(id), stops: stops.sort((a, b) => a.percent - b.percent), editable }
}

function properties(values: FrameEdit['values']) {
  const result: [string, string | null][] = []
  for (const [key, value] of Object.entries(values ?? {})) {
    if (!/^-?[a-z][a-z\d-]*$|^--[\w-]+$/i.test(key) || value !== null && (!value.trim() ||
      /[;{}<>]|!\s*important/i.test(value) || globalThis.CSS?.supports && !CSS.supports(key, value)))
      throw new Error('请填写有效的 CSS 关键帧属性和值。')
    result.push([key, value])
  }
  return result
}

export function frameChanges(source: string, def: Definition, change: FrameEdit): Replacement[] {
  if (!def.editable) throw new Error('关键帧停靠点或属性有重复，请在源码中调整。')
  const stop = def.stops.find(s => s.percent === change.at)
  if ((change.at !== undefined || change.remove) && !stop) throw new Error('当前关键帧已变化，请重新选择。')
  const percent = change.percent ?? stop?.percent
  if (percent === undefined || !(percent >= 0 && percent <= 100) ||
      def.stops.some(s => s !== stop && s.percent === percent)) throw new Error('请选择 0 到 100 之间未占用的停靠点。')
  const props = properties(change.values)
  const edits: Replacement[] = []
  if (stop && (change.remove || stop.siblings.length > 1 && props.length)) {
    const i = stop.siblings.findIndex(s => s.from === stop.from)
    const next = stop.siblings[i + 1], prev = stop.siblings[i - 1]
    edits.push({ from: !next && prev ? prev.to : stop.from,
      to: next ? next.from : prev ? stop.to : stop.block.to, value: '' })
    if (change.remove) return edits
  }
  if (!stop || edits.length) {
    const values = { ...stop?.values, ...change.values }
    const body = Object.entries(values).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v + ';').join(' ')
    if (!body) throw new Error('请至少填写一个关键帧属性。')
    return [...edits, { from: def.to - 1, to: def.to - 1, value: ' ' + percent + '% { ' + body + ' } ' }]
  }
  if (stop.percent !== percent) edits.push({ ...stop, value: percent + '%' })
  const additions: string[] = []
  for (const [name, value] of props) {
    const field = stop.fields.get(name)
    if (field) edits.push(value === null ? { ...field, value: '' } : { ...field.value, value })
    else if (value !== null) additions.push(name + ': ' + value + ';')
  }
  if (additions.length) {
    const at = stop.block.to - 1
    const separator = /[;{]\s*$/.test(source.slice(stop.block.from, at)) ? ' ' : '; '
    edits.push({ from: at, to: at, value: separator + additions.join(' ') })
  }
  return edits
}

export function duplicateDefinition(source: string, def: Definition, name: string, changes: Replacement[] = []) {
  const edits = [...changes, { ...def.nameSpan, value: name }]
  return revise(source.slice(def.from, def.to), edits.map(edit =>
    ({ from: edit.from - def.from, to: edit.to - def.from, value: edit.value })))
}
