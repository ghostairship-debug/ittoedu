import { localModulePath } from '../../components/web/moduleGraph'
import { importedJsxField } from './jsxData'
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

// Writing the caption into JSX consumes only its text override. A later
// source change must still move the baseline for its position or styles.
export function canvasTextBindings(records: Record<string, ComponentAuthorRecord> = {}) {
  return Object.entries(records).flatMap(([key, record]) => {
    const tag = record.binding.path.at(-1)?.tag, { text, geometry, style } = record.overrides
    return tag && record.kind === 'text' && (text !== undefined || geometry || style) && !record.binding.textSlot && !record.binding.context?.length
      ? [{ key, tag, text, baseline: record.binding.baseline }] : []
  })
}

export function canvasCaptions(records?: Record<string, ComponentAuthorRecord>) {
  return canvasTextBindings(records).flatMap(item => item.text === undefined ? [] : [{ ...item, text: item.text }])
}

function eachJsxElement(files: readonly File[], accept: (item: {
  path: string; source: string; tree: SourceSyntaxNode; name: string; children: SourceSyntaxNode[]; parents: string
}) => void) {
  for (const file of files) {
    const { path } = file
    if (!/\.[jt]sx$/i.test(path)) continue
    const { source } = file
    if (!source) continue
    const tree = parseSourceSyntax(source)
    if (!tree) continue
    const visit = (value: unknown, parents = '') => {
      if (Array.isArray(value)) return value.forEach(item => visit(item, parents))
      if (!value || typeof value !== 'object' || !('type' in value)) return
      const node = value as SourceSyntaxNode
      if (node.type === 'JSXElement') {
        const tag = (node.openingElement as { name: { name?: string } }).name.name
        const children = node.children as SourceSyntaxNode[]
        if (tag) accept({ path, source, tree, name: tag, children, parents })
        parents += '/' + tag
      }
      Object.values(node).forEach(child => visit(child, parents))
    }
    visit(tree)
  }
}

// A published DOM address has no development source map. Offer literal
// candidates to the author, never infer which component instance produced it.
export function programJsxLabels(files: readonly File[]) {
  const matches: Label[] = []
  eachJsxElement(files, ({ path, source, name: tag, children, parents }) => {
    const record = (part: SourceSyntaxNode, sole: boolean) => {
      if ((part.type === 'JSXText' || part.type === 'Literal') && typeof part.value === 'string')
        matches.push({ path, tag, node: part, source, sole, parents,
          text: part.type === 'JSXText' ? jsxText(part.value) : part.value })
      if (part.type === 'ConditionalExpression') {
        record(part.consequent as SourceSyntaxNode, false)
        record(part.alternate as SourceSyntaxNode, false)
      }
    }
    for (const child of children)
      record(child.type === 'JSXExpressionContainer' ? child.expression as SourceSyntaxNode : child, children.length === 1)
  })
  return matches
}

export function programJsxCandidates(files: readonly File[], tag: string, text: string): HtmlJsxText[] {
  return programJsxLabels(files).filter(label => label.tag === tag && label.text === text)
    .map(({ path, source, node }) => ({ name: path, path, source, from: node.start, to: node.end,
      line: source.slice(0, node.start).split(/\r\n?|\n/).length, expression: node.type === 'Literal' }))
}

type SourceValue = {
  file: { path: string; text: string }; label: string; via: string; reference: string
  start: number; end: number; value: string | number
}

// The production DOM does not identify a JSX call site. Show the actual
// expression and file to the author, never silently bind a same-valued slot.
export function programJsxValues(files: readonly File[], tag: string, caption: string | undefined,
  neighbors?: { before: string; after: string }) {
  const found: SourceValue[] = []
  const prefix = 'export default '
  eachJsxElement(files, ({ path, source, tree, name, children }) => {
    if (tag !== name) return
    const literal = (node?: SourceSyntaxNode) => node?.type === 'JSXText' ? jsxText(String(node.value)) : ''
    children.forEach((child, i) => {
      if (child.type !== 'JSXExpressionContainer') return
      if (neighbors?.before && !literal(children[i - 1]).endsWith(neighbors.before)) return
      if (neighbors?.after && !literal(children[i + 1]).startsWith(neighbors.after)) return
      const expression = child.expression as SourceSyntaxNode
      const hit = importedJsxField(tree, expression, request => {
        if (!/^\.\.?\//.test(request)) return
        const name = localModulePath(request, path)
        const file = files.find(f => f.path === name)
        if (!file?.source || !/\.(?:json|[jt]sx?)$/i.test(file.path)) return
        // Parse a JSON module as its default export. Keep offsets relative to
        // the original member, including its whitespace and line endings.
        const body = /\.json$/i.test(file.path) ? prefix + file.source : file.source
        const tree = parseSourceSyntax(body)
        if (tree) return { name: file.path, source: file.source, tree }
      })
      if (!hit || (caption !== undefined && String(hit.value) !== caption)) return
      const { name: key, source: text } = hit.module
      const shift = /\.json$/i.test(key) ? prefix.length : 0
      const start = hit.field.start - shift, end = hit.field.end - shift
      if (!found.some(r => r.file.path === key && r.start === start))
        found.push({ file: { path: key, text }, start, end, value: hit.value,
          // The same local alias may now import a different object.
          reference: JSON.stringify([path, key, hit.owner, hit.property]),
          label: source.slice(expression.start, expression.end), via: path })
    })
  })
  return found
}
