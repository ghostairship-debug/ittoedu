import { parseSourceSyntax, type SourceSyntaxNode } from '../../core/components/compilation/liveSourceReferences'
import type { HtmlJsxText } from '../../shared/workbench/htmlPreview'

// A published DOM address has no development source map. Offer literal
// candidates to the author, never infer which component instance produced it.
export function programJsxCandidates(files: readonly { path: string; source?: string }[], tag: string, text: string) {
  const matches: HtmlJsxText[] = []
  for (const file of files) {
    const { path, source } = file
    if (!source || !/\.[jt]sx$/i.test(path)) continue
    const record = (node: SourceSyntaxNode) => {
      if (node.value !== text) return
      matches.push({ name: path, path, source, from: node.start, to: node.end,
        line: source.slice(0, node.start).split(/\r\n?|\n/).length, expression: node.type === 'Literal' })
    }
    const expression = (node: SourceSyntaxNode) => {
      if (node.type === 'Literal') record(node)
      if (node.type === 'ConditionalExpression') {
        expression(node.consequent as SourceSyntaxNode)
        expression(node.alternate as SourceSyntaxNode)
      }
    }
    const visit = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(visit)
      if (!value || typeof value !== 'object' || !('type' in value)) return
      const node = value as SourceSyntaxNode
      if (node.type === 'JSXElement' && (node.openingElement as { name: { name?: string } }).name.name === tag) {
        for (const child of node.children as SourceSyntaxNode[]) {
          if (child.type === 'JSXText') record(child)
          if (child.type === 'JSXExpressionContainer') expression(child.expression as SourceSyntaxNode)
        }
      }
      Object.values(node).forEach(visit)
    }
    visit(parseSourceSyntax(source))
  }
  return matches
}
