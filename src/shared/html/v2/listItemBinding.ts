import { parse } from '@babel/parser'
import type { AnyNode, CallExpression, Identifier, TemplateLiteral } from 'acorn'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { scanHtmlSource } from '../htmlSourceScanner'
import { isFunction, property, scripts, string, syntax, type Syntax } from '../programRouteSyntax'

export type ListSource = { id: string; version: string | number; kind: 'html' | 'jsx' | 'tsx'; source: string }
export type ListSelection = { array: string; key: string | number }
type ListHit = { host: string; tag: string; attribute: string; key: string; textIndex?: number }
type Change = { from: string; to: string }
export type ListItemEdit = { text?: Change; style?: Record<string, Change> }
type Location = { start: number; end: number }
type Rejection = { status: 'rejected'; level: 'L3'; reason: string; location?: Location }
type Binding = {
  status: 'bound'
  level: 'L2'
  keyField: string
  locations: (Location & { field: string })[]
  apply(current: ListSource): Rejection | { status: 'applied'; level: 'L2'; source: string }
}

function reject(reason: string, location?: Location): Rejection {
  return { status: 'rejected', level: 'L3', reason, location }
}

// Babel's ESTree plugin shares the JS nodes with Acorn. Only TS wrappers and
// the JSX boundary need additional shapes.
function unwrap(node: AnyNode): AnyNode {
  while (['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(node.type))
    node = (node as { expression: AnyNode }).expression
  return node
}

function parseDocument({ kind, source }: ListSource) {
  if (kind === 'html') {
    const { inputs } = scripts(source)
    return syntax(inputs.filter(input => !input.attribute))
  }
  const { program } = parse(source, { sourceType: 'unambiguous', attachComment: false,
    plugins: ['estree', 'typescript', 'jsx'] })
  return syntax([{ root: program as unknown as AnyNode, code: source, offset: 0, module: true }])
}

function fields(object: AnyNode) {
  if (object.type !== 'ObjectExpression') return
  const result = new Map<string, AnyNode>()
  for (const prop of object.properties) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.method) return
    const name = property(prop.key, false)
    if (!name || result.has(name)) return
    result.set(name, unwrap(prop.value))
  }
  return result
}

function references(ast: Syntax, id: Identifier) {
  return ast.nodes.filter(node => {
    if (node === id || node.type !== 'Identifier' || node.name !== id.name) return false
    const parent = ast.parent(node)
    if (parent?.type === 'ExportSpecifier' && parent.local !== node ||
        parent?.type === 'MemberExpression' && !parent.computed && parent.property === node ||
        parent?.type === 'Property' && !parent.computed && parent.key === node && !parent.shorthand) return false
    return ast.bindingAt(node, id.name) === id
  })
}

function declares(pattern: AnyNode, name: string): boolean {
  switch (pattern.type) {
    case 'Identifier': return pattern.name === name
    case 'AssignmentPattern': return declares(pattern.left, name)
    case 'RestElement': return declares(pattern.argument, name)
    case 'ArrayPattern': return pattern.elements.some(item => item && declares(item, name))
    case 'ObjectPattern': return pattern.properties.some(prop =>
      declares(prop.type === 'Property' ? prop.value : prop, name))
    default: return false
  }
}

// The shared scope index records a block's var in the block, although its
// bindings (including nested patterns) shadow outer names in the whole function.
function shadowedByVar(ast: Syntax, use: AnyNode, name: string) {
  return ast.nodes.some(node => {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'var' ||
        !node.declarations.some(d => declares(d.id, name))) return false
    const scope = ast.enclosing(node)
    return scope && ast.script(scope) === ast.script(use) && scope.start <= use.start && use.end <= scope.end
  })
}

