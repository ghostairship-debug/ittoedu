import type { AnyNode } from 'acorn'
import type { programDataDeclarations } from './programDataRows'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'

type Groups = ReturnType<typeof programDataDeclarations>
type Axis = 'x' | 'y'
export type ClickArea = { group: string; name: string; key: Axis; origin: number; size: number }

// Only a rectangular test on one point, with direct row origins and fixed
// extents. Never run the author's event handler to discover its inputs.
function rectangle(ast: Syntax, predicate?: AnyNode) {
  if (!isFunction(predicate) || !predicate.params.length) return
  const row = ast.ref(predicate.params[0])
  if (!row) return
  const bounds = new Map<string, number>()
  let point: string | undefined
  function inspect(test: AnyNode): boolean {
    if (test.type === 'LogicalExpression' && test.operator === '&&') return inspect(test.left) && inspect(test.right)
    if (test.type !== 'BinaryExpression' || test.left.type !== 'MemberExpression') return false
    const axis = property(test.left.property, test.left.computed), ref = ast.ref(test.left.object)
    if ((axis !== 'x' && axis !== 'y') || !ref || ref === row || point && point !== ref) return false
    point = ref
    const upper = test.operator === '<' || test.operator === '<='
    if (!upper && test.operator !== '>=' && test.operator !== '>') return false
    const edge = test.right
    if (upper && edge.type === 'BinaryExpression' && edge.operator === '+' && edge.left.type === 'MemberExpression') {
      if (ast.ref(edge.left.object) !== row || property(edge.left.property, edge.left.computed) !== axis) return false
      const size = number(edge.right)
      if (!size || size <= 0 || !Number.isFinite(size)) return false
      bounds.set(axis, size)
    } else {
      if (upper || edge.type !== 'MemberExpression' || ast.ref(edge.object) !== row ||
        property(edge.property, edge.computed) !== axis) return false
      bounds.set('-' + axis, 0)
    }
    return true
  }
  if (inspect(predicate.body) && bounds.size === 4) return bounds
}

/** Suggest only between the actual fillRect loop and a separate lookup in
 * this surface's click handler. IDs disambiguate instances, never captions,
 * array positions, or coincident coordinates. */
export function suggestClickAreas(ast: Syntax, groups: Groups) {
  if (groups.length < 2) return
  const calls = ast.nodes.filter(node => node.type === 'CallExpression')
  const contexts = calls.filter(call => call.callee.type === 'MemberExpression' &&
    property(call.callee.property, call.callee.computed) === 'getContext' && string(call.arguments[0]) === '2d')
  if (contexts.length !== 1 || contexts[0].callee.type !== 'MemberExpression') return
  const surface = ast.ref(contexts[0].callee.object), declaration = ast.parent(contexts[0])
  const context = declaration?.type === 'VariableDeclarator' && ast.ref(declaration.id)
  if (!surface || !context) return
  const lists = groups.filter(group => ast.parent(ast.parent(group.nodes[0])!)?.type === 'VariableDeclarator')
  const drawn = new Set<Groups[number]>()
  const hits: { group: Groups[number]; bounds: Map<string, number> }[] = []
  for (const call of calls) {
    const member = call.callee
    if (member.type !== 'MemberExpression') continue
    const method = property(member.property, member.computed)
    if (method === 'fillRect' && ast.ref(member.object) === context) {
      let loop = ast.parent(call)
      while (loop && loop.type !== 'ForOfStatement' && !isFunction(loop)) loop = ast.parent(loop)
      if (loop?.type !== 'ForOfStatement' || loop.left.type !== 'VariableDeclaration') continue
      const binding = ast.ref(loop.right), row = ast.ref(loop.left.declarations[0].id)
      const group = lists.find(list => list.binding === binding)
      if (group && row && ['x', 'y'].every((axis, i) => {
        const arg = call.arguments[i]
        return arg?.type === 'MemberExpression' && ast.ref(arg.object) === row && property(arg.property, arg.computed) === axis
      })) drawn.add(group)
    }
    if (method !== 'find') continue
    const handler = ast.enclosing(call)
    if (!isFunction(handler)) continue
    const event = ast.parent(handler)
    const target = event?.type === 'AssignmentExpression' && event.right === handler ? event.left :
      event?.type === 'CallExpression' && event.arguments[1] === handler && string(event.arguments[0]) === 'click' ? event.callee : undefined
    if (target?.type !== 'MemberExpression' || ast.ref(target.object) !== surface ||
      property(target.property, target.computed) !== (event?.type === 'CallExpression' ? 'addEventListener' : 'onclick')) continue
    const group = lists.find(list => list.binding === ast.ref(member.object))
    const bounds = group && rectangle(ast, call.arguments[0])
    if (group && bounds) hits.push({ group, bounds })
  }
  if (hits.length !== 1 || drawn.size !== 1) return
  const [{ group, bounds }] = hits
  const [drawing] = drawn
  if (group === drawing) return
  const areas = new Map(group.model.rows.map(row => [row.id, row]))
  for (const row of drawing.model.rows) {
    const target = !row.id.startsWith('@') && areas.get(row.id)
    if (!target) continue
    for (const field of row.fields) {
      const key = field.key
      if ((key !== 'x' && key !== 'y') || field.source || typeof field.value !== 'number') continue
      const origin = target.fields.find(f => f.key === key && !f.source)?.value
      if (typeof origin === 'number') field.area = { group: group.model.key, name: group.model.name, key, origin, size: bounds.get(key)! }
    }
  }
}
