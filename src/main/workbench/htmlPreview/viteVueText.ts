import { SourceMap } from 'node:module'
import path from 'node:path'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from '../../../core/components/compilation/liveSourceReferences'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource, type HtmlElementIndexEntry } from '../../../shared/html/htmlSourceScanner'
import type { HtmlJsxText, HtmlPreviewRequest } from '../../../shared/workbench/htmlPreview'
import { resolveHtmlPreviewResource } from './htmlPreviewResources'
import { arrayOwner, exportedConstant, ownField, unwrap, type JsxModule } from '../../../core/course/jsxData'
import type { ViteJsxMaps } from './viteJsxText'

type Lookup = Pick<Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>, 'call' | 'tag' | 'value'>
type Import = (request: string) => JsxModule | undefined
type Span = Omit<HtmlJsxText, 'name' | 'path' | 'line' | 'source'> & { module?: JsxModule }

function walk(node: Node, visit: (node: Node) => boolean | void): boolean {
  if (visit(node)) return true
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === 'object' && 'type' in child && walk(child as Node, visit)) return true
    }
  }
  return false
}

/** Vue stores a VNode but no creation stack. Wrap only compiled host element
 * calls in a mapped development response. The equal-width callee replacements
 * preserve debugger coordinates. No DOM attributes or author files change. */
export function instrumentVuePreview(maps: ViteJsxMaps, url: string, body: Uint8Array) {
  if (!maps.get(url)?.name.endsWith('.vue') || new URL(url).searchParams.has('type')) return body
  try {
    const code = new TextDecoder().decode(body)
    const end = code.lastIndexOf('//# sourceMappingURL=')
    if (end < 0 || code.includes('__glV')) return body
    const tree = parseSourceSyntax(code.slice(0, end))
    if (!tree) return body
    const render = (tree.body as Node[]).find(n => n.type === 'FunctionDeclaration' && (n.id as Node)?.name === '_sfc_render')
    if (!render) return body
    const parts: string[] = [], wrappers: string[] = []
    let offset = 0
    walk(render, node => {
      if (node.type === 'CallExpression') {
        const fn = node.callee as Node, arg = (node.arguments as Node[])[0]
        if (fn.type === 'Identifier' && ['_createElementVNode', '_createElementBlock'].includes(String(fn.name))
          && arg?.type === 'Literal' && typeof arg.value === 'string') {
          const name = '__glV' + wrappers.length
          const { line, column } = (fn.loc as { start: { line: number; column: number } }).start
          parts.push(code.slice(offset, fn.start), name.padEnd(fn.end - fn.start))
          offset = fn.end
          // Cached subtrees are cloned on mount and Vue drops custom VNode
          // fields. Keep the site on private host props, never the user's object.
          wrappers.push('function ' + name + '(...a){const v=' + fn.name + '(...a);'
            + 'v.props={...v.props,[Symbol.for("guoling.vue.call")]:{url:import.meta.url,line:' + line + ',column:' + (column + 1) + '}};return v}')
        }
      }
    })
    if (!wrappers.length) return body
    return new TextEncoder().encode(parts.join('') + code.slice(offset, end) + '\n' + wrappers.join('\n') + '\n' + code.slice(end))
  } catch { return body }
}

function attribute(source: string, element: HtmlElementIndexEntry, name: string) {
  return parseHtmlStartTag(source, element.startTag.start)?.attributes.find(a => a.name === name)
}

