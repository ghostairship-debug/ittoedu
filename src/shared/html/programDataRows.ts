import type { AnyNode } from 'acorn'
import { isFunction, number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'

type Scalar = string | number | boolean
type Field = { key: string; value: Scalar }
export interface ProgramDataRows {
  name: string
  key: string
  rows: { id: string; title: string; fields: Field[] }[]
  orderIssue?: string
}
export type ProgramDataEdit =
  | { kind: 'order'; group: string; ids: string[] }
  | { kind: 'field'; group: string; id: string; key: string; value: Scalar }

function scalar(node: AnyNode): Scalar | undefined {
  if (node.type === 'Literal' && typeof node.value === 'boolean') return node.value
  const value = number(node)
  return value !== undefined && Number.isFinite(value) ? value : string(node) ?? undefined
}

/** Follow the actual declaration, including a nested configuration property
 * or an immediate map. Keep the calculation outside the editable literals. */
function declaration(cursor: AnyNode, ast: Syntax) {
  const keys: string[] = []
  for (;;) {
    const parent = ast.parent(cursor)
    if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && cursor === parent.init) {
      const binding = ast.ref(parent.id)
      if (binding) return { name: [parent.id.name, ...keys].join('.'),
        binding: binding + keys.map(key => '/' + JSON.stringify(key)).join('') }
      return
    }
    if (parent?.type !== 'Property' || parent.value !== cursor) return
    const key = property(parent.key, parent.computed), object = ast.parent(parent)
    if (!key || object?.type !== 'ObjectExpression' || object.properties.some(other =>
      other.type !== 'Property' || other !== parent && (!property(other.key, other.computed) || property(other.key, other.computed) === key))) return
    keys.unshift(key)
    cursor = object
  }
}

function owner(array: AnyNode, ast: Syntax) {
  const member = ast.parent(array)
  let orderIssue: string | undefined
  if (member?.type === 'MemberExpression' && property(member.property, member.computed) === 'map') {
    const call = ast.parent(member)
    if (call?.type !== 'CallExpression' || call.callee !== member) return
    const callback = call.arguments[0]
    if (!(callback?.type === 'ArrowFunctionExpression' || callback?.type === 'FunctionExpression') || callback.params.length > 1)
      orderIssue = '派生计算可能依赖原行号，请在源码中核对。'
    array = call
  }
  const list = declaration(array, ast)
  return list && { ...list, orderIssue }
}

function checkOrder(binding: string, ast: Syntax) {
  const fixed = '程序按固定行号读取数据。请在源码中一起调整引用。'
  const indices = new Set<string>()
  const rowIndices = new Set<string>()
  let iterated = false
  for (const node of ast.nodes) {
    if (node.type === 'VariableDeclarator' && node.init && ast.ref(node.init) === binding ||
        node.type === 'AssignmentExpression' && (ast.ref(node.right) === binding || ast.ref(node.left) === binding) ||
        node.type === 'CallExpression' && node.arguments.some(arg => ast.ref(arg) === binding))
      return '此列表另有引用，请在源码中核对顺序。'
    if (node.type !== 'MemberExpression' || ast.ref(node.object) !== binding) continue
    const action = property(node.property, node.computed)
    if (action === 'length') continue
    if (action === 'map' || action === 'forEach') {
      const call = ast.parent(node)
      if (call?.type !== 'CallExpression' || call.callee !== node) return fixed
      iterated = true
      const callback = call.arguments[0]
      const position = isFunction(callback) && callback.params[1]
      const index = position && ast.ref(position.type === 'AssignmentPattern' ? position.left : position)
      if (index) rowIndices.add(index)
      continue
    }
    if (action === 'filter' || action === 'find' || action === 'findIndex' || action === 'some' || action === 'every') continue
    const index = node.computed && ast.ref(node.property)
    if (!index) return fixed
    indices.add(index)
  }
  if (indices.size || rowIndices.size) for (const node of ast.nodes) {
    // A parallel column indexed by the same callback parameter would keep
    // its old positions while the rows moved. Keep field edits independent.
    if (node.type === 'MemberExpression' && ast.ref(node.object) !== binding) {
      const call = ast.parent(node)
      const position = node.computed && !string(node.property) ? node.property
        : property(node.property, node.computed) === 'at' && call?.type === 'CallExpression' && call.callee === node
          ? call.arguments[0] : undefined
      if (position && rowIndices.has(ast.ref(position) ?? ''))
        return '程序用同一行号读取另一组数据。请在源码中一起调整，避免错位。'
    }
    if (isFunction(node) && node.params.some(param => {
      const id = ast.ref(param.type === 'AssignmentPattern' ? param.left : param)
      return id && indices.has(id) && !rowIndices.has(id)
    })) return '程序还按传入的行号取值，请在源码中核对引用。'
    if (node.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(node.operator) &&
        (indices.has(ast.ref(node.left) ?? '') && (number(node.right) ?? -1) >= 0 ||
          indices.has(ast.ref(node.right) ?? '') && (number(node.left) ?? -1) >= 0)) return fixed
    const value = node.type === 'VariableDeclarator' ? node.init : node.type === 'AssignmentExpression' ? node.right
      : node.type === 'Property' ? node.value : undefined
    if (!value || (number(value) ?? -1) < 0 && !/^\d+$/.test(string(value) ?? '')) continue
    const variable = node.type === 'AssignmentExpression' ? ast.ref(node.left) : declaration(value, ast)?.binding
    if (variable && indices.has(variable)) return fixed
  }
  return iterated ? undefined : '未找到按当前顺序展示此列表的代码。'
}