// A const can still be mutated through other references. Follow a single
// consumption chain, including named intermediate arrays and joined markup.
function consumer(ast: Syntax, value: AnyNode): AnyNode | undefined {
  const parent = ast.parent(value)
  if (parent && unwrap(parent) === value) return consumer(ast, parent)
  if (parent?.type !== 'VariableDeclarator' || parent.init !== value) return value
  const declaration = ast.parent(parent)
  if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const' || parent.id.type !== 'Identifier') return
  const id = parent.id
  const uses = references(ast, id)
  if (uses.length !== 1) return
  const [use] = uses
  if (shadowedByVar(ast, use, id.name)) return
  return consumer(ast, use)
}

function method(ast: Syntax, receiver: AnyNode, name: string) {
  const member = ast.parent(receiver)
  if (member?.type !== 'MemberExpression' || member.object !== receiver || member.computed ||
      member.property.type !== 'Identifier' || member.property.name !== name) return
  const call = ast.parent(member)
  if (call?.type === 'CallExpression' && call.callee === member) return call
}

// Only permutations preserve row identity. A comparator may read fields,
// never assign to them or pass a row to arbitrary code.
function comparator(node: AnyNode) {
  if (node.type !== 'ArrowFunctionExpression' && node.type !== 'FunctionExpression') return false
  const params = node.params
  const read = (expr: AnyNode): boolean => {
    if (expr.type === 'Literal') return true
    if (expr.type === 'MemberExpression' && !expr.computed && expr.object.type === 'Identifier') {
      const name = expr.object.name
      return params.some(p => p.type === 'Identifier' && p.name === name)
    }
    if (expr.type === 'BinaryExpression' || expr.type === 'LogicalExpression') return read(expr.left) && read(expr.right)
    if (expr.type === 'ConditionalExpression') return read(expr.test) && read(expr.consequent) && read(expr.alternate)
    if (expr.type === 'UnaryExpression' && expr.operator !== 'delete') return read(expr.argument)
    return expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression' && !expr.callee.computed &&
      expr.callee.property.type === 'Identifier' && expr.callee.property.name === 'localeCompare' &&
      read(expr.callee.object) && expr.arguments.every(read)
  }
  const body = returned(node.body)
  return params.every(p => p.type === 'Identifier') && !!body && read(body)
}

function renderingMap(ast: Syntax, array: AnyNode): CallExpression | undefined {
  const use = consumer(ast, array)
  if (!use) return
  const spread = ast.parent(use)
  if (spread?.type === 'SpreadElement') {
    const copy = ast.parent(spread)
    if (copy?.type === 'ArrayExpression' && copy.elements.length === 1) return renderingMap(ast, copy)
    return
  }
  const reverse = method(ast, use, 'reverse') ?? method(ast, use, 'toReversed')
  if (reverse && !reverse.arguments.length) return renderingMap(ast, reverse)
  const sort = method(ast, use, 'sort')
  if (sort && (!sort.arguments.length || sort.arguments.length === 1 && comparator(sort.arguments[0])))
    return renderingMap(ast, sort)
  return method(ast, use, 'map')
}

function returned(body: AnyNode) {
  if (body.type !== 'BlockStatement') return unwrap(body)
  const [only] = body.body
  if (body.body.length === 1 && only.type === 'ReturnStatement' && only.argument) return unwrap(only.argument)
}

