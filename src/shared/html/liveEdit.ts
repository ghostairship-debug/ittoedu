import { scanHtmlSource } from './htmlSourceScanner'
import { liveLiteral } from './liveLiteral'
import { liveTargetSchema, type LiveTarget } from './liveTarget'

const styleStart = '<style id="gl-live-style">'
const localLayer = '@layer gl-live{'
const textStart = '<script type="application/json" id="gl-live-text">'
const textEnd = '</script>'
// No editor dependency in a standalone file. Only a proven fixed, shared
// string needs this reader. Do not replace children, event handlers or HTML.
// Recycled DOM nodes can change their record key without changing text.
// Observe just the key attributes in use. Ignore unrelated counters even
// when the app replaces their Text nodes on every tick.
const reader = '<script id="gl-live-reader">(()=>{const a=JSON.parse(document.getElementById("gl-live-text").textContent),' +
  'b=new Set(a.map(r=>r.before)),k=new Set(["id"]);for(const r of a)for(const m of r.selector.matchAll(/\\[(data-[a-z-]+)=/g))k.add(m[1]);' +
  'function apply(){for(const r of a){const t=r.node;if(t&&(!t.isConnected||!t.parentElement.matches(r.selector))){' +
  'if(t.isConnected&&t.data===r.after)t.data=r.before;r.node=null}}' +
  'for(const r of a){const e=document.querySelectorAll(r.selector);if(e.length!==1)continue;' +
  'const t=Array.from(e[0].childNodes).filter(n=>n.nodeType===3)[r.index];if(t&&t.data===r.before){t.data=r.after;r.node=t}}}' +
  'apply();new MutationObserver(m=>{if(m.some(x=>x.type==="attributes"||b.has(x.target.nodeValue)||' +
  'Array.from(x.addedNodes).some(n=>n.firstChild||b.has(n.nodeValue))))apply()})' +
  '.observe(document.documentElement,{attributeFilter:[...k],childList:true,characterData:true,subtree:true})})()</script>'

type Override = { selector: string; index: number; before: string; after: string }
const key = (r: Pick<Override, 'selector' | 'index'>) => r.index + ':' + r.selector

function region(source: string, start: string, end: string) {
  if (!source.includes(start)) return
  const tokens = scanHtmlSource(source).tokens
  const index = tokens.findIndex(t => t.kind === 'start-tag' && source.startsWith(start, t.span.start))
  if (index < 0) return
  const close = tokens.slice(index + 1).find(t => t.kind === 'end-tag' && t.name === tokens[index]!.name)
  if (!close || !source.startsWith(end, close.span.start)) throw new Error('已保存的局部修改格式已变，请检查原文。')
  const from = tokens[index]!.span.start, to = close.span.start + end.length
  return { from, to, value: source.slice(from + start.length, close.span.start) }
}

function update(source: string, original: ReturnType<typeof region>, block: string, head = false) {
  if (original) return source.slice(0, original.from) + block + source.slice(original.to)
  if (!block) return source
  const tokens = scanHtmlSource(source).tokens
  // Important declarations in the first layer outrank later layers. Keep
  // charset and document type in place, ahead of any added style sheet.
  const boundary = tokens.find(t => head && t.kind === 'start-tag' && (t.name === 'style' || t.name === 'link' || t.name === 'body') ||
    t.kind === 'end-tag' && (head && t.name === 'head' || t.name === 'body' || t.name === 'html'))
  const at = boundary?.span.start ?? source.length
  return source.slice(0, at) + block + source.slice(at)
}

export const hasHtmlTextOverrides = (source: string) => source.includes(textStart)
export const hasLiveStyles = (source: string) => source.includes(styleStart)

export function readHtmlTextOverrides(source: string) {
  const range = region(source, textStart, textEnd)
  if (!range) return []
  let rows: Override[]
  try { rows = JSON.parse(range.value) }
  catch { throw new Error('局部文字记录已变化，请核对原文。') }
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.selector !== 'string' ||
    typeof row.before !== 'string' || typeof row.after !== 'string' || !Number.isSafeInteger(row.index) || row.index < 0))
    throw new Error('局部文字记录已变化，请核对原文。')
  return rows.map(r => ({ ...r, id: key(r) }))
}

function saveOverrides(source: string, rows: Override[]) {
  const records = rows.map(({ selector, index, before, after }) => ({ selector, index, before, after }))
  const block = records.length ? textStart + JSON.stringify(records).replace(/</g, '\\u003c') + textEnd + reader : ''
  const old = region(source, textStart, textEnd)
  if (old && source.startsWith(reader, old.to)) old.to += reader.length
  return update(source, old, block)
}

export function removeHtmlTextOverride(source: string, id: string) {
  return saveOverrides(source, readHtmlTextOverrides(source).filter(r => r.id !== id))
}

