import { parse, type AnyNode } from 'acorn'
import type { HtmlSourceNode } from './htmlSourceStructure'
import { exceedsScriptBudget, isFunction, property, scripts, string, syntax } from './programRouteSyntax'

const intrinsic = new Set(['undefined', 'NaN', 'Infinity', 'Number', 'String', 'Boolean', 'Math', 'JSON',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Array', 'Object', 'Date', 'Intl'])

/** A script travels with its enclosing page. A shared initializer survives
 * in every document only if it works on each matching widget independently.
 * Never run a handler to decide where it belongs. */
export function independentHtmlPrograms(source: string, nodes: HtmlSourceNode[], slides: HtmlSourceNode[],
  read?: (href: string) => string | undefined) {
  if (!nodes.some(n => n.sourceOnly || Object.keys(n.attributes).some(key => /^on[a-z]/.test(key)))) return true
  const { inputs, opaque } = scripts(source, 'html', undefined, 'interactive')
  if (opaque.length) return false
  for (const node of nodes) {
    if (!node.sourceOnly) continue
    const type = node.attributes.type?.trim().toLowerCase()
    if (type && type !== 'module' && !/^(?:text|application)\/(?:java|ecma)script$/.test(type)) return false
    if (!('src' in node.attributes)) continue
    const code = read?.(node.attributes.src)
    if (code === undefined || exceedsScriptBudget(code)) return false
    try {
      inputs.push({ code, module: type === 'module', offset: node.address!.from,
        root: parse(code, { ecmaVersion: 'latest', sourceType: type === 'module' ? 'module' : 'script' }) })
    } catch { return false }
  }
  const ast = syntax(inputs)
  const contains = (node: HtmlSourceNode, offset: number) =>
    node.address && node.address.from <= offset && offset < node.address.to
  const owner = (offset: number) => slides.find(slide => contains(slide, offset))
  const context = new Map(inputs.map(input => [input, owner(input.offset)]))
  const widgets = new Set<AnyNode>()
  const selection = (n: AnyNode) => n.type === 'CallExpression' && n.callee.type === 'MemberExpression'
    && property(n.callee.property, n.callee.computed) === 'querySelectorAll'
    && n.callee.object.type === 'Identifier' && n.callee.object.name === 'document'
  const perWidget = (n: AnyNode) => {
    const each = ast.parent(n), loop = each && ast.parent(each)
    return each?.type === 'MemberExpression' && property(each.property, each.computed) === 'forEach'
      && loop?.type === 'CallExpression' && loop.callee === each && isFunction(loop.arguments[0])
      && loop.arguments[0].params.length === 1
  }
  for (const input of inputs) {
    if (context.get(input)) continue
    if (input.attribute || input.root.type !== 'Program') return false
    for (const statement of input.root.body) {
      if (statement.type === 'FunctionDeclaration' || statement.type === 'EmptyStatement') continue
      if (statement.type === 'VariableDeclaration' && statement.kind === 'const') {
        for (const { id, init } of statement.declarations) {
          if (id.type !== 'Identifier' || !init || !selection(init)) return false
          widgets.add(id)
        }
        continue
      }
      if (statement.type !== 'ExpressionStatement') return false
      const call = statement.expression
      if (call.type === 'Literal' && call.value === 'use strict') continue
      if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' ||
          property(call.callee.property, call.callee.computed) !== 'forEach') return false
      const list = call.callee.object
      if (!selection(list) && !(list.type === 'Identifier' && widgets.has(ast.bindingAt(list, list.name)!))) return false
    }
  }

  for (const node of ast.nodes) {
    const input = ast.script(node), slide = context.get(input)
    const parent = ast.parent(node)
    if (node.type === 'ImportExpression' || node.type === 'WithStatement') return false
    if (node.type === 'ThisExpression' && !input.attribute) {
      // The receiver of a listener is the bound widget, unlike global this.
      const fn = ast.enclosing(node)
      if (!fn || fn.type !== 'FunctionExpression' || ast.parent(fn)?.type !== 'CallExpression') return false
    }
    if (node.type === 'MemberExpression') {
      const key = property(node.property, node.computed)
      if (!key || /^(?:ownerDocument|getRootNode|defaultView|constructor|__proto__|innerHTML|outerHTML|insertAdjacentHTML|form|elements|offsetParent)$/.test(key)) return false
      if (/^(?:parent(?:Element|Node)|(?:next|previous)(?:Element)?Sibling)$/.test(key)) {
        if (!input.attribute || node.object.type !== 'ThisExpression' || !slide ||
            input.offset < slide.contentSpan!.from) return false
      }
      if (key === 'closest') {
        if (parent?.type !== 'CallExpression') return false
        const selector = string(parent.arguments[0])
        if (!selector || !slides.every(s => s.name === selector)) return false
      }
    }
    if (node.type !== 'Identifier') continue
    if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed ||
        parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand) continue
    const binding = ast.bindingAt(node, node.name)
    if (binding) {
      if (widgets.has(binding) && binding !== node && !perWidget(node)) return false
      const target = context.get(ast.script(binding))
      if (target && target !== slide) return false
      continue
    }
    if (binding === null) return false
    if (intrinsic.has(node.name) || input.attribute && node.name === 'event') continue
    if (node.name !== 'document' || parent?.type !== 'MemberExpression') return false
    const method = property(parent.property, parent.computed)
    const call = ast.parent(parent)
    if (call?.type !== 'CallExpression' || call.callee !== parent) return false
    const selector = string(call.arguments[0])
    if (!selector) return false
    if (method === 'querySelectorAll') {
      // Reading a collection's index, length or cursor is a shared program.
      const declaration = ast.parent(call)
      if (/[>:~+]/.test(selector) || (!perWidget(call) &&
          !(declaration?.type === 'VariableDeclarator' && widgets.has(declaration.id)))) return false
      if (!slide) continue
    }
    // A global lookup must still resolve to the very same element once the
    // other siblings are gone. A duplicate id is not a stable address.
    if (!slide) return false
    const id = method === 'getElementById' ? selector :
      (method === 'querySelector' || method === 'querySelectorAll')
        ? selector.match(/^#([\w-]+)(?:\s+[.#\w-]+)*$/)?.[1] : undefined
    if (!id) return false
    const matches = nodes.filter(n => n.attributes.id === id)
    if (matches.length !== 1 || owner(matches[0]!.address!.from) !== slide) return false
  }
  return true
}
