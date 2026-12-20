import { parseSourceSyntax, type SourceSyntaxNode } from '../components/compilation/liveSourceReferences'
import type { HtmlJsxText } from '../../shared/workbench/htmlPreview'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'

type File = { path: string; source?: string }
type Label = { path: string; tag: string; node: SourceSyntaxNode; source: string; sole: boolean; parents: string; text: string }

// JSX folds indentation and joins non-empty lines with spaces. An expression
// containing a JS string literal instead keeps its exact whitespace.
function jsxText(value: string) {
  const lines = value.split(/\r\n?|\n/)
  return lines.map((line, i) => {
    if (i) line = line.replace(/^[ \t]+/, '')
    if (i < lines.length - 1) line = line.replace(/[ \t]+$/, '')
    return line.replace(/\t/g, ' ')
  }).filter(Boolean).join(' ')
}

export function canvasCaptions(records: Record<string, ComponentAuthorRecord> = {}) {
  return Object.entries(records).flatMap(([key, record]) => {
    const tag = record.binding.path.at(-1)?.tag, text = record.overrides.text
    return tag && record.kind === 'text' && text !== undefined && !record.binding.textSlot && !record.binding.context?.length
      ? [{ key, tag, text, baseline: record.binding.baseline }] : []
  })
}

// A published DOM address has no development source map. Offer literal
// candidates to the author, never infer which component instance produced it.
export function programJsxLabels(files: readonly File[]) {
  const matches: Label[] = []
  for (const file of files) {
    const { path } = file
    if (!/\.[jt]sx$/i.test(path)) continue
    const { source } = file
    if (!source) continue
    const visit = (value: unknown, parents = '') => {
      if (Array.isArray(value)) return value.forEach(item => visit(item, parents))
      if (!value || typeof value !== 'object' || !('type' in value)) return
      const node = value as SourceSyntaxNode
      if (node.type === 'JSXElement') {
        const tag = (node.openingElement as { name: { name?: string } }).name.name
        const children = node.children as SourceSyntaxNode[]
        const record = (part: SourceSyntaxNode, sole: boolean) => {
          if (tag && (part.type === 'JSXText' || part.type === 'Literal') && typeof part.value === 'string')
            matches.push({ path, tag, node: part, source, sole, parents,
              text: part.type === 'JSXText' ? jsxText(part.value) : part.value })
          if (part.type === 'ConditionalExpression') {
            record(part.consequent as SourceSyntaxNode, false)
            record(part.alternate as SourceSyntaxNode, false)
          }
        }
        for (const child of children)
          record(child.type === 'JSXExpressionContainer' ? child.expression as SourceSyntaxNode : child, children.length === 1)
        parents += '/' + tag
      }
      Object.values(node).forEach(child => visit(child, parents))
    }
    visit(parseSourceSyntax(source))
  }
  return matches
}

export function programJsxCandidates(files: readonly File[], tag: string, text: string): HtmlJsxText[] {
  return programJsxLabels(files).filter(label => label.tag === tag && label.text === text)
    .map(({ path, source, node }) => ({ name: path, path, source, from: node.start, to: node.end,
      line: source.slice(0, node.start).split(/\r\n?|\n/).length, expression: node.type === 'Literal' }))
}
