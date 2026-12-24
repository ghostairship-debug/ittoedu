import type { AnyNode, CallExpression, Identifier } from 'acorn'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'

type Patch = { start: number; end: number; text: string }

const name = (node?: AnyNode) => node?.type === 'MemberExpression' ? property(node.property, node.computed) : undefined

function field(object: AnyNode | undefined, key: string) {
  if (object?.type !== 'ObjectExpression' && object?.type !== 'ObjectPattern') return
  for (const p of object.properties)
    if (p.type === 'Property' && property(p.key, p.computed) === key) return p.value
}

function method(call: CallExpression) {
  const fn = call.callee.type === 'SequenceExpression' ? call.callee.expressions.at(-1) : call.callee
  return fn?.type === 'Identifier' ? fn.name : name(fn)
}

function component(ast: Syntax, node?: AnyNode) {
  if (node?.type !== 'Identifier') return
  const binding = ast.bindingAt(node, node.name)
  const declaration = binding && ast.parent(binding)
  const fn = declaration?.type === 'VariableDeclarator' ? declaration.init : declaration
  if (fn && isFunction(fn)) return fn
}

function returned(fn?: AnyNode) {
  if (!isFunction(fn)) return
  if (fn.body.type !== 'BlockStatement') return fn.body
  const [statement] = fn.body.body
  if (fn.body.body.length === 1 && statement.type === 'ReturnStatement') return statement.argument ?? undefined
}

function fromRow(ast: Syntax, node: AnyNode | undefined, row?: AnyNode) {
  if (row && node?.type === 'MemberExpression' && ast.ref(row) && ast.ref(node.object) === ast.ref(row)) return name(node)
}

function receivingParam(ast: Syntax, ref: Identifier) {
  const use = ast.parent(ref)
  if (use?.type !== 'Property' || use.value !== ref) return
  const object = ast.parent(use), call = object && ast.parent(object), prop = property(use.key, use.computed)
  if (!prop || call?.type !== 'CallExpression' || call.arguments[1] !== object) return
  const target = component(ast, call.arguments[0]), value = field(target?.params[0], prop)
  if (value?.type === 'Identifier') return value
}

function reference(ast: Syntax, ref: Identifier, target: Identifier) {
  if (ref === target || ref.name !== target.name) return false
  const p = ast.parent(ref)
  if (p?.type === 'MemberExpression' && p.property === ref && !p.computed ||
    p?.type === 'Property' && p.key === ref && !p.computed) return false
  return ast.bindingAt(ref, ref.name) === target
}

const jsx = (call: CallExpression) => /^_?(jsx(s|DEV)?|createElement)$/.test(method(call) ?? '')

function tabClass(node?: AnyNode): boolean {
  if (node?.type === 'ConditionalExpression') return tabClass(node.consequent) && tabClass(node.alternate)
  if (node?.type === 'BinaryExpression' && node.operator === '+') return tabClass(node.left) || tabClass(node.right)
  const text = node?.type === 'TemplateLiteral' ? node.quasis.map(part => part.value.cooked).join(' ') : string(node)
  return /(?:^|[\s_-])tab(?:$|\s)/i.test(text ?? '')
}

// The mounted editor already knows these are tabs. For an unmounted
// import, a keyed list of buttons alone could be products or answers.
function tabNavigation(ast: Syntax, call: CallExpression, props?: AnyNode) {
  if (string(field(props, 'role')) === 'tab' || tabClass(field(props, 'className'))) return true
  for (let node = ast.parent(call); node && !isFunction(node); node = ast.parent(node)) {
    if (node.type !== 'CallExpression' || !jsx(node)) continue
    const [tag, group] = node.arguments
    const role = string(field(group, 'role'))
    if (role === 'tablist') return true
    if (string(tag) === 'nav' || role === 'navigation') {
      return !!field(props, 'aria-current') && ['data-go', 'data-step', 'data-page'].some(key => field(props, key))
    }
  }
  return false
}

function mapFields(ast: Syntax, call: CallExpression) {
  const fn = call.arguments[0], item = isFunction(fn) && fn.params[0]
  const button = returned(fn)
  if (!item || button?.type !== 'CallExpression' || !jsx(button)) return
  const [tag, props, third] = button.arguments
  if (!field(props, 'onClick') || string(tag) !== 'button' && string(field(props, 'role')) !== 'tab') return
  const classic = method(button) === 'createElement'
  const identity = fromRow(ast, field(props, 'key') ?? (classic ? undefined : third), item)
  if (!identity) return
  const children = field(props, 'children')
  const values = classic ? button.arguments.slice(2) : children?.type === 'ArrayExpression' ? children.elements : [children]
  const labels = values.map(value => fromRow(ast, value ?? undefined, item)).filter(Boolean)
  if (labels.length === 1 && labels[0] && labels[0] !== identity)
    return { identity, label: labels[0], navigation: tabNavigation(ast, call, props) }
}

