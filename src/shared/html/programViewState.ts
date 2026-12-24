import type { AnyNode } from 'acorn'
import { number, property, string, type Syntax } from './programRouteSyntax'
import { literal } from './programRouteSource'

type Member = Extract<AnyNode, { type:'MemberExpression' }>

function data(node: AnyNode): boolean {
  return node.type === 'Literal' || node.type === 'ArrayExpression' && node.elements.every(n => n && data(n)) ||
    node.type === 'ObjectExpression' && node.properties.every(n => n.type === 'Property' && !n.computed && data(n.value))
}

// Only split fields with literal defaults, written by the original handlers,
// and read by just one renderer. Shared score, resources and cross-page
// answers continue to belong to the original program.
export function viewState(ast: Syntax, cursor: AnyNode, owner: (n:AnyNode) => number) {
  const { nodes, ref, source, parent } = ast
  if (cursor.type !== 'MemberExpression' || cursor.object.type !== 'Identifier') return
  const binding = ref(cursor.object)
  if (!binding) return
  const decl = nodes.find(n => n.type === 'VariableDeclarator' && ref(n.id) === binding)
  if (decl?.type !== 'VariableDeclarator' || !decl.init) return
  const init = decl.init.type === 'CallExpression' && source(decl.init.callee) === 'Object.assign'
    ? decl.init.arguments[0] : decl.init
  if (init?.type !== 'ObjectExpression') return
  const defaults = new Map<string,AnyNode>()
  for (const item of init.properties) {
    if (item.type !== 'Property') continue
    const name = property(item.key,item.computed)
    if (name && data(item.value)) defaults.set(name,item.value)
  }
  const fields = new Map<string, Set<number>>()
  const writes = new Set<string>()
  const fromViews = new Map<string,Set<number>>()
  for (const n of nodes) if (n.type === 'CallExpression') {
    const page = owner(n), id = ref(n.callee)
    if (page < 0 || !id) continue
    if (!fromViews.has(id)) fromViews.set(id,new Set())
    fromViews.get(id)!.add(page)
  }
  // Shared handlers sometimes assign a cell via state[group][field].
  // Retain the dynamic group key; redirect only the matching field when
  // the active view is one of its copies.
  type Choice = { page:number; name:string; value:string }
  const byKey: { node:Member; key:string; id:string; choices:Choice[] }[] = []
  const computedWriters = new Set<string>()
  const references: { node:Member; page:number; base:string; overrides:Map<number,string> }[] = []
  const tests = new Set<AnyNode>()
  for (const n of nodes) {
    if (n.type !== 'MemberExpression' || ref(n.object) !== binding || ref(n) === ref(cursor) || n.optional) continue
    let key = n.property
    const choices:Choice[] = []
    const cases:AnyNode[] = []
    while (key.type === 'ConditionalExpression' && key.test.type === 'LogicalExpression' && key.test.operator === '&&') {
      const {left,right} = key.test
      if (left.type !== 'BinaryExpression' || left.operator !== '===' || ref(left.left) !== ref(cursor) ||
          right.type !== 'BinaryExpression' || right.operator !== '===' || right.left.type !== 'Identifier') break
      const page = number(left.right), name = string(right.right), value = string(key.consequent)
      if (page === undefined || !name || !value || !defaults.has(name) || !defaults.has(value)) break
      choices.push({ page, name, value })
      cases.push(left)
      key = key.alternate
    }
    if (n.computed && key.type === 'Identifier' && owner(n) < 0) {
      const id = ref(key)
      if (!id) continue
      for (const test of cases) tests.add(test)
      byKey.push({ node:n, key:key.name, id, choices })
      const cell = parent(n)
      if (cell?.type === 'MemberExpression' && cell.object === n) {
        const use = parent(cell)
        if (use?.type === 'AssignmentExpression' && use.left === cell) computedWriters.add(id)
      }
      continue
    }
    const overrides = new Map<number,string>(), branches: AnyNode[] = []
    // Re-read the handler's ordinary JS after each save. A second copy or
    // move adjusts the existing dispatch instead of nesting another wrapper.
    while (key.type === 'ConditionalExpression' && key.test.type === 'BinaryExpression' &&
        key.test.operator === '===' && ref(key.test.left) === ref(cursor)) {
      const i = number(key.test.right), value = string(key.consequent)
      if (i === undefined || !value || !defaults.has(value)) break
      overrides.set(i,value)
      branches.push(key.test)
      key = key.alternate
    }
    const base = property(key,n.computed)
    if (!base || !defaults.has(base)) continue
    for (const test of branches) tests.add(test)
    const page = owner(n)
    references.push({ node:n, page, base, overrides })
    const fn = ast.enclosing(n)
    const users = page >= 0 ? [page] : fn?.type === 'FunctionDeclaration' && fn.id && fromViews.get(ref(fn.id) ?? '')
    if (users) {
      if (!fields.has(base)) fields.set(base,new Set())
      for (const i of users) fields.get(base)!.add(i)
    }
    let use: AnyNode = n
    let outer = parent(use)
    while (outer?.type === 'MemberExpression' && outer.object === use) { use = outer; outer = parent(use) }
    if (outer?.type === 'AssignmentExpression' && outer.left === use || outer?.type === 'UpdateExpression' ||
        outer?.type === 'CallExpression' && outer.callee === use && use.type === 'MemberExpression' &&
        /^(?:push|pop|shift|unshift|splice|sort|reverse|fill)$/.test(property(use.property,use.computed) ?? '')) {
      for (const name of [base,...overrides.values()]) writes.add(name)
    }
  }

  function apply(seq:number[], copy:number, replace:(n:AnyNode,text:string,clone?:boolean)=>void) {
    const fresh = new Map<string,string>()
    if (copy >= 0) for (const [name,pages] of fields) {
      const initial = defaults.get(name)!
      if (pages.size !== 1 || !pages.has(seq[copy]) || !/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name)) continue
      if (!writes.has(name) && !(computedWriters.size && initial.type === 'ObjectExpression')) continue
      let key = name + 'Copy', i = 2
      while (defaults.has(key) || source(init!).includes(key)) key = name + 'Copy' + i++
      fresh.set(name,key)
      replace(initial,source(initial) + ', ' + key + ':' + source(initial))
    }
    const read = source(cursor)
    for (const { node, key, id, choices } of byKey) {
      if (!computedWriters.has(id)) continue
      const next = choices.map(item => ({ ...item, page:seq.indexOf(item.page) })).filter(item => item.page >= 0)
      for (const [name,value] of fresh) if (defaults.get(name)?.type === 'ObjectExpression') {
        const old = choices.find(item => item.page === seq[copy] && item.value === name)
        next.push({ page:copy, name:old?.name ?? name, value })
      }
      if (!choices.length && !next.length) continue
      const cases = next.map(c => read+'==='+c.page+'&&'+key+'==='+literal(c.name)+'?'+literal(c.value)+':')
      replace(node.property,cases.join('') + key)
    }
    for (const { node, page, base, overrides } of references) {
      if (page >= 0) {
        if (copy >= 0 && seq[copy] === page && fresh.has(base))
          replace(node,source(node.object) + '.' + fresh.get(base),true)
        continue
      }
      const map = seq.map((p,i) => {
        const name = overrides.get(p) ?? base
        return i === copy ? fresh.get(name) ?? name : name
      })
      if (!overrides.size && map.every(n => n === base)) continue
      const cases = map.map((name,i) => name === base ? '' : read + '===' + i + '?' + literal(name) + ':').join('')
      replace(node,source(node.object) + '[' + cases + literal(base) + ']')
    }
  }
  return { tests, apply }
}
