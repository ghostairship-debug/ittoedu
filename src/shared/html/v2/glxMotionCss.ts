import { cssLanguage } from '@codemirror/lang-css'
import { selectAll } from 'css-select'
import type { Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { parseHtmlStartTag } from '../htmlSourceScanner'
import { keyframeDefinition, type CssNode, type Definition } from './glxMotionKeyframes'
import type { MotionTiming, Span } from './glxMotionTypes'

export type Element = DOM['element']
export type Family = 'animation' | 'transition'
export type Key = keyof MotionTiming | 'name'
export type Token = Span & { literal: string }
type Part = { token?: Token; value?: number | string }
export type Declaration = {
  parts: Part[]
  selector: string
  end: number
  important: boolean
  inline?: Element
  rank: number
  order: number
}
type Field = Key | 'curve' | 'play'
type Row = Partial<Record<Field, Declaration>>
export type Cascade = Record<Family, Row>
export const longhand = { duration: 'duration', delay: 'delay', easing: 'timing-function',
  iterations: 'iteration-count', direction: 'direction', fill: 'fill-mode' } as const
export const defaults = { duration: 0, delay: 0, easing: 'ease', iterations: 1, direction: 'normal', fill: 'none' }
const easing = /^(?:ease(?:-in-out|-in|-out)?|linear|step-start|step-end|(?:cubic-bezier|steps|linear)\(.+\))$/i
const seconds = /^[+-]?(?:\d*\.)?\d+(m?s)$/i
const keys = Object.keys(longhand) as (keyof MotionTiming)[]
const transitionKeys = keys.filter(k => !['iterations', 'direction', 'fill'].includes(k))
export const fieldKeys = (family: Family) => family === 'animation' ? keys : transitionKeys
export const cssName = (family: Family, key: Key) => family + '-' +
  (key === 'name' ? family === 'animation' ? 'name' : 'property' : longhand[key])

function part(key: Key, token: Token): Part {
  const s = token.literal
  if (key === 'name' && /^[-_a-z][-\w]*$/i.test(s) && !/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(s))
    return { token, value: s }
  if (key === 'easing' && easing.test(s) || key === 'direction' && /^(normal|reverse|alternate|alternate-reverse)$/i.test(s)
    || key === 'fill' && /^(none|both|backwards|forwards)$/i.test(s)) return { token, value: s }
  if ((key === 'duration' || key === 'delay') && seconds.test(s) && (key === 'delay' || parseFloat(s) >= 0))
    return { token, value: parseFloat(s) / (/ms$/i.test(s) ? 1000 : 1) }
  if (key === 'iterations' && /^(?:infinite|\d*\.?\d+)$/i.test(s)) return { token, value: /^infinite$/i.test(s) ? Infinity : Number(s) }
  return {}
}

function shorthand(family: Family, tokens: Token[]) {
  const slots: Partial<Record<Field, Part>> = {}
  let dynamic = false
  for (const token of tokens) {
    const raw = token.literal
    if (family === 'animation' && /^(running|paused)$/i.test(raw)) {
      slots.play = { token, value: raw.toLowerCase() }
      continue
    }
    if (family === 'transition' && /^(allow-discrete|normal)$/i.test(raw)) continue
    const key = seconds.test(raw) ? slots.duration ? 'delay' : 'duration'
      : fieldKeys(family).find(k => k !== 'duration' && k !== 'delay' && !slots[k] && part(k, token).token) ?? 'name'
    const slot = part(key, token)
    if (!slot.token || slots[key]) dynamic = true
    else slots[key] = slot
  }
  // A var() in shorthand can expand to multiple components, even a comma list.
  // Keep the identifiable effect, but don't invent editable timing fields.
  for (const key of fieldKeys(family)) {
    if (dynamic) slots[key] = {}
    else slots[key] ??= { value: defaults[key] }
  }
  slots.name ??= family === 'transition' && !dynamic ? { value: 'all' } : {}
  if (family === 'animation') slots.play ??= { value: 'running' }
  return slots
}

function readDeclaration(css: string, node: CssNode, base: number) {
  const key = node.getChild('PropertyName'), colon = node.getChild(':')
  if (!key || !colon) return
  const property = css.slice(key.from, key.to).toLowerCase()
  const family: Family = property.startsWith('transition') ? 'transition' : 'animation'
  const single = property === 'animation-play-state' ? 'play' : property === 'offset-path' ? 'curve'
    : (['name', ...fieldKeys(family)] as Key[]).find(k => cssName(family, k) === property)
  if (!single && property !== family) return
  const lists: Token[][] = [[]]
  for (let n = colon.nextSibling; n; n = n.nextSibling) {
    if (n.name === 'Important') break
    if (n.name === 'Comment') continue
    if (n.name === ',') lists.push([])
    else lists[lists.length - 1].push({ from: n.from + base, to: n.to + base, literal: css.slice(n.from, n.to) })
  }
  const slots: Partial<Record<Field, Part>>[] = lists.map(tokens => single === 'play'
    ? { play: { value: tokens[0]?.literal.toLowerCase() } }
    : single === 'curve'
    ? { curve: tokens.length === 1 ? { token: tokens[0] } : {} }
    : single ? { [single]: tokens.length === 1 ? part(single, tokens[0]) : {} } : shorthand(family, tokens))
  const keys: Field[] = single ? [single] : ['name', ...fieldKeys(family)]
  if (property === 'animation') keys.push('play')
  return { family, slots, keys,
    important: !!node.getChild('Important'), order: node.from + base }
}

function specificity(selector: CssNode) {
  let rank = 0
  selector.cursor().iterate(node => {
    if (node.name === 'IdName') rank += 1_000_000
    if (['ClassName', 'AttributeSelector', 'PseudoClassName'].includes(node.name)) rank += 1_000
    if (node.name === 'TagName') rank++
  })
  return rank
}

function wins(current: Declaration | undefined, next: Declaration) {
  return !current || (current.important !== next.important ? next.important
    : current.rank !== next.rank ? next.rank > current.rank : next.order >= current.order)
}

export function cssCascade(source: string, doc: DOM['document'], all: Element[], media?: string[]) {
  const motion = new Map<Element, Cascade>()
  const classes = new Map<string, Cascade>()
  const definitions = new Map<string, Definition>()
  const uncertain = new Set<string>()
  function assign(css: string, block: CssNode, base: number, matches: Map<Element | string, number>, selector: string,
    conditional: boolean, inline?: Element) {
    for (const decl of block.getChildren('Declaration')) {
      const parsed = readDeclaration(css, decl, base)
      if (!parsed) continue
      const { family, slots, keys, important, order } = parsed
      for (const [el, rank] of matches) {
        const style = (typeof el === 'string' ? classes.get(el) : motion.get(el)) ?? { animation: {}, transition: {} }
        if (typeof el === 'string') classes.set(el, style)
        else motion.set(el, style)
        const row = style[family]
        for (const key of keys) {
          const declaration = { parts: slots.map(item => conditional ? {} : item[key] ?? {}), important, order, selector, rank, inline,
            end: base + block.to - 1 }
          if (wins(row[key], declaration)) row[key] = declaration
        }
      }
    }
  }

  const mediaActive = (query: string) => {
    const normalize = (s: string) => s.replace(/\s/g, '').toLowerCase()
    return media?.some(m => normalize(m) === normalize(query))
  }
  for (const el of all) {
    if (el.attribs.style && /\b(?:animation|transition|offset-path)/i.test(el.attribs.style)) {
      const css = '*{' + el.attribs.style + '}'
      const block = cssLanguage.parser.parse(css).topNode.getChild('RuleSet')?.getChild('Block')
      if (block) assign(css, block, -2, new Map([[el, 1_000_000_000]]), '行内样式', false, el)
    }
    if (el.name !== 'style' || el.startIndex === null || el.endIndex === null ||
        el.attribs.type && el.attribs.type.toLowerCase() !== 'text/css') continue
    const base = parseHtmlStartTag(source, el.startIndex)?.end
    if (!base) continue
    const css = source.slice(base, source.lastIndexOf('</', el.endIndex - 1))
    if (!/\b(?:animation|transition|keyframes|offset-path)\b/i.test(css)) continue
    const sheetActive = el.attribs.media ? mediaActive(el.attribs.media) : true
    if (sheetActive === false) continue
    cssLanguage.parser.parse(css).iterate({ enter(cursor) {
      if (cursor.name !== 'KeyframesStatement' && cursor.name !== 'RuleSet') return
      const rule = cursor.node
      let conditional = sheetActive === undefined
      for (let parent = rule.parent; parent; parent = parent.parent) {
        if (parent.name === 'StyleSheet' || parent.name === 'Block') continue
        const block = parent.getChild('Block')
        if (parent.name !== 'MediaStatement' || !block) { conditional = true; continue }
        const active = mediaActive(css.slice(parent.from, block.from).replace(/^@media/i, ''))
        if (active === false) return false
        if (active === undefined) conditional = true
      }
      if (cursor.name === 'KeyframesStatement') {
        const def = keyframeDefinition(css, rule, base)
        if (def) {
          if (conditional) uncertain.add(def.name)
          else { definitions.set(def.name, def); uncertain.delete(def.name) }
        }
        return false
      }
      const block = rule.getChild('Block')
      if (!block || !/\b(?:animation|transition|offset-path)\b/i.test(css.slice(block.from, block.to))) return
      const matches = new Map<Element | string, number>()
      for (let part = rule.firstChild; part && part.from < block.from; part = part.nextSibling) {
        if (part.name === ',' || part.name === 'Comment') continue
        const sel = css.slice(part.from, part.to), rank = specificity(part)
        let elements: Element[]
        try { elements = selectAll<DOM['node'], Element>(sel, doc) } catch { continue }
        if (/^\.[\w-]+$/.test(sel)) matches.set(sel.slice(1), rank)
        for (const target of elements) matches.set(target, Math.max(rank, matches.get(target) ?? 0))
      }
      assign(css, block, base, matches, css.slice(rule.from, block.from).trim(), conditional)
    } })
  }
  for (const name of uncertain) definitions.delete(name)
  // Click and gesture handlers add a named class only when activated.
  // Its declarations must not mask a separate on-load animation.
  function activated(el: Element, name: string) {
    const row = { ...motion.get(el)?.animation }
    const additions = classes.get(name)?.animation
    if (additions) for (const key of Object.keys(additions) as Field[]) {
      const next = additions[key]!
      if (wins(row[key], next)) row[key] = next
    }
    return row
  }
  return { motion, definitions, activated }
}
