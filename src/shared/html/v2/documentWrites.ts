import type { AnyNode } from 'acorn'
import { selectOne } from 'css-select'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { parseHtmlSourceWithAdapter } from '../htmlSourceParser'
import { escapeHtmlText } from '../htmlSourceEscaping'
import { isFunction, property, scripts, string, syntax, type Syntax } from '../programRouteSyntax'

export type AuthorScenePart = { tag: string; id: string; path: number[] }
type Element = DOM['element']

// Use the same document nodes for text writes and source edits. Keep the
// expression with its destination, including a second writer to the same place.
export function documentWrites(html: string, ast: Syntax, includePossibleWrites = false) {
  const constants = new Map<string, AnyNode>()
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || !node.init) continue
    const parent = ast.parent(node), key = ast.ref(node.id)
    if (key && parent?.type === 'VariableDeclaration' && parent.kind === 'const') constants.set(key, node.init)
  }
  const resolve = (node: AnyNode) => {
    const seen = new Set<AnyNode>()
    while (!seen.has(node)) {
      seen.add(node)
      const next = constants.get(ast.ref(node) ?? '')
      if (!next) break
      node = next
    }
    return node
  }
  // Resolve both DOM APIs against the same nodes in document order. A second
  // writer using e.g. strong#total and one using the id share a destination.
  type Target = { part: AuthorScenePart; elementPath: number[]; leaf: boolean; start: number; end: number }
  const document = parseHtmlSourceWithAdapter(html, adapter)
  function query(selector: string) {
    try { return selectOne<DOM['node'], Element>(selector, document) }
    catch { return null } // A malformed or unsupported selector has no proven target.
  }
  const body = query('body')
  if (!body) return
  const ids = new Map<string, Element>()
  const targets = new Map<Element, Target>()
  function visit(node: Element, path: number[], elementPath: number[]) {
    const tag = node.name, id = node.attribs.id ?? ''
    if (id && !ids.has(id)) ids.set(id, node)
    let index = 0
    node.children.forEach((child, i) => {
      if (adapter.isElementNode(child)) visit(child, [...path, i], [...elementPath, index++])
    })
    targets.set(node, { part: { tag, id, path }, elementPath, leaf: !index,
      start: node.startIndex ?? 0, end: node.endIndex ?? html.length })
  }
  visit(body, [], [])
  // A lookup returned by a helper can overwrite a static paragraph. Only
  // follow its actual return and the call argument bound to that parameter.
  // A possible destination never grants permission to edit program data.
  function destination(call: AnyNode) {
    if (call.type !== 'CallExpression') return
    let lookup: AnyNode = call
    let params: readonly AnyNode[] | undefined
    let forwardsArgument = false
    if (includePossibleWrites && call.callee.type === 'Identifier') {
      const callee = resolve(call.callee)
      const id = callee.type === 'Identifier' && ast.bindingAt(callee, callee.name)
      const fn = id ? ast.parent(id) : callee
      if (!isFunction(fn) || fn.async || fn.generator) return
      const body = fn.body
      if (body.type === 'BlockStatement') {
        const last = body.body.at(-1)
        if (last?.type !== 'ReturnStatement' || !last.argument ||
          body.body.slice(0, -1).some(s => s.type !== 'VariableDeclaration' || s.kind !== 'const')) return
        lookup = resolve(last.argument)
      } else lookup = resolve(body)
      params = fn.params
      // resolve follows const bindings only. An immutable, single-return
      // wrapper may stand for its DOM call if it passes the same argument.
      forwardsArgument = callee === fn && params.length === 1 && call.arguments.length === 1
        && (body.type !== 'BlockStatement' || body.body.length === 1)
    }
    if (lookup.type !== 'CallExpression' || lookup.callee.type !== 'MemberExpression') return
    const { object, property: method, computed } = lookup.callee
    if (object.type !== 'Identifier' || object.name !== 'document' || ast.bindingAt(object, 'document') !== undefined) return
    const first = lookup.arguments[0]
    if (!first) return
    const key = resolve(first)
    const binding = key.type === 'Identifier' && ast.bindingAt(key, key.name)
    const index = params && binding ? params.indexOf(binding) : -1
    const actual = index < 0 ? key : call.arguments[index]
    const arg = actual && string(resolve(actual)), fn = property(method, computed)
    const element = arg && (fn === 'getElementById' ? ids.get(arg) : fn === 'querySelector' ? query(arg) : undefined)
    const target = element && targets.get(element)
    if (target) return { target, possible: !!params && !(forwardsArgument && index === 0 && lookup.arguments.length === 1) }
  }
  const assignments: Array<{ node: AnyNode; target: Target; prop: string; possible?: boolean }> = []
  for (const node of ast.nodes) {
    const left = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : undefined
    if (left?.type !== 'MemberExpression') continue
    const prop = property(left.property, left.computed)
    if (!prop || !(node.type === 'CallExpression' ? ['replaceChildren', 'append', 'prepend', 'replaceWith', 'insertAdjacentHTML']
      : ['textContent', 'innerText', 'innerHTML', 'outerHTML', 'outerText']).includes(prop)) continue
    const lookup = resolve(left.object)
    // An unqualified DOM name can veto a static mapping. It cannot grant
    // permission to update a program record.
    if (includePossibleWrites && lookup.type === 'Identifier' && !ast.ref(lookup)) {
      const element = ids.get(lookup.name)
      const target = element && targets.get(element)
      if (target) assignments.push({ node, target, prop, possible: true })
      continue
    }
    if (includePossibleWrites && lookup.type === 'MemberExpression' && lookup.object.type === 'Identifier'
      && lookup.object.name === 'document' && !ast.ref(lookup.object)
      && ['body', 'documentElement'].includes(property(lookup.property, lookup.computed) ?? '')) {
      assignments.push({ node, target: targets.get(body)!, prop, possible: true })
      continue
    }
    const hit = destination(lookup)
    if (hit) assignments.push({ node, prop, ...hit })
  }
  return { resolve, assignments, destination, query, targets }
}

