import type { SourceSyntaxNode as Node } from './sourceSyntax'

export type JsxModule = { name: string; source: string; tree: Node }
type Binding = { value: Node; module?: JsxModule }
type DataText = { from: number; to: number; description: string; module?: JsxModule; jsxAttribute?: boolean }
type Context = {
  imported: (request: string) => JsxModule | undefined
  domAssignment?: Node
  caller?: () => { tree: Node; element: Node; module: JsxModule; imported: Context['imported'] } | undefined
  field?: string
}
const node = (input: unknown): input is Node => !!input && typeof input === 'object' && 'type' in input
export const unwrap = (input: Node): Node =>
  ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(input.type) ? unwrap(input.expression as Node) : input
const member = (input: Node) => input?.type === 'MemberExpression' && !input.computed &&
  (input.object as Node).type === 'Identifier' && (input.property as Node).type === 'Identifier'
  ? { owner: input.object as Node, field: String((input.property as Node).name) } : undefined

export function directTextWrite(node: Node) {
  if (node.type !== 'AssignmentExpression' || node.operator !== '=') return
  const target = member(node.left as Node)
  if (target && (target.field === 'textContent' || target.field === 'innerText'))
    return { receiver: target.owner, value: node.right as Node }
}

// An inline edit must not silently update another receiver of the same
// constant. Keep the source editor available for explicitly shared fields.
export function localTextWrite(tree: Node, input: Node) {
  const field = member(input), identifier = field?.owner ?? input
  if (identifier.type === 'Literal') return true
  if (identifier.type !== 'Identifier') return false
  const { parents } = bindings(tree)
  for (const [ref, parent] of parents) {
    if (ref === identifier || ref.type !== 'Identifier' || ref.name !== identifier.name) continue
    if (parent.type === 'VariableDeclarator' && parent.id === ref && parents.get(parents.get(parent)!)?.type === 'Program') continue
    if (field && member(parent)?.owner === ref && member(parent)?.field !== field.field) continue
    return false
  }
  return true
}

export function ownField(input: Node, name: string) {
  const object = unwrap(input)
  if (object.type !== 'ObjectExpression') return
  let result: Node | undefined
  for (const prop of object.properties as Node[]) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init') return
    const key = prop.key as Node
    if ((key.name ?? key.value) === name) {
      if (result) return
      result = unwrap(prop.value as Node)
    }
  }
  return result
}

// Filtering and sorting retain the objects only if the callback observes
// their fields. Do not follow a callback that rewrites or exports its input.
function readOnlyCallback(call: Node) {
  const args = call.arguments as Node[]
  if (!args.length) return true
  if (args.length !== 1 || !['ArrowFunctionExpression', 'FunctionExpression'].includes(args[0].type) ||
      (args[0].params as Node[]).some(param => param.type !== 'Identifier')) return false
  function pure(n: Node): boolean {
    if (!n) return false
    switch (n.type) {
      case 'Identifier': case 'Literal': return true
      case 'MemberExpression': return !n.computed && pure(n.object as Node)
      case 'CallExpression': {
        const callee = n.callee as Node
        return callee.type === 'MemberExpression' && !callee.computed &&
          ['localeCompare', 'toLowerCase', 'toUpperCase', 'trim'].includes(String((callee.property as Node).name)) &&
          pure(callee.object as Node) && (n.arguments as Node[]).every(pure)
      }
      case 'BinaryExpression': case 'LogicalExpression': return pure(n.left as Node) && pure(n.right as Node)
      case 'UnaryExpression': return n.operator !== 'delete' && pure(n.argument as Node)
      case 'BlockStatement': return (n.body as Node[]).length === 1 && pure((n.body as Node[])[0])
      case 'ReturnStatement': return pure(n.argument as Node)
      default: return false
    }
  }
  return pure(args[0].body as Node)
}

