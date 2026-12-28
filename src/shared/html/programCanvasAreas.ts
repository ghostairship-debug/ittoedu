import type { AnyNode } from 'acorn'
import type { programDataDeclarations, ProgramDataRows } from './programDataRows'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'

type Groups = ReturnType<typeof programDataDeclarations>
type Axis = 'x' | 'y'
export type ClickArea = { group: string; name: string; key: Axis; origin: number; size: number }

export function canvasContext(ast: Syntax) {
  const calls = ast.nodes.filter(node => node.type === 'CallExpression')
  const contexts = calls.filter(call => call.callee.type === 'MemberExpression' &&
    property(call.callee.property, call.callee.computed) === 'getContext' && string(call.arguments[0]) === '2d')
  if (contexts.length !== 1 || contexts[0].callee.type !== 'MemberExpression') return
  const declaration = ast.parent(contexts[0])
  if (declaration?.type !== 'VariableDeclarator' || declaration.id.type !== 'Identifier') return
  const context = ast.ref(declaration.id)
  if (context) return { context, declaration, calls, surface: ast.ref(contexts[0].callee.object), name: declaration.id.name }
}

// A direct draw has no business key. Its address is valid only in the
// exact module used by the editor, never for matching across revisions.
export function canvasDrawing(ast: Syntax) {
  const canvas = canvasContext(ast)
  if (!canvas) return
  const { context, declaration, name, calls } = canvas
  const rectangles = new Map<AnyNode, string>()
  const rows: ProgramDataRows['rows'] = [], values: Groups[number]['values'] = []
  const keys = ['x', 'y', 'width', 'height']
  for (const call of calls) {
    if (call.optional || call.callee.type !== 'MemberExpression' || call.callee.optional ||
      ast.ref(call.callee.object) !== context || property(call.callee.property, call.callee.computed) !== 'fillRect' ||
      call.arguments.length !== 4 || !call.arguments.every(arg => Number.isFinite(number(arg)))) continue
    const fields = call.arguments.map((arg, i) => ({ key: keys[i], value: number(arg)! }))
    const id = '@' + ast.key(call)
    rectangles.set(call, id)
    rows.push({ id, title: '矩形 ' + (rows.length + 1), fields })
    values.push(new Map(call.arguments.map((arg, i) => [keys[i], { start: arg.start, end: arg.end }])))
  }
  const model: ProgramDataRows = { name: name + ' · 矩形绘制', key: ast.key(declaration), rows,
    drawing: true, orderIssue: '修改绘制参数会作用于每次执行这条语句时画出的矩形。' }
  return { context, declaration, rectangles, model, values }
}

// A getter may place the visible box and its hit area around a shared,
// changing origin. Only the individual row's additive term is writable.
function localOffset(ast: Syntax, row: AnyNode, axis: Axis) {
  if (row.type !== 'ObjectExpression') return
  let getter: AnyNode | undefined
  for (const item of row.properties) {
    if (item.type !== 'Property') return
    const key = property(item.key, item.computed)
    if (!key) return
    if (key !== axis) continue
    if (getter || item.kind !== 'get') return
    getter = item.value
  }
  if (getter?.type !== 'FunctionExpression') return
  const body = getter.body.body
  const expr = body.length === 1 && body[0].type === 'ReturnStatement' && body[0].argument
  if (!expr || expr.type !== 'BinaryExpression' || !['+', '-'].includes(expr.operator) ||
    expr.left.type !== 'CallExpression' || expr.left.optional || expr.left.arguments.length) return
  const anchor = ast.ref(expr.left.callee), offset = number(expr.right)
  if (!anchor || offset === undefined || !Number.isFinite(offset)) return
  const base = ast.script(expr).offset, subtract = expr.operator === '-'
  return { anchor, value: subtract ? -offset : offset,
    span: { start: base + expr.right.start, end: base + expr.right.end, subtract,
      // A drag can cross zero. Move the operator and its spacing with the
      // number so a negative offset cannot form a decrement on replay.
      term: { start: base + expr.left.end, end: base + expr.end, origin: ast.source(expr.left) } } }
}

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

type DrawCall = Extract<AnyNode, { type: 'CallExpression' }>

/** drawImage can have a source crop before the destination. Never move
 * that crop when the author drags the painted object. */
export function canvasOrigin(call: DrawCall) {
  if (call.callee.type !== 'MemberExpression') return
  switch (property(call.callee.property, call.callee.computed)) {
    case 'drawImage': return call.arguments.length === 9 ? 5 : 1
    case 'fillText': case 'strokeText': return 1
    case 'fillRect': case 'strokeRect': case 'arc': case 'ellipse':
    case 'roundRect': case 'rect': return 0
  }
}

/** The data editor and the visible-record observer must agree on which
 * lexical row supplies the two destination coordinates. */
