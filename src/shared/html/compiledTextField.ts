import { parseExpressionAt, type AnyNode } from 'acorn'
import { selectAll } from 'css-select'
import { adapter, type Htmlparser2TreeAdapterMap as Dom } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlText } from './htmlSourceEscaping'
import { parseHtmlSourceWithAdapter } from './htmlSourceParser'
import { scanHtmlSource } from './htmlSourceScanner'
import type { LiveTarget } from './liveTarget'

// Locate individual JSON strings without rewriting assets or unrelated
// numeric data. Duplicate members do not identify a unique source field.
function field(node: AnyNode, ...path: (string | number)[]) {
  for (const key of path) {
    if (typeof key === 'number') {
      if (node.type !== 'ArrayExpression' || !node.elements[key]) return
      node = node.elements[key]!
    } else {
      if (node.type !== 'ObjectExpression') return
      const matches = node.properties.filter(p => p.type === 'Property' && p.key.type === 'Literal' && p.key.value === key)
      if (matches.length !== 1 || matches[0].type !== 'Property') return
      node = matches[0].value
    }
  }
  if (node.type === 'Literal' && typeof node.value === 'string') return node
}

function read(source: string) {
  const { tokens } = scanHtmlSource(source)
  const scripts = tokens.filter(t => t.kind === 'start-tag' && t.name === 'script' &&
    t.attributes?.some(a => a.name === 'id' && a.decodedValue === 'course-data'))
  if (scripts.length !== 1 || !scripts[0].attributes?.some(a => a.name === 'type' && a.decodedValue === 'application/json')) return
  const content = tokens[tokens.indexOf(scripts[0]) + 1]
  if (content?.rawKind !== 'script') return
  const offset = content.span.start
  const raw = source.slice(offset, content.span.end)
  try {
    const data = JSON.parse(raw)
    if (!data?.staticViews || !data.course?.instances || typeof data.html !== 'string') return
    const doc = parseHtmlSourceWithAdapter(data.html, adapter)
    const root = parseExpressionAt(raw, 0, { ecmaVersion: 'latest' })
    return { data, doc, root, offset }
  } catch { return }
}

let current: { source: string; result: ReturnType<typeof read> } | undefined

/** The component data, static variant and initial DOM are all consumers of
 * the same fixed field. Require the observed component and text path in the
 * saved DOM and a single matching variant, never search by visible words. */
export function compiledTextField(source: string, target?: LiveTarget) {
  if (!target?.isolated || target.tag !== 'span' || target.index !== 0 || !target.text) return
  const id = Array.from(target.selector.matchAll(/\[data-component-instance-id="([\w.:-]+)"\]/g)).at(-1)?.[1]
  if (!id || !source.includes('course-data')) return
  if (current?.source !== source) current = { source, result: read(source) }
  if (!current.result) return
  const { data, doc, root, offset } = current.result
  const instance = data.course.instances[id], variants = data.staticViews[id]
  const implementation = data.course.definitions?.[instance?.definitionId]?.implementation
  if (instance?.id !== id || implementation?.kind !== 'builtin' || implementation.key !== 'guoling.text' ||
      !Array.isArray(variants) || variants.length !== 1) return
  const view = variants[0], inlines = instance.data?.content?.inlines
  if (view?.signature !== JSON.stringify([instance.data, instance.frame, null]) ||
      !Array.isArray(inlines) || inlines.length !== 1 || inlines[0]?.type !== 'text') return
  const content = inlines[0].text
  const value = target.text
  let matches: Dom['element'][]
  try { matches = selectAll<Dom['node'], Dom['element']>(target.selector, doc) } catch { return }
  const span = matches[0], path = span?.parent
  if (matches.length !== 1 || !path || !adapter.isElementNode(path) || path.attribs['data-document-path'] !== '["content"]') return
  let text = '', index = -1
  for (const child of path.children) {
    if (!adapter.isElementNode(child)) return
    if (child.name === 'br') { text += '\n'; continue }
    if (child.name !== 'span' || child.children.length !== 1 || child.firstChild?.type !== 'text') return
    if (child === span) index = text.length
    text += child.firstChild.data
  }
  const run = span.firstChild
  if (index < 0 || text !== content || run?.type !== 'text' || run.data !== value ||
      run.startIndex == null || run.endIndex == null) return
  let owner: Dom['element'] | undefined
  for (let p = path.parent; p && adapter.isElementNode(p); p = p.parent) {
    if (p.attribs['data-compiled-runtime-root']) { owner = p; break }
  }
  if (selectAll<Dom['node'], Dom['element']>('[data-compiled-runtime-root="' + id + '"]', doc).length !== 1) return
  const start = owner?.sourceCodeLocation?.startTag?.endOffset
  const end = owner?.sourceCodeLocation?.endTag?.startOffset
  if (owner?.attribs['data-compiled-runtime-root'] !== id || owner.attribs['data-compiled-static-variant'] !== '0' ||
      start == null || end == null || data.html.slice(start, end) !== view.html) return

  const original = field(root, 'course', 'instances', id, 'data', 'content', 'inlines', 0, 'text')
  const signature = field(root, 'staticViews', id, 0, 'signature')
  const markup = field(root, 'staticViews', id, 0, 'html')
  const initial = field(root, 'html')
  if (!original || !signature || !markup || !initial) return
  const from = run.startIndex, to = run.endIndex
  return { from: offset + original.start, to: offset + original.end, value, override: false,
    program: { record: '组件原文', key: '正文' },
    replace(after: string) {
      if (after === value) return source
      const next = text.slice(0, index) + after + text.slice(index + value.length)
      const visible = escapeHtmlText(after)
      const parts = JSON.parse(view.signature)
      parts[0].content.inlines[0].text = next
      const edits = [
        { node: original, next },
        { node: signature, next: JSON.stringify(parts) },
        { node: markup, next: data.html.slice(start, from) + visible + data.html.slice(to, end) },
        { node: initial, next: data.html.slice(0, from) + visible + data.html.slice(to) },
      ]
      return edits.sort((a, b) => b.node.start - a.node.start).reduce((html, { node, next }) =>
        html.slice(0, offset + node.start) + JSON.stringify(next).replaceAll('<', '\\u003c') + html.slice(offset + node.end), source)
    } }
}
