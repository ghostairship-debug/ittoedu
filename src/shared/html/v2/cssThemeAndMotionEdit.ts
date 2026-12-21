import { cssLanguage } from '@codemirror/lang-css'
import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5'

/** Addresses an authored declaration, not a guessed winner of the CSS cascade.
 * Use the complete selector prelude. For @keyframes use its name and the
 * complete frame selector (e.g. "0%, 100%"). index selects a comma-list item. */
export type CssEditTarget = {
  kind: 'css'
  selector: string
  property: string
  part?: 'duration' | 'delay' | 'timing-function'
  index?: number
  keyframes?: string
}
type Node = ReturnType<typeof cssLanguage.parser.parse>['topNode']
type Span = { from: number; to: number }
type Mapping = { status: 'mapped'; start: number; end: number; value: string }
type Rejected = { status: 'rejected'; reason: string }

function sheets(source: string): Span[] {
  // An HTML example inside a CSS comment or string is never a style element.
  const tag = /<[a-z!?]/i.exec(source)
  if (!tag || !source.trimStart().startsWith('<') && ['Comment', 'StringLiteral'].includes(
    cssLanguage.parser.parse(source).resolveInner(tag.index, 1).name))
    return [{ from: 0, to: source.length }]
  const sheets: Span[] = []
  const queue: Html.Node[] = [parse(source, { sourceCodeLocationInfo: true })]
  while (queue.length) {
    const node = queue.pop()!
    if ('tagName' in node && node.tagName === 'style') {
      const loc = node.sourceCodeLocation
      const type = node.attrs.find(attr => attr.name === 'type')?.value.trim().toLowerCase()
      if ((!type || type === 'text/css') && loc?.startTag && loc.endTag)
        sheets.push({ from: loc.startTag.endOffset, to: loc.endTag.startOffset })
    } else if ('childNodes' in node) {
      for (const child of node.childNodes) queue.push(child)
    }
  }
  return sheets
}

function propertyName(raw: string) {
  const name = raw.replace(/\\(?:([a-f0-9]{1,6})(?:\r\n|[\t\n\r\f ])?|([^\n\r\f]))/gi, (_, hex, literal) => {
    if (!hex) return literal
    const code = parseInt(hex, 16)
    return !code || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff ? '\ufffd' : String.fromCodePoint(code)
  })
  return name.startsWith('--') ? name : name.toLowerCase()
}

function matchesRule(css: string, block: Node, target: CssEditTarget) {
  const owner = block.parent
  if (owner?.name === 'RuleSet')
    return target.keyframes === undefined && css.slice(owner.from, block.from).trim() === target.selector.trim()
  if (owner?.name !== 'KeyframeList' || !target.keyframes) return false
  const name = owner.parent?.getChild('KeyframeName')
  if (!name || css.slice(name.from, name.to) !== target.keyframes) return false
  let first = block.prevSibling
  while (first?.prevSibling && !['{', 'Block'].includes(first.prevSibling.name)) first = first.prevSibling
  return !!first && css.slice(first.from, block.from).trim() === target.selector.trim()
}

const time = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?m?s$/i
const number = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?$/i
function easing(value: string) {
  if (/^(?:ease(?:-in-out|-in|-out)?|linear|step-start|step-end)$/i.test(value)) return true
  const steps = /^steps\(\s*([1-9]\d*)\s*(?:,\s*(start|end|jump-(?:start|end|both|none))\s*)?\)$/i.exec(value)
  if (steps) return steps[1] !== '1' || steps[2]?.toLowerCase() !== 'jump-none'
  const bezier = /^cubic-bezier\(([^()]*)\)$/i.exec(value)
  if (!bezier) return false
  const args = bezier[1].split(',').map(s => s.trim())
  return args.length === 4 && args.every((n, i) => number.test(n) && Number.isFinite(+n) && (i % 2 || +n >= 0 && +n <= 1))
}

