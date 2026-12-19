import type { AnyNode } from 'acorn'
import { routeDelegation } from './programRouteDelegation'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'
import type { Page, RoutePlan } from './programRoutes'

/** Some programs dispatch a page by [intro, choose, result][step]().
 * Labels and controls live in separate templates. Follow the actual cursor
 * from the renderer through a setter and a delegated data attribute. */
export function dispatchRoutes(ast: Syntax): RoutePlan[] {
  const { nodes, ref, parent, enclosing, key, source } = ast
  const accesses = nodes.filter(n => n.type === 'MemberExpression' && n.computed && n.object.type === 'ArrayExpression')
  if (!accesses.length) return []
  const functions = nodes.filter(isFunction)
  const calls = nodes.filter(n => n.type === 'CallExpression')
  const declarations = nodes.filter(n => n.type === 'VariableDeclarator')
  const assignments = nodes.filter(n => n.type === 'AssignmentExpression' && n.operator === '=')
  const assigned = new Set(nodes.flatMap(n => n.type === 'AssignmentExpression' ? [ref(n.left)]
    : n.type === 'UpdateExpression' ? [ref(n.argument)] : []))
  const resolve = (node: AnyNode) => {
    const seen = new Set<string>()
    while (node.type === 'Identifier') {
      const binding = ref(node)
      if (!binding || seen.has(binding) || assigned.has(binding)) break
      const init = declarations.find(d => ref(d.id) === binding)?.init
      if (!init) break
      seen.add(binding)
      node = init
    }
    return node
  }
  const named = (fn: AnyNode) => {
    if (fn.type === 'FunctionDeclaration' && fn.id) return ref(fn.id)
    const owner = parent(fn)
    if (owner?.type === 'VariableDeclarator') return ref(owner.id)
  }
  const definition = (target: AnyNode) => {
    const name = ref(target)
    if (name && !assigned.has(name)) return functions.find(fn => named(fn) === name)
  }
  const delegation = routeDelegation(ast, resolve, definition, assigned)
  const plans: RoutePlan[] = []
  for (const access of accesses) {
    if (access.type !== 'MemberExpression' || access.object.type !== 'ArrayExpression') continue
    const invocation = parent(access), cursor = ref(access.property)
    if (!cursor || invocation?.type !== 'CallExpression' || invocation.callee !== access) continue
    const renderers = access.object.elements
    if (renderers.length < 2 || !renderers.every(n => n?.type === 'Identifier' && definition(n))) continue
    const pages: Page[] = renderers.map(node => ({ id: source(node!), title: source(node!), node: node!, fields: [] }))
    if (new Set(pages.map(p => p.id)).size !== pages.length) continue
    const fixed: RoutePlan['fixed'] = []
    const listeners = []
    for (const write of assignments) {
      if (write.type !== 'AssignmentExpression' || ref(write.left) !== cursor) continue
      const fn = enclosing(write)
      if (!isFunction(fn) || !named(fn) || !ref(write.right)) continue
      const slot = fn.params.findIndex(p => ref(p) === ref(write.right))
      if (slot < 0 || assigned.has(ref(write.right))) continue
      for (const use of calls) {
        if (definition(use.callee) !== fn || !use.arguments[slot] || use.arguments.slice(0, slot).some(a => a.type === 'SpreadElement')) continue
        listeners.push(...delegation.listeners(use.arguments[slot]))
      }
    }
    if (!listeners.length) continue

    // A rendered menu can be a passive progress display. Its own label and
    // active-page comparison establish the page names, not where clicks go.
    const menus = []
    for (const call of calls) {
      const { callee, arguments: args } = call
      const cb = args[0]
      if (callee.type !== 'MemberExpression' || property(callee.property, callee.computed) !== 'map'
        || !isFunction(cb) || cb.params.length < 2 || cb.body.type !== 'TemplateLiteral') continue
      const labels = resolve(callee.object)
      if (labels.type !== 'ArrayExpression' || labels.elements.length !== pages.length || !labels.elements.every(string)) continue
      const index = ref(cb.params[1])
      if (!index || !nodes.some(n => n.type === 'BinaryExpression' && n.operator === '===' && enclosing(n) === cb
        && (ref(n.left) === index && ref(n.right) === cursor || ref(n.right) === index && ref(n.left) === cursor))) continue
      if (!delegation.destination(call) || !delegation.matches(cb.body, index, listeners, 'label')
        || !cb.body.expressions.some(n => ref(n) === ref(cb.params[0]))) continue
      menus.push(labels)
    }
    if (menus.length !== 1) continue
    for (const [i, page] of pages.entries()) {
      const label = menus[0].elements[i]!
      page.title = string(label)!
      page.fields.push({ key: 'label', value: page.title, node: label })
      const renderer = definition(page.node)
      // Only the helper argument interpolated into the proven data attribute
      // is a destination. Never infer a target from a matching number.
      for (const call of calls) {
        if (enclosing(call) !== renderer) continue
        const helper = definition(call.callee)
        if (!helper || helper.body.type !== 'TemplateLiteral') continue
        const body = helper.body
        const host = delegation.destination(call, invocation)
        if (!host) continue
        for (const [slot, param] of helper.params.entries()) {
          const node = call.arguments[slot], index = number(node)
          if (index === undefined || !pages[index] || call.arguments.slice(0, slot).some(a => a.type === 'SpreadElement')) continue
          const binding = ref(param)
          if (!binding || !delegation.matches(body, binding, listeners, host)) continue
          const caption = call.arguments.find((arg, j) => j !== slot && string(arg)
            && helper.params[j] && body.expressions.some(e => ref(e) === ref(helper.params[j])))
          const title = caption && string(caption)
          fixed.push({ node, numeric: true, key: key(node), target: pages[index].id,
            title: title ? page.title + ' · ' + title : undefined, label: page.title + ' · ' + source(call) })
        }
      }
    }
    // A post-render state update belongs to the page guarded by the same
    // cursor, even if other interactions also call it to refresh the view.
    for (const check of nodes) {
      if (check.type !== 'IfStatement' || enclosing(check) !== enclosing(access) || check.test.type !== 'BinaryExpression'
        || check.test.operator !== '===' || ref(check.test.left) !== cursor || check.consequent.type !== 'ExpressionStatement'
        || check.consequent.expression.type !== 'CallExpression') continue
      const index = number(check.test.right), update = definition(check.consequent.expression.callee)
      if (index !== undefined && pages[index] && update) feedback(pages[index], update, ast)
    }
    plans.push({ name: source(access.property), pages, fixed, conditions: [], pinned: new Map(),
      orderIssue: '步骤由固定按钮和进入条件控制。可改步骤名称、反馈和指定按钮的去向。' })
  }
  return plans
}

