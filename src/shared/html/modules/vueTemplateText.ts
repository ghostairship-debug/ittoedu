import { parseSourceSyntax, type SourceSyntaxNode as Node } from './sourceSyntax'
import { decodeHtmlEntities, indexHtmlElements, parseHtmlStartTag, scanHtmlSource, type HtmlElementIndexEntry } from '../htmlSourceScanner'
import type { HtmlJsxText } from '../preview/contracts'
import { arrayOwner, exportedConstant, ownField, unwrap, type JsxModule } from './jsxData'

type TemplateLookup = { tag: string; value: string; call: { child: number; count: number; vueKey?: string | number; textIndex?: number } }
export type VueImport = (request: string) => JsxModule | undefined
type Span = Omit<HtmlJsxText, 'name' | 'path' | 'line' | 'source'> & { module?: JsxModule }

export function walk(node: Node, visit: (node: Node) => boolean | void): boolean {
  if (visit(node)) return true
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === 'object' && 'type' in child && walk(child as Node, visit)) return true
    }
  }
  return false
}

function attribute(source: string, element: HtmlElementIndexEntry, name: string) {
  return parseHtmlStartTag(source, element.startTag.start)?.attributes.find(a => a.name === name)
}

type Binding = { value: Node; module?: JsxModule }

function setupConstant(script: Node, variable: string, imported?: VueImport, seen = new Set<string>()): Binding | undefined {
  if (seen.has(variable)) return
  seen.add(variable)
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
    if (node.type === 'CallExpression') {
      const fn = node.callee as Node
      if (fn.type === 'MemberExpression' && targets(fn.object as Node) &&
        (fn.computed || /^(?:reverse|sort|splice|push|pop|unshift|shift|fill|copyWithin)$/.test(String((fn.property as Node).name)))) return true
    }
    if (['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(node.type)) return targets(node.left as Node)
    if (node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete')
      return targets(node.argument as Node)
  })) return
  // Follow a literal record or array through aliases and a fixed subscript.
  // A reactive selection, computed result or spread has no stable source offset.
  function resolve(input: Node): Binding | undefined {
    const node = unwrap(input)
    if (node.type === 'Identifier') return setupConstant(script, String(node.name), imported, new Set(seen))
    if (node.type !== 'MemberExpression') return { value: node }
    const parent = resolve(node.object as Node)
    if (!parent) return
    const property = node.property as Node
    const literal = node.computed ? resolve(property)?.value : undefined
    const key = !node.computed ? property.name : literal?.type === 'Literal' ? literal.value : undefined
    if (typeof key === 'string') {
      const value = ownField(parent.value, key)
      return value && { ...parent, value }
    }
    if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0 || parent.value.type !== 'ArrayExpression') return
    const items = parent.value.elements as (Node | null)[]
    if (items.some(n => n?.type === 'SpreadElement')) return
    const row = items[key]
    return row ? { ...parent, value: unwrap(row) } : undefined
  }
  for (const statement of script.body as Node[]) {
    if (statement.type === 'ImportDeclaration' && statement.importKind !== 'type') {
      const spec = (statement.specifiers as Node[]).find(s => (s.local as Node).name === variable && s.importKind !== 'type')
      if (!spec || spec.type === 'ImportNamespaceSpecifier') continue
      const module = imported?.(String((statement.source as Node).value))
      const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : (spec.imported as Node).name
      return module && typeof name === 'string' ? exportedConstant(module, name) : undefined
    }
    if (statement.type === 'VariableDeclaration' && statement.kind === 'const') {
      for (const decl of statement.declarations as Node[]) {
        if (!decl.init) continue
        const pattern = decl.id as Node
        if (pattern.name === variable) return resolve(decl.init as Node)
        if (pattern.type !== 'ObjectPattern') continue
        const property = (pattern.properties as Node[]).find(p => p.type === 'Property' && !p.computed &&
          (p.value as Node).type === 'Identifier' && (p.value as Node).name === variable)
        if (!property) continue
        const key = property.key as Node
        const owner = resolve(decl.init as Node)
        const value = owner && ownField(owner.value, String(key.name ?? key.value))
        return value && { ...owner, value }
      }
    }
  }
}

/** Direct script-setup constants, and fields of a literal collection reached
 * by a keyed v-for. Never infer a binding from displayed strings or row order. */
function declaration(source: string, elements: readonly HtmlElementIndexEntry[], index: number,
  expression: string, { call, value }: TemplateLookup, imported?: VueImport): Span | undefined {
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

export function vueTemplateIndex(source: string) {
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const positions = new Map(elements.map((e, i) => [e.startTag.start, i]))
  const text = new Map(tokens.filter(t => t.kind === 'text').map(t => [t.span.start, t.span]))
  return { tokens, elements, positions, text }
}

export function templateText(source: string, at: number, lookup: TemplateLookup, imported?: VueImport,
  prepared?: ReturnType<typeof vueTemplateIndex>): Span | undefined {
  const { call, tag } = lookup
  const { tokens, elements } = prepared ?? vueTemplateIndex(source)
  const index = prepared ? prepared.positions.get(at) ?? -1 : elements.findIndex(e => e.startTag.start === at)
  const host = elements[index]
  if (!host?.endTag || host.name !== tag.toLowerCase()) return
  let root = host
  while (root.parent !== null) root = elements[root.parent]!
  if (root.name !== 'template' || attribute(source, root, 'src') || attribute(source, root, 'lang')) return
  const span = prepared?.text.get(host.content.start)
  if (span && span.end === host.content.end && call.child === 0 && call.count === 1 && !call.textIndex)
    return resolveText(source, elements, index, span, lookup, imported)
  if (prepared && call.textIndex === undefined) return
  const children = elements.filter(e => e.parent === index)
  // A conditional sibling can change the DOM index. Never use it to select
  // between two equal text runs, even if the observed child count matches.
  if (children.some(e => !/^[a-z]/.test(source[e.startTag.start + 1]!) || e.name === 'template'
    || parseHtmlStartTag(source, e.startTag.start)?.attributes.some(a => /^v-(?:if|else|for)/.test(a.name)))) return
  const direct = tokens.filter(t => t.span.start >= host.content.start && t.span.end <= host.content.end
    && !children.some(e => t.span.start > e.full.start && t.span.start < e.full.end)
    && (t.kind !== 'text' || source.slice(t.span.start, t.span.end).trim()))
  // The GLX bridge reports an ordinal among direct text nodes. Vite reports
  // the DOM child ordinal and count from the mounted component.
  const token = call.textIndex === undefined ? direct[call.child] : direct.filter(t => t.kind === 'text')[call.textIndex]
  if ((call.textIndex === undefined && direct.length !== call.count) || token?.kind !== 'text') return
  return resolveText(source, elements, index, token.span, lookup, imported)
}

function resolveText(source: string, elements: readonly HtmlElementIndexEntry[], index: number, span: { start: number; end: number },
  lookup: TemplateLookup, imported?: VueImport): Span | undefined {
  const { value } = lookup
  const { start: from, end: to } = span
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
