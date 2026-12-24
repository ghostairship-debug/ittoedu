import { scanHtmlSource } from './htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource } from './htmlSourceStructure'
import { liveLiteral } from './liveLiteral'
import { liveClone } from './liveClone'
import { compiledTextField } from './compiledTextField'
import { documentTitleField } from './v2/documentWrites'
import { readerWorkbookField } from './readerWorkbook'
import { liveReactRecord, liveTargetSchema, type LiveTarget } from './liveTarget'

const styleStart = '<style id="gl-live-style">'
const localLayer = '@layer gl-live{'
const textStart = '<script type="application/json" id="gl-live-text">'
const textEnd = '</script>'
// No editor dependency in a standalone file. Only a proven fixed, shared
// string needs this reader. Do not replace children, event handlers or HTML.
// Recycled DOM nodes can change their record key without changing text.
// Observe just the key attributes in use. Ignore unrelated counters even
// when the app replaces their Text nodes on every tick.
const readerStart = '<script id="gl-live-reader">(()=>{const '
const reader = (react: boolean) => readerStart + 'd=document.getElementById("gl-live-text"),a=JSON.parse(d.textContent),' +
  'b=new Set(a.map(r=>r.before)),g=new Set(a.map(r=>r.guard?.text).filter(Boolean)),k=new Set(["id"]);for(const r of a)for(const m of r.selector.matchAll(/\\[(data-[a-z-]+|aria-label)=/g))k.add(m[1]);' +
  (react ? 'const record=' + liveReactRecord.toString() + ';k.add("class");k.add("aria-selected");' : '') +
  'function ok(e,g){if(!g)return true;' + (react ? 'if(g.react)return record(e)===g.react;' : '') +
  'for(let i=0;i<g.up;i++)e=e?.parentElement;' +
  'for(const i of g.path)e=e?.children[i];return e?.textContent===g.text}' +
  'function apply(){for(const r of a){const t=r.node;if(t&&(!t.isConnected||!t.parentElement.matches(r.selector)||!ok(t.parentElement,r.guard))){' +
  'if(t.data===r.after)t.data=r.before;r.node=null}}' +
  'for(const r of a){const e=document.querySelectorAll(r.selector);if(e.length!==1||!ok(e[0],r.guard))continue;' +
  'const t=Array.from(e[0].childNodes).filter(n=>n.nodeType===3)[r.index];if(t&&t.data===r.before){t.data=r.after;r.node=t}}}' +
  'apply();const o=new MutationObserver(m=>(d.glRead??(f=>f()))(()=>{if(!d.isConnected)return o.disconnect();' +
  (react ? 'apply()' : 'if(m.some(x=>x.type==="attributes"||b.has(x.target.nodeValue)||g.has(x.target.nodeValue)||g.has(x.oldValue)||' +
    'Array.from(x.removedNodes).some(n=>n.firstChild||g.has(n.nodeValue))||' +
    'Array.from(x.addedNodes).some(n=>n.firstChild||g.has(n.nodeValue)||b.has(n.nodeValue))))apply()') +
  '}));o.observe(document.documentElement,{attributeFilter:[...k],childList:true,characterData:true,characterDataOldValue:!!g.size,subtree:true});' +
  'd.glTake=(s,i,v,g)=>{const n=a.findIndex(r=>r.selector===s&&r.index===i&&r.after===v&&JSON.stringify(g)===JSON.stringify(r.guard));' +
  'if(n<0)return;const r=a.splice(n,1)[0];if(!a.length)o.disconnect();return r.before}})()</script>'

type Override = { selector: string; index: number; before: string; after: string; guard?: LiveTarget['guard'] }
const key = (r: Pick<Override, 'selector' | 'index' | 'guard'>) => r.index + ':' + r.selector + (r.guard ? ':' + JSON.stringify(r.guard) : '')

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
    typeof row.before !== 'string' || typeof row.after !== 'string' || !Number.isSafeInteger(row.index) || row.index < 0 ||
    !liveTargetSchema.shape.guard.safeParse(row.guard).success))
    throw new Error('局部文字记录已变化，请核对原文。')
  return rows.map(r => ({ ...r, id: key(r) }))
}

