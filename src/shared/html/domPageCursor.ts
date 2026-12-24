import type { AnyNode } from 'acorn'
import { writePageArray } from './programPageArray'
import { controlIdentity, edgeComparison, pageBounds } from './programEdgeComparison'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { indexHtmlElements } from './htmlSourceScanner'
import { isFunction, number, property, scripts, string, syntax, type Script, type Syntax } from './programRouteSyntax'

type Patch = { start: number; end: number; text: string }
type Matrix = Extract<AnyNode, { type: 'ArrayExpression' }>
type Value = { node: AnyNode; text: (next: number) => string }
const last = (n: number) => String(n - 1)
const next = (n: number) => String(n)

function member(node: AnyNode, name: string) {
  return node.type === 'MemberExpression' && property(node.property, node.computed) === name ? node.object : undefined
}

// Only substitute the use of a constant. Its declaration can also be a
// score threshold or a count unrelated to the original destination.
function ordinal(node: AnyNode, ast: Syntax) {
  if (node.type !== 'Identifier') return number(node)
  const binding = ast.bindingAt(node,node.name), variable = binding && ast.parent(binding)
  if (variable?.type !== 'VariableDeclarator' || variable.id !== binding) return
  const declaration = ast.parent(variable)
  if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const') return number(variable.init)
}

export function domPageSetter(ast: Syntax, count: number, selector: string) {
  const { nodes, parent, ref, enclosing } = ast
  const lists = new Set<string>(), queries = new Set<AnyNode>()
  for (const query of nodes) {
    if (query.type !== 'CallExpression' || string(query.arguments[0])?.trim() !== selector) continue
    const doc = member(query.callee, 'querySelectorAll')
    if (doc?.type !== 'Identifier' || doc.name !== 'document' || ref(doc)) continue
    queries.add(query)
    let owner = parent(query)
    if (owner?.type === 'SpreadElement') owner = parent(owner)
    if (owner?.type === 'ArrayExpression' || owner?.type === 'CallExpression' && member(owner.callee, 'from'))
      owner = parent(owner)
    const key = owner?.type === 'VariableDeclarator' && ref(owner.id)
    if (key) lists.add(key)
  }
  if (!queries.size) return
  // An unrelated slider or quiz can live in the same document. Follow only
  // the binding that addresses a page or matches the list's own ordinal.
  const fromList = (n: AnyNode) => queries.has(n) || lists.has(ref(n) ?? '')
  const uses = new Set<string>()
  const ordinals = new Set<string>()
  for (const n of nodes) {
    if (n.type === 'MemberExpression' && n.computed && fromList(n.object)) {
      const key = ref(n.property)
      if (key) uses.add(key)
    }
    if (n.type === 'CallExpression' && isFunction(n.arguments[0])) {
      const list = member(n.callee, 'forEach'), ordinal = n.arguments[0].params[1]
      const key = list && fromList(list) && ordinal && ref(ordinal)
      if (key) ordinals.add(key)
    }
    if (n.type === 'BinaryExpression' && ['==', '===', '!=', '!=='].includes(n.operator)) {
      const a = ref(n.left), b = ref(n.right)
      if (!a || !b) continue
      if (ordinals.has(a)) uses.add(b)
      if (ordinals.has(b)) uses.add(a)
    }
  }
  for (const write of nodes) {
    if (write.type !== 'AssignmentExpression' || write.operator !== '=') continue
    const fn = enclosing(write), cursor = ref(write.left)
    if (!cursor || !fn || !isFunction(fn) || fn.params.length !== 1) continue
    const declaration = parent(fn)
    const id = fn.type === 'FunctionDeclaration' ? fn.id : declaration?.type === 'VariableDeclarator' && declaration.id
    const setter = id && ref(id), parameter = ref(fn.params[0])
    if (!setter || !parameter || !uses.has(cursor) && !uses.has(parameter)) continue
    const bounds = pageBounds(write.right, parameter, count, ast)
    if (!bounds) continue
    const moves = new Map<AnyNode, number>(), calls: AnyNode[] = []
    for (const call of nodes) {
      if (call.type !== 'CallExpression' || ref(call.callee) !== setter || call.arguments.length !== 1) continue
      const arg = call.arguments[0]
      if (arg.type === 'BinaryExpression' && ref(arg.left) === cursor && number(arg.right) === 1
        && (arg.operator === '+' || arg.operator === '-')) moves.set(call, arg.operator === '+' ? 1 : -1)
      else if (ordinal(arg,ast) !== undefined && !(ordinal(arg,ast) === 0 && enclosing(call)?.type === 'Program')) calls.push(arg)
    }
    if (moves.size) return { cursor, parameter, moves, calls, bound: bounds.upper, fromList, fn, write }
  }
}

