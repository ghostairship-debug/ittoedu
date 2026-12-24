import type { AnyNode } from 'acorn'
import { isFunction, property, string, type Syntax } from './programRouteSyntax'
import type { documentWrites } from './v2/documentWrites'

type Model = NonNullable<ReturnType<typeof documentWrites>>

function method(call: AnyNode, name: string) {
  if (call.type === 'CallExpression' && call.callee.type === 'MemberExpression' &&
    property(call.callee.property, call.callee.computed) === name) return call.callee.object
}

function listSelector(ast: Syntax, model: Model, expression: AnyNode) {
  let call = model.resolve(expression)
  if (call.type !== 'CallExpression' || call.arguments.length !== 1) return
  const selector = string(call.arguments[0])
  if (!selector) return
  // Trace a one-argument selector helper only when the parameter reaches
  // querySelectorAll unmodified. A helper producing a filtered subset is
  // not interchangeable with the whole list.
  let param: AnyNode | undefined
  if (call.callee.type === 'Identifier') {
    const fn = model.resolve(call.callee)
    if (!isFunction(fn) || fn.async || fn.generator || fn.params.length !== 1) return
    param = fn.params[0]
    const result = fn.body.type === 'BlockStatement' && fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement'
      ? fn.body.body[0].argument : fn.body
    if (!result) return
    call = result
  }
  const array = method(call, 'from')
  if (array?.type === 'Identifier' && array.name === 'Array' && !ast.bindingAt(array, array.name) &&
    call.type === 'CallExpression' && call.arguments.length === 1) call = call.arguments[0]
  const doc = method(call, 'querySelectorAll')
  if (doc?.type !== 'Identifier' || doc.name !== 'document' || ast.bindingAt(doc, doc.name) !== undefined ||
    call.type !== 'CallExpression' || call.arguments.length !== 1) return
  const arg = call.arguments[0]
  if (param && (arg.type !== 'Identifier' || ast.bindingAt(arg, arg.name) !== param)) return
  return selector
}

/** Find the shared caption writer for a set of DOM nodes. Only the loop
 * binding can link the lookup to the assignment, including in a handler
 * closed over one row. Changing the label must leave the row index live. */