/** Reordering a copy changes indices, never the source of an item. */
export function arrayOwner(input: Node): Node | undefined {
  const array = unwrap(input)
  if (array.type === 'Identifier') return array
  if (array.type === 'ConditionalExpression') {
    const yes = arrayOwner(array.consequent as Node), no = arrayOwner(array.alternate as Node)
    return yes && yes.name === no?.name ? yes : undefined
  }
  if (array.type !== 'CallExpression') return
  const callee = array.callee as Node
  if (callee.type !== 'MemberExpression' || callee.computed) return
  const method = (callee.property as Node).name, object = callee.object as Node
  if (method === 'toReversed' || method === 'slice' && (array.arguments as Node[]).every(a => a.type === 'Literal') ||
      (method === 'filter' || method === 'toSorted') && readOnlyCallback(array)) return arrayOwner(object)
  if (method !== 'reverse' && !(method === 'sort' && readOnlyCallback(array))) return
  if (object.type === 'CallExpression') return arrayOwner(object)
  if (object.type !== 'ArrayExpression') return
  const items = object.elements as Node[]
  if (items.length === 1 && items[0]?.type === 'SpreadElement') return arrayOwner(items[0].argument as Node)
}

function bindings(root: Node, domAssignment?: Node) {
  const parents = new Map<Node, Node>(), identifiers: Node[] = []
  const index = (current: Node) => {
    if (current.type === 'Identifier') identifiers.push(current)
    for (const input of Object.values(current)) {
      for (const child of Array.isArray(input) ? input : [input]) {
        if (!node(child)) continue
        parents.set(child, current)
        index(child)
      }
    }
  }
  index(root)
  // A copied array still aliases the original objects. A copy that escapes
  // into another binding can mutate a field before this component renders.
  function renderedCopy(value: Node) {
    while (true) {
      const parent = parents.get(value)
      if (parent?.type === 'ConditionalExpression' && parent.test !== value) { value = parent; continue }
      if (parent?.type !== 'MemberExpression' || parent.object !== value || parent.computed) return false
      const call = parents.get(parent)
      if (call?.type !== 'CallExpression' || call.callee !== parent) return false
      if ((parent.property as Node).name === 'map') return true
      if (!arrayOwner(call)) return false
      value = call
    }
  }
  const readOnly = (id: Node, scope: Node) => identifiers.every(ref => {
    if (ref === id || ref.name !== id.name || ref.start < scope.start || ref.end > scope.end) return true
    const parent = parents.get(ref)!
    if (parent.type === 'ImportSpecifier' && parent.imported === ref || parent.type === 'ExportSpecifier'
      || parent.type === 'ExportDefaultDeclaration') return true
    if ((parent.type === 'Property' && parent.key === ref && (!parent.shorthand || parents.get(parent)?.type === 'ObjectPattern')
      || parent.type === 'MemberExpression' && parent.property === ref) && !parent.computed) return true
    if (parent.type === 'JSXExpressionContainer' || parent.type === 'ConditionalExpression' || directTextWrite(parent)?.value === ref ||
      parent === domAssignment && parent.right === ref) return true
    if (parent.type === 'SpreadElement' && parents.get(parent)?.type === 'ArrayExpression')
      return renderedCopy(parents.get(parent)!)
    if (member(parent)?.owner !== ref) return false
    const usage = parents.get(parent)!
    if (usage.type === 'MemberExpression' && usage.object === parent && !usage.computed)
      return parents.get(usage)?.type === 'JSXExpressionContainer'
    return usage.type === 'JSXExpressionContainer' || directTextWrite(usage)?.value === parent ||
      usage === domAssignment && usage.right === parent ||
      (usage.type === 'CallExpression' && (usage.callee !== parent || member(parent)!.field === 'map' ||
        !!arrayOwner(usage) && renderedCopy(usage)))
  })
  const constant = (reference: Node, context?: Context): Binding | undefined => {
    for (const id of identifiers) {
      const declaration = parents.get(id)!
      if (id.name !== reference.name) continue
      if (context && (declaration.type === 'ImportSpecifier' || declaration.type === 'ImportDefaultSpecifier')
        && declaration.local === id && declaration.importKind !== 'type' && readOnly(id, root)) {
        const statement = parents.get(declaration)!
        if (statement.importKind === 'type') continue
        const module = context.imported(String((statement.source as Node).value))
        const exported = declaration.type === 'ImportDefaultSpecifier' ? 'default' : (declaration.imported as Node).name
        if (module && typeof exported === 'string') return exportedConstant(module, exported)
      }
      if (declaration.type !== 'VariableDeclarator' || declaration.id !== id) continue
      const statement = parents.get(declaration)!
      if (statement.kind !== 'const' || !node(declaration.init)) continue
      let scope = parents.get(statement)!
      if (scope.type === 'ExportNamedDeclaration') scope = parents.get(scope)!
      if (!['Program', 'BlockStatement'].includes(scope.type) || scope.start > reference.start || scope.end < reference.end) continue
      if (readOnly(id, scope)) return { value: unwrap(declaration.init) }
    }
  }
  return { constant, readOnly, parents }
}