// Only static lookups by distinct IDs prove that two page writes are disjoint.
// A fresh element (e.g. the row built inside map) is not a page lookup.
function container(ast: Syntax, receiver: AnyNode): { id?: string; fresh?: boolean; tag?: string } | undefined {
  const seen = new Set<AnyNode>()
  while (receiver.type === 'Identifier') {
    const id = ast.bindingAt(receiver, receiver.name)
    if (!id || seen.has(id) || shadowedByVar(ast, receiver, receiver.name)) return
    seen.add(id)
    const decl = ast.parent(id)
    if (decl?.type !== 'VariableDeclarator' || decl.id !== id || !decl.init) return
    const parent = ast.parent(decl)
    if (parent?.type !== 'VariableDeclaration' || parent.kind !== 'const') return
    receiver = decl.init
  }
  if (receiver.type !== 'CallExpression' || receiver.callee.type !== 'MemberExpression') return
  const { object, property: prop, computed } = receiver.callee
  if (object.type !== 'Identifier' || object.name !== 'document' ||
      ast.bindingAt(object, object.name) !== undefined || shadowedByVar(ast, object, object.name)) return
  const name = property(prop, computed)
  if (name === 'createElement') return { fresh: true, tag: string(receiver.arguments[0])?.toLowerCase() }
  const selector = string(receiver.arguments[0])
  if (!selector) return
  if (name === 'getElementById') return { id: selector }
  if (name === 'querySelector') return { id: /^#([\w-]+)$/.exec(selector.trim())?.[1] }
}

const nodeWriters = ['append', 'prepend', 'replaceChildren']
const contentProperties = new Set(['innerHTML', 'outerHTML', 'textContent', 'innerText'])
const contentMethods = new Set([...nodeWriters, 'appendChild', 'replaceChild', 'removeChild',
  'replaceWith', 'remove', 'insertAdjacentHTML'])

// Only allow newly created images appended at the end of the body.
// A prepended node can take over #list and an appended script can rewrite it.
function appendsImagesOutsideList(ast: Syntax, source: string, id: string, call: CallExpression) {
  if (call.callee.type !== 'MemberExpression') return false
  const body = call.callee.object
  if (body.type !== 'MemberExpression' || property(body.property, body.computed) !== 'body' ||
      body.object.type !== 'Identifier' || body.object.name !== 'document' ||
      ast.bindingAt(body.object, 'document') || shadowedByVar(ast, body.object, 'document') ||
      !call.arguments.every(arg => container(ast, arg)?.tag === 'img')) return false
  const matches = scanHtmlSource(source).tokens.filter(token => token.kind === 'start-tag' &&
    token.attributes?.some(attr => attr.name === 'id' && attr.decodedValue === id))
  return matches.length === 1 && matches[0].name !== 'body'
}

function uniqueHtmlWrite(ast: Syntax, source: string, sink: AnyNode, receiver: AnyNode) {
  const target = container(ast, receiver)
  if (!target || target.fresh) return false
  const disjoint = (other: ReturnType<typeof container>) =>
    other?.fresh || target.id && other?.id && target.id !== other.id
  for (const node of ast.nodes) {
    if (node === sink) continue
    // Every lookup that could select this container must lead only to the
    // sink receiver, directly or through single-use constants.
    if (node.type === 'CallExpression') {
      const lookup = container(ast, node)
      if (lookup && !disjoint(lookup) && consumer(ast, node) !== receiver) return false
    }
    const assignment = node.type === 'AssignmentExpression'
    const member = assignment ? node.left : node.type === 'CallExpression' ? node.callee : null
    if (member?.type !== 'MemberExpression') continue
    const name = property(member.property, member.computed)
    // Include non-map overwrites, compound assignments and unknown computed writes.
    if (name != null && !(assignment ? contentProperties : contentMethods).has(name)) continue
    if (target.id && node.type === 'CallExpression' && (name === 'append' || name === 'appendChild') &&
        appendsImagesOutsideList(ast, source, target.id, node)) continue
    if (!disjoint(container(ast, member.object))) return false
  }
  return true
}

function htmlSink(ast: Syntax, source: string, map: CallExpression, markup: boolean, host?: string) {
  const matches = (receiver: AnyNode) => !host || container(ast, receiver)?.id === host
  const use = consumer(ast, map)
  if (!use) return false
  if (markup) {
    const join = method(ast, use, 'join')
    if (!join || join.arguments.length !== 1 || string(join.arguments[0]) !== '') return false
    const html = consumer(ast, join)
    if (!html) return false
    const sink = ast.parent(html)
    return sink?.type === 'AssignmentExpression' && sink.operator === '=' && sink.right === html &&
      sink.left.type === 'MemberExpression' && property(sink.left.property, sink.left.computed) === 'innerHTML' &&
      matches(sink.left.object) && uniqueHtmlWrite(ast, source, sink, sink.left.object)
  }
  const spread = ast.parent(use)
  if (spread?.type !== 'SpreadElement') return false
  const sink = ast.parent(spread)
  return sink?.type === 'CallExpression' && sink.arguments.length === 1 && sink.callee.type === 'MemberExpression' &&
    nodeWriters.includes(property(sink.callee.property, sink.callee.computed) ?? '') &&
    matches(sink.callee.object) && uniqueHtmlWrite(ast, source, sink, sink.callee.object)
}

// A slot denotes a rendered property, not a source field. Missing, repeated
// or computed expressions cannot grant a write to that slot.
type Slots = Map<string, AnyNode | undefined>
const styleSlot = (name: string) => 'style.' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
const businessKey = /^(id|key|code|slug|uuid)$/i

function put(slots: Slots, name: string, expression?: AnyNode) {
  slots.set(name, slots.has(name) ? undefined : expression)
}

type JsxElement = {
  type: 'JSXElement'
  openingElement: {
    name: { type: string; name: string }
    attributes: { type: string; name: { name: string }; value?: { expression?: AnyNode } }[]
  }
  children: { type: string; expression?: AnyNode }[]
}

function hostElement(node: AnyNode) {
  const element = node as unknown as JsxElement
  if (element.type !== 'JSXElement') return
  const { name } = element.openingElement
  if (name.type === 'JSXIdentifier' && /^[a-z][a-zA-Z0-9]*$/.test(name.name)) return element
}

function exportedComponent(ast: Syntax, fn: AnyNode) {
  let parent = ast.parent(fn)
  let id = fn.type === 'FunctionDeclaration' ? fn.id : undefined
  if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && parent.init === fn) {
    id = parent.id
    const declaration = ast.parent(parent)
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') return false
    parent = ast.parent(declaration)
  }
  if (id && ast.bindingAt(id, id.name) !== id) return false
  const refs = id ? references(ast, id) : []
  if (!refs.length) return parent?.type === 'ExportNamedDeclaration' || parent?.type === 'ExportDefaultDeclaration'
  return refs.every(ref => {
    const owner = ast.parent(ref)
    return owner?.type === 'ExportDefaultDeclaration' || owner?.type === 'ExportSpecifier' && owner.local === ref
  })
}

