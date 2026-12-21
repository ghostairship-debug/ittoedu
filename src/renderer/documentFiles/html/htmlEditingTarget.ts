import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import type { HtmlSelectedTarget, HtmlTargetReport } from './htmlPreviewController'
import { htmlAuthorClasses } from '../../../shared/html/htmlAuthorClasses'
import { documentSourceReplacement } from '../../../shared/document/sourceMerge'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlPreviewStylePatch } from '../../../shared/workbench/htmlPreview'

/** This is a transient HTML author target, never a grant or a saved DOM identity. */
export interface HtmlEditingTarget {
  readonly revision: number
  readonly source?: HtmlSourceAddress
  readonly authorKey?: string
  /** A generated caption may belong to a source button. Never grant its text a source span. */
  readonly button?: Record<string, string>
}
export interface HtmlSourceSelection {
  readonly revision: number
  readonly from: number
  readonly to: number
}

export function htmlTargetFromPreview(target: HtmlSelectedTarget, revision: number): HtmlEditingTarget {
  const authorKey = target.report.authoring?.authorKey
  if (target.resolved.status !== 'editable' || target.resolved.locator.authoring) {
    const record = target.report.authoring?.record
    const button = !record?.scope?.['html:frame'] && record?.binding.path.find(step => step.tag === 'button')?.attributes
    return { revision, ...(authorKey ? { authorKey } : {}), ...(button ? { button } : {}) }
  }
  const locator = target.resolved.locator
  const span = target.report.kind === 'text' ? locator.valueSpan : locator.elementSpan
  return { revision, ...(authorKey ? { authorKey } : {}), ...(span ? { source: {
    kind: target.report.kind === 'text' ? 'text' as const : 'element' as const, from: span.start, to: span.end,
  } } : {}) }
}

export function htmlTargetNode(target: HtmlEditingTarget | null | undefined, nodes: readonly HtmlSourceNode[], revision: number): HtmlSourceNode | undefined {
  if (!target || target.revision !== revision) return
  const authors = target.authorKey ? nodes.filter(node => node.attributes['data-cw-author-key'] === target.authorKey) : []
  if (authors.length === 1) return authors[0]
  if (target.button) {
    const facts = Object.entries(target.button).filter(([key, value]) =>
      key === 'class' ? htmlAuthorClasses('button', value).length : key === 'id' || key === 'value' || key.startsWith('data-'))
    const matches = facts.length && nodes.filter(node => node.name === 'button' && facts.every(([key, value]) => key === 'class'
      ? htmlAuthorClasses('button', value).every(token => node.attributes.class?.split(/\s+/).includes(token))
      : node.attributes[key] === value))
    if (matches && matches.length === 1) return matches[0]
  }
  const address = target.source
  if (!address) return
  return nodes.filter(node => node.address && node.address.from <= address.from && node.address.to >= address.to)
    .sort((a, b) => a.address!.to - a.address!.from - (b.address!.to - b.address!.from))[0]
}

/** Browser paths count all element siblings, including preserved script/style nodes. */
export function htmlNodePath(roots: readonly HtmlSourceNode[], key: string): HtmlTargetReport['domPath'] | undefined {
  const visit = (nodes: readonly HtmlSourceNode[], path: HtmlTargetReport['domPath']): HtmlTargetReport['domPath'] | undefined => {
    let index = 0
    for (const node of nodes) {
      const next = node.kind === 'text' ? path : [...path, { name: node.name, index: index++ }]
      if (node.key === key) return next
      const found = visit(node.children, next)
      if (found) return found
    }
  }
  return visit(roots, [])
}

/** A single source text change has an address even if nobody has clicked it.
 * Require the entire body leaf in both parses so markup and script changes
 * still take the normal reload path. Use the browser's decoded text values. */
export function sourceTextChange(before: HtmlSourceAnalysis, after: HtmlSourceAnalysis) {
  const change = documentSourceReplacement(before.source, after.source)
  if (!change) return
  const leaf = (node: HtmlSourceNode) => node.children.length === 1 && node.children[0]?.kind === 'text'
    && node.contentSpan && node.children[0].address?.from === node.contentSpan.from
    && node.children[0].address.to === node.contentSpan.to
  const previous = before.nodes.find(node => node.contentSpan && node.contentSpan.from <= change.from
    && change.to <= node.contentSpan.to && leaf(node))
  if (!previous?.contentSpan) return
  const { from, to } = previous.contentSpan
  const next = after.nodes.find(node => node.contentSpan?.from === from && node.name === previous.name
    && node.contentSpan.to === to + (after.source.length - before.source.length) && leaf(node))
  if (!next) return
  const domPath = htmlNodePath(before.structure.roots, previous.key)
  if (!domPath?.some(step => step.name === 'body')) return
  return { kind: 'text' as const, domPath, attributes: previous.attributes,
    expected: previous.children[0]!.value!, value: next.children[0]!.value! }
}

/** Keep a live document for an isolated style attribute edit, including undo.
 * Compare the original opening tag and its parsed attributes, never a selector. */
export function sourceElementStyleChange(before: HtmlSourceAnalysis, after: HtmlSourceAnalysis):
  Extract<HtmlPreviewStylePatch, { domPath: unknown }> | undefined {
  const change = documentSourceReplacement(before.source, after.source)
  if (!change) return
  const tag = before.scan.tokens.find(t => t.kind === 'start-tag' && t.span.start < change.from && change.to < t.span.end)
  if (!tag) return
  const nextTag = after.scan.tokens.find(t => t.span.start === tag.span.start)
  if (nextTag?.kind !== 'start-tag' || nextTag.name !== tag.name || nextTag.selfClosing !== tag.selfClosing
      || nextTag.span.end !== tag.span.end + after.source.length - before.source.length) return
  const element = (analysis: HtmlSourceAnalysis) => analysis.nodes.find(n => n.kind === 'element' && n.address?.from === tag.span.start)
  const previous = element(before), next = element(after)
  if (!previous || !next) return
  const frame = previous.name === 'iframe' && previous.attributes.srcdoc && next.attributes.srcdoc
  const changed = frame ? 'srcdoc' : 'style'
  if (previous.attributes[changed] === next.attributes[changed]) return
  const unchanged = (name: string) => name === changed || previous.attributes[name] === next.attributes[name]
  if (!Object.keys(previous.attributes).every(unchanged) || !Object.keys(next.attributes).every(unchanged)) return
  const domPath = htmlNodePath(before.structure.roots, previous.key)
  if (!domPath?.some(step => step.name === 'body')) return
  if (frame) {
    const inner = sourceElementStyleChange(new HtmlSourceAnalysis(previous.attributes.srcdoc!), new HtmlSourceAnalysis(next.attributes.srcdoc!))
    return inner && { ...inner, framePaths: [domPath, ...(inner.framePaths ?? [])] }
  }
  return { domPath, attributes: previous.attributes, style: next.attributes.style ?? null }
}
