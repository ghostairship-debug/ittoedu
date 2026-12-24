import type { AnyNode } from 'acorn'
import { parseFragment } from 'parse5'
import { encode } from './liveLiteral'
import type { LiveTarget } from './liveTarget'
import { decodeHtmlEntities } from './htmlSourceScanner'
import { escapeHtmlText } from './htmlSourceEscaping'
import { isFunction, number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'
import { documentWrites, textReplacement } from './v2/documentWrites'

type Model = NonNullable<ReturnType<typeof documentWrites>>
type Cell = { from: number; to: number; value: string; quote?: string }
type Field = { select?: string; rows: Map<string, Cell>; html: boolean }
type Writer = (Field | undefined)[]

function cell(ast: Syntax, value: AnyNode) {
  const script = ast.script(value), text = string(value), n = number(value)
  if (script.attribute || text == null && n == null) return
  const quoted = text != null
  return { value: text ?? String(n), quote: quoted ? script.code[value.start] : undefined,
    from: script.offset + value.start + Number(quoted), to: script.offset + value.end - Number(quoted) }
}

// A selector supplies the current key, never a candidate source location.
// Trace the control and the field being displayed back through the assignment.
function selected(ast: Syntax, model: Model, labels: Map<string, string>, mutations: Set<string>, expression: AnyNode): Field | undefined {
  const field = model.resolve(expression)
  if (field.type !== 'MemberExpression') return
  const column = property(field.property, field.computed)
  const lookup = model.resolve(field.object)
  if (!column || lookup.type !== 'MemberExpression' || !lookup.computed) return
  if (mutations.has(ast.ref(field.object)!) || mutations.has(ast.ref(lookup.object)!)) return
  const table = model.resolve(lookup.object), key = model.resolve(lookup.property)
  if (table.type !== 'ObjectExpression' || key.type !== 'MemberExpression' || property(key.property, key.computed) !== 'value') return
  const control = model.destination(model.resolve(key.object))
  const id = control?.target.part.id
  if (!id || !labels.get(id) || control.possible || control.target.part.tag !== 'select') return
  const rows = new Map<string, Cell>()
  for (const row of table.properties) {
    if (row.type !== 'Property' || row.kind !== 'init') return
    const name = property(row.key, row.computed) ?? number(row.key)?.toString()
    if (name == null || rows.has(name) || row.value.type !== 'ObjectExpression') return
    let item: Cell | undefined
    for (const col of row.value.properties) {
      if (col.type !== 'Property' || col.kind !== 'init' || property(col.key, col.computed) == null) return
      if (property(col.key, col.computed) === column) item = cell(ast, col.value)
    }
    if (item) rows.set(name, item)
  }
  return { select: id, rows, html: false }
}

function returned(fn: AnyNode) {
  if (!isFunction(fn) || fn.async || fn.generator) return
  if (fn.body.type !== 'BlockStatement') return fn.body
  const [statement] = fn.body.body
  if (fn.body.body.length === 1 && statement?.type === 'ReturnStatement') return statement.argument
}

// For labels = choices.map((n,i) => table[i][n]), labels[k] can only
// come from table[k]. A repeated name in that row is not a unique origin.
function projected(ast: Syntax, model: Model, mutations: Set<string>, node: AnyNode): Field | undefined {
  if (node.type !== 'MemberExpression' || !node.computed) return
  const index = number(node.property)
  if (index == null || !Number.isInteger(index) || index < 0) return
  let expr = node.object
  if (expr.type === 'Identifier') {
    const binding = ast.bindingAt(expr, expr.name), local = binding && ast.parent(binding)
    if (local?.type !== 'VariableDeclarator' || !local.init || mutations.has(ast.ref(expr)!)) return
    expr = local.init
  }
  if (expr.type === 'CallExpression') expr = returned(model.resolve(expr.callee)) ?? expr
  if (expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression' ||
    property(expr.callee.property, expr.callee.computed) !== 'map') return
  const callback = expr.arguments[0]
  if (!callback || !isFunction(callback)) return
  const [choice, position] = callback.params
  const item = returned(callback)
  if (!item || item.type !== 'MemberExpression' || !item.computed || item.object.type !== 'MemberExpression') return
  const column = item.property, group = item.object
  if (!group.computed || group.property.type !== 'Identifier' || position?.type !== 'Identifier' ||
    ast.bindingAt(group.property, group.property.name) !== position) return
  const slot = column.type === 'BinaryExpression' && ['+', '-'].includes(column.operator) && number(column.right) != null
    ? column.left : column
  if (slot.type !== 'Identifier' || choice?.type !== 'Identifier' || ast.bindingAt(slot, slot.name) !== choice ||
    mutations.has(ast.ref(group.object)!)) return
  const table = model.resolve(group.object)
  if (table.type !== 'ArrayExpression' || table.elements.some(row => row?.type === 'SpreadElement')) return
  const row = table.elements[index]
  if (row?.type !== 'ArrayExpression') return
  const rows = new Map<string, Cell>()
  for (const value of row.elements) {
    const item = value && cell(ast, value)
    if (!item?.quote) return
    item.value = decodeHtmlEntities(item.value)
    if (rows.has(item.value)) return
    rows.set(item.value, item)
  }
  return { rows, html: true }
}

// Count only direct text children, matching liveTarget's index. A warning
// rendered by the same host can have an entirely different arrangement.
function markupSlots(expr: AnyNode, multiple: boolean) {
  const nodes: AnyNode[] = []
  function template(node: AnyNode): string {
    if (node.type === 'BinaryExpression' && node.operator === '+') return template(node.left) + template(node.right)
    if (node.type === 'TemplateLiteral') return node.quasis.map((q, i) =>
      (q.value.cooked ?? '') + (i < node.expressions.length ? template(node.expressions[i]) : '')).join('')
    return string(node) ?? '\uE000' + (nodes.push(node) - 1) + '\uE001'
  }
  const markup = template(expr)
  // In a single-writer host only a direct indexed read can supply a
  // projected label. Avoid parsing unrelated SVG and layout templates.
  if (!multiple && !nodes.some(n => n.type === 'MemberExpression' && n.computed && number(n.property) != null)) return []
  return parseFragment(markup).childNodes.flatMap(child => {
    if (!('value' in child)) return []
    const match = /^\uE000(\d+)\uE001$/.exec(child.value)
    return [match ? nodes[Number(match[1])] : undefined]
  })
}

function index(source: string) {
  const entries = new Map<string, Writer[]>()
  const { inputs, labels } = scripts(source, 'html', undefined, 'interactive')
  if (!inputs.length) return entries
  const ast = syntax(inputs), model = documentWrites(source, ast, true)
  if (!model) return entries
  const mutations = new Set<string>()
  for (const node of ast.nodes) {
    let target: AnyNode | undefined = node.type === 'AssignmentExpression' ? node.left : node.type === 'UpdateExpression' ? node.argument : undefined
    while (target?.type === 'MemberExpression') target = target.object
    const key = target && ast.ref(target)
    if (key) mutations.add(key)
  }
  const writes = new Map<string, number>()
  for (const { target: { part: { id } } } of model.assignments) writes.set(id, (writes.get(id) ?? 0) + 1)
  const replaced = new Set(model.assignments.filter(textReplacement).map(w => w.target.elementPath.join('/')))
  for (const { node, target, prop, possible } of model.assignments) {
    const id = target.part.id
    if (!id || !labels.get(id) || target.elementPath.some((_, i, p) => replaced.has(p.slice(0, i).join('/')))) continue
    const writers = entries.get(id) ?? []
    entries.set(id, writers)
    if (possible || node.type !== 'AssignmentExpression' || node.operator !== '=' || ast.script(node).attribute) {
      writers.push([])
    } else if (prop === 'innerHTML') {
      writers.push(markupSlots(node.right, writes.get(id)! > 1).map(n => n ? projected(ast, model, mutations, n) : undefined))
    } else if (prop === 'textContent' || prop === 'innerText') {
      writers.push([selected(ast, model, labels, mutations, node.right)])
    } else writers.push([])
  }
  return entries
}

// Keep one version of compact offsets. Selection changes use the same index.
let cache: { source: string; fields: ReturnType<typeof index> } | undefined
export function selectedRecordField(source: string, target: LiveTarget) {
  const { selector, index: slot, text: value, selectValues, textSlotCount } = target
  if (!value || slot == null || !/^#[\p{L}\p{N}_-]+$/u.test(selector)) return
  if (!selectValues?.length && !textSlotCount) return
  if (cache?.source !== source) {
    if (!selectValues?.length && !(source.includes('innerHTML') && source.includes('.map'))) return
    cache = { source, fields: index(source) }
  }
  const writers = cache.fields.get(selector.slice(1))?.filter(w => !w.length || w.length === (textSlotCount ?? 1))
  if (writers?.length !== 1) return
  const field = writers[0][slot]
  if (!field) return
  const controls = selectValues?.filter(s => s.id === field.select)
  if (field.select && (!target.isolated || controls?.length !== 1)) return
  const item = field.rows.get(field.select ? controls![0].value : value)
  if (!item || item.value !== value) return
  const { from, to, quote } = item
  return { from, to, value, override: false, linkedNumber: true,
    program: { record: '程序原文', key: quote ? '选项名称' : '选项数值' },
    replace(next: string) {
      if (value === next) return source
      if (!quote && (!Number.isFinite(Number(next)) || String(Number(next)) !== next))
        throw new Error('这是数值字段，请输入有效数字。')
      // Keep plain data intact in mirrors such as textContent or aria-label.
      const markup = field.html && (/[\r<]/.test(next) || decodeHtmlEntities(next) !== next)
      const updated = quote ? encode(markup ? escapeHtmlText(next) : next, quote) : next
      return source.slice(0, from) + updated + source.slice(to)
    } }
}
