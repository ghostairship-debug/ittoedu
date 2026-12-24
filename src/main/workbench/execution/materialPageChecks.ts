import { cssLanguage } from '@codemirror/lang-css'
import { selectAll } from 'css-select'
import nthCheck from 'nth-check'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { decodeCssReference } from '../../../shared/composition/projectReferences'
import { decodeHtmlEntities } from '../../../shared/html/htmlSourceScanner'

function matchesDecoded(text: string, matches: (value: string) => boolean) {
  if (matches(text)) return true
  const html = decodeHtmlEntities(text)
  if (html !== text && matches(html)) return true
  if (!html.includes('\\')) return false
  const literal = html.replace(/\\(?:u\{([\da-fA-F]{1,6})\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|\/|\r?\n)/g,
    (escape, point, unicode, hex) => {
      if (escape.endsWith('\n')) return ''
      if (escape.endsWith('/')) return '/'
      const code = parseInt(point ?? unicode ?? hex, 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : escape
    })
  return matches(literal) || matches(decodeCssReference(literal))
}

export { hasMaterialPlaceholder } from '../images/imageResultSources'

const imageData = /data:\s*image\/|iVBORw0KGgo/i
export function containsPrivateMaterial(text: string, privateTokens: string[]) {
  return matchesDecoded(text, value => imageData.test(value) || privateTokens.some(token => value.includes(token)))
}

export function unsafeContent(text: string, privateTokens: string[]) {
  return containsPrivateMaterial(text, privateTokens) || matchesDecoded(text, value =>
    /file:\/|\b[a-z]:[\\/]|\.xlsx\b|linkedWorkbook|data-workbook/i.test(value)
    || /\bworkbook\s*(?:\??\.\s*|\[\s*["'])(?:sheets?|getSheet|getWorksheet|cell|range)\b/i.test(value))
}

type Element = DOM['element']
type Pseudos = Record<string, (element: Element) => boolean>
type Select = (selector: string, pseudos?: Pseudos) => Element[]
type Layer = { path: number[]; children: Map<string | symbol, Layer> }
type Declaration = {
  important: boolean; inline: boolean; layer: Layer; specificity: number; hidden: boolean | undefined
}

function registerLayer(parent: Layer, name: string) {
  for (const part of name.split('.')) {
    const key = decodeCssReference(part.trim()) || Symbol()
    if (!parent.children.has(key))
      parent.children.set(key, { path: [...parent.path, parent.children.size], children: new Map() })
    parent = parent.children.get(key)!
  }
  return parent
}

function wins(next: Declaration, previous?: Declaration) {
  if (!previous) return true
  if (next.important !== previous.important) return next.important
  if (next.inline !== previous.inline) return next.inline
  const a = next.layer.path, b = previous.layer.path
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    // The unlayered declarations in each scope form its implicit last layer.
    const left = a[i] ?? Infinity, right = b[i] ?? Infinity
    if (left !== right) return next.important ? left < right : left > right
  }
  // We visit declarations in source order, so the later one wins an exact tie.
  return next.specificity >= previous.specificity
}

// Lezer splits dotted layer names and parses "of S" as values instead of a
// selector list. Keep layer headers separately and express nth as :is(S)
// plus one positional pseudo, which also gives it the right specificity.
function visibilitySheet(source: string, select: Select) {
  const headers = new Map<number, string>()
  const pseudos: Pseudos = Object.create(null)
  const stack: ({ start: number; formula: string; last: boolean } | undefined)[] = []
  let css = '', offset = 0, id = 0
  const tokens = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|@layer(?![\w-])([^;{}]*)|:nth-(last-)?child\(\s*(odd|even|[+-]?(?:\d*n(?:\s*[+-]\s*\d+)?|\d+))\s+of\s+|[()]/gi
  for (const match of source.matchAll(tokens)) {
    const [token, header, last, formula] = match
    css += source.slice(offset, match.index)
    offset = match.index! + token.length
    if (header !== undefined) {
      headers.set(css.length, header.replace(/\/\*[\s\S]*?\*\//g, '').trim())
      css += '@layer l'
    } else if (formula) {
      css += ':is('
      stack.push({ start: css.length, formula, last: !!last })
    } else if (token === ')') {
      const nth = stack.pop()
      if (!nth) { css += token; continue }
      const filter = css.slice(nth.start)
      const name = 'filtered-nth-' + id++
      css += '):' + name
      let matches: Set<Element> | undefined
      pseudos[name] = element => {
        if (!matches) {
          const test = nthCheck(nth.formula)
          const siblings = select(filter, pseudos)
          if (nth.last) siblings.reverse()
          const counts = new Map<Element['parent'], number>()
          matches = new Set(siblings.filter(({ parent }) => {
            const index = counts.get(parent) ?? 0
            counts.set(parent, index + 1)
            return test(index)
          }))
        }
        return matches.has(element)
      }
    } else {
      if (token === '(') stack.push(undefined)
      css += token
    }
  }
  return { css: css + source.slice(offset), headers, pseudos }
}

// Resolve static declarations in source order. A pseudo-element in a selector
// list must not prevent a sibling selector from matching a material target.
function visibilityStyles(select: Select, conditions: Map<string, number>, active: number) {
  const styles = new Map<Element, Map<string, Declaration>>()
  const root: Layer = { path: [], children: new Map() }
  function mediaCondition(media: string) {
    const query = media.replace(/\/\*[\s\S]*?\*\//g, '').trim()
    const queries = query.split(/\s*,\s*/)
    if (!query || queries.some(q => /^(?:only\s+)?(?:all|screen)$/i.test(q))) return ''
    if (queries.every(q => /^(?:(?:only\s+)?print\b|not\s+all$)/i.test(q))) return null
    return '@media ' + query
  }
  function conditionBit(condition: string) {
    if (!conditions.has(condition)) {
      if (conditions.size >= 4) throw new Error('页面目标可见性无法确定，独立的条件层序超过四组')
      conditions.set(condition, 1 << conditions.size)
    }
    return conditions.get(condition)!
  }
  function inspect(source: string, inline?: Element, media = '') {
    const sheet = mediaCondition(media)
    if (sheet === null) return
    const { css, headers, pseudos } = visibilitySheet(source, select)
    const layers = new Map<number, Layer>()
    const tree = cssLanguage.parser.parse(css)
    function pseudoElement(node: typeof tree.topNode): boolean {
      if (node.getChild('::')) return true
      const name = node.getChild('PseudoClassName')
      if (name && /^(before|after|first-line|first-letter)$/i.test(css.slice(name.from, name.to))) return true
      for (let child = node.firstChild; child; child = child.nextSibling)
        if (child.name !== 'ArgList' && pseudoElement(child)) return true
      return false
    }
    function specificity(node: typeof tree.topNode): number {
      if (node.name === 'IdName') return 1e6
      if (node.name === 'ClassName') return 1e3
      if (node.name === 'TagName') return 1
      let rank = node.name === 'AttributeSelector' ? 1e3 : 0
      for (let child = node.firstChild; child; child = child.nextSibling) {
        // A compound prefix such as img.card is a sibling of the pseudo name.
        if (child.name === 'PseudoClassName') {
          const name = decodeCssReference(css.slice(child.from, child.to)).toLowerCase()
          if (name === 'where') return rank
          if (!['is', 'not', 'has'].includes(name)) return rank + 1e3
          let max = 0
          for (let arg = node.getChild('ArgList')?.firstChild; arg; arg = arg.nextSibling)
            max = Math.max(max, specificity(arg))
          return rank + max
        }
        rank += specificity(child)
      }
      return rank
    }
    tree.iterate({ enter(cursor) {
      if (cursor.name === 'KeyframesStatement') return false
      const header = cursor.name === 'AtRule' ? headers.get(cursor.from) : undefined
      if (cursor.name !== 'RuleSet' && header === undefined) return
      const rule = cursor.node, block = rule.getChild('Block')
      const guards = sheet ? [sheet] : []
      let layer = root
      for (let parent = rule.parent; parent; parent = parent.parent) {
        if (parent.name === 'MediaStatement') {
          const query = mediaCondition(css.slice(parent.firstChild?.to, parent.getChild('Block')?.from))
          if (query === null) return false
          if (query) guards.push(query)
        } else if (parent.name === 'AtRule' && layers.has(parent.from)) {
          if (layer === root) layer = layers.get(parent.from)!
        } else if (parent.name === 'SupportsStatement' || parent.name === 'AtRule') {
          guards.push(css.slice(parent.from, parent.getChild('Block')?.from).trim())
        }
      }
      if (header !== undefined) {
        if (guards.length) {
          const required = guards.reduce((mask, guard) => mask | conditionBit(guard), 0)
          if ((active & required) !== required) {
            if (block) return false
            return
          }
        }
        for (const name of header.split(',')) {
          const child = registerLayer(layer, name)
          if (block) layers.set(rule.from, child)
        }
        return
      }
      if (!block) return
      // Selector recovery can misparse "display:none" as a nested rule. Parse
      // that block independently so a failed selector cannot erase its effect.
      const recover = !!block.getChild('RuleSet')
      const body = recover ? '*' + css.slice(block.from, block.to) : css
      const declarationsBlock = recover ? cssLanguage.parser.parse(body).topNode.getChild('RuleSet')?.getChild('Block') : block
      const declarations = (declarationsBlock?.getChildren('Declaration') ?? []).flatMap(node => {
        const raw = decodeCssReference(body.slice(node.from, node.to).replace(/\/\*[\s\S]*?\*\//g, '')).toLowerCase()
        const match = /^(display|visibility|content-visibility|opacity)\s*:\s*([-\w.%]+)\s*(!\s*important)?$/.exec(raw)
        if (!match) return []
        const [, name, value, important] = match
        const hidden = name === 'display' ? value === 'none'
          : name === 'opacity' ? Number(value.replace('%', '')) <= 0
          : name === 'content-visibility' ? value === 'hidden'
          : ['inherit', 'unset'].includes(value) ? undefined : value === 'hidden' || value === 'collapse'
        // A conditional reveal cannot establish visibility outside its condition.
        return guards.length && !hidden ? [] : [{ name, hidden, important }]
      })
      if (!declarations.length) return
      function apply(element: Element, specificity: number) {
        if (!styles.has(element)) styles.set(element, new Map())
        const style = styles.get(element)!
        for (const { name, hidden, important } of declarations) {
          const next = { important: !!important, inline: !!inline, layer, specificity, hidden }
          if (wins(next, style.get(name))) style.set(name, next)
        }
      }
      if (inline) return apply(inline, 0)
      for (let part = rule.firstChild; part && part.from < block.from; part = part.nextSibling) {
        if (part.name === ',' || part.name === 'Comment' || pseudoElement(part)) continue
        let matches: Element[]
        try { matches = select(css.slice(part.from, part.to), pseudos) } catch {
          if (declarations.some(entry => entry.hidden)) throw new Error('页面目标可见性无法确定，存在无法解析的隐藏规则')
          continue
        }
        const rank = specificity(part)
        for (const element of matches) apply(element, rank)
      }
    } })
  }
  for (const style of select('style')) {
    inspect(style.children.map(child => child.type === 'text' ? child.data : '').join(''), undefined, style.attribs.media)
  }
  for (const element of select('[style]')) inspect('*{' + element.attribs.style + '}', element)
  return (element: Element, key: string) => styles.get(element)?.get(key)?.hidden
}

/** The caller checks the two exact selector/source pairs both before and after embedding. */
export function pageTargets(source: string, privateTokens?: string[]) {
  const document = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
  const root = document.children.find(node => node.type === 'tag' && node.name === 'html')
  const select: Select = (selector, pseudos) => selectAll<DOM['node'], DOM['element']>(selector, document, { context: root, pseudos })
  if (select('img[src]').length !== 2 || select('img[srcset], source[srcset], input[type="image" i], image[href], video[poster], [background]').length)
    throw new Error('页面图片与两个授权槽位不一致')
  for (const { attribs } of select('meta[http-equiv][content]')) {
    if (attribs['http-equiv'].trim().toLowerCase() === 'refresh' && !/^\s*\d+(?:\.\d+)?\s*$/.test(attribs.content))
      throw new Error('页面包含自动跳转')
  }

  // Read decoded attributes and contiguous DOM text, including values split by markup.
  // Only the assembled pair may carry the host's PNG bytes.
  const attributes: string[] = [], text: string[] = []
  function read(node: DOM['node']) {
    if (node.type === 'text') text.push(node.data)
    if ('attribs' in node) for (const [name, value] of Object.entries(node.attribs))
      if (privateTokens || node.name !== 'img' || name !== 'src') attributes.push(value)
    if ('children' in node) node.children.forEach(read)
  }
  read(document)
  if (privateTokens && unsafeContent(source, privateTokens)
    || unsafeContent([text.join(''), ...attributes].join('\n'), privateTokens ?? []))
    throw new Error('正文含私有数据、原始路径、活表或额外图片')

  // The all-off pass discovers every guard of a layer statement across sheets.
  // Each combination needs its own layer order and inherited visibility.
  const conditions = new Map<string, number>()
  const branches = [visibilityStyles(select, conditions, 0)]
  for (let active = 1; active < 2 ** conditions.size; active++)
    branches.push(visibilityStyles(select, conditions, active))
  return (selector: string) => {
    const matches = select(selector)
    if (matches.length !== 1) throw new Error(selector + ' 目标缺失或不唯一')
    const element = matches[0]
    for (const hiddenBy of branches) {
      let visibilityHidden: boolean | undefined
      for (let node: Element | null = element; node; node = node.parent?.type === 'tag' ? node.parent : null) {
        visibilityHidden ??= hiddenBy(node, 'visibility')
        if (node.type !== 'tag' || ['template', 'noscript', 'head', 'textarea'].includes(node.name)
          || 'hidden' in node.attribs || hiddenBy(node, 'display') || hiddenBy(node, 'content-visibility')
          || visibilityHidden || hiddenBy(node, 'opacity'))
          throw new Error(selector + ' 目标不可见')
      }
    }
    return element
  }
}
