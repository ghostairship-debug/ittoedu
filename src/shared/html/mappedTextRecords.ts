import type { AnyNode } from 'acorn'
import { isFunction, property, string, type Syntax } from './programRouteSyntax'

type Expr = Extract<AnyNode, { type: 'CallExpression' }>
type Row = { node: AnyNode; fields: { key: string; node: AnyNode; value: string }[] }

function method(node: AnyNode, name: string): node is Expr {
  return node.type === 'CallExpression' && !node.optional && node.callee.type === 'MemberExpression' &&
    !node.callee.optional && property(node.callee.property, node.callee.computed) === name
}

function callback(ast: Syntax, node: AnyNode) {
  if (node.type === 'Identifier') {
    const id = ast.bindingAt(node, node.name)
    const holder = id && ast.parent(id)
    const decl = holder && ast.parent(holder)
    const fn = holder?.type === 'VariableDeclarator' && decl?.type === 'VariableDeclaration' && decl.kind === 'const'
      ? holder.init : holder
    if (!fn) return
    node = fn
  }
  if (!isFunction(node) || node.async || node.generator) return
  const last = node.body.type === 'BlockStatement' ? node.body.body.at(-1) : node.body
  const result = last?.type === 'ReturnStatement' ? last.argument : last
  if (result) return { fn: node, result }
}

// Keep the actual map callback, including local variables and side effects.
// A parallel list of the tokens that it really returned is usable only if
// the original join produced exactly the same sequence of runs.
export function mappedMarkup(ast: Syntax, node: AnyNode, api: string, read: (template: AnyNode) => string | undefined,
  add: (node: AnyNode, code: string) => void) {
  if (!method(node, 'join') || node.callee.type !== 'MemberExpression' || node.arguments.length > 1) return
  const separator = node.arguments.length ? string(node.arguments[0]) : ','
  const map = node.callee.object
  if (separator == null || !method(map, 'map') || map.callee.type !== 'MemberExpression' ||
      !['Identifier','ArrayExpression'].includes(map.callee.object.type) || map.arguments.length !== 1) return
  const item = callback(ast, map.arguments[0])
  const template = item?.result
  if (template?.type !== 'TemplateLiteral' || !template.expressions.some(e => e.type === 'MemberExpression') ||
      ast.bindingAt(template, 'globalThis') !== undefined) return
  const token = read(template)
  if (!token) return
  const marked = '(' + api + '?.rows ? ((t)=>(' + api + '.rows.push(t),t.value))(' + token + '):' + ast.source(template) + ')'
  let render = ast.source(node)
  if (map.arguments[0].type === 'Identifier') add(template, marked)
  else render = render.slice(0, template.start - node.start) + marked + render.slice(template.end - node.start)
  return '((render,api,sep)=>{const previous=api.rows,rows=api.rows=[];try{const value=render(),' +
    'parts=rows.flatMap((t,i)=>i?[api.raw(sep),...t.parts]:t.parts),result=api.join(parts);' +
    'return result.value===value?result:api.raw(value)}finally{api.rows=previous}})(()=>(' + render + '),' +
    api + ',' + JSON.stringify(separator).replace(/</g, '\\u003c') + ')'
}

// Both a tuple projection and a direct factory call can supply a returned
// record. Track the object before sorting and only pass through unchanged
// arguments. Derived properties continue to be computed by the page.
export function projectedRecords(ast: Syntax, keys: Set<string>, api: string,
  register: (row: Row) => number, wrap: (node: AnyNode, prefix: string, suffix: string) => void) {
  const invalidated = new Map<AnyNode, boolean>()
  for (const map of ast.nodes) {
    if (map.type !== 'CallExpression' || map.optional) continue
    const tuples = method(map, 'map') && map.callee.type === 'MemberExpression' && map.arguments.length === 1 &&
      map.callee.object.type === 'ArrayExpression' ? map.callee.object.elements : undefined
    if (!tuples && (map.callee.type !== 'Identifier' || map.arguments.some(n => n.type === 'SpreadElement') ||
      !map.arguments.some(n => string(n) != null))) continue
    if (ast.bindingAt(map, 'globalThis') !== undefined) continue
    const mapped = callback(ast, tuples ? map.arguments[0] : map.callee)
    if (!mapped || mapped.result.type !== 'ObjectExpression') continue
    const { fn, result } = mapped
    const pattern = tuples ? fn.params[0] : fn
    if (tuples && pattern?.type !== 'ArrayPattern') continue
    const params = pattern.type === 'ArrayPattern' ? pattern.elements : fn.params
    const columns = new Map<string, number>()
    const seen = new Set<string>()
    for (const prop of result.properties) {
      const key = prop.type === 'Property' && property(prop.key, prop.computed)
      if (!key || seen.has(key)) { columns.clear(); break }
      seen.add(key)
      if (prop.value.type !== 'Identifier' || !keys.has(key) && !keys.has('*')) continue
      const binding = ast.bindingAt(prop.value, prop.value.name)
      if (binding?.type !== 'Identifier') continue
      const index = params.indexOf(binding)
      if (index >= 0) columns.set(key, index)
    }
    if (!columns.size || new Set(columns.values()).size !== columns.size) continue
    const mutated = invalidated.get(pattern) ?? ast.nodes.some(n => {
      if (n.start < fn.start || n.end > fn.end || ast.script(n) !== ast.script(fn)) return false
      if (n.type === 'ReturnStatement') return n.argument !== result && ast.enclosing(n) === fn
      if (n.type !== 'Identifier') return false
      const binding = ast.bindingAt(n, n.name)
      if (binding?.type !== 'Identifier' || !params.includes(binding)) return false
      const parent = ast.parent(n)
      return parent && parent !== pattern && (parent.type === 'UpdateExpression' || parent.type === 'ArrayPattern' ||
        parent.type === 'Property' && ast.parent(parent)?.type === 'ObjectPattern' ||
        'left' in parent && parent.left === n && parent.type !== 'BinaryExpression' && parent.type !== 'LogicalExpression')
    })
    invalidated.set(pattern, mutated)
    if (mutated) continue
    const fieldsAt = (inputs: (AnyNode | null)[]) => {
      const fields: Row['fields'] = []
      for (const [key, index] of columns) {
        const node = inputs[index], value = string(node)
        if (node && value != null) fields.push({ key, node, value })
      }
      return fields
    }
    if (!tuples) {
      const fields = fieldsAt(map.arguments)
      if (fields.length) wrap(map, '(' + api + '?.record??(o=>o))((', '),' + register({ node: map, fields }) +
        ',' + JSON.stringify(fields.map(f => f.key)).replace(/</g, '\\u003c') + ')')
      continue
    }
    const rows = tuples
    if (rows.some(row => row?.type !== 'ArrayExpression')) continue
    const entries: [number, number, string[]][] = []
    for (const [i, row] of rows.entries()) {
      if (row?.type !== 'ArrayExpression' || row.elements.some(n => n?.type === 'SpreadElement')) continue
      const fields = fieldsAt(row.elements)
      if (fields.length) entries.push([i, register({ node: row, fields }), fields.map(f => f.key)])
    }
    if (!entries.length) continue
    wrap(map, '((rows)=>{if(' + api + ')for(const [i,id,keys] of ' + JSON.stringify(entries).replace(/</g, '\\u003c') +
      '){const row=rows[i];if(row&&typeof row==="object")' + api + '.record(row,id,keys)}return rows})((', '))')
  }
}
