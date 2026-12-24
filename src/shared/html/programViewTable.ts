import type { AnyNode } from 'acorn'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'
import type { RoutePlan } from './programRoutes'

type Call = Extract<AnyNode, { type:'CallExpression' }>
type Member = Extract<AnyNode, { type:'MemberExpression' }>
type Assign = Extract<AnyNode, { type:'AssignmentExpression' }>

// A list populated by views[i] = () => ... has no record array to reorder.
// Follow the rendered invocation, the setter and the active menu item. Small
// answer lists read from a second cursor must not become the page sequence.
export function programViewTable(ast: Syntax): RoutePlan | undefined {
  const { nodes, ref, parent, enclosing, source } = ast
  const sinks = nodes.filter((n): n is Member => {
    if (n.type !== 'MemberExpression' || !n.computed || n.object.type !== 'Identifier') return false
    const call = parent(n)
    if (call?.type !== 'CallExpression' || call.callee !== n) return false
    const sink = parent(call)
    return sink?.type === 'AssignmentExpression' && sink.right === call && sink.left.type === 'MemberExpression' &&
      property(sink.left.property, sink.left.computed) === 'innerHTML'
  })
  if (!sinks.length) return
  const calls = nodes.filter((n): n is Call => n.type === 'CallExpression')
  const writes = nodes.filter((n): n is Assign => n.type === 'AssignmentExpression')
  const array = (node: AnyNode) => {
    if (node.type === 'ArrayExpression') return node
    if (node.type !== 'Identifier') return
    const id = ast.bindingAt(node,node.name), declared = id && parent(id)
    if (declared?.type === 'VariableDeclarator' && declared.init?.type === 'ArrayExpression') return declared.init
  }
  const plans: RoutePlan[] = []
  for (const sink of sinks) {
    const table = ref(sink.object), cursor = ref(sink.property), initial = array(sink.object)
    if (!table || !cursor || !initial) continue
    const views = new Map<number, AnyNode>()
    let valid = true
    for (const [index, value] of initial.elements.entries()) {
      if (!value || !isFunction(value)) { valid = false; break }
      views.set(index, value)
    }
    for (const { left, right, operator } of writes) {
      if (ref(left) === table) { valid = false; break }
      if (left.type !== 'MemberExpression' || ref(left.object) !== table) continue
      const index = number(left.property)
      if (!left.computed || index === undefined || views.has(index) || operator !== '=' || !isFunction(right)) {
        valid = false
        break
      }
      views.set(index, right)
    }
    if (!valid || views.size < 2 || [...views.keys()].some(i => !Number.isInteger(i) || i < 0 || i >= views.size)) continue
    const menus = calls.flatMap(({ callee, arguments:args }) => {
      const cb = args[0]
      if (callee.type !== 'MemberExpression' || property(callee.property, callee.computed) !== 'map'
        || !isFunction(cb) || !cb.params[1]) return []
      const labels = array(callee.object)
      if (!labels || labels.elements.length !== views.size || !labels.elements.every(string)) return []
      const ordinal = ref(cb.params[1]), text = ref(cb.params[0])
      if (!ordinal || !text || !nodes.some(n => n !== cb.params[0] && ref(n) === text && enclosing(n) === cb)) return []
      return nodes.some(n => n.type === 'BinaryExpression' && n.operator === '===' && enclosing(n) === cb
        && (ref(n.left) === ordinal && ref(n.right) === cursor || ref(n.right) === ordinal && ref(n.left) === cursor))
        ? [labels] : []
    })
    if (menus.length !== 1) continue
    for (const write of writes) {
      if (write.operator !== '=' || ref(write.left) !== cursor) continue
      const read = cursorName(write.left)
      if (!read) continue
      const fn = enclosing(write)
      if (fn?.type !== 'FunctionDeclaration' || !fn.id || fn.params.length !== 1 || fn.async || fn.generator ||
        ast.script(fn).attribute || ast.bindingAt(fn, 'globalThis') || ast.bindingAt(fn, 'Symbol')) continue
      const parameter = ref(fn.params[0]), setter = ref(fn.id)
      if (!parameter || !setter || !setsPage(write.right, parameter, views.size, ast)) continue
      const owner = parent(fn)
      if (owner?.type !== 'Program' && (owner?.type !== 'BlockStatement' || !isFunction(parent(owner)))) continue
      const argument = calls.filter(call => ref(call.callee) === setter).map(call => call.arguments[0])
      if (!argument.some(arg => arg?.type === 'BinaryExpression' && ['+','-'].includes(arg.operator)
        && ref(arg.left) === cursor && number(arg.right) === 1)) continue
      const pages = menus[0].elements.map((label, index) => {
        const title = string(label)!
        return { id:'@' + ast.key(views.get(index)!), title, node:views.get(index)!,
          fields:[{ key:'label', value:title, node:label! }] }
      })
      const name = fn.id.name
      plans.push({ cursor, name:source(sink.object), pages, fixed:[], pinned:new Map(), conditions:[],
        previewBinding:{ offset:ast.script(fn).offset + fn.end, name, cursor:read },
        orderIssue:'原程序按固定序号绘制页面，可定位内页和修改目录名称。' })
    }
  }
  return plans.length === 1 ? plans[0] : undefined
}

function cursorName(node: AnyNode): string | undefined {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    const object = cursorName(node.object)
    if (object) return object + '.' + node.property.name
  }
}

function setsPage(value: AnyNode, parameter: string, count: number, ast: Syntax) {
  if (ast.ref(value) === parameter) return true
  function clamp(node: AnyNode, low: boolean) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.arguments.length !== 2) return
    const { object, property:key, computed } = node.callee
    if (object.type !== 'Identifier' || object.name !== 'Math' || ast.bindingAt(object,'Math') ||
      property(key,computed) !== (low ? 'max' : 'min')) return
    const bound = node.arguments.findIndex(arg => number(arg) === (low ? 0 : count - 1))
    if (bound !== -1) return node.arguments[1-bound]
  }
  return [true,false].some(low => {
    const nested = clamp(value,low), input = nested && clamp(nested,!low)
    return input && ast.ref(input) === parameter
  })
}