function saveOverrides(source: string, rows: Override[]) {
  const records = rows.map(({ selector, index, before, after, guard }) => ({ selector, index, before, after, guard }))
  const block = records.length ? textStart + JSON.stringify(records).replace(/</g, '\\u003c') + textEnd + reader(records.some(r => r.guard && 'react' in r.guard)) : ''
  const old = region(source, textStart, textEnd)
  if (old && source.startsWith(readerStart, old.to)) {
    const end = source.indexOf(textEnd, old.to)
    if (end < 0) throw new Error('局部文字读取代码已变化，请核对原文。')
    old.to = end + textEnd.length
  }
  return update(source, old, block)
}

export function removeHtmlTextOverride(source: string, id: string) {
  return saveOverrides(source, readHtmlTextOverrides(source).filter(r => r.id !== id))
}

// Several target probes share one immutable draft. Keep just this revision,
// including the common case of an empty overlay table on multi-MB HTML.
let projected: { source: string; rows: ReturnType<typeof readHtmlTextOverrides> } | undefined

function fixedPane(source: string, selector: string, mount?: string) {
  if (!mount) return false
  const [owner, pane, child] = selector.split(' > ')
  if (pane !== mount || !child || !/^\.[\w-]+$/.test(owner)) return false
  const elements = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
  const matches = (name: string) => (node: typeof elements[number]) =>
    node.kind === 'element' && node.attributes.class?.split(/\s+/).includes(name.slice(1))
  const parents = elements.filter(matches(owner))
  return parents.length === 1 && parents[0].children.filter(matches(pane)).length === 1 &&
    elements.filter(matches(pane)).length > 1
}

export function liveField(source: string, target?: LiveTarget) {
  if (!target?.text || target.index === undefined || !liveTargetSchema.safeParse(target).success) return
  const compiled = compiledTextField(source, target)
  if (compiled) return compiled
  if (target.workbookCell) {
    const cell = readerWorkbookField(source, target)
    if (cell) return cell
  }
  const { text: value, selector, index, guard } = target
  if (projected?.source !== source) projected = { source, rows: readHtmlTextOverrides(source) }
  const { rows } = projected
  const current = rows.find(row => row.id === key({ selector, index, guard }))
  if (current && current.after !== value) return
  const before = current?.before ?? value
  // Re-prove the source when editing an existing local difference. A change
  // in the underlying data must not silently apply to a different record.
  const field = liveLiteral(source, { tag: target.tag, selector, text: before, index })
  if (!field) {
    const copy = !current && liveClone(source, target)
    if (copy) return { ...copy, value, override: false, program: { record: '程序原文', key: '文字' } }
    if (!current && target.isolated) return documentTitleField(source, selector, value)
    return
  }
  const react = guard && 'react' in guard
  // A JSX child literal in a record-scoped component is one shared source
  // across those records. A resolved data property still edits its own row.
  if (!current && !field.shared && !(react && field.jsxLiteral)) return { ...field, value, override: false, program: { record: '程序原文', key: '文字' } }
  // A row number alone identifies a slot, including across paged lists.
  if (!guard && (field.positionKey || /\[data-(?:v|row|item)="\d+"\]/.test(selector) &&
    !/(?:#|\[data-(?:[\w-]+-)?(?:id|key|uid|uuid|code|slug)="[^"]+)/.test(selector))) return
  if (!react && (selector.includes(':nth-child(') || !field.keyedClass && !/(?:#|\[(?:aria-label|data-(?:[\w-]+-)?(?:id|key|uid|uuid|value|code|slug|v|row|item))="[^"]+)/.test(selector)
    && !fixedPane(source, selector, field.mount))) return
  return { from: field.from, to: field.to, value, override: true, program: { record: '仅此处', key: '文字' },
    replace(after: string) {
      const others: Override[] = rows.filter(row => row !== current)
      if (after !== before) others.push({ selector, index, before, after, guard })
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