// Follow the result itself through single-use constants and native children.
// A prop, another call (including cloneElement), a second use or a dead tree
// breaks this path even if the original map returned perfectly keyed rows.
function jsxSink(ast: Syntax, value: AnyNode): boolean {
  const use = consumer(ast, value)
  const parent = use && ast.parent(use)
  if (!parent) return false
  if (['JSXExpressionContainer', 'JSXFragment'].includes(parent.type) || hostElement(parent))
    return jsxSink(ast, parent)
  if (parent.type === 'ArrowFunctionExpression' && parent.body === use) return exportedComponent(ast, parent)
  if (parent.type !== 'ReturnStatement' || parent.argument !== use) return false
  const block = ast.parent(parent)
  if (block?.type !== 'BlockStatement' || block.body.at(-1) !== parent) return false
  const fn = ast.parent(block)
  return isFunction(fn) && fn.body === block && exportedComponent(ast, fn) &&
    !ast.nodes.some(node => node !== parent && node.type === 'ReturnStatement' && ast.enclosing(node) === fn)
}

function jsxSlots(node: AnyNode) {
  const element = hostElement(node)
  if (!element) return
  const slots: Slots = new Map()
  const { attributes } = element.openingElement
  if (attributes.some(attr => attr.type !== 'JSXAttribute')) return
  const uniqueStyle = attributes.filter(attr => attr.name.name === 'style').length === 1
  for (const attr of attributes) {
    const expression = attr.value?.expression
    if (attr.name.name === 'key') put(slots, 'key', expression)
    if (uniqueStyle && attr.name.name === 'style' && expression) {
      for (const [name, value] of fields(unwrap(expression)) ?? []) put(slots, styleSlot(name), value)
    }
  }
  for (const child of element.children) {
    if (child.type === 'JSXExpressionContainer') put(slots, 'text', child.expression)
  }
  return slots
}

