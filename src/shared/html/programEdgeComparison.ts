import type { AnyNode } from 'acorn'
import { number, property, string, type Syntax } from './programRouteSyntax'

/** A comparison that stops a forward/backward step at an endpoint is about
 * position. A test on a named destination, e.g. which page needs an answer,
 * is about identity. Don't migrate a possible endpoint check blindly. */
export function controlIdentity(node: AnyNode, ast: Syntax) {
  if (node.type !== 'CallExpression' || node.arguments.length !== 1) return ast.ref(node)
  const id = string(node.arguments[0])
  if (!id) return
  const callee = node.callee
  let lookup: AnyNode = callee
  if (callee.type === 'Identifier') {
    const binding = ast.bindingAt(callee, callee.name), declaration = binding && ast.parent(binding)
    const fn = declaration?.type === 'VariableDeclarator' ? declaration.init : undefined
    if (fn?.type !== 'ArrowFunctionExpression' || fn.params.length !== 1 || fn.body.type !== 'CallExpression' ||
      !fn.body.arguments[0] || ast.ref(fn.body.arguments[0]) !== ast.ref(fn.params[0])) return
    lookup = fn.body.callee
  }
  if (lookup.type !== 'MemberExpression' || lookup.object.type !== 'Identifier' ||
    lookup.object.name !== 'document' || ast.ref(lookup.object)) return
  const method = property(lookup.property, lookup.computed)
  if (method === 'getElementById' || method === 'querySelector') return method + ':' + id
}

export function edgeComparison(test: Extract<AnyNode, { type: 'BinaryExpression' }>, index: number, count: number,
  moves: Map<AnyNode, number>, ast: Syntax) {
  if (index !== 0 && index !== count - 1) return false
  const { parent, enclosing } = ast
  const direction = index === 0 ? -1 : 1
  const equal = test.operator === '===' || test.operator === '=='
  const owner = parent(test)
  if (owner?.type === 'IfStatement' && owner.test === test) {
    const branch = owner.consequent
    const first = branch.type === 'BlockStatement' ? branch.body[0] : branch
    const stops = first?.type === 'ReturnStatement' && !first.argument
    for (const [move, delta] of moves) {
      if (delta !== direction || enclosing(move) !== enclosing(test)) continue
      if (equal && stops && move.start >= branch.end) return true
      if (!equal && move.start >= branch.start && move.end <= branch.end) return true
    }
    if (stops) return 'ambiguous'
  }
  if (owner?.type === 'AssignmentExpression' && owner.left.type === 'MemberExpression'
    && property(owner.left.property, owner.left.computed) === 'disabled') {
    const button = controlIdentity(owner.left.object, ast)
    if (equal && button) for (const [move, delta] of moves) {
      const handler = enclosing(move)
      if (!handler || delta !== direction) continue
      const registration = parent(handler)
      const event = registration?.type === 'AssignmentExpression' ? registration.left
        : registration?.type === 'CallExpression' && string(registration.arguments[0]) === 'click' ? registration.callee : undefined
      if (event?.type === 'MemberExpression' && controlIdentity(event.object, ast) === button
        && ['onclick', 'addEventListener'].includes(property(event.property, event.computed) ?? '')) return true
    }
    return 'ambiguous'
  }
  return false
}

// A page number may be assigned directly or clamped in either order. Keep
// the actual bound nodes for structural edits, not other equal literals.
export function pageBounds(value: AnyNode, parameter: string, count: number, ast: Syntax) {
  const result: { lower?: AnyNode; upper?: AnyNode } = {}
  let node = value
  while (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.arguments.length === 2) {
    const { object, property: key, computed } = node.callee
    if (object.type !== 'Identifier' || object.name !== 'Math' || ast.bindingAt(node,'Math')) return
    const op = property(key,computed)
    if (op !== 'max' && op !== 'min') return
    const side = op === 'max' ? 'lower' : 'upper'
    const bound = node.arguments.findIndex(arg => number(arg) === (side === 'lower' ? 0 : count - 1))
    if (bound < 0 || result[side]) return
    result[side] = node.arguments[bound]
    node = node.arguments[1 - bound]
  }
  return ast.ref(node) === parameter ? result : undefined
}
