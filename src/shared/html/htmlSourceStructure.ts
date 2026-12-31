import type { DefaultTreeAdapterTypes } from 'parse5'
import type { HtmlSourceAddress } from './sourceEditCommands'
import { readHtmlSourceDocument } from './htmlSourceParser'
import { rawTextImport } from './csvDataModule'
import { cssDeclarations } from '../composition/inlineStyle'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID, isHtmlJsonType } from './htmlAuthoringRecords'

export interface HtmlSourceNode {
  key: string
  name: string
  kind: 'element' | 'text' | 'source'
  address?: HtmlSourceAddress
  attributes: Record<string, string>
  children: HtmlSourceNode[]
  value?: string
  /** The displayed result of executable source has no dependable DOM-to-source edit mapping. */
  sourceOnly?: boolean
  contentSpan?: { from: number; to: number }
}
export interface HtmlSourceStyleRule {
  address: HtmlSourceAddress
  selector: string
  context: string[]
  declarations: string
}
export interface HtmlSourceData {
  address: HtmlSourceAddress
  name: string
  value: unknown
  csv?: { escaped: boolean; crlf?: boolean }
  plain?: true
}
export interface HtmlSourceStructure {
  roots: HtmlSourceNode[]
  rules: HtmlSourceStyleRule[]
  data: HtmlSourceData[]
}

/** Project declarations, not computed colours. Two scopes with the same name,
 * fallback declarations and !important all keep their original cascade. */
export function htmlColorDeclarations(rules: readonly HtmlSourceStyleRule[]) {
  const colors: { address: HtmlSourceAddress; scope: string; name: string; color: string }[] = []
  for (const rule of rules) {
    if (!rule.declarations.includes('--') || !rule.declarations.includes('#')) continue
    let list
    try { list = cssDeclarations(rule.declarations) }
    catch { continue } // An incomplete rule stays available in the source editor.
    let offset = rule.address.from
    for (const { source, property, valueFrom } of list) {
      const start = offset + valueFrom
      offset += source.length
      if (!property.startsWith('--') || property.length < 3) continue
      const value = source.slice(valueFrom).replace(/\/\*[\s\S]*?\*\//g, comment => ' '.repeat(comment.length))
      const match = /^\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\s*(?:!\s*important\s*)?;?$/i.exec(value)
      if (!match) continue
      const color = match[1]!
      const from = start + value.indexOf(color)
      colors.push({ address: { kind: 'stylesheet', from, to: from + color.length },
        scope: [...rule.context, rule.selector].join(' › '), name: property, color })
    }
  }
  return colors
}

/** Locate actual inline CSS rule bodies, including nested media/container rules, without changing selector scope. */
export function styleRules(css: string, offset = 0, context: string[] = []): (HtmlSourceStyleRule & { selectorFrom: number })[] {
  const result: (HtmlSourceStyleRule & { selectorFrom: number })[] = []
  let start = 0, open = -1, depth = 0, quote = '', comment = false, parens = 0
  for (let i = 0; i < css.length; i++) {
    const char = css[i]!, next = css[i + 1]
    if (comment) { if (char === '*' && next === '/') { comment = false; i++ }; continue }
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue }
    if (char === '/' && next === '*') { comment = true; i++; continue }
    if (char === '\\') { i++; continue }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '(' || char === '[') { parens++; continue }
    if (char === ')' || char === ']') { parens--; continue }
    if (parens) continue
    if (char === ';' && depth === 0) { start = i + 1; continue }
    if (char === '{') { if (depth === 0) open = i; depth++; continue }
    if (char !== '}' || depth === 0) continue
    depth--
    if (depth !== 0 || open < 0) continue
    const selector = css.slice(start, open).replace(/\/\*[\s\S]*?\*\//g, '').trim()
    const body = css.slice(open + 1, i)
    if (/^@(?:media|supports|layer|container|document|scope|(?:-\w+-)?keyframes)\b/i.test(selector)) {
      result.push(...styleRules(body, offset + open + 1, [...context, selector]))
    } else if (selector) {
      result.push({ selectorFrom: offset + start + css.slice(start, open).search(/\S/),
        address: { kind: 'stylesheet', from: offset + open + 1, to: offset + i },
        selector, context, declarations: body })
    }
    start = i + 1; open = -1
  }
  return result
}