// An item projected into a flat list can be selected by its time or range.
// A duplicate shares that range. Search the selected page first so that a
// match cannot silently pick the original page's record, then fall back to
// the full list. The original order for previous/next remains untouched.
function rangePatches(ast: Syntax, flatMap: CallExpression, selected: Identifier, identity: string): Patch[] {
  const outer = flatMap.arguments[0], map = returned(outer)
  if (!isFunction(outer) || map?.type !== 'CallExpression' || method(map) !== 'map') return []
  const record = returned(map.arguments[0])
  if (record?.type !== 'ObjectExpression') return []
  const link = record.properties.find(p => p.type === 'Property' && fromRow(ast, p.value, outer.params[0]) === identity)
  const foreign = link?.type === 'Property' && property(link.key, link.computed)
  if (!foreign) return []
  const values = new Set<AnyNode>()
  const owner = ast.parent(flatMap)
  if (owner?.type === 'VariableDeclarator') values.add(owner.id)
  else for (const call of ast.nodes) {
    if (call.type !== 'CallExpression' || method(call) !== 'useMemo') continue
    const build = call.arguments[0]
    if (returned(build) !== flatMap && returned(component(ast, build)) !== flatMap) continue
    const declaration = ast.parent(call)
    if (declaration?.type === 'VariableDeclarator') values.add(declaration.id)
  }
  // Only adjust lookups whose result the program checks against this
  // particular page. Other find() calls can serve unrelated purposes.
  const selectors = new Set<string>()
  for (const test of ast.nodes) {
    if (test.type !== 'BinaryExpression' || !['===', '=='].includes(test.operator)) continue
    const candidate = fromRow(ast, test.left, selected) === identity ? test.right
      : fromRow(ast, test.right, selected) === identity ? test.left : undefined
    const entry = candidate?.type === 'ChainExpression' ? candidate.expression : candidate
    if (entry?.type !== 'MemberExpression' || name(entry) !== foreign || entry.object.type !== 'Identifier') continue
    const id = ast.bindingAt(entry.object, entry.object.name), decl = id && ast.parent(id)
    if (decl?.type !== 'VariableDeclarator' || decl.init?.type !== 'CallExpression') continue
    const key = ast.ref(decl.init.callee)
    if (key) selectors.add(key)
  }
  if (!selectors.size) return []
  const patches: Patch[] = []
  for (const call of ast.nodes) {
    if (call.type !== 'CallExpression') continue
    const arg = call.arguments[0]
    if (arg?.type !== 'Identifier' || !values.has(ast.bindingAt(arg, arg.name)!) || !selectors.has(ast.ref(call.callee)!)) continue
    const lookup = component(ast, call.callee), result = returned(lookup)
    if (!lookup?.params[0] || result?.type !== 'CallExpression' || result.callee.type !== 'MemberExpression' ||
      name(result.callee) !== 'find' || ast.ref(result.callee.object) !== ast.ref(lookup.params[0])) continue
    if (ast.bindingAt(call, selected.name) !== selected || selected.start >= call.start) continue
    // Keep the expression valid even when the active page binding is minified.
    const row = selected.name === 'row' ? 'item' : 'row'
    const after = ast.script(arg).offset + arg.end
    patches.push({ start: after, end: after, text: '.filter(' + row + '=>' + row + '[' + literal(foreign) +
      ']===' + selected.name + '[' + literal(identity) + ']).concat(' + arg.name + ')' })
  }
  return patches
}

const literal = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c')

// A component may read artwork from a table keyed by the page id, with the
// bytes stored once in the table. Keep using the same resource without
// multiplying inline images or touching their declarations.
function assetKeys(ast: Syntax, binding: Identifier, identity: string, rows: Set<AnyNode>) {
  const declaration = ast.parent(binding)
  if (declaration?.type !== 'VariableDeclarator' || declaration.init?.type !== 'ArrayExpression') return []
  const keys = declaration.init.elements.map(node => string(field(node ?? undefined, identity)))
  for (const ref of ast.nodes) {
    if (ref.type !== 'Identifier' || !rows.has(ast.bindingAt(ref, ref.name)!)) continue
    const param = receivingParam(ast, ref)
    if (param) rows.add(param)
  }
  const lookups: ((id: string, copy: string) => Patch | undefined)[] = []
  for (const node of ast.nodes) {
    if (node.type !== 'MemberExpression' || !node.computed || node.object.type !== 'Identifier') continue
    let access = node.property
    while (access.type === 'ConditionalExpression') access = access.alternate
    if (access.type !== 'MemberExpression' || name(access) !== identity || access.object.type !== 'Identifier') continue
    if (!rows.has(ast.bindingAt(access.object, access.object.name)!)) continue
    const table = ast.bindingAt(node.object, node.object.name)
    const owner = table && ast.parent(table)
    if (owner?.type !== 'VariableDeclarator' || owner.init?.type !== 'ObjectExpression') continue
    const values = owner.init, key = ast.source(access), aliases = new Map<string, string>()
    let test = node.property
    while (test.type === 'ConditionalExpression') {
      const predicate = test.test
      if (predicate.type !== 'BinaryExpression' || predicate.operator !== '===' || ast.source(predicate.left) !== key) break
      const from = string(predicate.right), to = string(test.consequent)
      if (!from || !to) break
      aliases.set(from, to)
      test = test.alternate
    }
    if (test !== access || !keys.some(id => id && string(field(values, aliases.get(id) ?? id)))) continue
    lookups.push((id, copy) => {
      const original = aliases.get(id) ?? id
      if (!string(field(values, original)) || aliases.get(copy) === original) return
      const start = ast.script(node).offset + node.property.start
      return { start, end: start, text: key + '===' + literal(copy) + '?' + literal(original) + ':' }
    })
  }
  return lookups
}

