import type { AnyNode } from 'acorn'
import type { DefaultTreeAdapterTypes } from 'parse5'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import { isFunction, property, scripts, string, syntax, type Syntax } from '../../shared/html/programRouteSyntax'

type Element = DefaultTreeAdapterTypes.Element
const attr = (node: Element, name: string) => node.attrs.find(a => a.name === name)?.value
const idOf = (node: Element) => attr(node, 'id')
const children = (node: Element) => node.childNodes.filter((n): n is Element => 'tagName' in n)
const inTextBranch = (n: AnyNode): string[] => n.type === 'ConditionalExpression'
  ? [...inTextBranch(n.consequent), ...inTextBranch(n.alternate)] : n.type === 'Literal' && typeof n.value === 'string' ? [n.value] : []

/** Follow lexical aliases and simple return values to the lookup itself. A
 * helper can take any number of arguments, or return no element at all. */
function repaintLookup(ast: Syntax) {
  const changed = new Set<AnyNode>()
  const globalName = (node?: AnyNode) => node?.type === 'Identifier' && ast.bindingAt(node, node.name) === undefined ? node.name : undefined
  for (const node of ast.nodes) {
    const target = node.type === 'AssignmentExpression' ? node.left : node.type === 'UpdateExpression' ? node.argument : null
    if (target?.type === 'Identifier') {
      const id = ast.bindingAt(target, target.name)
      if (id) changed.add(id)
    }
  }
  function lookup(target: AnyNode, params = new Map<AnyNode, AnyNode>(), calls = new Set<AnyNode>()): { key: string; selector: boolean } | undefined {
    function resolve(node?: AnyNode): AnyNode | undefined {
      const seen = new Set<AnyNode>()
      while (node?.type === 'Identifier') {
        const id = ast.bindingAt(node, node.name)
        if (!id) break
        if (changed.has(id) || seen.has(id)) return
        seen.add(id)
        const owner = ast.parent(id)
        if (params.has(id)) node = params.get(id)
        else if (owner?.type === 'VariableDeclarator') node = owner.init ?? undefined
        else if (owner?.type === 'FunctionDeclaration' && owner.id === id) node = owner
        else break
      }
      return node
    }
    const call = resolve(target)
    if (call?.type !== 'CallExpression' || calls.has(call)) return
    calls.add(call)
    const fn = resolve(call.callee)
    if (isFunction(fn)) {
      if (fn.async || fn.generator) return
      const body = fn.body
      const last = body.type === 'BlockStatement' ? body.body.at(-1) : undefined
      const result = body.type !== 'BlockStatement' ? body
        : last?.type === 'ReturnStatement' && body.body.slice(0, -1).every(n => n.type === 'VariableDeclaration') ? last.argument : null
      if (!result) return
      const args = new Map(params)
      fn.params.forEach((param, i) => { if (param.type === 'Identifier' && call.arguments[i]) args.set(param, call.arguments[i]) })
      return lookup(result, args, calls)
    }
    if (fn?.type !== 'MemberExpression') return
    const method = property(fn.property, fn.computed)
    if (method !== 'querySelector' && method !== 'getElementById') return
    const arg = string(resolve(call.arguments[0]))
    if (!arg) return
    const root = resolve(fn.object)
    const page = globalName(root) === 'document' || root?.type === 'MemberExpression'
      && property(root.property, root.computed) === 'document'
      && ['window', 'globalThis', 'self'].includes(globalName(root.object) ?? '')
    const selector = method === 'querySelector' && !arg.startsWith('#')
    // A container parameter can scope a conditional descendant label. The
    // caller still checks its baseline and unique parent, never an arbitrary ID.
    if (!page) {
      if (!root || method !== 'querySelector') return
      const id = root.type === 'Identifier' && ast.bindingAt(root, root.name)
      const owner = id ? ast.parent(id) : undefined
      const container = selector && isFunction(owner) && owner.params.some(param => param === id)
      if (!container && !lookup(root, params, calls)) return
    }
    return { key: method === 'querySelector' && !selector ? arg.slice(1) : arg, selector }
  }
  return lookup
}

/** This is only evidence that changing initial markup can be ineffective.
 * A script literal never grants a write. Use the actual labelled DOM location
 * and original value for the same conditional overlay as a direct canvas edit. */
export function webTextRepaint(document: DefaultTreeAdapterTypes.Document, source: string) {
  const direct = new Map<string, Set<string>>(), bySelector = new Map<string, Set<string>>()
  const ids = new Map<string, number>()
  const visit = (n: DefaultTreeAdapterTypes.Node) => {
    if ('tagName' in n) {
      const id = idOf(n)
      if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
    }
    if ('childNodes' in n) n.childNodes.forEach(visit)
  }
  if (/\b(?:textContent|innerText|innerHTML)\b/.test(source)) {
    const ast = syntax(scripts(source).inputs), lookup = repaintLookup(ast)
    for (const n of ast.nodes) {
      if (n.type !== 'AssignmentExpression' || n.left.type !== 'MemberExpression'
        || !['textContent', 'innerText', 'innerHTML'].includes(property(n.left.property, n.left.computed) ?? '')) continue
      const destination = lookup(n.left.object)
      if (!destination) continue
      const { key, selector } = destination, map = selector ? bySelector : direct
      if (!map.has(key)) map.set(key, new Set())
      for (const text of inTextBranch(n.right)) map.get(key)!.add(text)
    }
    if (direct.size || bySelector.size) visit(document)
  }
  const locator = createHtmlSourceLocator(source)
  return (node: DefaultTreeAdapterTypes.TextNode) => {
    const parent = node.parentNode
    if (!parent || !('tagName' in parent)) return
    const id = idOf(parent)
    const rule = id && direct.get(id)
    const matchingSelector = [parent.tagName, ...(attr(parent, 'class') ?? '').split(/\s+/).filter(Boolean).map(c => '.' + c)]
      .find(key => bySelector.get(key)?.has(node.value))
    if (!rule && !matchingSelector) return
    const path: ComponentAuthorRecord['binding']['path'] = []
    let anchor: Element | undefined
    for (let el: Element | undefined = parent; el && el.tagName !== 'html'; ) {
      const elementId = idOf(el)
      if (elementId && !anchor) anchor = el
      const container: DefaultTreeAdapterTypes.ParentNode | null = el.parentNode
      if (!container || !('tagName' in container)) break
      path.unshift({ tag: el.tagName, index: children(container).indexOf(el), ...(elementId ? { attributes: { id: elementId } } : {}) })
      el = container
    }
    const place = (anchor ? '#' + idOf(anchor) : '') + (matchingSelector ? ' ' + matchingSelector : '')
    // Require a stable unique owner with one matching text element, never an
    // ordinal in a loop. A different runtime value must keep winning.
    if (!anchor || ids.get(idOf(anchor)!) !== 1 || rule && !rule.has(node.value) ||
      parent.childNodes.length !== 1 || (anchor !== parent && (parent.parentNode !== anchor ||
        children(anchor).filter(el => el.tagName === parent.tagName).length !== 1))) return { place }
    const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path, baseline: node.value }, overrides: {} }
    const located = locator.locateAuthorRecord(record, '')
    if (!located || located.valueSpan?.start !== node.sourceCodeLocation?.startOffset) return { place }
    record.binding.path = located.path
    if (Object.keys(located.scope).length) record.scope = located.scope
    return { place, record }
  }
}