function setupConstant(script: Node, variable: string, imported?: Import) {
  // A const binding does not freeze its members. After an assignment such as
  // [rows[0].id, rows[1].id] = ... the visible key can name a different row.
  function targets(input: Node | null): boolean {
    if (!input) return false
    const n = unwrap(input)
    switch (n.type) {
      case 'Identifier': return n.name === variable
      case 'MemberExpression': return targets(n.object as Node)
      case 'AssignmentPattern': return targets(n.left as Node)
      case 'RestElement': return targets(n.argument as Node)
      case 'ArrayPattern': return (n.elements as Node[]).some(targets)
      case 'ObjectPattern': return (n.properties as Node[]).some(p => targets((p.value ?? p.argument) as Node))
      default: return false
    }
  }
  if (walk(script, node => {
    if (['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(node.type)) return targets(node.left as Node)
    if (node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete')
      return targets(node.argument as Node)
  })) return
  for (const statement of script.body as Node[]) {
    if (statement.type === 'ImportDeclaration' && statement.importKind !== 'type') {
      const spec = (statement.specifiers as Node[]).find(s => (s.local as Node).name === variable && s.importKind !== 'type')
      if (!spec || spec.type === 'ImportNamespaceSpecifier') continue
      const module = imported?.(String((statement.source as Node).value))
      const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : (spec.imported as Node).name
      return module && typeof name === 'string' ? exportedConstant(module, name) : undefined
    }
    if (statement.type === 'VariableDeclaration' && statement.kind === 'const') {
      const decl = (statement.declarations as Node[]).find(d => (d.id as Node).name === variable)
      if (decl?.init) return { value: unwrap(decl.init as Node), module: undefined }
    }
  }
}

/** Direct script-setup constants, and fields of a literal collection reached
 * by a keyed v-for. Never infer a binding from displayed strings or row order. */
function declaration(source: string, elements: readonly HtmlElementIndexEntry[], index: number,
  expression: string, { call, value }: Lookup, imported?: Import): Span | undefined {
  const member = /^([$\w]+)(?:\.([$\w]+))?$/.exec(expression)
  if (!member) return
  let variable = member[1]!, key: string | undefined
  const field = member[2]
  for (let i: number | null = index; i !== null; i = elements[i]!.parent) {
    const element = elements[i]!
    if (element.name === 'template' && element.parent === null) break
    const attrs = parseHtmlStartTag(source, element.startTag.start)!.attributes
    if (attrs.some(a => a.name === 'v-bind' || a.name.startsWith('#') || a.name.startsWith('v-slot'))) return
    const loop = attrs.find(a => a.name === 'v-for')
    const keyAttr = attrs.find(a => [':key', 'v-bind:key'].includes(a.name))
    if (!loop) {
      if (keyAttr || attrs.some(a => ['key', 'v-if', 'v-else', 'v-else-if'].includes(a.name))) return
      continue
    }
    const binding = /^\s*(?:([$\w]+)|\(\s*([$\w]+)(?:\s*,\s*[$\w]+)?\s*\))\s+(?:of|in)\s+(.+)$/s.exec(loop.decodedValue ?? '')
    const keyPath = /^([$\w]+)\.([$\w]+)$/.exec(keyAttr?.decodedValue?.trim() ?? '')
    if (!field || !binding || (binding[1] ?? binding[2]) !== variable || !keyPath || keyPath[1] !== variable
      || keyPath[2] === field || call.vueKey === undefined || key) return
    const collection = parseSourceSyntax('(' + binding[3] + ')')
    const expr = (collection?.body as Node[] | undefined)?.[0]?.expression
    const owner = expr ? arrayOwner(expr as Node) : undefined
    if (!owner || typeof owner.name !== 'string') return
    key = keyPath[2]
    variable = owner.name
  }
  const setup = elements.find(e => e.parent === null && e.name === 'script' && attribute(source, e, 'setup'))
  if (!setup) return
  const script = parseSourceSyntax(source.slice(setup.content.start, setup.content.end))
  if (!script) return
  const binding = setupConstant(script, variable, imported)
  if (!binding) return
  let object = binding.value
  if (key) {
    if (object.type !== 'ArrayExpression') return
    let match: Node | undefined
    for (const row of object.elements as (Node | null)[]) {
      const id = row && ownField(row, key)
      if (id?.type !== 'Literal' || !['number', 'string'].includes(typeof id.value)) return
      if (id.value !== call.vueKey) continue
      if (match) return
      match = row!
    }
    if (!match) return
    object = match
  }
  const text = field ? ownField(object, field) : object
  if (text?.type !== 'Literal' || text.value !== value) return
  const label = key ? variable + ' 中 ' + key + ' 为 ' + call.vueKey + ' 的 ' + field : expression
  const base = binding.module ? 0 : setup.content.start
  return { from: base + text.start, to: base + text.end, expression: true, module: binding.module,
    declaration: '修改 ' + label + '，所有引用此值的位置都会更新。' }
}

function templateText(source: string, at: number, lookup: Lookup, imported?: Import): Span | undefined {
  const { call, value, tag } = lookup
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const index = elements.findIndex(e => e.startTag.start === at && e.name === tag.toLowerCase())
  const host = elements[index]
  if (!host?.endTag) return
  let root = host
  while (root.parent !== null) root = elements[root.parent]!
  if (root.name !== 'template' || attribute(source, root, 'src') || attribute(source, root, 'lang')) return
  const children = elements.filter(e => e.parent === index)
  // A conditional sibling can change the DOM index. Never use it to select
  // between two equal text runs, even if the observed child count matches.
  if (children.some(e => !/^[a-z]/.test(source[e.startTag.start + 1]!) || e.name === 'template'
    || parseHtmlStartTag(source, e.startTag.start)?.attributes.some(a => /^v-(?:if|else|for)/.test(a.name)))) return
  const direct = tokens.filter(t => t.span.start >= host.content.start && t.span.end <= host.content.end
    && !children.some(e => t.span.start > e.full.start && t.span.start < e.full.end)
    && (t.kind !== 'text' || source.slice(t.span.start, t.span.end).trim()))
  const token = direct[call.child]
  if (direct.length !== call.count || token?.kind !== 'text') return
  const { start: from, end: to } = token.span
  const raw = source.slice(from, to)
  if (raw.includes('{{')) {
    const expression = /^\s*{{(.+?)}}\s*$/s.exec(raw)?.[1]?.trim()
    if (!expression) return
    if (/^['"]/.test(expression)) {
      const tree = parseSourceSyntax('(' + expression + ')')
      const literal = (tree?.body as Node[] | undefined)?.[0]?.expression as Node | undefined
      if (literal?.type !== 'Literal' || literal.value !== value) return
      const start = from + raw.indexOf(expression)
      return { from: start, to: start + expression.length, expression: true }
    }
    return declaration(source, elements, index, expression, lookup, imported)
  }
  return decodeHtmlEntities(raw) === value ? { from, to, expression: false, vueTemplate: true } : undefined
}

export async function locateVueText(root: string, served: { name: string; encoded: string }, lookup: Lookup, imported?: Import): Promise<HtmlJsxText | null> {
  const { call } = lookup
  try {
    const payload = JSON.parse(Buffer.from(served.encoded, 'base64').toString('utf8'))
    const point = new SourceMap(payload).findEntry(call.line - 1, call.column - 1)
    if (!('originalLine' in point) || point.generatedLine !== call.line - 1 || point.generatedColumn !== call.column - 1
      || payload.sources.length !== 1 || path.basename(point.originalSource) !== path.basename(served.name)) return null
    const template = payload.sourcesContent?.[0]
    if (typeof template !== 'string') return null
    const lines = template.split('\n')
    const at = lines.slice(0, point.originalLine).reduce((n, line) => n + line.length + 1, point.originalColumn)
    const located = templateText(template, at, lookup, imported)
    if (!located) return null
    const { module, ...span } = located
    const { name, source } = module ?? { name: served.name, source: template }
    const file = await resolveHtmlPreviewResource(root, name)
    if (!file || path.relative(root, file).split(path.sep).join('/') !== name) return null
    return { path: file, name, source, line: source.slice(0, span.from).split('\n').length, ...span }
  } catch { return null }
}