function inspect(html: string, pageName?: string) {
  const ast = syntax(scripts(html).inputs)
  const groups: { model: ProgramDataRows; nodes: AnyNode[]; values: Map<string, AnyNode>[]; offset: number }[] = []
  for (const node of ast.nodes) {
    if (node.type !== 'ArrayExpression' || !node.elements.length || ast.script(node).attribute) continue
    const list = owner(node, ast)
    if (!list || list.name === pageName) continue
    const rows: ProgramDataRows['rows'] = [], nodes: AnyNode[] = [], values: Map<string, AnyNode>[] = []
    for (const row of node.elements) {
      if (row?.type !== 'ObjectExpression') break
      const fields: Field[] = [], entries = new Map<string, AnyNode>()
      for (const item of row.properties) {
        if (item.type !== 'Property' || item.kind !== 'init' || item.computed) break
        const key = property(item.key, false), value = scalar(item.value)
        if (!key || value === undefined || entries.has(key)) break
        fields.push({ key, value })
        entries.set(key, item.value)
      }
      if (fields.length !== row.properties.length || !fields.length) break
      const label = ['title', 'name', 'label', 'caption'].map(key => fields.find(f => f.key === key)?.value).find(Boolean)
      const identity = fields.find(f => /^(id|key|slug|code)$/i.test(f.key))
      // When there is no business key, the caller pins the whole source
      // revision. The address refers to the literal, never to a displayed row.
      const id = identity ? identity.key + ':' + JSON.stringify(identity.value) : '@' + ast.key(row)
      rows.push({ id, title: String(label ?? identity?.value ?? fields[0].value), fields: fields.filter(f => f !== identity) })
      nodes.push(row)
      values.push(entries)
    }
    if (rows.length !== node.elements.length || new Set(rows.map(row => row.id)).size !== rows.length) continue
    const orderIssue = list.orderIssue || checkOrder(list.binding, ast)
    const model = { name: list.name, key: ast.key(node), rows, orderIssue }
    groups.push({ model, nodes, values, offset: ast.script(node).offset })
  }
  return groups
}

export function inspectProgramDataRows(html: string, pageName?: string): ProgramDataRows[] {
  return inspect(html, pageName).map(group => group.model)
}

/** The caller checks the exact current HTML before applying the returned
 * source through its normal document transaction. */
export function applyProgramDataEdit(html: string, edit: ProgramDataEdit): string | undefined {
  const group = inspect(html).find(group => group.model.key === edit.group)
  if (!group) return
  const { nodes, values, model, offset } = group
  if (edit.kind === 'field') {
    const index = model.rows.findIndex(row => row.id === edit.id)
    const field = model.rows[index]?.fields.find(field => field.key === edit.key)
    const span = values[index]?.get(edit.key)
    if (!field || !span || typeof field.value !== typeof edit.value ||
        typeof edit.value === 'number' && !Number.isFinite(edit.value)) return
    return html.slice(0, offset + span.start) + JSON.stringify(edit.value).replace(/</g, '\\u003c') + html.slice(offset + span.end)
  }
  if (model.orderIssue || edit.ids.length !== nodes.length || new Set(edit.ids).size !== nodes.length) return
  const source = new Map(model.rows.map((row, i) => [row.id, html.slice(offset + nodes[i].start, offset + nodes[i].end)]))
  let result = '', end = 0
  for (const [i, node] of nodes.entries()) {
    const part = source.get(edit.ids[i])
    if (!part) return
    result += html.slice(end, offset + node.start) + part
    end = offset + node.end
  }
  return result + html.slice(end)
}