export function repeatedWrites(ast: Syntax, model: Model) {
  const lists = new Map<AnyNode, string>()
  const writes: Array<{ selector: string; expression?: AnyNode }> = []
  for (const loop of ast.nodes) {
    if (loop.type === 'ForOfStatement' && loop.left.type === 'VariableDeclaration' && loop.left.kind === 'const') {
      const selector = listSelector(ast, model, loop.right)
      if (selector) lists.set(loop.left.declarations[0].id, selector)
    }
    if (loop.type !== 'CallExpression') continue
    const list = method(loop, 'forEach'), fn = loop.arguments[0]
    if (!list || !isFunction(fn) || fn.params[0]?.type !== 'Identifier') continue
    const selector = listSelector(ast, model, list)
    if (selector) lists.set(fn.params[0], selector)
  }
  for (const node of ast.nodes) {
    if (node.type !== 'AssignmentExpression' || node.left.type !== 'MemberExpression' || ast.script(node).attribute) continue
    const prop = property(node.left.property, node.left.computed)
    if (!prop || !['value', 'textContent', 'innerText', 'innerHTML'].includes(prop)) continue
    const target = model.resolve(node.left.object)
    if (prop === 'value') {
      const destination = model.destination(target)
      const part = destination?.target.part
      if (part?.tag === 'output' && part.id) {
        writes.push({ selector: '#' + part.id,
          expression: !destination?.possible && node.operator === '=' ? node.right : undefined })
        continue
      }
    }
    const scope = method(target, 'querySelector')
    const owner = scope ?? target
    if (owner.type !== 'Identifier') continue
    const id = ast.bindingAt(owner, owner.name), selector = id && lists.get(id)
    if (!selector) continue
    const leaf = scope && target.type === 'CallExpression' && string(target.arguments[0])
    if (scope && !leaf) continue
    if (prop === 'value' && !/^output(?:[.#]|$)/i.test(leaf || selector)) continue
    writes.push({ selector: leaf ? selector + ' > ' + leaf : selector,
      expression: node.operator === '=' && prop !== 'innerHTML' ? node.right : undefined })
  }
  return writes
}

// A function returning an object can connect both an options record and a
// list of generated messages to the renderer. Keep lexical identities across
// that boundary. Do not pick among multiple returns or execute page code.
function objectField(ast: Syntax, model: Model, source: AnyNode, name: string) {
  let node = model.resolve(source)
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
    const id = ast.bindingAt(node.callee, node.callee.name)
    const fn = id && ast.parent(id)
    if (!fn || !isFunction(fn)) return
    if (fn.body.type === 'BlockStatement') {
      const returns = ast.nodes.filter(n => n.type === 'ReturnStatement' && ast.enclosing(n) === fn)
      if (returns.length !== 1 || returns[0].type !== 'ReturnStatement' || !returns[0].argument) return
      node = model.resolve(returns[0].argument)
    } else node = fn.body
  }
  if (node.type !== 'ObjectExpression') return
  let result: AnyNode | undefined
  for (const prop of node.properties) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init') return
    if (property(prop.key, false) !== name) continue
    if (result) return
    result = prop.value
  }
  return result
}

function wrapped(node: AnyNode) {
  if (node.type !== 'TemplateLiteral' || node.expressions.length !== 1) return
  const tag = /^\s*<([a-z][\w-]*)>\s*$/i.exec(node.quasis[0].value.cooked ?? '')?.[1]
  if (tag && node.quasis[1].value.cooked?.trim() === '</' + tag + '>')
    return { tag: tag.toLowerCase(), inner: node.expressions[0] }
}

// Follow an array through map(...).join('') into an innerHTML list. A
// transformed item or a second possible producer is not a text address.
export function listItems(ast: Syntax, model: Model, expression: AnyNode) {
  const parent = wrapped(expression)
  if (!parent) return
  const mapped = method(parent.inner, 'join')
  if (parent.inner.type !== 'CallExpression' || string(parent.inner.arguments[0]) !== '' ||
      mapped?.type !== 'CallExpression') return
  const array = method(mapped, 'map'), callback = mapped.arguments[0]
  if (!array || callback?.type !== 'ArrowFunctionExpression' || callback.params[0]?.type !== 'Identifier') return
  const child = wrapped(callback.body)
  if (child?.inner.type !== 'Identifier' || ast.bindingAt(child.inner, child.inner.name) !== callback.params[0]) return
  const key = array.type === 'MemberExpression' && property(array.property, array.computed)
  const variable = key && array.type === 'MemberExpression' ? objectField(ast, model, array.object, key) : array
  const ref = variable && ast.ref(variable)
  if (!ref) return
  const values: AnyNode[] = []
  for (const node of ast.nodes) {
    if (node.type !== 'CallExpression') continue
    const items = method(node, 'push')
    if (items && ast.ref(items) === ref) values.push(...node.arguments)
  }
  if (values.length) return { path: parent.tag + ' > ' + child.tag, values }
}

type Fn = Extract<AnyNode, { type: 'FunctionDeclaration' }>
type Call = Extract<AnyNode, { type: 'CallExpression' }>

function globalObject(ast: Syntax, object: AnyNode) {
  const global = (n?: AnyNode) => n?.type === 'Identifier' && ['window', 'globalThis', 'self'].includes(n.name) &&
    ast.bindingAt(n, n.name) === undefined
  if (global(object)) return true
  if (object.type !== 'Identifier') return false
  const id = ast.bindingAt(object, object.name), fn = id && ast.parent(id)
  if (!id || !fn || !isFunction(fn) || id.type !== 'Identifier') return false
  const call = ast.parent(fn)
  return call?.type === 'CallExpression' && call.callee === fn && global(call.arguments[fn.params.indexOf(id)])
}

function invocations(ast: Syntax, fn: Fn) {
  const names = new Set<string>()
  // An inline library can publish a factory onto the global object.
  for (const n of ast.nodes) {
    if (n.type !== 'AssignmentExpression' || n.operator !== '=' || n.left.type !== 'MemberExpression' ||
      n.right.type !== 'Identifier' || ast.bindingAt(n.right, n.right.name) !== fn.id ||
      !globalObject(ast, n.left.object)) continue
    const name = property(n.left.property, n.left.computed)
    if (name) names.add(name)
  }
  return ast.nodes.filter((n): n is Call => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier') return false
    const id = ast.bindingAt(n.callee, n.callee.name)
    return id === fn.id || id === undefined && names.has(n.callee.name)
  })
}