export function canvasDrawingRow(ast: Syntax, call: Extract<AnyNode, { type: 'CallExpression' }>) {
  const index = canvasOrigin(call)
  if (index === undefined) return
  let loop = ast.parent(call)
  while (loop && loop.type !== 'ForOfStatement' && !isFunction(loop)) loop = ast.parent(loop)
  let item: AnyNode, source: AnyNode
  if (loop?.type === 'ForOfStatement' && loop.left.type === 'VariableDeclaration') {
    item = loop.left.declarations[0].id
    source = loop.right
  } else if (isFunction(loop) && loop.params[0]) {
    const host = ast.parent(loop)
    if (host?.type !== 'CallExpression' || host.arguments[0] !== loop || host.callee.type !== 'MemberExpression' ||
      property(host.callee.property, host.callee.computed) !== 'forEach') return
    item = loop.params[0]
    source = host.callee.object
  } else return
  const binding = ast.ref(source), row = ast.ref(item)
  if (binding && row && ['x', 'y'].every((axis, i) => {
    const arg = call.arguments[index + i]
    return arg?.type === 'MemberExpression' && ast.ref(arg.object) === row && property(arg.property, arg.computed) === axis
  })) return { binding, source, item }
}

/** Identify the two consumers before assigning row identities. Keep the
 * lexical row of the drawing loop and the result of the rectangle lookup. */
export function canvasLists(ast: Syntax) {
  if (!ast.nodes.some(node => node.type === 'Program' && ast.script(node).code.includes('getContext'))) return
  const canvas = canvasContext(ast)
  if (!canvas?.surface) return
  const { surface, context, calls } = canvas
  const readers = new Map<AnyNode, AnyNode>()
  const drawn = new Set<string>()
  const hits: { source: AnyNode; call: AnyNode; bounds: Map<string, number> }[] = []
  for (const call of calls) {
    const member = call.callee
    if (member.type !== 'MemberExpression') continue
    const method = property(member.property, member.computed)
    if (ast.ref(member.object) === context) {
      const row = canvasDrawingRow(ast, call)
      if (row) {
        drawn.add(row.binding)
        readers.set(row.source, row.item)
      }
    }
    if (method !== 'find') continue
    const handler = ast.enclosing(call)
    if (!isFunction(handler)) continue
    const event = ast.parent(handler)
    const target = event?.type === 'AssignmentExpression' && event.right === handler ? event.left :
      event?.type === 'CallExpression' && event.arguments[1] === handler && string(event.arguments[0]) === 'click' ? event.callee : undefined
    if (target?.type !== 'MemberExpression' || ast.ref(target.object) !== surface ||
      property(target.property, target.computed) !== (event?.type === 'CallExpression' ? 'addEventListener' : 'onclick')) continue
    const bounds = rectangle(ast, call.arguments[0])
    if (bounds) hits.push({ source: member.object, call, bounds })
  }
  if (hits.length !== 1 || drawn.size !== 1) return
  const [{ source, call, bounds }] = hits
  const [drawing] = drawn
  const hit = ast.ref(source), result = ast.parent(call)
  if (!hit || hit === drawing) return
  readers.set(source, result?.type === 'VariableDeclarator' ? result.id : call)
  return { drawing, hit, bounds, readers }
}

export function suggestClickAreas(ast: Syntax, groups: Groups, canvas = canvasLists(ast)) {
  if (!canvas) return
  const { bounds } = canvas
  const lists = groups.filter(group => ast.parent(ast.parent(group.nodes[0])!)?.type === 'VariableDeclarator')
  const drawing = lists.find(list => list.binding === canvas.drawing)
  const group = lists.find(list => list.binding === canvas.hit)
  if (!drawing || !group) return
  const areas = new Map(group.model.rows.map((row, i) => [row.id, i]))
  if (areas.size !== group.model.rows.length || new Set(drawing.model.rows.map(row => row.id)).size !== drawing.model.rows.length) return
  for (const [i, row] of drawing.model.rows.entries()) {
    const j = areas.get(row.id)
    if (row.id.startsWith('@') || j === undefined) continue
    const target = group.model.rows[j]!
    for (const field of row.fields) {
      const key = field.key
      if ((key !== 'x' && key !== 'y') || field.source || typeof field.value !== 'number') continue
      const origin = target.fields.find(f => f.key === key && !f.source)?.value
      if (typeof origin === 'number') field.area = { group: group.model.key, name: group.model.name, key, origin, size: bounds.get(key)! }
    }
    for (const key of ['x', 'y'] as const) {
      if (row.fields.some(field => field.key === key)) continue
      const pin = localOffset(ast, drawing.nodes[i]!, key), hit = localOffset(ast, group.nodes[j]!, key)
      if (!pin || !hit || pin.anchor !== hit.anchor) continue
      drawing.values[i]!.set(key, pin.span)
      group.values[j]!.set(key, hit.span)
      row.offsets ??= {}
      row.offsets[key] = { key, value: pin.value,
        area: { group: group.model.key, name: group.model.name, key, origin: hit.value, size: bounds.get(key)! } }
    }
  }
}
