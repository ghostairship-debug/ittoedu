import type { SourceSyntaxNode as Node } from '../components/compilation/liveSourceReferences'

export type JsxModule = { name: string; source: string; tree: Node }
type Binding = { value: Node; module?: JsxModule }
type DataText = { from: number; to: number; description: string; module?: JsxModule; jsxAttribute?: boolean }
type Context = {
  imported: (request: string) => JsxModule | undefined
  caller?: () => { tree: Node; element: Node; module: JsxModule; imported: Context['imported'] } | undefined
  field?: string
}
const node = (input: unknown): input is Node => !!input && typeof input === 'object' && 'type' in input
export const unwrap = (input: Node): Node =>
  ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(input.type) ? unwrap(input.expression as Node) : input
const member = (input: Node) => input?.type === 'MemberExpression' && !input.computed &&
  (input.object as Node).type === 'Identifier' && (input.property as Node).type === 'Identifier'
  ? { owner: input.object as Node, field: String((input.property as Node).name) } : undefined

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
  if (member(callee)?.field === 'toReversed') return callee.object as Node
  if (callee.type !== 'MemberExpression' || callee.computed || (callee.property as Node).name !== 'reverse') return
  const object = callee.object as Node
  if (object.type !== 'ArrayExpression') return
  const items = object.elements as Node[]
  if (items.length === 1 && items[0]?.type === 'SpreadElement') return arrayOwner(items[0].argument as Node)
}

function bindings(root: Node) {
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
  const readOnly = (id: Node, scope: Node) => identifiers.every(ref => {
    if (ref === id || ref.name !== id.name || ref.start < scope.start || ref.end > scope.end) return true
    const parent = parents.get(ref)!
    if (parent.type === 'ImportSpecifier' && parent.imported === ref || parent.type === 'ExportSpecifier'
      || parent.type === 'ExportDefaultDeclaration') return true
    if ((parent.type === 'Property' && parent.key === ref && (!parent.shorthand || parents.get(parent)?.type === 'ObjectPattern')
      || parent.type === 'MemberExpression' && parent.property === ref) && !parent.computed) return true
    if (parent.type === 'JSXExpressionContainer' || parent.type === 'ConditionalExpression'
      || (parent.type === 'SpreadElement' && parents.get(parent)?.type === 'ArrayExpression')) return true
    if (member(parent)?.owner !== ref) return false
    const usage = parents.get(parent)!
    if (usage.type === 'MemberExpression' && usage.object === parent && !usage.computed)
      return parents.get(usage)?.type === 'JSXExpressionContainer'
    return usage.type === 'JSXExpressionContainer' ||
      (usage.type === 'CallExpression' && (usage.callee !== parent || ['map', 'toReversed'].includes(member(parent)!.field)))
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

/** A direct JSX property can be inspected in the author's module even
 * without the development server. Other expressions need runtime data. */
export function importedJsxField(tree: Node, expression: Node, imported: Context['imported']) {
  const ref = member(unwrap(expression))
  if (!ref) return
  const binding = bindings(tree).constant(ref.owner, { imported })
  if (!binding?.module) return
  const field = ownField(binding.value, ref.field)
  if (field?.type === 'Literal' && (typeof field.value === 'string' || typeof field.value === 'number'))
    return { module: binding.module, field, value: field.value }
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
  const { parents, readOnly, constant } = bindings(root)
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
