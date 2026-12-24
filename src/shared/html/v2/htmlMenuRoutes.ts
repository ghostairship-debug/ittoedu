import type { AnyNode, IfStatement } from 'acorn'
import { routeSource } from '../programRouteSource'
import { property, string, type Syntax } from '../programRouteSyntax'

export type MenuRoute = { key: string; value: string; views: string[]; home?: boolean }
const guarded = new WeakMap<MenuRoute, IfStatement>()

// Reuse the route parser's lexical bindings. A repeating data attribute alone
// can be a quiz answer or a destructive command, so require a dispatch branch
// whose sole action is a page setter with an identifiable view.
export function htmlMenuRoutes(ast: Syntax) {
  const keys = new Map<AnyNode,string>()
  const defaults = new Map<AnyNode,AnyNode>()
  const member = (node:AnyNode) => node.type === 'MemberExpression' && property(node.property,node.computed)
  function dataset(node:AnyNode):string|undefined {
    if (node.type === 'MemberExpression' && member(node.object)==='dataset')
      return property(node.property,node.computed) ?? undefined
    if (node.type === 'Identifier') {
      const binding = ast.bindingAt(node,node.name)
      if (binding) return keys.get(binding)
    }
  }
  for (const node of ast.nodes) {
    if (node.type === 'VariableDeclarator' && node.init) {
      if (node.id.type === 'ObjectPattern' && member(node.init)==='dataset') {
        for (const field of node.id.properties) if (field.type === 'Property' && field.value.type==='Identifier') {
          const name = property(field.key,field.computed)
          if (name) keys.set(field.value,name)
        }
      } else if (node.id.type==='Identifier') {
        const key = dataset(node.init)
        if (key) keys.set(node.id,key)
      }
    }
    if (node.type==='FunctionDeclaration' && node.id && !node.params.length && node.body.body.length===1) {
      const result = node.body.body[0]
      if (result.type==='ReturnStatement' && result.argument?.type==='ObjectExpression')
        defaults.set(node.id,result.argument)
    }
  }
  const candidates = new Map<AnyNode,MenuRoute[]>()
  for (const node of ast.nodes) {
    if (node.type!=='IfStatement') continue
    const test = node.test.type==='LogicalExpression' && node.test.operator==='&&' ? node.test.left : node.test
    if (test.type!=='BinaryExpression' || !['===','=='].includes(test.operator)) continue
    const value = string(test.right) ?? string(test.left)
    const key = dataset(test.left) ?? dataset(test.right)
    const scope = ast.enclosing(node)
    if (!scope || !key || !value || !/^[\w-]+$/.test(key)) continue
    const branch = node.consequent
    const step = branch.type==='BlockStatement' && branch.body.length===1 ? branch.body[0] : branch
    const call = step.type==='ExpressionStatement' ? step.expression : step.type==='ReturnStatement' ? step.argument : undefined
    if (call?.type!=='CallExpression' || !call.arguments.length) continue
    const fn = call.callee.type==='Identifier' ? call.callee.name : member(call.callee)
    if (!fn || !/^(?:go|navigate|show|open|switch|set|change|render)(?:To)?(?:Page|Screen|View|Route)?$/i.test(fn)) continue
    let arg: AnyNode = call.arguments[0], home = false
    if (arg.type==='CallExpression' && arg.callee.type==='Identifier' && !arg.arguments.length) {
      const binding = ast.bindingAt(arg,arg.callee.name)
      const initial = binding && defaults.get(binding)
      if (!initial) continue
      arg=initial
      home=true
    }
    let view:AnyNode = arg
    if (arg.type==='ObjectExpression') {
      const field = arg.properties.find(p=>p.type==='Property' &&
        /^(?:page|screen|view|route)$/i.test(property(p.key,p.computed) ?? ''))
      if (!field || field.type!=='Property') continue
      view=field.value
    }
    const values = view.type==='ConditionalExpression' ? [string(view.consequent),string(view.alternate)] : [string(view)]
    const views=values.filter((v):v is string=>!!v)
    if (views.length!==values.length) continue
    const commands=candidates.get(scope) ?? []
    const route = {key,value,views,...(home && {home:true})}
    if (test !== node.test) guarded.set(route, node)
    commands.push(route)
    candidates.set(scope,commands)
  }
  return [...candidates.values()].filter(commands=>new Set(commands.flatMap(c=>c.views)).size>=2).flat()
}

// A guarded destination may disappear from the home screen while work is
// in progress. Read the same live lock before leaving a sibling. Never call
// the handler, getters or a guard expression to test whether it would run.
export function instrumentMenuGuards(source: string, ast: Syntax, menu: MenuRoute[]) {
  const write = routeSource(source, ast)
  for (const route of menu) {
    const node = guarded.get(route)
    if (!node || node.test.type !== 'LogicalExpression' || ast.parent(node)?.type !== 'BlockStatement' ||
      ast.script(node).attribute || ['globalThis','Symbol','Object'].some(name => ast.bindingAt(node, name))) continue
    const guard = node.test.right
    const negate = guard.type === 'UnaryExpression' && guard.operator === '!'
    let value = negate ? guard.argument : guard
    let read: string | undefined
    if (value.type === 'Identifier') {
      const id = ast.bindingAt(value, value.name)
      const variable = id && ast.parent(id)
      if (variable?.type !== 'VariableDeclarator' || variable.id !== id) continue
      if (ast.enclosing(id) !== ast.enclosing(node)) read = (negate ? '!' : '!!') + value.name
      else if (variable.init) value = variable.init
    }
    if (value.type === 'MemberExpression' && value.object.type === 'ThisExpression') {
      const key = property(value.property, value.computed)
      if (key) read = '{const d=this&&Object.getOwnPropertyDescriptor(this,' + JSON.stringify(key) +
        ');return !d||!("value" in d)||' + (negate ? '!' : '!!') + 'd.value}'
    }
    if (!read) continue
    const slot = JSON.stringify('guoling.menuGuard.' + route.key + ':' + route.value)
    const start = ast.script(node).offset + node.end
    const text = ';globalThis[Symbol.for(' + slot + ')]=()=>' + read + ';'
    write.patches.push({start, end:start, text:text.replaceAll('<','\\u003c')})
  }
  return write.apply() ?? source
}