function dataKey(slots: Slots, name: string, value?: AnyNode) {
  if (businessKey.test(name)) put(slots, 'key', value)
}

const templateStyle = /^(?:color|background-color|border-color|font-size|font-weight|font-style|line-height|text-align|text-decoration|opacity|width|height)$/
const unsafeStyleValue = /[<>"'&;\0]/

function templateSlots(node: TemplateLiteral, indexRefs: AnyNode[], styleValues: AnyNode[], hit?: ListHit) {
  // Substitute inert tokens only in memory. Parse the resulting element so
  // a comment, adjacent tag or unrelated attribute cannot supply its key.
  const expressions = new Map<string, AnyNode>()
  let markup = ''
  for (const [i, quasi] of node.quasis.entries()) {
    if (quasi.value.cooked == null || quasi.value.cooked.includes('\uE000')) return
    markup += quasi.value.cooked
    if (i < node.expressions.length) {
      const token = '\uE000' + i + '\uE001'
      expressions.set(token, node.expressions[i])
      markup += token
    }
  }
  const tags = scanHtmlSource(markup).tokens.filter(token => token.kind === 'start-tag')
  if (tags.some((tag, i) => tag.attributes?.some(attr =>
    attr.decodedValue?.includes('\uE000') && (i !== 0 || !attr.quote)))) return
  let invalid = false
  const fragment = parseFragment(markup, { onParseError: () => { invalid = true } })
  const roots = fragment.childNodes.filter(n => !('value' in n) || n.value.trim())
  const [root] = roots
  if (invalid || roots.length !== 1 || !('tagName' in root)) return
  if (hit && root.tagName !== hit.tag) return
  const slots: Slots = new Map()
  for (const { name, value } of root.attrs) {
    if (name.startsWith('data-') && businessKey.test(name.slice(5))) {
      if (hit && name !== 'data-' + hit.attribute) return
      if (value.includes('\uE000') && !expressions.has(value)) return
      put(slots, 'key', expressions.get(value))
    } else if (name === 'style') {
      for (const declaration of value.split(';')) {
        const colon = declaration.indexOf(':')
        const css = declaration.slice(0, colon).trim().toLowerCase()
        const expression = expressions.get(declaration.slice(colon + 1).trim())
        if (declaration.includes('\uE000')) {
          if (!templateStyle.test(css) || !expression) return
          styleValues.push(expression)
        }
        if (colon >= 0) put(slots, styleSlot(css), expression)
      }
    } else if (value.includes('\uE000')) {
      // A lone map index is numeric and cannot close the attribute quote.
      if (name !== 'data-index' || indexRefs.length !== 1 || expressions.get(value) !== indexRefs[0]) return
    }
  }
  let textIndex = 0
  function textOf(element: DefaultTreeAdapterTypes.Element): boolean {
    // parse5 reports duplicate attributes before discarding them. A placeholder
    // in a name is legal to the parser but could inject a whole attribute.
    if (element.tagName.includes('\uE000') || element.attrs.some(({ name }) => name.includes('\uE000'))) return false
    if (element !== root && element.attrs.some(({ name }) =>
      name === 'id' || name.startsWith('data-') && businessKey.test(name.slice(5)))) return false
    for (const child of element.childNodes) {
      if ('tagName' in child && !textOf(child)) return false
      if ('value' in child && child.value.trim()) {
        if (child.value.includes('\uE000')) {
          put(slots, 'text', !hit || hit.textIndex === textIndex ? expressions.get(child.value.trim()) : undefined)
        }
        textIndex++
      }
    }
    return true
  }
  if (textOf(root)) return slots
}

function domSlots(ast: Syntax, body: AnyNode, hit?: ListHit) {
  if (body.type !== 'BlockStatement') return
  const [first] = body.body, last = body.body.at(-1)
  if (first?.type !== 'VariableDeclaration' || first.kind !== 'const' || first.declarations.length !== 1 ||
      last?.type !== 'ReturnStatement' || !last.argument) return
  const { id, init } = first.declarations[0]
  if (id.type !== 'Identifier' || !ast.ref(id) || ast.ref(last.argument) !== ast.ref(id) ||
      init?.type !== 'CallExpression' || init.callee.type !== 'MemberExpression' ||
      init.callee.object.type !== 'Identifier' || init.callee.object.name !== 'document' ||
      property(init.callee.property, init.callee.computed) !== 'createElement' || !string(init.arguments[0])) return
  if (hit && string(init.arguments[0])?.toLowerCase() !== hit.tag) return
  const slots: Slots = new Map()
  for (const statement of body.body.slice(1, -1)) {
    if (statement.type !== 'ExpressionStatement') return
    const expr = statement.expression
    if (expr.type !== 'AssignmentExpression' || expr.operator !== '=' || expr.left.type !== 'MemberExpression') return
    const { object, property: prop, computed } = expr.left
    const name = property(prop, computed)
    if (!name) return
    if (ast.ref(object) === ast.ref(id) && name === 'textContent') put(slots, 'text', !hit || hit.textIndex === 0 ? expr.right : undefined)
    else if (object.type === 'MemberExpression' && ast.ref(object.object) === ast.ref(id)) {
      const group = property(object.property, object.computed)
      if (group === 'dataset') {
        if (hit && businessKey.test(name) && name !== hit.attribute) return
        dataKey(slots, name, expr.right)
      }
      else if (group === 'style') put(slots, styleSlot(name), expr.right)
      else return
    } else return
  }
  return slots
}

function location(ast: Syntax, node: AnyNode) {
  const { offset } = ast.script(node)
  return { start: offset + node.start, end: offset + node.end }
}

function directField(ast: Syntax, item: Identifier, expression?: AnyNode) {
  const node = expression && unwrap(expression)
  if (node?.type === 'MemberExpression' && node.object.type === 'Identifier' &&
      ast.bindingAt(node.object, node.object.name) === item) return property(node.property, node.computed)
}

function locateRow(ast: Syntax, { kind, source }: ListSource, selection: ListSelection, hit?: ListHit) {
  const arrays = ast.nodes.flatMap(node =>
    node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.id.name === selection.array &&
    node.init && unwrap(node.init).type === 'ArrayExpression' ? [unwrap(node.init)] : [])
  const [array] = arrays
  if (arrays.length !== 1 || array.type !== 'ArrayExpression') return reject('无法唯一确定源数组字面量。')
  const map = renderingMap(ast, array)
  if (!map) return reject('无法证明源数组到 map 的唯一只读绑定或保留对象的排序。', location(ast, array))
  const at = location(ast, map)
  const callback = map.arguments[0]
  if (!callback || callback.type !== 'ArrowFunctionExpression' && callback.type !== 'FunctionExpression' ||
      callback.async || callback.generator) return reject('无法定位同步 map 回调。', at)
  const [item, index] = callback.params
  if (item?.type !== 'Identifier' || callback.params.length > 2) return reject('无法确定列表项参数。', at)
  const indexRefs = index?.type === 'Identifier' ? references(ast, index) : []
  if (index && (index.type !== 'Identifier' || indexRefs.some(ref => {
    const use = ast.parent(ref)
    return use?.type === 'MemberExpression' && use.computed && use.property === ref ||
      use?.type === 'CallExpression' && use.callee.type === 'MemberExpression' &&
      property(use.callee.property, use.callee.computed) === 'at'
  }))) return reject('渲染依赖下标或平行数组，不能按位置写回。', at)
  // One literal may feed both text and a style, or several style properties.
  // Editing just one of them would also change the others.
  const used = new Set<string>(), shared = new Set<string>()
  for (const ref of references(ast, item)) {
    const member = ast.parent(ref)
    if (member?.type !== 'MemberExpression' || member.object !== ref) return reject('列表项另有引用。', at)
    const field = directField(ast, item, member)
    if (field) {
      if (used.has(field)) shared.add(field)
      used.add(field)
    }
    const use = ast.parent(member)
    if (use?.type === 'AssignmentExpression' && use.left === member || use?.type === 'UpdateExpression' ||
        use?.type === 'UnaryExpression' && use.operator === 'delete') return reject('渲染期间修改了列表项。', at)
  }
  const result = returned(callback.body)
  const template = result?.type === 'TemplateLiteral'
  if (kind === 'html' && !htmlSink(ast, source, map, template, hit?.host)) return reject('无法确认 map 结果是容器的唯一写入。', at)
  if (kind !== 'html' && !jsxSink(ast, map)) return reject('无法确认 map 结果直接进入导出组件的返回树。', at)
  const styleValues: AnyNode[] = []
  const slots = kind !== 'html' ? result && jsxSlots(result)
    : template ? templateSlots(result, indexRefs, styleValues, hit) : domSlots(ast, callback.body, hit)
  if (!slots) return reject('无法确定同一返回元素上的渲染绑定。', at)
  const keyField = directField(ast, item, slots.get('key'))
  if (!keyField || !businessKey.test(keyField)) return reject('未绑定稳定业务主键，不能用下标替代。', at)

  // Both HTML attributes and React keys coerce numbers to strings. Check
  // the full set, including collisions outside the selected row.
  const keys = new Set<string>()
  const styleFields = styleValues.map(expr => directField(ast, item, expr))
  let selected: Map<string, AnyNode> | undefined
  for (const row of array.elements) {
    const values = row && fields(unwrap(row))
    const key = values?.get(keyField)
    if (!values || key?.type !== 'Literal' || typeof key.value !== 'string' && typeof key.value !== 'number' ||
        !String(key.value).trim()) return reject('主键缺失、非字面量或属性可能被覆盖。', at)
    const value = String(key.value)
    if (template && /[\s"'&<>\0]/.test(value)) return reject('模板主键可能在 HTML 属性解析时改变。', at)
    for (const field of styleFields) {
      const literal = field && values.get(field)
      if (!literal || literal.type !== 'Literal' || unsafeStyleValue.test(String(literal.value)))
        return reject('模板样式不是可直接拼接的安全字面量。', at)
    }
    if (keys.has(value)) return reject('数组中的业务主键不唯一。', at)
    keys.add(value)
    if (value === String(selection.key)) selected = values
  }
  if (!selected) return reject('当前数组没有该业务主键。', at)
  return { status: 'found' as const, array, map, at, item, template, slots, keyField, selected, keys, shared }
}

/** Resolve the actual rendered container and key before offering any edit.
 * Only a direct map preserves the displayed order for a source row swap. */
export function pickListItem(source: string, hit: ListHit) {
  if (!hit.host || !hit.key) return
  let ast: Syntax
  const document: ListSource = { id: hit.host, version: source, source, kind: 'html' }
  try { ast = parseDocument(document) }
  catch { return }
  const matches = ast.nodes.flatMap(node => {
    if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || !node.init ||
        unwrap(node.init).type !== 'ArrayExpression') return []
    const selection = { array: node.id.name, key: hit.key }
    const row = locateRow(ast, document, selection, hit)
    return row.status === 'found' ? [{ selection, row }] : []
  })
  if (matches.length !== 1) return
  const { selection, row } = matches[0]
  const fields = new Map<string, Location & { value: string }>()
  for (const [slot, expression] of row.slots) {
    const name = directField(ast, row.item, expression)
    if (!name || name === row.keyField || row.shared.has(name)) continue
    const literal = row.selected.get(name)
    if (literal?.type === 'Literal' && typeof literal.value === 'string')
      fields.set(slot, { ...location(ast, literal), value: literal.value })
  }
  const index = [...row.keys].indexOf(hit.key)
  const span = location(ast, row.array.elements[index]!)
  const keyNode = row.selected.get(row.keyField)!
  const numeric = keyNode.type === 'Literal' && typeof keyNode.value === 'number'
  // Only clone authored scalar data. Copying an expression could run an
  // initializer twice. Keep the original literal spelling of every other field.
  const plain = [...row.selected.values()].every(n => n.type === 'Literal' &&
    (n.value === null || ['string', 'boolean', 'number'].includes(typeof n.value)))
  function duplicate(key: string) {
    if (!plain || !key.trim() || row.keys.has(key) || /[\s"'&<>\0]/.test(key)) return
    if (numeric && (!Number.isSafeInteger(Number(key)) || String(Number(key)) !== key || Number(key) < 0)) return
    const range = location(ast, keyNode)
    const copy = source.slice(span.start, range.start) + (numeric ? key : JSON.stringify(key)) + source.slice(range.end, span.end)
    const indent = /\r?\n[\t ]*$/.exec(source.slice(0, span.start))?.[0] ?? ' '
    return source.slice(0, span.end) + ',' + indent + copy + source.slice(span.end)
  }
  const receiver = consumer(ast, row.array)
  const inOrder = receiver && method(ast, receiver, 'map') === row.map
  function swap(step: 1 | -1) {
    const other = row.array.elements[index + step]
    if (!inOrder || !other) return
    const a = location(ast, row.array.elements[Math.min(index, index + step)]!)
    const b = location(ast, row.array.elements[Math.max(index, index + step)]!)
    return () => source.slice(0, a.start) + source.slice(b.start, b.end) + source.slice(a.end, b.start)
      + source.slice(a.start, a.end) + source.slice(b.end)
  }
  return { selection, fields, up: swap(-1), down: swap(1), span, numeric, keys: [...row.keys], duplicate: plain ? duplicate : undefined }
}

/** Bind an observed row and its requested text/style changes to a single
 * snapshot. Old values check the selected fields; they never select a row.
 * Rebind by business key after reorder. No AST or offsets enter the document. */
export function bindListItem(document: ListSource, selection: ListSelection, edit: ListItemEdit): Binding | Rejection {
  const { id, source, kind, version } = document
  if (!id || version == null) return reject('缺少来源或版本。')
  let ast: Syntax
  try {
    ast = parseDocument(document)
  } catch {
    return reject('无法解析当前源码。')
  }
  const row = locateRow(ast, document, selection)
  if (row.status === 'rejected') return row
  const { at, item, template, slots, keyField, selected } = row

  const changes: [string, Change][] = Object.entries(edit.style ?? {}).map(([name, change]) => [styleSlot(name), change])
  if (edit.text) changes.push(['text', edit.text])
  if (!changes.length) return reject('未指定要修改的渲染字段。', at)
  const patches: (Location & { field: string; replacement: string })[] = []
  for (const [slot, { from, to }] of changes) {
    const field = directField(ast, item, slots.get(slot))
    if (!field) return reject(slot + ' 没有唯一的直接字段绑定，可能是派生表达式。', at)
    if (field === keyField || patches.some(patch => patch.field === field))
      return reject('目标字段是主键或被多次指定。', at)
    if (row.shared.has(field)) return reject('此字段同时用于多处显示，无法单独修改，请在源码中编辑。', at)
    const literal = selected.get(field)
    if (literal?.type !== 'Literal' || typeof literal.value !== 'string' || literal.value !== from)
      return reject(field + ' 并非匹配当前原值的字符串字面量。', at)
    if (template && (slot === 'text' ? /[<\0]|&(?:#|[a-z])/i : unsafeStyleValue).test(to))
      return reject('原模板直接拼接 HTML，无法原样承载该值。', at)
    patches.push({ field, ...location(ast, literal), replacement: JSON.stringify(to).replace(/</g, '\\u003c') })
  }
  patches.sort((a, b) => b.start - a.start)
  return {
    status: 'bound', level: 'L2', keyField,
    locations: patches.map(({ field, start, end }) => ({ field, start, end })),
    apply(current) {
      if (current.id !== id || current.kind !== kind || current.version !== version || current.source !== source)
        return reject('来源或版本已变化，请按业务主键重新定位。')
      let updated = source
      for (const { start, end, replacement } of patches)
        updated = updated.slice(0, start) + replacement + updated.slice(end)
      return { status: 'applied', level: 'L2', source: updated }
    },
  }
}
