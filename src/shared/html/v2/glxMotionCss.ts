import { cssLanguage } from '@codemirror/lang-css'
import { selectAll } from 'css-select'
import type { Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { motionSheets } from './glxMotionSheets'
import { keyframeDefinition, type CssNode, type Definition } from './glxMotionKeyframes'
import type { MotionFiles, MotionSheet, MotionTiming, Span } from './glxMotionTypes'

export type Element = DOM['element']
export type Family = 'animation' | 'transition'
export type Key = keyof MotionTiming | 'name'
type Variable = Span & { literal: string; sheet?: MotionSheet; inline?: Element; shared: boolean }
export type Token = Span & { literal: string; variable?: Variable }
type Part = { token?: Token; value?: number | string }
export type Declaration = {
  parts: Part[]
  selector: string
  end: number
  important: boolean
  inline?: Element
  sheet?: MotionSheet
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
  const s = token.variable?.literal ?? token.literal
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
    const raw = token.variable?.literal ?? token.literal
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

function readDeclaration(css: string, node: CssNode, base: number, variable: (key: string) => Variable | undefined) {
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
    else {
      const literal = css.slice(n.from, n.to)
      const key = /^var\(\s*(--[\w-]+)\s*\)$/i.exec(literal)?.[1]
      lists[lists.length - 1].push({ from: n.from + base, to: n.to + base, literal, variable: key ? variable(key) : undefined })
    }
  }
  const slots: Partial<Record<Field, Part>>[] = lists.map(tokens => single === 'play'
    ? { play: { value: tokens[0]?.literal.toLowerCase() } }
    : single === 'curve'
    ? { curve: tokens.length === 1 ? { token: tokens[0] } : {} }
    : single ? { [single]: tokens.length === 1 ? part(single, tokens[0]) : {} } : shorthand(family, tokens))
  const keys: Field[] = single ? [single] : ['name', ...fieldKeys(family)]
  if (property === 'animation') keys.push('play')
  return { family, slots, keys,
    important: !!node.getChild('Important') }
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

type Priority = Pick<Declaration, 'important' | 'rank' | 'order'>
function wins(current: Priority | undefined, next: Priority) {
  return !current || (current.important !== next.important ? next.important
    : current.rank !== next.rank ? next.rank > current.rank : next.order >= current.order)
}

export function cssCascade(source: string, doc: DOM['document'], all: Element[], media?: string[], files?: MotionFiles) {
  const motion = new Map<Element, Cascade>()
  const classes = new Map<string, ((el: Element, style: Cascade) => void)[]>()
  const definitions = new Map<string, Definition>()
  const uncertain = new Set<string>()
  const { sheets, active: mediaActive } = motionSheets(source, all, files, media)
  type Owner = Element | string
  type Entry = (typeof sheets)[number]
  type Binding = Priority & { variable?: Variable }
  const variables = new Map<Owner, Map<string, Binding>>()
  const uses = new Map<string, number>()
  for (const { css } of sheets) for (const [, key] of css.matchAll(/\bvar\(\s*(--[\w-]+)/gi))
    uses.set(key, (uses.get(key) ?? 0) + 1)
  function resolve(owner: Element, name: string, activated?: string) {
    const added = activated && variables.get(activated)?.get(name)
    if (added && wins(variables.get(owner)?.get(name), added)) return added.variable
    for (let item: Element | undefined = owner; item;) {
      const binding = variables.get(item)?.get(name)
      if (binding) return binding.variable
      const parent: Element['parent'] = item.parent
      item = parent && 'attribs' in parent ? parent : undefined
    }
  }

  // A variable can be declared after its use and inherited from an ancestor.
  // Finish its cascade first; a computed value never becomes a guessed time.
  let order = 0
  const pending: (() => void)[] = []
  function collect({ css, base, sheet, inline }: Entry, block: CssNode, matches: Map<Owner, number>, selector: string, conditional: boolean) {
    for (const decl of block.getChildren('Declaration')) {
      const id = ++order
      const custom = decl.getChild('VariableName')
      if (custom) {
        const key = css.slice(custom.from, custom.to)
        const tokens: CssNode[] = []
        for (let part = decl.getChild(':')?.nextSibling; part; part = part.nextSibling)
          if (!['Comment', 'Important'].includes(part.name)) tokens.push(part)
        const token = tokens[0]
        const literal = token && css.slice(token.from, token.to)
        // A second page may use this custom property for a different effect.
        // Even "all" on this track only means all users of its timing rule.
        const shared = (uses.get(key) ?? 0) > 1 || (sheet?.references ?? 1) > 1
        const variable = !conditional && tokens.length === 1 && seconds.test(literal)
          ? { from: base + token.from, to: base + token.to, literal, sheet, inline, shared } : undefined
        for (const [owner, rank] of matches) {
          if (!variables.has(owner)) variables.set(owner, new Map())
          const map = variables.get(owner)!
          const binding = { variable, important: !!decl.getChild('Important'), order: id, rank }
          if (wins(map.get(key), binding)) map.set(key, binding)
        }
        continue
      }
      for (const [owner, rank] of matches) {
        const assign = (el: Element, style: Cascade) => {
          const parsed = readDeclaration(css, decl, base, key => resolve(el, key, typeof owner === 'string' ? owner : undefined))
          if (!parsed) return
          const { family, slots, keys, important } = parsed
          const row = style[family]
          for (const key of keys) {
            const declaration = { parts: slots.map(item => conditional ? {} : item[key] ?? {}), important, order: id, selector,
              rank, inline, sheet, end: base + block.to - 1 }
            if (wins(row[key], declaration)) row[key] = declaration
          }
        }
        if (typeof owner === 'string') {
          if (!classes.has(owner)) classes.set(owner, [])
          classes.get(owner)!.push(assign)
        } else pending.push(() => {
          if (!motion.has(owner)) motion.set(owner, { animation: {}, transition: {} })
          assign(owner, motion.get(owner)!)
        })
      }
    }
  }
  for (const entry of sheets) {
    const { css, base, inline, sheet } = entry
    cssLanguage.parser.parse(css).iterate({ enter(cursor) {
      if (cursor.name !== 'KeyframesStatement' && cursor.name !== 'RuleSet') return
      const rule = cursor.node
      let conditional = entry.conditional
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
          else { definitions.set(def.name, { ...def, sheet }); uncertain.delete(def.name) }
        }
        return false
      }
      const block = rule.getChild('Block')
      if (!block || !/\b(?:animation|transition|offset-path)\b|--/i.test(css.slice(block.from, block.to))) return
      if (inline) {
        collect(entry, block, new Map([[inline, 1_000_000_000]]), '行内样式', false)
        return false
      }
      const matches = new Map<Element | string, number>()
      for (let part = rule.firstChild; part && part.from < block.from; part = part.nextSibling) {
        if (part.name === ',' || part.name === 'Comment') continue
        const sel = css.slice(part.from, part.to), rank = specificity(part)
        let elements: Element[]
        try { elements = selectAll<DOM['node'], Element>(sel, doc) } catch { continue }
        if (/^\.[\w-]+$/.test(sel)) matches.set(sel.slice(1), rank)
        for (const target of elements) matches.set(target, Math.max(rank, matches.get(target) ?? 0))
      }
      collect(entry, block, matches, css.slice(rule.from, block.from).trim(), conditional)
    } })
  }
  for (const apply of pending) apply()
  for (const name of uncertain) definitions.delete(name)
  // Click and gesture handlers add a named class only when activated.
  // Its declarations must not mask a separate on-load animation.
  function activated(el: Element, name: string) {
    const style = { animation: { ...motion.get(el)?.animation }, transition: {} }
    for (const activate of classes.get(name) ?? []) activate(el, style)
    return style.animation
  }
  return { motion, definitions, activated }
}
