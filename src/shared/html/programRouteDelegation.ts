import type { AnyNode } from 'acorn'
import { is, selectAll, selectOne } from 'css-select'
import { parse, parseFragment } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { isFunction, property, string, type Syntax } from './programRouteSyntax'

type Listener = { root: AnyNode; attribute: string; selector?: string }
type Template = Extract<AnyNode, { type: 'TemplateLiteral' }>
const member = (node: AnyNode, name: string) =>
  node.type === 'MemberExpression' && property(node.property, node.computed) === name ? node.object : undefined

/** Follow the event source and the HTML write separately. Two different
 * insertions of the same template need not be handled by the same listener. */
export function routeDelegation(ast: Syntax, resolve: (node: AnyNode) => AnyNode,
  definition: (node: AnyNode) => AnyNode | undefined, assigned: Set<string | undefined>) {
  const { nodes, parent, ref, enclosing, bindingAt } = ast
  const global = (node: AnyNode, name: string) =>
    node.type === 'Identifier' && node.name === name && bindingAt(node, name) === undefined
  const registrations = new Map<AnyNode, AnyNode[]>()
  for (const node of nodes) {
    const target = node.type === 'CallExpression' ? member(node.callee, 'addEventListener')
      : node.type === 'AssignmentExpression' && node.operator === '=' ? member(node.left, 'onclick') : undefined
    const handler = node.type === 'CallExpression' ? node.arguments[1] : node.type === 'AssignmentExpression' ? node.right : undefined
    if (!target || !handler) continue
    const fn = isFunction(handler) ? handler : definition(handler)
    if (fn) registrations.set(fn, [...registrations.get(fn) ?? [], target])
  }

  function listeners(input: AnyNode): Listener[] {
    const fn = enclosing(input)
    if (!isFunction(fn) || !fn.params[0]) return []
    const event = ref(fn.params[0])
    if (!event || assigned.has(event)) return []
    let arg = resolve(input)
    if (arg.type === 'UnaryExpression' && arg.operator === '+') arg = resolve(arg.argument)
    else if (arg.type === 'CallExpression' && global(arg.callee, 'Number') && arg.arguments.length === 1)
      arg = resolve(arg.arguments[0])
    if (arg.type !== 'MemberExpression') return []
    const key = property(arg.property, arg.computed), item = member(resolve(arg.object), 'dataset')
    if (!key || !item) return []
    let source = resolve(item), selector: string | undefined
    if (source.type === 'CallExpression') {
      const base = member(source.callee, 'closest')
      selector = string(source.arguments[0]) ?? undefined
      if (!base || !selector) return []
      source = resolve(base)
    }
    const origin = member(source, 'target')
    if (!origin || ref(resolve(origin)) !== event) return []
    const attribute = 'data-' + key.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase())
    return (registrations.get(fn) ?? []).map(root => ({ root, selector, attribute }))
  }

  // A helper may write to a different container inside the renderer, or
  // produce a discarded string. Only a returned value reaches [a,b][i]().
  function destination(node: AnyNode, invocation?: AnyNode, seen = new Set<AnyNode>()): AnyNode | undefined {
    if (seen.has(node)) return
    seen.add(node)
    for (let owner = parent(node); owner; owner = parent(node)) {
      if (owner.type === 'AssignmentExpression' && owner.right === node && ['=', '+='].includes(owner.operator))
        return member(owner.left, 'innerHTML')
      if (owner.type === 'ReturnStatement' || owner.type === 'ArrowFunctionExpression' && owner.body === node) {
        if (invocation) return destination(invocation, undefined, seen)
        const fn = enclosing(node)
        if (!isFunction(fn)) return
        const sites = nodes.filter(n => n.type === 'CallExpression' && definition(n.callee) === fn)
        return sites.length === 1 ? destination(sites[0], undefined, seen) : undefined
      }
      if (owner.type === 'TemplateLiteral' || owner.type === 'BinaryExpression' && owner.operator === '+'
        || owner.type === 'ConditionalExpression' && owner.test !== node) node = owner
      else if (member(owner, 'join') === node) {
        const call = parent(owner)
        if (call?.type !== 'CallExpression' || call.callee !== owner) return
        node = call
      } else return
    }
  }

  let doc: DOM['document'] | undefined
  function container(node: AnyNode): DOM['element'] | DOM['document'] | undefined {
    const source = ast.script(node).documentSource
    if (!source) return
    doc ??= parse(source, { treeAdapter: adapter })
    const target = resolve(node)
    if (global(target, 'document') || global(target, 'window')) return doc
    const body = member(target, 'body')
    if (body && global(body, 'document')) return selectOne<DOM['node'], DOM['element']>('body', doc) ?? undefined
    if (target.type !== 'CallExpression') return
    const value = string(target.arguments[0])
    if (!value) return
    let lookup = target.callee
    const fn = definition(lookup)
    if (isFunction(fn) && fn.body.type === 'CallExpression' && fn.params[0] && ref(fn.params[0])
      && fn.body.arguments[0] && ref(fn.body.arguments[0]) === ref(fn.params[0])) lookup = fn.body.callee
    const query = member(lookup, 'querySelector'), id = member(lookup, 'getElementById')
    if (id && global(id, 'document'))
      return selectOne<DOM['node'], DOM['element']>(el => el.attribs.id === value, doc) ?? undefined
    if (query && global(query, 'document')) return selectOne<DOM['node'], DOM['element']>(value, doc) ?? undefined
  }
  function covers(root: AnyNode, host: AnyNode) {
    const id = ref(root)
    if (id && !assigned.has(id) && id === ref(host)) return true
    const boundary = container(root)
    if (!boundary) return false
    for (let el: DOM['node'] | null | undefined = container(host); el; el = el.parent)
      if (el === boundary) return true
    return false
  }

  function matches(template: Template, binding: string, handlers: Listener[], host: AnyNode | 'label') {
    if (assigned.has(binding)) return false
    // Keep interpolation positions distinct even when one template contains
    // several elements. A partial attribute or a different closest() target
    // cannot establish that this argument supplies a page number.
    let token = 'slot-'
    while (template.quasis.some(q => q.value.cooked?.includes(token))) token += '-'
    const fragment = template.quasis.map((part, i) => (i ? token + i : '') + part.value.cooked).join('')
    return handlers.some(({ root, attribute, selector }) => {
      try {
        if (host !== 'label' && !covers(root, host)) return false
        const mount = host === 'label' ? undefined : container(host)
        const context = mount && adapter.isElementNode(mount) ? mount : null
        const tree = parseFragment(context, fragment, { treeAdapter: adapter })
        const candidates = selectAll<DOM['node'], DOM['element']>('*', tree).filter(el =>
          template.expressions.some((value, i) => ref(value) === binding && el.attribs[attribute] === token + (i + 1)))
        if (host === 'label' || !selector) return candidates.length > 0
        const accepts = () => candidates.some(el => is<DOM['node'], DOM['element']>(el, selector))
        // A bare module can still prove a shared insertion/listener binding.
        // Only test element-local selectors without the containing document.
        if (!context) return ast.script(host).documentSource === undefined && !/[\s>+~:]/.test(selector) && accepts()
        // closest() sees the real ancestors, including those excluded by
        // :not(). Each write has its own view of the original document.
        const before = context.children
        context.children = tree.children
        for (const child of tree.children) child.parent = context
        try { return accepts() }
        finally { context.children = before }
      } catch { return false } // Unsupported selectors do not establish an editable destination.
    })
  }
  return { listeners, destination, matches }
}