// When a slide program counts DOM nodes its ordinal and presentation metadata
// are part of the same edit. Keep navigation edges positional and move named
// effects and fixed jumps with the original, including after repeated changes.
export function domPageCursor(source: string, count: number, selector: string, input?: Syntax) {
  if (!input && !source.includes('querySelectorAll')) return
  const ast = input ?? syntax(scripts(source, 'html', undefined, 'interactive').inputs)
  const data = domPageSetter(ast, count, selector)
  if (!data) return
  const { moves, cursor, parameter, bound, calls, fromList } = data
  const { nodes, ref, parent } = ast
  const isPage = (node: AnyNode) => ref(node) === cursor || ref(node) === parameter
  const oneBased = (node: AnyNode) => node.type === 'BinaryExpression' && node.operator === '+'
    && isPage(node.left) && number(node.right) === 1
  const fixed = new Map<AnyNode, number>(), protectedPages = new Map<number, string>()
  const values: Value[] = [], arrays = new Set<Matrix>(), counters = new Set<string>()
  let orderIssue: string | undefined
  function pin(node: AnyNode) {
    const index = ordinal(node, ast)
    if (index !== undefined && Number.isInteger(index) && index >= 0 && index < count) {
      fixed.set(node, index)
      protectedPages.set(index, '此页关联了原程序中的跳转或条件，请先调整关联。')
    }
  }
  calls.forEach(pin)
  if (bound) values.push({ node: bound, text: last })
  for (const n of nodes) {
    if (n.type === 'SwitchCase' && n.test) {
      const block = parent(n)
      if (block?.type === 'SwitchStatement' && isPage(block.discriminant)) pin(n.test)
    }
    if (n.type === 'MemberExpression' && n.computed) {
      if (fromList(n.object)) {
        pin(n.property)
        continue
      }
      if (!isPage(n.property) || n.object.type !== 'Identifier') continue
      const binding = ast.bindingAt(n.object, n.object.name), variable = binding && parent(binding)
      if (variable?.type !== 'VariableDeclarator' || variable.init?.type !== 'ArrayExpression') continue
      const table = variable.init
      if (table.elements.length !== count || ast.script(table).attribute ||
          table.elements.some(v => !v || v.type !== 'Literal' && string(v) === undefined))
        orderIssue = '原程序按页码读取复合数据，请同步调整关联表。'
      else arrays.add(table)
    }
    if (n.type !== 'BinaryExpression') continue
    const target = isPage(n.left) ? n.right : isPage(n.right) ? n.left : undefined
    const value = target && ordinal(target,ast)
    if (target && value !== undefined && ['===','==','!==','!='].includes(n.operator)) {
      const edge = edgeComparison(n, value, count, moves, ast)
      if (edge === true) {
        if (value !== 0) values.push({ node: target, text: last })
      } else if (edge === 'ambiguous') orderIssue = '无法确定此处按原页码还是按首尾页判断。'
      else pin(target)
    }
    if (target && value !== undefined && ['<','<=','>','>='].includes(n.operator)) {
      if (value === count || value === count - 1) values.push({ node: target, text: value === count ? next : last })
      else if (value > 0) orderIssue = '原程序按页码区间判断，请同步调整条件。'
    }
    if (n.operator === '/' && (oneBased(n.left) && number(n.right) === count ||
      isPage(n.left) && number(n.right) === count - 1)) values.push({ node: n.right, text: oneBased(n.left) ? next : last })
    if (n.operator !== '+') continue
    const suffix = string(n.right)?.match(/^(\s*[/／]\s*)(\d+)(\s*)$/)
    if (!suffix || Number(suffix[2]) !== count) continue
    const left = n.left.type === 'CallExpression' ? member(n.left.callee, 'padStart') ?? n.left : n.left
    const item = left.type === 'CallExpression' && left.callee.type === 'Identifier' && left.callee.name === 'String'
      ? left.arguments[0] : left
    if (!item || !oneBased(item)) continue
    values.push({ node: n.right, text: size => JSON.stringify(suffix[1] + String(size).padStart(suffix[2].length,'0') + suffix[3]) })
    const assign = parent(n)
    if (assign?.type === 'AssignmentExpression' && assign.left.type === 'MemberExpression') {
      const identity = controlIdentity(assign.left.object, ast)?.match(/^(?:getElementById:|querySelector:#)(.+)$/)
      if (identity) counters.add(identity[1])
    }
  }

  function patch(order: readonly number[], duplicateAt?: number) {
    if (orderIssue || !order.length) return
    const changes: Patch[] = [], attributes = new Map<Script, Patch[]>()
    function edit(node: AnyNode, text: string) {
      if (ast.source(node) === text) return
      const script = ast.script(node)
      if (!script.attribute) changes.push({ start: script.offset + node.start, end: script.offset + node.end, text })
      else {
        const local = attributes.get(script) ?? []
        local.push({ start: node.start, end: node.end, text })
        attributes.set(script, local)
      }
    }
    for (const [target, index] of fixed) {
      const to = order.findIndex((old, i) => old === index && i !== duplicateAt)
      if (to < 0) return
      if (to !== index) edit(target, String(to))
    }
    for (const array of arrays) {
      const entries = array.elements.map(item => ast.source(item!))
      if (!writePageArray(ast, array, order.map(i => entries[i]), changes)) return
    }
    if (count !== order.length) {
      for (const { node, text } of values) edit(node, text(order.length))
      if (counters.size) for (const el of indexHtmlElements(source).elements) {
        if (!el.id || !counters.has(el.id)) continue
        const { start, end } = el.content
        const status = source.slice(start,end).match(/^(\s*\d+\s*[/／]\s*)(\d+)(\s*)$/)
        if (status && Number(status[2]) === count)
          changes.push({ start, end, text: status[1] + String(order.length).padStart(status[2].length,'0') + status[3] })
      }
    }
    for (const [script, local] of attributes) {
      const attribute = script.attribute!
      let value = script.code
      for (const p of local.sort((a,b) => b.start - a.start))
        value = value.slice(0,p.start) + p.text + value.slice(p.end)
      changes.push({ ...attribute.valueSpan!, text: escapeHtmlAttribute(value, attribute.quote) })
    }
    return changes
  }
  return { orderIssue, protected: protectedPages, patch }
}
