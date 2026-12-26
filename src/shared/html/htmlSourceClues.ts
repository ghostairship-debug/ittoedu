import type { HtmlElementProbe } from './preview/contracts'
import type { HtmlSourceAddress } from './sourceEditCommands'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlSourceNode } from './htmlSourceStructure'
import { htmlProgramOrigin } from './htmlProgramOrigin'

// A deleted sibling can put a visually identical neighbour at the original path.
// Index the immutable source once per sibling set, shared by all region samples.
const sourceSiblings = new WeakMap<HtmlSourceNode[], { elements: HtmlSourceNode[]; counts: Map<string, number> }>()

export function resolveHtmlProbe(analysis: HtmlSourceAnalysis, probe: HtmlElementProbe): HtmlSourceNode | undefined {
  if (probe.dynamic || probe.path[0]?.name !== 'html' || probe.path[1]?.name !== 'body') return
  let children = analysis.structure.roots, node: HtmlSourceNode | undefined
  for (const step of probe.path) {
    let siblings = sourceSiblings.get(children)
    if (!siblings) {
      const counts = new Map<string, number>(), elements = children.filter(child => child.kind !== 'text')
      for (const item of elements) counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
      siblings = { elements, counts }
      sourceSiblings.set(children, siblings)
    }
    if (siblings.counts.get(step.name) !== step.peers) return
    node = siblings.elements[step.index]
    if (!node || node.name !== step.name || node.kind !== 'element' || (node.attributes.id ?? '') !== step.id
      || (node.attributes.class ?? '').trim() !== step.classes) return
    children = node.children
  }
  if (node?.address && !['html', 'body'].includes(node.name)) {
    if (probe.directText && children.find(child => child.kind === 'text')?.value?.trim().slice(0, 160) !== probe.directText) return
    return node
  }
}

export interface HtmlSourceClue {
  label: string
  address: HtmlSourceAddress
  preview: string
}

export function lineAt(source: string, offset: number) {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (source[i] === '\r' && source[i + 1] === '\n') i++
    if (source[i] === '\r' || source[i] === '\n') line++
  }
  return line
}

/** The live page names an active declaration, never a source range. Select
 * only unambiguous values in the current file, preserving original CSS spelling. */
export function htmlPickedOrigin(analysis: HtmlSourceAnalysis, probe: HtmlElementProbe, node?: HtmlSourceNode) {
  const program = htmlProgramOrigin(analysis, probe)
  const paint: HtmlSourceClue[] = []
  const attribute = (owner: HtmlSourceNode, property: string, label: string) => {
    const tag = analysis.scan.tokens.find(token => token.kind === 'start-tag' && token.span.start === owner.address?.from)
    const span = tag?.attributes?.find(attr => attr.name === property)?.valueSpan
    if (span) paint.push({ label, preview: property + ': ' + owner.attributes[property],
      address: { kind: 'text', from: span.start, to: span.end } })
  }
  const href = node?.name === 'use' && node.attributes.href
  if (node?.address && href && href.startsWith('#')) {
    const definitions = analysis.nodes.filter(item => item.attributes.id === href.slice(1))
    if (definitions.length === 1 && definitions[0].address) {
      const uses = analysis.nodes.filter(item => item.name === 'use' && item.attributes.href === href)
      paint.push({ label: '本次引用', preview: analysis.source.slice(node.address.from, node.address.to), address: node.address })
      const definition = definitions[0]
      paint.push({ label: '共享定义 · ' + uses.length + ' 处引用', preview: href, address: definition.address! })
      for (const name of ['stroke', 'stroke-width', 'fill']) if (definition.attributes[name])
        attribute(definition, name, '定义属性 · ' + href)
    }
  }
  function rule(selector: string, property: string) {
    const candidates = analysis.structure.rules.flatMap(item => {
      if (item.selector !== selector) return []
      const found = [...item.declarations.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g)]
      return found.flatMap(match => {
        if (match[1] !== property) return []
        const value = match[2].trim()
        const from = item.address.from + match.index + match[0].lastIndexOf(match[2])
        return [{ label: '样式 · ' + selector, preview: property + ': ' + value,
          address: { kind: 'text' as const, from, to: from + value.length } }]
      })
    })
    if (candidates.length === 1) paint.push(candidates[0])
  }
  for (const ink of probe.paint ?? []) {
    if (ink.selector === 'attribute' && node?.address) {
      const start = node.address.from
      const owner = analysis.nodes.filter(item => item.address && item.address.from <= start && item.address.to > start
        && item.attributes[ink.property] !== undefined).at(-1)
      if (owner?.address && owner.attributes[ink.property] === ink.declaration)
        attribute(owner, ink.property, '样式 · ' + owner.name)
    } else if (ink.selector !== 'style') rule(ink.selector, ink.property)
    for (const name of ink.variables ?? []) if (/^--[\w-]+$/.test(name.property)) rule(name.selector, name.property)
  }
  const linked = [...(program?.clues ?? []), ...paint]
  const other = htmlSourceClues(analysis, probe)
  const clues = program ? linked : [...linked, ...other]
  return { title: program?.title, linked, clues }
}

/** Static clues only. A runtime observation never grants an edit on a guessed ancestor or script. */
export function htmlSourceClues(analysis: HtmlSourceAnalysis, probe: {
  path: Pick<HtmlElementProbe['path'][number], 'name' | 'id' | 'classes'>[]
  directText: string
}): HtmlSourceClue[] {
  const step = probe.path.at(-1)!
  const classes = step.classes.split(/\s+/).filter(Boolean).slice(0, 4)
  const tokens = [...(step.id ? ['#' + step.id] : []), ...classes.map(name => '.' + name)]
  const scripts: HtmlSourceClue[] = [], rules: HtmlSourceClue[] = []
  const terms = [step.id, probe.directText, ...classes].filter(value => value.length >= 2)
  if (step.name === 'canvas') terms.push('getContext(')
  for (const node of analysis.nodes) {
    if (scripts.length >= 5) break
    if (node.name !== 'script' || !node.contentSpan || node.attributes.id?.startsWith('cw-html-')) continue
    const { from, to } = node.contentSpan
    const content = analysis.source.slice(from, to)
    const hits = terms.map(term => ({ term, index: content.indexOf(term) })).filter(hit => hit.index >= 0)
    if (!hits.length) continue
    const hit = hits[0]!
    const start = content.lastIndexOf('\n', hit.index - 1) + 1
    const end = content.indexOf('\n', hit.index + hit.term.length)
    const line = content.slice(start, end < 0 ? undefined : end).replace(/\r$/, '')
    // Minified bundles are not meaningful whole-line selections.
    const address: HtmlSourceAddress = line.length <= 1200
      ? { kind: 'text', from: from + start, to: from + start + line.length }
      : { kind: 'text', from: from + hit.index, to: from + hit.index + hit.term.length }
    scripts.push({ label: node.sourceOnly ? '脚本' : '数据', address,
      preview: analysis.source.slice(Math.max(address.from, from + hit.index - 32), Math.min(address.to, from + hit.index + 64))
        .replace(/\s+/g, ' ').trim() })
  }
  for (const rule of analysis.structure.rules) {
    if (rules.length >= 5) break
    if (rule.address.to === rule.address.from || !(tokens.some(token => rule.selector.includes(token)) || rule.selector === step.name)) continue
    rules.push({ label: '样式', address: rule.address, preview: [...rule.context, rule.selector].join(' › ') })
  }
  return [...scripts, ...rules]
}