function motionSpan(css: string, tokens: Node[], property: string, target: CssEditTarget) {
  const longhand = /^(?:transition|animation)-(duration|delay|timing-function)$/.exec(property)?.[1]
  const part = target.part ?? longhand
  if (!part || (longhand ? part !== longhand : !['transition', 'animation'].includes(property))) return
  // Within a frame, only the easing descriptor controls the next segment.
  if (target.keyframes && property !== 'animation-timing-function') return
  let index = 0
  const group = tokens.filter(token => {
    if (token.name === ',') { index++; return false }
    return index === (target.index ?? 0)
  })
  if (longhand && group.length !== 1) return
  const times: Node[] = [], easings: Node[] = []
  for (const token of group) {
    const text = css.slice(token.from, token.to)
    if (time.test(text)) times.push(token)
    else if (easing(text)) easings.push(token)
    // var() can expand to any number of components, changing both time slots.
    else if (token.name === 'CallExpression' || longhand) return
  }
  if (times.length > 2 || easings.length > 1) return
  if (times.length && longhand !== 'delay' && parseFloat(css.slice(times[0].from, times[0].to)) < 0) return
  return part === 'timing-function' ? easings[0] : times[part === 'delay' && !longhand ? 1 : 0]
}

function valueSpan(css: string, declaration: Node, property: string, target: CssEditTarget): Span | undefined {
  const colon = declaration.getChild(':')
  if (!colon) return
  let invalid = false
  declaration.cursor().iterate(token => { if (token.type.isError) invalid = true })
  if (invalid) return
  const tokens: Node[] = []
  for (let node = colon.nextSibling; node; node = node.nextSibling) {
    if (node.name === 'Important') break
    if (node.name !== 'Comment') tokens.push(node)
  }
  const motion = property.replace(/^-webkit-/, '')
  if (/^(?:transition|animation)(?:-(?:duration|delay|timing-function))?$/.test(motion))
    return motionSpan(css, tokens, motion, target)
  if (target.part || target.index !== undefined) return
  if (tokens.length) return { from: tokens[0].from, to: tokens[tokens.length - 1].to }
  if (!property.startsWith('--')) return
  // Zero tokens means a real empty declaration. Leave its colon, comments,
  // !important flag, terminator and all surrounding whitespace in the source.
  let from = colon.to
  while (css[from] === ' ' || css[from] === '\t') from++
  return { from, to: from }
}

export function mapCssEdit(source: string, target: CssEditTarget): Mapping | Rejected {
  const property = propertyName(target.property)
  const matches: (Mapping | Rejected)[] = []
  for (const sheet of sheets(source)) {
    const css = source.slice(sheet.from, sheet.to)
    cssLanguage.parser.parse(css).iterate({
      enter(node) {
        if (node.name !== 'Declaration') return
        const declaration = node.node
        const key = declaration.firstChild, block = declaration.parent
        if (!key || !block || propertyName(css.slice(key.from, key.to)) !== property ||
            !matchesRule(css, block, target)) return false
        const span = valueSpan(css, declaration, property, target)
        if (!span || block.parent?.name === 'RuleSet' && block.parent.parent?.name !== 'StyleSheet')
          matches.push({ status: 'rejected', reason: 'unproven-css-scope-or-value' })
        else matches.push({ status: 'mapped', start: sheet.from + span.from, end: sheet.from + span.to,
          value: css.slice(span.from, span.to) })
        return false
      },
    })
  }
  return matches.length === 1 ? matches[0]
    : { status: 'rejected', reason: matches.length ? 'ambiguous-css-declaration' : 'css-declaration-not-found' }
}

export function applyCssEdit(source: string, target: CssEditTarget, value: string) {
  const span = mapCssEdit(source, target)
  if (span.status === 'rejected') return { ...span, source }
  const { start, end } = span
  const changed = source.slice(0, start) + value + source.slice(end)
  // Reparse in context. A stray delimiter, an escaped terminator or a broken
  // quote must never swallow a neighbouring declaration or end an HTML style.
  const check = mapCssEdit(changed, target)
  if (/<\/style[\s/>]/i.test(value) || check.status !== 'mapped' || check.value !== value ||
      value !== '' && check.start !== start)
    return { status: 'rejected' as const, reason: 'invalid-css-value', source }
  return { status: 'applied' as const, start, end, source: changed, undo: () => source }
}