function feedback(page: Page, update: AnyNode, ast: Syntax) {
  const { nodes, ref, parent, enclosing, source } = ast
  const messages = new Set<string>()
  for (const write of nodes) {
    if (write.type !== 'AssignmentExpression' || write.left.type !== 'MemberExpression' || enclosing(write) !== update
      || !['innerHTML', 'textContent', 'innerText'].includes(property(write.left.property, write.left.computed) ?? '')) continue
    for (const value of write.right.type === 'TemplateLiteral' ? write.right.expressions : [write.right]) {
      const id = ref(value)
      if (id) messages.add(id)
    }
  }
  for (const branch of nodes) {
    if (branch.type !== 'ConditionalExpression' || enclosing(branch) !== update) continue
    const owner = parent(branch)
    const target = owner?.type === 'AssignmentExpression' ? owner.left : owner?.type === 'VariableDeclarator' ? owner.id : undefined
    if (!target || !messages.has(ref(target) ?? '')) continue
    for (const node of [branch.consequent, branch.alternate]) {
      const value = string(node)
      if (!value || /[<>]/.test(value)) continue
      const key = '反馈 · ' + source(branch.test) + (node === branch.consequent ? ' 成立' : ' 不成立')
      if (!page.fields.some(field => field.key === key)) page.fields.push({ key, value, node })
    }
  }
}