/** Trace a compiled JSX tab's key and text back to one lexical array,
 * including a component receiving it as a destructured property. */
export function collectionTabs(ast: Syntax, binding: Identifier) {
  const maps: CallExpression[] = [], flattened: CallExpression[] = [], finds: CallExpression[] = []
  const lists = [binding]
  for (const list of lists) {
    for (const ref of ast.nodes) {
      if (ref.type !== 'Identifier' || !reference(ast, ref, list)) continue
      const use = ast.parent(ref)
      if (use?.type === 'Property' && use.value === ref && list === binding) {
        const value = receivingParam(ast, ref)
        if (!value || lists.includes(value)) return
        lists.push(value)
        continue
      }
      if (use?.type !== 'MemberExpression' || use.object !== ref) return
      const key = name(use)
      if (key === 'length' || use.computed && number(use.property) === 0) {
        let target: AnyNode = use
        let write = ast.parent(target)
        while (write?.type === 'MemberExpression' && write.object === target) {
          target = write
          write = ast.parent(target)
        }
        if (write?.type === 'AssignmentExpression' && write.left === target || write?.type === 'UpdateExpression' ||
          write?.type === 'UnaryExpression' && write.operator === 'delete') return
        continue
      }
      const call = ast.parent(use)
      if (call?.type !== 'CallExpression' || call.callee !== use) return
      if (key === 'map') maps.push(call)
      else if (key === 'flatMap') flattened.push(call)
      else if (key === 'find') finds.push(call)
      else return
    }
  }
  const matches = maps.map(call => mapFields(ast, call)).filter(Boolean)
  if (matches.length !== 1 || !matches[0]) return
  const { identity, label, navigation } = matches[0]
  const rows = new Set<AnyNode>()
  for (const map of maps) {
    const fn = map.arguments[0]
    if (isFunction(fn) && fn.params[0]) rows.add(fn.params[0])
  }
  const pinned = new Set<string>()
  const selected: Identifier[] = []
  for (const find of finds) {
    const callback = find.arguments[0], test = returned(callback)
    if (!isFunction(callback) || test?.type !== 'BinaryExpression' || !['===','=='].includes(test.operator)) return
    const match = fromRow(ast, test.left, callback.params[0]) === identity ? test.right
      : fromRow(ast, test.right, callback.params[0]) === identity ? test.left : undefined
    if (!match) return
    const fallback = ast.parent(find)
    const fixed = string(match) ?? number(match)
    if (fixed != null && !(fallback?.type === 'LogicalExpression' && fallback.left === find && fallback.operator !== '&&'))
      pinned.add(String(fixed))
    const declaration = fallback?.type === 'LogicalExpression' ? ast.parent(fallback) : fallback
    if (declaration?.type === 'VariableDeclarator' && declaration.id.type === 'Identifier') {
      rows.add(declaration.id)
      selected.push(declaration.id)
    }
  }
  return {
    identity, label, navigation, structureIssue: undefined,
    deleteIssue: (id: string) => pinned.has(id) ? '程序按固定标识访问此页，请先修改对应引用。' : undefined,
    duplicatePatches(id: string, copy: string) {
      // Resolving range selectors and asset aliases walks the entire script.
      // Only a duplicate needs these patches. Ordinary page discovery, text
      // edits, reorder and deletion need just the stable keys and pins above.
      const patches: Patch[] = []
      for (const row of selected)
        for (const flat of flattened) patches.push(...rangePatches(ast, flat, row, identity))
      for (const use of assetKeys(ast, binding, identity, new Set(rows))) {
        const patch = use(id, copy)
        if (patch) patches.push(patch)
      }
      return patches
    },
  }
}