/** A plain label populated from the document title has one editable source.
 * Keep the assignment so that reloads and the browser tab use the same text. */
export function documentTitleField(html: string, selector: string, value: string) {
  if (!html.includes('document.title') || !value.trim()) return
  const ast = syntax(scripts(html, 'html').inputs)
  const model = documentWrites(html, ast, true)
  const label = model?.query(selector)
  if (!model || !label) return
  const address = model.targets.get(label)
  if (!address) return
  const writers = model.assignments.filter(w => w.target === address)
  if (writers.length !== 1 || writers[0].possible || !['textContent', 'innerText'].includes(writers[0].prop)) return
  const write = writers[0].node
  if (write.type !== 'AssignmentExpression' || write.operator !== '=') return
  const rhs = model.resolve(write.right)
  if (rhs.type !== 'MemberExpression' || property(rhs.property,rhs.computed) !== 'title' ||
    rhs.object.type !== 'Identifier' || rhs.object.name !== 'document' || ast.bindingAt(rhs, 'document')) return
  if (ast.nodes.some(node => node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' &&
    node.left.object.type === 'Identifier' && node.left.object.name === 'document' &&
    property(node.left.property, node.left.computed) === 'title')) return
  const title = model.query('head > title')
  const text = title?.children[0]
  if (title?.children.length !== 1 || text?.type !== 'text' || text.data.trim().replace(/\s+/g, ' ') !== value ||
    text.startIndex == null || text.endIndex == null) return
  const from = text.startIndex, to = text.endIndex
  return { from, to, value, program: { record: '网页标题', key: '文字' }, override: false,
    replace: (next: string) => html.slice(0, from) + escapeHtmlText(next) + html.slice(to) }
}

export function inlineTextWrites(html: string, mode: 'complete' | 'interactive' = 'complete') {
  const { inputs } = scripts(html, 'html', undefined, mode)
  return inputs.length ? documentWrites(html, syntax(inputs), true)?.assignments ?? [] : []
}

export function textReplacement({ prop }: { prop: string }) {
  return !['append', 'prepend', 'insertAdjacentHTML'].includes(prop)
}

/** A matching static Text node can already have been replaced by the
 * program. A known writer to it or an ancestor invalidates the source hit. */
export function overwrittenText(html: string, offset: number) {
  return inlineTextWrites(html).some(write =>
    textReplacement(write) && write.target.start <= offset && offset < write.target.end)
}