/** Parse browser source locations; implicit parser wrappers remain visible but are never guessed write targets. */
export function inspectHtmlSource(source: string): HtmlSourceStructure {
  const document = readHtmlSourceDocument(source)
  const rules: HtmlSourceStyleRule[] = [], data: HtmlSourceData[] = []
  const maps: string[] = []
  let managed: ReturnType<typeof analyzeHtmlAuthoringRecords> | undefined
  let implicit = 0
  const visit = (node: DefaultTreeAdapterTypes.ChildNode): HtmlSourceNode | null => {
    if (node.nodeName === '#text') {
      const text = node as DefaultTreeAdapterTypes.TextNode
      const location = text.sourceCodeLocation
      if (!location || !text.value.trim()) return null
      return { key: `text:${location.startOffset}`, name: '#text', kind: 'text',
        address: { kind: 'text', from: location.startOffset, to: location.endOffset },
        attributes: {}, children: [], value: text.value }
    }
    if (!('tagName' in node)) return null
    const location = node.sourceCodeLocation
    const attributes = Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value]))
    const address = location?.startTag ? { kind: 'element' as const,
      from: location.startOffset, to: location.endOffset } : undefined
    const contentSpan = location?.startTag && location.endTag
      ? { from: location.startTag.endOffset, to: location.endTag.startOffset } : undefined
    const isScript = node.tagName === 'script'
    // Both the data panel and the write command use these original source spans.
    const type = isScript && attributes.type?.trim().toLowerCase()
    const isCsv = type === 'text/csv'
    const isData = isCsv || isScript && isHtmlJsonType(attributes.type) && (attributes.id !== HTML_AUTHORING_DATA_ID ||
      !(managed ??= analyzeHtmlAuthoringRecords(source)).omitted.some(span => span.start === address?.from))
    const isSource = isScript || node.tagName === 'style'
    if (contentSpan && node.tagName === 'style') {
      rules.push(...styleRules(source.slice(contentSpan.from, contentSpan.to), contentSpan.from))
    }
    if (contentSpan && type === 'importmap') maps.push(source.slice(contentSpan.from, contentSpan.to))
    if (contentSpan && isCsv) {
      data.push({ address: { kind: 'data', ...contentSpan }, name: attributes.id || 'CSV 数据',
        csv: { escaped: false }, value: source.slice(contentSpan.from, contentSpan.to) })
    } else if (contentSpan && type === 'text/plain') {
      // An inert text block can hold anything. Only the reader of this
      // particular manuscript can choose to interpret it as a CSV table.
      data.push({ address: { kind: 'data', ...contentSpan }, name: attributes.id || '纯文本',
        plain: true, value: source.slice(contentSpan.from, contentSpan.to) })
    } else if (contentSpan && isData) {
      try {
        data.push({ address: { kind: 'data', ...contentSpan }, name: attributes.id || 'JSON 数据',
          value: JSON.parse(source.slice(contentSpan.from, contentSpan.to)) })
      } catch { /* Invalid or executable expressions keep the source editor as their actual edit owner. */ }
    }
    const children = node.tagName === 'template' && 'content' in node
      ? (node as DefaultTreeAdapterTypes.Template).content.childNodes : node.childNodes
    return { key: address ? `element:${address.from}` : `implicit:${implicit++}`, name: node.tagName,
      kind: isSource ? 'source' : 'element', ...(address ? { address } : {}), attributes,
      ...(contentSpan ? { contentSpan } : {}), sourceOnly: isScript && !isData,
      children: isSource ? [] : children.map(visit).filter((child): child is HtmlSourceNode => child !== null) }
  }
  const roots = document.childNodes.map(visit).filter((node): node is HtmlSourceNode => node !== null)
  for (const table of data) {
    if (!table.csv && !table.plain) continue
    const binding = rawTextImport(table.name, maps, table.plain)
    if (binding) { table.name = binding.name; table.csv = { escaped: true, crlf: binding.crlf } }
  }
  return { roots, rules, data }
}

export function flattenHtmlSourceNodes(roots: readonly HtmlSourceNode[]): HtmlSourceNode[] {
  return roots.flatMap(node => [node, ...flattenHtmlSourceNodes(node.children)])
}

export function localUseDefinition(nodes: readonly HtmlSourceNode[], node: HtmlSourceNode) {
  const href = node.name === 'use' && node.attributes.href
  if (!href || !href.startsWith('#')) return
  const matches = nodes.filter(n => n.attributes.id === href.slice(1))
  return matches.length === 1 ? matches[0] : undefined
}

export function sameHtmlSourceAddress(left: HtmlSourceAddress | undefined, right: HtmlSourceAddress): boolean {
  return Boolean(left && left.kind === right.kind && left.from === right.from && left.to === right.to)
}