// Resolve a local copy back to a factory's options parameter. A single
// assignment through an initializer or a setter is common in widgets.
function optionParameter(ast: Syntax, model: Model, expr: AnyNode, owner: Fn) {
  const seen = new Set<AnyNode>()
  let node = model.resolve(expr)
  while (!seen.has(node)) {
    seen.add(node)
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'structuredClone' &&
      ast.bindingAt(node, 'structuredClone') === undefined && node.arguments.length === 1) {
      node = model.resolve(node.arguments[0])
      continue
    }
    if (node.type !== 'Identifier') return
    const id = ast.bindingAt(node, node.name)
    if (id?.type !== 'Identifier') return
    const parent = ast.parent(id)
    if (parent?.type === 'FunctionDeclaration') {
      const index = parent.params.indexOf(id)
      if (index < 0) return
      if (parent === owner) return index
      const calls = invocations(ast, parent)
      if (calls.length !== 1 || !calls[0].arguments[index]) return
      node = model.resolve(calls[0].arguments[index])
    } else {
      if (parent?.type !== 'VariableDeclarator' || parent.init) return
      const key = ast.ref(node)
      const assignments = ast.nodes.filter(n => n.type === 'AssignmentExpression' && ast.ref(n.left) === key)
      if (!key || assignments.length !== 1 || assignments[0].type !== 'AssignmentExpression' || assignments[0].operator !== '=') return
      node = model.resolve(assignments[0].right)
    }
  }
}

/** A label preceding a formatted readout can come from an options object.
 * Follow the factory call for the selected host, including the option's
 * own binding. Equal text in an unrelated object cannot identify a field. */
export function optionLabels(ast: Syntax, model: Model) {
  const labels: Array<{ selector: string; literal: AnyNode; text: string; separator: string }> = []
  for (const node of ast.nodes) {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression' ||
      !['textContent','innerText'].includes(property(node.left.property, node.left.computed) ?? '') || ast.script(node).attribute) continue
    const target = model.resolve(node.left.object)
    const element = method(target, 'querySelector')
    if (element?.type !== 'Identifier' || target.type !== 'CallExpression') continue
    const selector = string(target.arguments[0])
    const host = ast.bindingAt(element, element.name), factory = host && ast.parent(host)
    if (!selector || host?.type !== 'Identifier' || factory?.type !== 'FunctionDeclaration' || !factory.id) continue
    const hostIndex = factory.params.indexOf(host)
    if (hostIndex < 0) continue
    let term: AnyNode = node.right, separator: string | undefined
    while (term.type === 'BinaryExpression' && term.operator === '+') {
      separator = string(term.right) ?? undefined
      term = term.left
    }
    if (term.type === 'LogicalExpression' && (term.operator === '||' || term.operator === '??')) term = term.left
    if (!separator || term.type !== 'MemberExpression') continue
    const key = property(term.property, term.computed)
    const index = optionParameter(ast, model, term.object, factory)
    if (!key || index == null) continue
    for (const call of invocations(ast, factory)) {
      if (!call.arguments[hostIndex] || !call.arguments[index]) continue
      const destination = model.destination(model.resolve(call.arguments[hostIndex]))
      if (!destination?.target.part.id || destination.possible) continue
      const literal = objectField(ast, model, call.arguments[index], key)
      const text = string(literal)
      if (literal && text) labels.push({ selector: '#' + destination.target.part.id + ' > ' + selector, literal, text, separator })
    }
  }
  return labels
}