/** A reused host retains the first development stack. It identifies a fresh
 * render only when the function can return this one JSX root. */
export function directJsxComponent(root: Node, element: Node, parents = bindings(root).parents) {
  let parent = parents.get(element)
  if (parent?.type === 'ReturnStatement') {
    const block = parents.get(parent)
    if (block?.type !== 'BlockStatement' || (block.body as Node[]).length !== 1) return
    parent = parents.get(block)
  }
  if (parent && ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(parent.type)) return parent
}

/** The mounted component and its invocation must belong to the same author
 * file. Then introducing a default and overriding one caller is one edit. */
export function jsxCallText({ tree, source }: JsxModule, element: Node, invocation: Node, value: string) {
  const { parents } = bindings(tree)
  const children = element.children as Node[]
  if (children.length !== 1) return
  const child = children[0]!
  const part = child.type === 'JSXExpressionContainer' ? child.expression as Node : child
  let root = element
  while (parents.get(root)?.type === 'JSXElement') root = parents.get(root)!
  const component = directJsxComponent(tree, root, parents)
  if (!component) return
  const componentName = (component.id as Node | undefined) ?? parents.get(component)?.id as Node | undefined
  const opening = invocation.openingElement as Node, name = opening.name as Node
  if (!componentName || componentName.type !== 'Identifier' || name.type !== 'JSXIdentifier'
    || componentName.name !== name.name || !parents.has(invocation)) return
  // A shared list call can render many rows. Its key is for the data editor,
  // not authority to insert a single fixed prop on every iteration.
  for (let n = parents.get(invocation); n; n = parents.get(n)) {
    if (/^(For|While|DoWhile)/.test(n.type) || n.type === 'CallExpression') return
    if (n.type === 'FunctionDeclaration' || n.type === 'ArrowFunctionExpression') {
      const id = (n.id as Node | undefined) ?? parents.get(n)?.id as Node | undefined
      if (!id || !/^[A-Z]/.test(String(id.name))) return
      break
    }
  }
  const params = component.params as Node[]
  const param = params[0]?.type === 'AssignmentPattern' ? params[0].left as Node : params[0]
  const attrs = opening.attributes as Node[]
  if (attrs.some(a => a.type === 'JSXSpreadAttribute')) return
  // <Note>...literal...</Note> passes children without a JSX attribute.
  // Follow the actual invocation, even for two identical sibling labels.
  const prop = member(part)
  const childrenParam = param?.type === 'ObjectPattern' && part.type === 'Identifier'
    ? (param.properties as Node[]).find(p => p.type === 'Property' && !p.computed && (p.key as Node).name === 'children'
      && (p.value as Node).type === 'Identifier' && (p.value as Node).name === part.name) : undefined
  if (childrenParam || param?.type === 'Identifier' && prop?.owner.name === param.name && prop?.field === 'children') {
    const passed = invocation.children as Node[]
    if (passed.length !== 1 || attrs.some(a => (a.name as Node).name === 'children')) return
    const literal = passed[0]!.type === 'JSXExpressionContainer' ? passed[0]!.expression as Node : passed[0]!
    if (!['Literal', 'JSXText'].includes(literal.type) || literal.value !== value) return
    return { from: literal.start, to: literal.end, expression: literal.type === 'Literal', directCall: true,
      declaration: '只修改本次调用中的文字。' }
  }
  if (params.length > 1 || param && param.type !== 'ObjectPattern') return
  const properties = param ? param.properties as Node[] : []
  const line = source.slice(0, name.start).split(/\r\n?|\n/).length
  const prepare: { from: number; to: number; text: string }[] = []
  const call = (property: string, from = name.end, to = from) => ({ line, property, from, to, prepare })

  const type = (param?.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined
  if (type && type.type !== 'TSTypeLiteral') return
  if (part.type === 'Identifier') {
    const entry = properties.find(p => p.type === 'Property' && !p.computed && (p.value as Node).type === 'AssignmentPattern'
      && ((p.value as Node).left as Node).name === part.name)
    if (!entry || (entry.key as Node).type !== 'Identifier') return
    const property = String((entry.key as Node).name)
    // Identity, refs and explicit JSX children have their own consumers.
    if (property === 'key' || property === 'ref' || property === 'children' && (invocation.children as Node[]).length) return
    const binding = entry.value as Node, fallback = binding.right as Node
    if (fallback.type !== 'Literal' || typeof fallback.value !== 'string') return
    // Defaults of later parameters can also feed form values and handlers.
    for (const ref of parents.keys()) {
      if (ref.type !== 'Identifier' || ref.name !== part.name || ref === part) continue
      if (ref.start >= (component.body as Node).start && ref.end <= component.end ||
        properties.some(p => p !== entry && ref.start >= p.start && ref.end <= p.end)) return
    }
    if (type && !(type.members as Node[]).some(member => member.type === 'TSPropertySignature' && member.optional
      && !member.computed && (member.key as Node).name === property
      && ((member.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined)?.type === 'TSStringKeyword')) return
    const passed = attrs.filter(a => (a.name as Node).name === property)
    if (!passed.length && fallback.value === value)
      return { from: fallback.start, to: fallback.end, expression: true, callEdit: call(property),
        declaration: '使用默认文案的调用会更新，单独传入的文字保持不变。' }
    const attr = passed[0], arg = attr?.value as Node | undefined
    const literal = arg?.type === 'JSXExpressionContainer' ? arg.expression as Node : arg
    if (!attr || passed.length !== 1 || literal?.type !== 'Literal' || literal.value !== value) return
    return { from: literal.start, to: literal.end, expression: true, jsxAttribute: arg?.type === 'Literal',
      declaration: '只修改本次调用传入的文字。', callEdit: { ...call(property, attr.start, attr.end), fallback: fallback.value } }
  }

  if (!['JSXText', 'Literal'].includes(part.type) || part.value !== value) return
  if (properties.some(p => p.type !== 'Property' || p.computed)) return
  const used = new Set<string>()
  for (const n of parents.keys()) {
    if (n.type === 'Identifier' || n.type === 'JSXIdentifier') used.add(String(n.name))
    if (n.type === 'Literal' && typeof n.value === 'string') used.add(n.value)
    if (n.type === 'JSXOpeningElement' && (n.name as Node).name === name.name
      && (n.attributes as Node[]).some(a => a.type === 'JSXSpreadAttribute')) return
  }
  let property = 'label'
  for (let i = 2; used.has(property); i++) property = 'label' + i
  const assignment = property + ' = ' + JSON.stringify(value)
  const insert = (from: number, text: string) => prepare.push({ from, to: from, text })
  if (param) {
    insert(param.start + 1, assignment + (properties.length ? ', ' : ''))
    if (type) insert(type.start + 1, property + '?: string; ')
  } else {
    const signature = source.slice(component.start, (component.body as Node).start)
    const match = /\(\s*\)\s*(?:=>\s*)?$/.exec(signature)
    if (!match) return
    insert(component.start + match.index + 1, '{ ' + assignment + ' } = {}')
  }
  prepare.push({ from: child.start, to: child.end, text: '{' + property + '}' })
  return { from: part.start, to: part.end, expression: part.type === 'Literal', callEdit: call(property) }
}

/** Resolve the named export, never a same-valued string elsewhere in the file. */
export function exportedConstant(module: JsxModule, name: string): Binding | undefined {
  const { tree } = module
  const { constant } = bindings(tree)
  for (const item of tree.body as Node[]) {
    const declaration = item.declaration as Node | undefined
    if (item.type === 'ExportDefaultDeclaration' && name === 'default' && declaration) {
      if (declaration.type !== 'Identifier') return { module, value: unwrap(declaration) }
      const binding = constant(declaration)
      if (binding) return { ...binding, module }
    }
    if (item.type !== 'ExportNamedDeclaration' || item.source || item.exportKind === 'type') continue
    const reference = declaration?.type === 'VariableDeclaration'
      ? (declaration.declarations as Node[]).map(d => d.id as Node).find(id => id.name === name)
      : (item.specifiers as Node[]).find(s => (s.exported as Node).name === name)?.local as Node | undefined
    if (!reference) continue
    const binding = constant(reference)
    if (binding) return { ...binding, module }
  }
}

// Only follow the parameter used by this rendered component, at its actual
// invocation. The same component may have many callers with identical text.
function propArgument(component: Node, owner: Node, field: string | undefined, element: Node, nested?: string) {
  const param = (component.params as Node[])[0]
  if (!param) return
  let prop: string | undefined, binding: Node | undefined
  if (param.type === 'ObjectPattern' && !nested) {
    const entry = (param.properties as Node[]).find(p => p.type === 'Property' && !p.computed
      && (p.value as Node).type === 'Identifier' && (p.value as Node).name === owner.name)
    if (entry) {
      prop = String((entry.key as Node).name)
      binding = entry.value as Node
    }
  } else if (param.type === 'Identifier' && param.name === owner.name) {
    prop = field
    binding = param
    field = nested
  }
  if (!binding || !prop || prop === 'key' || prop === 'ref') return
  const attrs = (element.openingElement as Node).attributes as Node[]
  if (attrs.some(attr => attr.type === 'JSXSpreadAttribute')) return
  const matches = attrs.filter(attr => (attr.name as Node).name === prop)
  const attr = matches.length === 1 && matches[0]!.value as Node
  if (!attr) return
  if (attr.type === 'Literal' && !field) return { expression: attr, binding, jsxAttribute: true }
  if (attr.type === 'JSXExpressionContainer') return { expression: attr.expression as Node, binding, field }
}

// The DOM gives us the rendered value, not the runtime condition. A dynamic
// alternative could produce the same value, so require distinct literal evidence.
function conditionalText(input: Node, value: string): DataText | null {
  const matches: Node[] = []
  const visit = (part: Node): boolean => {
    const item = unwrap(part)
    if (item.type === 'ConditionalExpression') return visit(item.consequent as Node) && visit(item.alternate as Node)
    if (item.type !== 'Literal' || typeof item.value !== 'string') return false
    if (item.value === value) matches.push(item)
    return true
  }
  if (!visit(input) || matches.length !== 1) return null
  const { start, end } = matches[0]!
  return { from: start, to: end, description: '只改当前显示的条件分支。使用该分支的所有实例都会更新。' }
}

/** Only follow a direct constant in scope. A dynamic write, alias of the
 * object, or another binding of that name would make the origin ambiguous. */
export function locateJsxData(root: Node, expression: Node, value: string, reactKey?: string, context?: Context): DataText | null {
  const target = unwrap(expression)
  if (!context?.field && target.type === 'ConditionalExpression') return conditionalText(target, value)
  const prop = context?.caller && target.type === 'MemberExpression' && !target.computed
    ? member(target.object as Node) : undefined
  const field = context?.field ? { owner: target, field: context.field } : prop ?? member(target)
  const owner = field?.owner ?? target
  if (owner.type !== 'Identifier') return null
  const { parents, readOnly, constant } = bindings(root, context?.domAssignment)
  if (!parents.has(target)) return null
  const address = (text: Node | undefined, description: string, module?: JsxModule) =>
    text?.type === 'Literal' && text.value === value ? { from: text.start, to: text.end, description, module } : null
  const direct = !prop && constant(owner, context)
  if (direct) return field
    ? address(ownField(direct.value, field.field), '所有引用 ' + owner.name + '.' + field.field + ' 的位置都会更新。', direct.module)
    : address(direct.value, '所有引用 ' + owner.name + ' 的位置都会更新。', direct.module)

  // For list items the key expression and the observed React key must agree.
  // Repeated labels, display order and array indices are not item identities.
  let keyField: string | undefined
  for (let parent = parents.get(target); parent; parent = parents.get(parent)) {
    if (parent.type === 'JSXElement' && !keyField) {
      const attrs = (parent.openingElement as Node).attributes as Node[]
      if (attrs.some(attr => attr.type === 'JSXSpreadAttribute')) return null
      const keys = attrs.filter(attr => (attr.name as Node).name === 'key')
      if (!keys.length) continue
      const key = member((keys[0]?.value as Node)?.expression as Node)
      if (!field || keys.length !== 1 || !key || key.owner.name !== owner.name || key.field === field.field) return null
      keyField = key.field
    }
    if (!['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression'].includes(parent.type)) continue
    if (!keyField && context?.caller) {
      const caller = context.caller()
      if (!caller) return null
      const arg = propArgument(parent, owner, field?.field, caller.element, prop ? String((target.property as Node).name) : undefined)
      if (!arg || !readOnly(arg.binding, parent)) return null
      const input = unwrap(arg.expression)
      if (input.type === 'Literal' && !arg.field) {
        const found = address(input, '该调用传入的文字会更新。', caller.module)
        return found && { ...found, jsxAttribute: arg.jsxAttribute }
      }
      const resolved = locateJsxData(caller.tree, input, value, reactKey, { imported: caller.imported, field: arg.field })
      return resolved && { ...resolved, module: resolved.module ?? caller.module }
    }
    if (prop || !field || reactKey === undefined) return null
    const item = (parent.params as Node[])[0], call = parents.get(parent)!
    if (!keyField || item?.type !== 'Identifier' || item.name !== owner.name || !readOnly(item, parent)
      || call.type !== 'CallExpression' || (call.arguments as Node[])[0] !== parent) return null
    const callee = call.callee as Node
    if (callee.type !== 'MemberExpression' || callee.computed || (callee.property as Node).name !== 'map') return null
    const collection = arrayOwner(callee.object as Node)
    if (!collection) return null
    const array = constant(collection, context)
    if (array?.value.type !== 'ArrayExpression') return null
    let match: Node | undefined
    for (const row of array.value.elements as (Node | null)[]) {
      const key = row && ownField(row, keyField)
      if (key?.type !== 'Literal' || !['string', 'number'].includes(typeof key.value)) return null
      if (String(key.value) !== reactKey) continue
      if (match) return null
      match = row!
    }
    return match ? address(ownField(match, field.field),
      String(collection.name) + ' 中 ' + keyField + ' 为 ' + reactKey + ' 的 ' + field.field + '，所有引用此字段的位置都会更新。', array.module) : null
  }
  return null
}