export function liveField(source: string, target?: LiveTarget) {
  if (!target?.text || target.index === undefined || !liveTargetSchema.safeParse(target).success) return
  const { text: value, selector, index } = target
  const rows = readHtmlTextOverrides(source)
  const current = rows.find(row => row.selector === selector && row.index === index)
  if (current && current.after !== value) return
  const before = current?.before ?? value
  // Re-prove the source when editing an existing local difference. A change
  // in the underlying data must not silently apply to a different record.
  const field = liveLiteral(source, { tag: target.tag, selector, text: before })
  if (!field) return
  if (!current && !field.shared) return { ...field, value, override: false, program: { record: '程序原文', key: '文字' } }
  if (selector.includes(':nth-child(') || !/(?:#|\[data-(?:[\w-]+-)?(?:id|key|uid|uuid|value|code|slug|v|row|item)="[^"]+)/.test(selector)) return
  return { from: field.from, to: field.to, value, override: true, program: { record: '仅此处', key: '文字' },
    replace(after: string) {
      const others: Override[] = rows.filter(row => row !== current)
      if (after !== before) others.push({ selector, index, before, after })
      return saveOverrides(source, others)
    } }
}

/** Introduce a visible break only when the author adds one. Leave existing
 * source indentation and shared, rich or SVG text owners alone. */
export function preserveTextBreaks(target: LiveTarget | undefined, before: string, after: string) {
  const box = target?.textBox
  if (!target?.isolated) return
  if (/[\r\n]/.test(before)) return /[\r\n]/.test(after) ? undefined : 'remove'
  if (box && /^(normal|nowrap)$/.test(box.whiteSpace) && /[\r\n]/.test(after))
    return box.whiteSpace === 'nowrap' ? 'pre' : 'pre-line'
}

// Leave author declarations intact, even an explicit white-space:normal.
// On returning to one line, only retire the declaration this action added.
export function inlineTextBreakStyle(css: string | undefined, change: 'pre' | 'pre-line' | 'remove') {
  const clean = css?.replace(/(?:^|;\s*)white-space: pre(?:-line)? \/\*gl-lines\*\/;/,
    match => match.startsWith(';') ? ';' : '')
  if (change === 'remove') return clean === css ? css : clean?.trim() ? clean : null
  return (clean ? clean + (clean.trimEnd().endsWith(';') ? ' ' : '; ') : '') + 'white-space: ' + change + ' /*gl-lines*/;'
}

export function getLiveCss(source: string) {
  return region(source, styleStart, '</style>')?.value ?? ''
}

export function liveStyles(source: string) {
  const rules = new Map<string, Record<string, string>>()
  const css = getLiveCss(source)
  const rulesText = css.startsWith(localLayer) && css.endsWith('}') ? css.slice(localLayer.length, -1) : css
  for (const line of rulesText.split('\n')) {
    if (!line) continue
    const match = /^([^{}]+)\{([^{}]+)\}$/.exec(line)
    if (!match) throw new Error('局部样式已手动修改，请检查对应的 CSS 规则。')
    const properties = Object.fromEntries(match[2]!.split(';').map(pair => {
      const at = pair.indexOf(':')
      return [pair.slice(0, at), pair.slice(at + 1).replace(/\s*!important$/, '')]
    }))
    rules.set(match[1]!, properties)
  }
  return rules
}

export function readLiveStyle(source: string, target: LiveTarget): Record<string, string> {
  return liveStyles(source).get(target.selector) ?? {}
}

// Normal author CSS survives standalone save, GLX import, and offline export.
// Keep one rule per instance. Repeated gestures replace its declarations.
export function writeLiveStyle(source: string, target: Pick<LiveTarget, 'selector'> & Partial<Pick<LiveTarget, 'translate' | 'display'>>,
  patch: Record<string, string | null>, breaks?: ReturnType<typeof preserveTextBreaks>) {
  const selector = liveTargetSchema.shape.selector.parse(target.selector)
  const rules = liveStyles(source), properties = rules.get(selector) ?? {}
  if (!properties.translate && patch.translate && target.translate && target.translate !== 'none' &&
    /^[\d.\-+()% a-z]+$/i.test(target.translate)) properties['--gl-origin-translate'] = target.translate
  if (patch.display === 'inline-block' && target.display === 'inline') properties['--gl-auto-box'] = '1'
  if (breaks === 'remove') {
    if (/^pre(?:-line)? \/\*gl-lines\*\/$/.test(properties['white-space'] ?? '')) delete properties['white-space']
  } else if (breaks) properties['white-space'] = breaks + ' /*gl-lines*/'
  for (const [name, raw] of Object.entries(patch)) {
    const value = raw?.trim().replace(/\s*!important$/, '')
    if (!/^(?:[a-z][a-z-]*|-webkit-text-fill-color)$/.test(name) || value && /[;{}<>\r\n]|\/\*|url\s*\(/i.test(value)) throw new Error('无法单独写入该样式。')
    if (!value) delete properties[name]
    else properties[name] = value
  }
  if (!properties.translate) delete properties['--gl-origin-translate']
  if (properties['--gl-auto-box'] && !['translate', 'width', 'height', 'rotate', 'scale'].some(key => properties[key])) {
    delete properties['--gl-auto-box']
    if (properties.display === 'inline-block') delete properties.display
  }
  if (Object.keys(properties).length) rules.set(selector, properties)
  else rules.delete(selector)
  const css = Array.from(rules, ([sel, props]) => sel + '{' +
    Object.entries(props).map(([k, v]) => k + ':' + v + ' !important').join(';') + '}').join('\n')
  // Important declarations in a layer beat unlayered author rules, including
  // more specific selectors, without fabricating IDs or changing the element.
  return update(source, region(source, styleStart, '</style>'), css ? styleStart + localLayer + css + '}</style>' : '', true)
}
