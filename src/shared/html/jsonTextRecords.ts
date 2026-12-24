import { parseExpressionAt, type AnyNode } from 'acorn'
import { scanHtmlSource } from './htmlSourceScanner'
import { exceedsScriptBudget, isFunction, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'

// Resolve only a direct lookup, including a local one-argument shorthand
// that returns the DOM node unchanged. Do not execute an author function.
function sourceId(call: AnyNode, ast: Syntax) {
  if (call.type !== 'CallExpression' || call.arguments.length !== 1) return
  const name = string(call.arguments[0])
  if (!name) return
  let lookup = call
  if (call.callee.type === 'Identifier') {
    const key = ast.bindingAt(call, call.callee.name)
    const owner = key && ast.parent(key)
    const decl = owner && ast.parent(owner)
    const fn = owner?.type === 'VariableDeclarator' && decl?.type === 'VariableDeclaration' && decl.kind === 'const'
      ? owner.init : owner
    if (!fn || !isFunction(fn) || fn.async || fn.generator || fn.params.length !== 1) return
    const param = fn.params[0]
    const body = fn.body.type === 'BlockStatement' && fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement'
      ? fn.body.body[0].argument : fn.body
    if (body?.type !== 'CallExpression' || body.arguments.length !== 1 || body.arguments[0].type !== 'Identifier' ||
        ast.bindingAt(body, body.arguments[0].name) !== param) return
    lookup = body
  }
  const method = lookup.callee
  if (method.type !== 'MemberExpression' || method.object.type !== 'Identifier' ||
      method.object.name !== 'document' || ast.bindingAt(method, 'document') !== undefined) return
  const prop = property(method.property, method.computed)
  if (prop === 'getElementById') return name
  if (prop === 'querySelector' && /^#[\w-]+$/.test(name)) return name.slice(1)
}

type Row = {
  node: AnyNode
  jsonOffset: number
  fields: { key: string; node: AnyNode; value: string }[]
}

type Source = { text: string; offset: number; calls: AnyNode[] }

type List = { host: string; tag: string; offset: number; values: (AnyNode | null)[] }
let lists: { source: string; items: List[] } | undefined

// Object properties have runtime identity. A primitive from a JSON array
// does not, so require a direct iteration, assignment and append in the
// same block, with all three bindings intact.
function scalarLists(source: string) {
  const ast = syntax(scripts(source).inputs)
  const sources = jsonTextSources(source, ast)
  const result: List[] = []
  if (!sources) return result
  for (const loop of ast.nodes) {
    if (loop.type !== 'ForOfStatement' || loop.await || loop.body.type !== 'BlockStatement' ||
      loop.left.type !== 'VariableDeclaration' || loop.left.kind !== 'const') continue
    const variable = loop.left.declarations[0]?.id
    const list = loop.right
    if (variable?.type !== 'Identifier' || list.type !== 'MemberExpression' || list.object.type !== 'Identifier') continue
    const field = property(list.property, list.computed)
    const binding = ast.bindingAt(list, list.object.name)
    const init = binding && ast.parent(binding)
    const owner = init && ast.parent(init)
    if (!field || init?.type !== 'VariableDeclarator' || owner?.type !== 'VariableDeclaration' || owner.kind !== 'const' || !init.init) continue
    const data = sources.find(row => row.calls.includes(init.init!))
    if (!data || exceedsScriptBudget(data.text)) continue
    let root: AnyNode
    try { root = parseExpressionAt(data.text, 0, { ecmaVersion: 'latest' }) } catch { continue }
    if (root.type !== 'ObjectExpression') continue
    const fields = root.properties.filter(p => p.type === 'Property' && string(p.key) === field)
    if (fields.length !== 1 || fields[0].type !== 'Property' || fields[0].value.type !== 'ArrayExpression') continue
    let element: AnyNode | undefined, tag = '', assigned = false
    for (const step of loop.body.body) {
      if (step.type === 'VariableDeclaration' && step.kind === 'const' && step.declarations.length === 1) {
        const { id, init } = step.declarations[0]
        if (id.type !== 'Identifier' || init?.type !== 'CallExpression' || init.callee.type !== 'MemberExpression' ||
          init.callee.object.type !== 'Identifier' || init.callee.object.name !== 'document' || ast.bindingAt(init, 'document') ||
          property(init.callee.property, init.callee.computed) !== 'createElement' || !init.arguments[0]) continue
        element = id
        tag = string(init.arguments[0]) ?? ''
        assigned = false
      }
      if (step.type !== 'ExpressionStatement' || !element || !tag) continue
      const expr = step.expression
      if (expr.type === 'AssignmentExpression' && expr.left.type === 'MemberExpression' &&
        expr.left.object.type === 'Identifier' && ast.bindingAt(expr, expr.left.object.name) === element &&
        /^(textContent|innerText|innerHTML)$/.test(property(expr.left.property, expr.left.computed) ?? '')) {
        assigned = expr.operator === '=' && expr.right.type === 'Identifier' && ast.bindingAt(expr, expr.right.name) === variable &&
          property(expr.left.property, expr.left.computed) !== 'innerHTML'
      }
      if (!assigned || expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression' ||
        !/^(append|appendChild)$/.test(property(expr.callee.property, expr.callee.computed) ?? '') ||
        expr.arguments.length !== 1 || expr.arguments[0].type !== 'Identifier' || ast.bindingAt(expr, expr.arguments[0].name) !== element) continue
      const host = sourceId(expr.callee.object, ast)
      if (host) result.push({ host, tag, offset: data.offset, values: fields[0].value.elements })
    }
  }
  return result
}

export function jsonListField(source: string, selector: string, text: string) {
  const hit = /^#([\w-]+) > ([\w-]+):nth-child\((\d+)\)$/.exec(selector)
  if (!hit || !source.includes('JSON.parse') || !source.includes('createElement') || !source.includes('application/json')) return
  if (lists?.source !== source) lists = { source, items: scalarLists(source) }
  const rows = lists.items.filter(row => row.host === hit[1] && row.tag === hit[2])
  if (rows.length !== 1) return
  const { values, offset } = rows[0], item = values[Number(hit[3]) - 1]
  if (item?.type !== 'Literal' || typeof item.value !== 'number' && typeof item.value !== 'string' ||
    String(item.value) !== text || values.some(other => other !== item && other?.type === 'Literal' && String(other.value) === text)) return
  const from = offset + item.start, to = offset + item.end
  return { from, to, value: text, override: false, linkedNumber: true, program: { record: '程序原文', key: hit[3] },
    replace(value: string) {
      const next = typeof item.value === 'number' ? Number(value) : value
      if (typeof next === 'number' && (!Number.isFinite(next) || String(next) !== value)) throw new Error('请输入有效数字。')
      return source.slice(0, from) + JSON.stringify(next).replace(/</g, '\\u003c') + source.slice(to)
    } }
}

export function jsonTextSources(html: string, ast: Syntax) {
  if (!/application\/json/i.test(html)) return
  const reads = new Map<string, AnyNode[]>()
  for (const n of ast.nodes) {
    if (n.type !== 'CallExpression' || n.arguments.length !== 1 || n.callee.type !== 'MemberExpression' ||
        property(n.callee.property, n.callee.computed) !== 'parse' || n.callee.object.type !== 'Identifier' ||
        n.callee.object.name !== 'JSON' || ast.bindingAt(n, 'JSON') !== undefined || ast.bindingAt(n, 'globalThis') !== undefined) continue
    const input = n.arguments[0]
    if (input.type !== 'MemberExpression' || property(input.property, input.computed) !== 'textContent') continue
    const id = sourceId(input.object, ast)
    if (id) reads.set(id, [...(reads.get(id) ?? []), n])
  }
  if (!reads.size) return
  const { tokens } = scanHtmlSource(html)
  const scripts = new Map<string, number>()
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== 'start-tag') continue
    const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
    if (!id || !reads.has(id)) continue
    const json = token.name === 'script' &&
      token.attributes?.find(a => a.name === 'type')?.decodedValue?.trim().toLowerCase() === 'application/json'
    scripts.set(id, json && !scripts.has(id) ? i + 1 : -1)
  }
  const sources: Source[] = []
  for (const [id, index] of scripts) {
    const body = tokens[index]
    if (body?.rawKind !== 'script') continue
    sources.push({ text: html.slice(body.span.start, body.span.end), offset: body.span.start, calls: reads.get(id)! })
  }
  return sources.length ? sources : undefined
}

// Associate the *actual* JSON.parse result with the same record ordinals
// as ordinary object literals before any filtering or sorting. Only paths
// and field keys enter the preview, never another copy of the data.
export function observeJsonRecords(sources: Source[], ast: Syntax, keys: Set<string>, api: string,
  register: (row: Row) => number, add: (node: AnyNode, code: string) => void) {
  if (!keys.size) return
  for (const { text, offset, calls } of sources) {
    if (exceedsScriptBudget(text)) continue
    let root: AnyNode
    try { root = parseExpressionAt(text, 0, { ecmaVersion: 'latest' }) } catch { continue }
    const paths: [number, string[], string[]][] = []
    function visit(node: AnyNode, path: string[]) {
      if (node.type !== 'ObjectExpression' && node.type !== 'ArrayExpression') return
      const values = new Map<string, AnyNode>()
      for (const [index, item] of (node.type === 'ObjectExpression' ? node.properties : node.elements).entries()) {
        if (!item || item.type === 'SpreadElement') return
        const key = item.type === 'Property' ? string(item.key) : String(index)
        if (key == null || values.has(key)) return
        values.set(key, item.type === 'Property' ? item.value : item)
      }
      const fields: Row['fields'] = []
      for (const [key, child] of values) {
        const value = string(child)
        if (value != null && (keys.has(key) || keys.has('*'))) fields.push({ key, value, node: child })
        if (child.type === 'ObjectExpression' || child.type === 'ArrayExpression') visit(child, [...path, key])
      }
      if (fields.length) paths.push([register({ node, fields, jsonOffset: offset }), path, fields.map(f => f.key)])
    }
    visit(root, [])
    if (!paths.length) continue
    const table = JSON.stringify(paths).replace(/</g, '\\u003c')
    for (const call of calls) {
      add(call, '((root)=>{for(const [id,path,keys] of ' + table + '){let v=root;for(const key of path)v=v?.[key];' +
        'if(v&&typeof v==="object")' + api + '.record(v,id,keys)}return root})(' + ast.source(call) + ')')
    }
  }
}
