import type { AnyNode, VariableDeclarator } from 'acorn'
import { string, number, property, isFunction, scripts, syntax, previewSetter, writesPagePosition, type Syntax } from './programRouteSyntax'
import { dispatchRoutes } from './programRouteDispatch'
import { programViewTable } from './programViewTable'
import { edgeComparison } from './programEdgeComparison'
import { sectionRoutes } from './programSectionRoutes'
import type { DOMPageChanges } from './htmlDOMPages'
import { literal, routeSource, splice, type Patch } from './programRouteSource'
import { scalar, type Scalar } from './programDataRows'

/** A projection of the current source revision. Keys of actions and conditions
 * are source addresses in this revision, never persisted navigation state. */
export interface GuardField { key: string; label: string; value: string | number }
export interface ProgramRoutes {
  previewFunction?: string
  previewCursor?: string
  previewBinding?: { offset:number; name:string; cursor:string }
  previewSelector?: string
  name: string
  pages: { id: string; title: string; fields: { key: string; value: Scalar }[]; copyId?: string; deleteIssue?: string }[]
  fixed: { key: string; label: string; target: string; title?: string; pageId?: string }[]
  conditions: { key: string; label: string; value: number; description?: string; feedback?: GuardField[] }[]
  relative: boolean
  orderIssue?: string
  structureIssue?: string
}

export type ProgramRouteEdit =
  | { kind: 'order'; ids: string[] }
  | { kind: 'duplicate'; id: string; title?: string }
  | { kind: 'delete'; id: string; redirect?: string }
  | { kind: 'fixed'; key: string; target: string }
  | { kind: 'field'; id: string; key: string; value: Scalar }
  | { kind: 'condition'; key: string; value: number; feedback?: { key: string; value: string | number }[] }

export interface Page {
  id: string
  title: string
  node: AnyNode
  fields: { key: string; value: Scalar; node: AnyNode }[]
  identityNode?: AnyNode
  titleNode?: AnyNode
  copyId?: string
  deleteIssue?: string
}

type FixedAction = ProgramRoutes['fixed'][number] & { node: AnyNode; numeric: boolean }
function insidePage(page: Page, node: AnyNode, ast: Syntax) {
  return ast.script(page.node) === ast.script(node) && page.node.start < node.start && node.end <= page.node.end
}
type Condition = ProgramRoutes['conditions'][number] & { node: AnyNode; fields?: (GuardField & { node: AnyNode })[] }
type IndexUse = { node: AnyNode; index: AnyNode; owner?: string }
export interface RoutePlan {
  editTable?: (source: string, edits: readonly ProgramRouteEdit[]) => string | undefined
  cursor?: string
  previewBinding?: ProgramRoutes['previewBinding']
  pageReads?: AnyNode[]
  ordinalUses?: IndexUse[]
  name: string
  pages: Page[]
  fixed: FixedAction[]
  conditions: Condition[]
  orderIssue?: string
  structureIssue?: string
  lastIndex?: AnyNode[]
  pinned: Map<AnyNode, string>
}
const identity = ['id', 'key', 'slug', 'code', 'route']
const names = ['title', 'heading', 'label', 'name', 'caption']
function pagesOf(list: VariableDeclarator, syntax: Syntax, lookupField?: string) {
  if (list.init?.type !== 'ArrayExpression' || !list.init.elements.length) return
  const pages: Page[] = []
  let identityField: string | undefined
  let tuples = false
  for (const node of list.init.elements) {
    if (!node) return
    const fields: Page['fields'] = []
    // A renderer table can repeat a heading. Its row span, never the title,
    // identifies that particular function and all of its presentation flags.
    if (node.type === 'ArrayExpression') {
      const [label, renderer] = node.elements
      const title = string(label)
      if (!title || !renderer || pages.length && !tuples) return
      const id = renderer.type === 'Identifier' && syntax.bindingAt(renderer, renderer.name)
      const owner = id && syntax.parent(id)
      if (!isFunction(renderer) && (!owner || !isFunction(owner.type === 'VariableDeclarator' ? owner.init ?? undefined : owner))) return
      tuples = true
      pages.push({ id: '@' + syntax.key(node), title, fields, node })
      continue
    }
    if (tuples) return
    let id = string(node), field = id ? '' : undefined, identityNode: AnyNode | undefined
    if (node.type === 'ObjectExpression') {
      const values = new Map<string, AnyNode>()
      for (const item of node.properties) {
        if (item.type !== 'Property' || item.kind !== 'init') return
        const key = property(item.key, item.computed)
        if (!key || values.has(key)) return
        values.set(key, item.value)
        const value = scalar(item.value)
        if (value !== undefined && key !== '__proto__') fields.push({ key, value, node: item.value })
      }
      field = lookupField ?? identity.find(name => values.has(name))
      if (field) { identityNode = values.get(field); id = string(identityNode) }
      else if (fields.length) id = '@' + syntax.key(node) // current syntax only, never a stored page ID
    }
    if (!id || !id.trim() || pages.length && field !== identityField || pages.some(page => page.id === id)) return
    identityField = field
    const heading = names.map(name => fields.find(f => f.key === name && typeof f.value === 'string' && f.value)).find(Boolean)
    const editable = fields.filter(f => f.key !== field)
    const title = String(heading?.value ?? editable.find(f => typeof f.value === 'string' && f.value)?.value ?? id)
    pages.push({ id, title, node, identityNode, titleNode: heading?.node, fields: editable })
  }
  return { pages, identityField, tuples }
}

/** A visible name can itself be the program's key. Use it only when the
 * program does that lookup, and never offer a key as an isolated text edit. */
function lookup(node: AnyNode, ast: Syntax) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression'
    || property(node.callee.property, node.callee.computed) !== 'findIndex') return
  const arg = node.arguments[0]
  if (arg?.type !== 'ArrowFunctionExpression' || arg.body.type !== 'BinaryExpression'
    || arg.body.operator !== '===' || !arg.params[0] || !ast.ref(arg.params[0])) return
  const { left, right } = arg.body
  const field = (n: AnyNode) => n.type === 'MemberExpression' && ast.ref(n.object) === ast.ref(arg.params[0])
    ? property(n.property, n.computed) : undefined
  const key = field(left)
  if (key) return { key, value: right }
  const other = field(right)
  if (other) return { key: other, value: left }
}

function pure(node: AnyNode | null): boolean {
  switch (node?.type) {
    case 'Literal': case 'FunctionExpression': case 'ArrowFunctionExpression': case 'Identifier': return true
    case 'UnaryExpression': return scalar(node) !== undefined
    case 'TemplateLiteral': return !node.expressions.length
    case 'ObjectExpression': return node.properties.every(p => p.type === 'Property' && !p.computed && pure(p.value))
    case 'ArrayExpression': return node.elements.every(pure)
    default: return false
  }
}

type ActionLabels = Pick<ReadonlyMap<string, string>, 'get'>
function actionLabel(action: AnyNode, ast: Syntax, labels: ActionLabels) {
  const scope = ast.enclosing(action)
  const owner = scope && ast.parent(scope)
  let origin = ast.script(action).label
  let title = origin
  if (owner?.type === 'AssignmentExpression' || owner?.type === 'CallExpression') {
    const event = owner.type === 'AssignmentExpression' ? owner.left : owner.callee
    if (event.type === 'MemberExpression') {
      const element = event.object
      if (element.type === 'CallExpression') {
        const id = string(element.arguments[0])?.replace(/^#/, '')
        if (id) { title = labels.get(id); origin = title || id }
      } else if (element.type === 'Identifier') { title = labels.get(element.name); origin = title || element.name }
    }
  }
  if (!origin && scope?.type === 'FunctionDeclaration') origin = scope.id?.name
  return { title, label: (origin ? origin + ' · ' : '') + ast.source(action) }
}

/** Describe only the direct branch. A nested &&, a computed message or a
 * helper call can have additional conditions absent from this comparison. */
function conditionDescription(test: AnyNode, branch: AnyNode, ast: Syntax) {
  if (test.type !== 'BinaryExpression' || branch.type !== 'IfStatement' || branch.test !== test) return
  const comparison = { '<': '小于', '<=': '小于等于', '>': '大于', '>=': '大于等于', '===': '等于', '!==': '不等于' }
  const operator = comparison[test.operator as keyof typeof comparison]
  if (!operator || number(test.right) === undefined) return
  const left = test.left
  const input = left.type === 'CallExpression' && left.callee.type === 'Identifier' && left.callee.name === 'Number'
    ? left.arguments[0] : left
  const subject = input?.type === 'MemberExpression' && ['value', 'valueAsNumber'].includes(property(input.property, input.computed) ?? '')
    ? '输入值' : ast.source(left)
  const body = branch.consequent.type === 'BlockStatement' ? branch.consequent.body : [branch.consequent]
  const message = body[0]?.type === 'ExpressionStatement' && body[0].expression
  if (message && message.type === 'AssignmentExpression' && message.operator === '=' && message.left.type === 'MemberExpression'
    && ['textContent', 'innerText'].includes(property(message.left.property, message.left.computed) ?? '')) {
    const text = string(message.right)
    if (text) return subject + operator + number(test.right) + ' 时显示「' + text + '」'
  }
}

// Only follow a lexical, synchronous guard on the path to a cursor write.
// Rendering, event listeners and indirect calls are not navigation guards.
function directGuards(ast: Syntax, writes: AnyNode[]) {
  const guards = new Set<AnyNode>()
  for (const write of writes) {
    const statement = ast.parent(write), block = statement && ast.parent(statement)
    if (statement?.type !== 'ExpressionStatement' || block?.type !== 'BlockStatement') continue
    for (const branch of block.body) {
      if (branch === statement) break
      if (branch.type !== 'IfStatement' || branch.alternate) continue
      const stop = branch.consequent.type === 'BlockStatement' ? branch.consequent.body[0] : branch.consequent
      if (stop?.type !== 'ReturnStatement') continue
      const test = branch.test
      const call = test.type === 'UnaryExpression' && test.operator === '!' ? test.argument : test
      if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier') continue
      const binding = ast.ref(call.callee)
      if (!binding || ast.nodes.some(n => n.type === 'AssignmentExpression' && ast.ref(n.left) === binding)) continue
      const fn = ast.nodes.find(n => n.type === 'FunctionDeclaration' && n.id && ast.ref(n.id) === binding)
      if (fn?.type === 'FunctionDeclaration' && !fn.async && !fn.generator) guards.add(fn)
    }
  }
  return guards
}

// Separate editable literals from expressions. A matching numeral elsewhere
// in the guard is not evidence that the author wants it to change too.
function guardFields(fn: AnyNode, ast: Syntax) {
  const fields: NonNullable<Condition['fields']> = []
  if (fn.type !== 'FunctionDeclaration') return fields
  for (const branch of fn.body.body) {
    if (branch.type !== 'IfStatement' || branch.consequent.type !== 'BlockStatement') continue
    const [message, stop] = branch.consequent.body
    if (stop?.type !== 'ReturnStatement' || message?.type !== 'ExpressionStatement') continue
    const assignment = message.expression
    if (assignment.type !== 'AssignmentExpression' || assignment.operator !== '=' || assignment.left.type !== 'MemberExpression'
      || !['textContent', 'innerText'].includes(property(assignment.left.property, assignment.left.computed) ?? '')) continue
    const label = ast.source(branch.test), rhs = assignment.right
    const add = (node: AnyNode, value: string | number, title: string) =>
      fields.push({ key: ast.key(node), label: title + ' · ' + label, node, value })
    if (rhs.type === 'Literal' && typeof rhs.value === 'string') add(rhs, rhs.value, '反馈')
    if (rhs.type !== 'TemplateLiteral') continue
    for (const [i, part] of rhs.quasis.entries()) {
      if (part.value.cooked) add(part, part.value.cooked, '反馈文字 ' + (i + 1))
      const expr = rhs.expressions[i]
      if (expr?.type === 'BinaryExpression' && expr.operator === '-' && number(expr.left) !== undefined
        && expr.right.type === 'Identifier') add(expr.left, number(expr.left)!, '反馈算式 ' + ast.source(expr))
    }
  }
  return fields
}
/** Keep the row order of a table distinct from its binding. An alias and
 * a projection of the same rows already follow a permutation of the table.
 * A captured index, in contrast, still denotes the same position. */
function routeOrigins(ast: Syntax) {
  const initializers = new Map<string, AnyNode>()
  const assigned = new Set<string>()
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || !node.init) continue
    const binding = ast.ref(node.id)
    if (binding) initializers.set(binding, node.init)
  }
  for (const node of ast.nodes) {
    if (node.type !== 'AssignmentExpression' && node.type !== 'UpdateExpression') continue
    const binding = ast.ref(node.type === 'AssignmentExpression' ? node.left : node.argument)
    if (binding) { initializers.delete(binding); assigned.add(binding) }
  }
  function origin(node: AnyNode, rows: boolean): string | undefined {
    const seen = new Set<string>()
    for (;;) {
      if (rows && node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
        && property(node.callee.property, node.callee.computed) === 'map') {
        node = node.callee.object
        continue
      }
      const binding = ast.ref(node)
      if (!binding || seen.has(binding)) return
      const init = initializers.get(binding)
      if (!init || !ast.ref(init) && !(rows && init.type === 'CallExpression')) return binding
      seen.add(binding)
      node = init
    }
  }
  return { table: (node: AnyNode) => origin(node, true), position: (node: AnyNode) => origin(node, false), assigned }
}

// A helper can take a slot both from the page cursor and from independent
// callers. Translate the argument at the actual call, never the shared body.
// Only a parameter used exclusively for indexing has this interpretation.
function lookupArguments(ast: Syntax, indices: IndexUse[], assigned: Set<string>) {
  const { nodes, parent, ref } = ast
  const parameters = new Map<AnyNode, { callee: string; slot: number; reads: Set<AnyNode>; owners: Set<string> }>()
  for (const { index, owner } of indices) {
    if (!owner || index.type !== 'Identifier') continue
    const param = ast.bindingAt(index, index.name)
    if (!param) continue
    const fn = parent(param)
    if (!isFunction(fn)) continue
    const slot = fn.params.findIndex(item => item === param)
    if (slot < 0) continue
    const decl = parent(fn)
    const id = fn.type === 'FunctionDeclaration' ? fn.id : decl?.type === 'VariableDeclarator' ? decl.id : undefined
    const callee = id && ref(id)
    if (!callee || assigned.has(callee)) continue
    const input = parameters.get(param) ?? { callee, slot, reads: new Set<AnyNode>(), owners: new Set<string>() }
    input.reads.add(index)
    input.owners.add(owner)
    parameters.set(param, input)
  }
  if (!parameters.size) return []
  const calls = new Map<string, Extract<AnyNode, { type: 'CallExpression' }>[]>()
  for (const node of nodes) {
    if (node.type === 'CallExpression') {
      const callee = ref(node.callee)
      if (callee) {
        const items = calls.get(callee) ?? []
        items.push(node)
        calls.set(callee, items)
      }
    }
    if (node.type !== 'Identifier') continue
    const target = parent(node)
    if (target?.type === 'MemberExpression' && target.property === node && !target.computed) continue
    const param = ast.bindingAt(node, node.name)
    if (param && node !== param && !parameters.get(param)?.reads.has(node)) parameters.delete(param)
  }
  const args: IndexUse[] = []
  for (const { callee, slot, owners } of parameters.values()) {
    for (const node of calls.get(callee) ?? []) {
      const index = node.arguments[slot]
      if (!index || node.arguments.slice(0, slot).some(arg => arg.type === 'SpreadElement')) continue
      for (const owner of owners) args.push({ node, index, owner })
    }
  }
  return args
}

/** Follow the concrete page read, its cursor writes and any direct setter
 * parameters. Reordering is a source permutation plus a translation of fixed
 * indices. The program still owns all guards, listeners and rendering. */
export function analyzeProgramRoutes(html: string, kind: 'html' | 'module' = 'html', entryHtml?: string) {
  return sourcePlan(html, kind, entryHtml)?.plan
}

function sourcePlan(html: string, kind: 'html' | 'module', entryHtml?: string, includeCycles = false) {
  if (kind === 'html' && !/<script\b/i.test(html)) return
  const page = scripts(html, kind, entryHtml, 'interactive')
  const ast = syntax(page.inputs)
  // Reading labels builds the full DOM and its accessible names. Only a
  // fixed navigation action that references an element needs that lookup.
  const plan = analyzeRouteSyntax(ast, { get: id => page.labels.get(id) }, includeCycles)
  return { plan, ast, complete: !page.opaque.length, sections: !plan && kind === 'html' ? sectionRoutes(html, ast) : undefined }
}

export function analyzeRouteSyntax(ast: Syntax, labels: ActionLabels, includeCycles = false) {
  const views = programViewTable(ast)
  if (views) return { ...views, ast }
  const { nodes, ref, parent, enclosing, key, source } = ast
  const { table, position, assigned } = routeOrigins(ast)
  const arrays = nodes.filter((n): n is VariableDeclarator => n.type === 'VariableDeclarator'
    && n.id.type === 'Identifier' && n.init?.type === 'ArrayExpression')
  const arrayIds = new Set(arrays.map(list => ref(list.id)).filter(Boolean))
  type Member = Extract<AnyNode, { type: 'MemberExpression' }>
  const indices = new Map<Member, IndexUse>()
  const accesses = new Map<string, Member[]>()
  for (const node of nodes) if (node.type === 'MemberExpression') {
    const owner = table(node.object)
    const call = parent(node)
    if (owner && arrayIds.has(owner) && property(node.property, node.computed) === 'at'
      && call?.type === 'CallExpression' && call.callee === node && call.arguments[0])
      indices.set(node, { node: call, index: call.arguments[0], owner })
    else if (node.computed) indices.set(node, { node, index: node.property, owner })
    if (owner) {
      const items = accesses.get(owner) ?? []
      items.push(node)
      accesses.set(owner, items)
    }
  }
  let allIndices: IndexUse[] | undefined
  const assignments = nodes.filter(n => n.type === 'AssignmentExpression' || n.type === 'UpdateExpression')
  const calls = nodes.filter(n => n.type === 'CallExpression')
  const constants = new Map<string, number>()
  for (const node of nodes) if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
    const declaration = parent(node)
    const value = number(node.init), binding = ref(node.id)
    if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const' && binding && value !== undefined)
      constants.set(binding, value)
  }
  // Translate the individual lookup or destination at its use site. A shared
  // constant can also be an amount, an answer or the index of another array.
  const indexOf = (node: AnyNode) => number(node) ?? (node.type === 'Identifier' ? constants.get(ref(node) ?? '') : undefined)
  // Keyboard handlers often compute a direction with chained conditionals.
  // Every branch must still be relative, including the no-key case.
  function relativeDirection(node: AnyNode): boolean {
    if (node.type === 'ConditionalExpression') return relativeDirection(node.consequent) && relativeDirection(node.alternate)
    const step = indexOf(node)
    return step === -1 || step === 0 || step === 1
  }
  const candidates: { cursor: string; drives: boolean; plan: RoutePlan }[] = []
  const cycles: RoutePlan[] = []
  for (const list of arrays) {
    const identity = ref(list.id)
    if (!identity) continue
    const reads = accesses.get(identity)
    if (!reads) continue
    const lookups = reads.flatMap(node => indices.get(node) ?? [])
    if (!lookups.some(use => ref(use.index))) continue
    const lookupKeys = new Set(reads.flatMap(read => {
      const use = parent(read)
      const field = use && lookup(use, ast)?.key
      return field ? [field] : []
    }))
    if (lookupKeys.size > 1) continue
    const records = pagesOf(list, ast, [...lookupKeys][0])
    if (!records) continue
    const cursors = new Set(lookups.map(use => position(use.index)).filter(Boolean))
    if (records.tuples) for (const node of assignments) {
      if (node.type !== 'AssignmentExpression' || node.operator !== '=' || !cursors.has(ref(node.right))) continue
      const fn = enclosing(node)
      if (isFunction(fn) && fn.params.some(p => ref(p) === ref(node.right))) cursors.add(ref(node.left))
    }
    for (const cursor of cursors) {
      if (!cursor) continue
      const writes = assignments.filter(a => ref(a.type === 'AssignmentExpression' ? a.left : a.argument) === cursor)
      // A traversal inside one render (e.g. for (let i=0; ...; i++)) is
      // not a page cursor that lives across actions.
      if (!writes.some(a => enclosing(a) !== enclosing(list) && parent(a)?.type !== 'ForStatement')) continue
      const { pages, identityField } = records
      const fixed: FixedAction[] = []
      const pinned = new Map<AnyNode, string>()
      const lastIndex: AnyNode[] = []
      let structureIssue: string | undefined
      const conditions: Condition[] = []
      const scopes = new Set<AnyNode>()
      let issue: string | undefined
      let relative = false
      let drives = false
      const pin = (node: AnyNode) => {
        const index = indexOf(node)
        if (index !== undefined && pages[index]) pinned.set(node, pages[index].id)
      }
      const movements = new Map<AnyNode, number>()
      const destinations = new Set([cursor])
      const parameters = new Set<string>()
      const length = (node: AnyNode) => node.type === 'MemberExpression' && table(node.object) === identity
        && property(node.property, node.computed) === 'length'
      const link = (action: AnyNode, target: AnyNode, numeric: boolean) => {
        const index = indexOf(target)
        const id = numeric ? index === undefined ? undefined : pages[index]?.id : string(target)
        if (id && pages.some(page => page.id === id)) {
          fixed.push({ key: key(target), ...actionLabel(action, ast, labels), target: id, node: target, numeric,
            pageId: pages.find(page => insidePage(page, target, ast))?.id })
          if (numeric) pin(target)
          return true
        }
        return false
      }
      const route = (action: AnyNode, expr: AnyNode, indexed = true) => {
        const scope = enclosing(action)
        if (scope) scopes.add(scope)
        if (records.tuples && scope?.type === 'Program' && action.type === 'CallExpression' &&
          parent(action)?.type === 'ExpressionStatement' && indexOf(expr) === 0) return
        if (link(action, expr, indexed)) return
        if (indexed && expr.type === 'BinaryExpression' && (expr.operator === '+' || expr.operator === '-')
          && ref(expr.left) === cursor && number(expr.right) === 1) {
          relative = true
          movements.set(action, expr.operator === '+' ? 1 : -1)
          return
        }
        if (indexed && expr.type === 'BinaryExpression' && ['+', '-'].includes(expr.operator) &&
          ref(expr.left) === cursor && expr.right.type === 'Identifier') {
          const id = ast.bindingAt(expr.right, expr.right.name), declaration = id && parent(id)
          if (declaration?.type === 'VariableDeclarator' && declaration.init?.type === 'ConditionalExpression' &&
            !assigned.has(ref(expr.right) ?? '') && relativeDirection(declaration.init)) {
            relative = true
            return
          }
        }
        if (indexed && expr.type === 'BinaryExpression' && expr.operator === '%' && length(expr.right)) {
          drives = true
          const input = expr.left
          if (input.type === 'BinaryExpression' && input.operator === '+' && length(input.right))
            return route(action, input.left)
          return route(action, input)
        }
        // A direct call may already look up a stable key in the same data.
        if (indexed && expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression'
          && ref(expr.callee.object) === identity) {
          const method = property(expr.callee.property, expr.callee.computed)
          const arg = expr.arguments[0]
          const match = lookup(expr, ast)
          const target = method === 'indexOf' && identityField === '' ? arg : match?.key === identityField ? match?.value : undefined
          if (target) {
            drives = true
            return route(action, target, false)
          }
        }
        // A named function assigning the cursor from a parameter owns that
        // parameter in its local comparisons and in direct callers only.
        if (isFunction(scope) && expr.type === 'Identifier') {
          const index = scope.params.findIndex(param => param.type === 'Identifier' && ref(param) === ref(expr))
          const declaration = parent(scope)
          const name = scope.type === 'FunctionDeclaration' ? scope.id
            : declaration?.type === 'VariableDeclarator' ? declaration.id : undefined
          const binding = name && ref(name)
          const parameter = ref(expr)
          if (index >= 0 && binding && parameter && !parameters.has(parameter) && parameter !== cursor) {
            parameters.add(parameter)
            // A key passed to indexOf/findIndex is not a position.
            if (indexed) destinations.add(parameter)
            // Calls through a stored function escape the direct call sites below.
            // Keep editing the known fields without stranding an aliased link.
            const alias = nodes.find(n => n.type === 'VariableDeclarator' && n.init && ref(n.init) === binding
              || n.type === 'AssignmentExpression' && ref(n.right) === binding)
            if (alias) issue = '跳转函数另有引用 ' + source(alias) + '，无法确认全部固定目标'
            const uses = calls.filter(call => ref(call.callee) === binding)
            if (uses.length) {
              for (const call of uses) {
                const arg = call.arguments[index]
                if (arg) route(call, arg, indexed)
                else issue = '跳转参数由程序决定'
              }
              return
            }
          }
        }
        if (indexed) issue = '有跳转的页码由程序动态计算'
        else structureIssue = '跳转目标由 ' + source(expr) + ' 决定，无法核对所有入链。请在源码中增删。'
      }
      for (const write of writes) {
        if (write.type === 'AssignmentExpression' && write.operator === '=') route(write, write.right)
        else if (write.type === 'UpdateExpression' || ['+=', '-='].includes(write.operator) && number(write.right) === 1) {
          relative = true
          movements.set(write, write.operator.startsWith('+') ? 1 : -1)
          const scope = enclosing(write)
          if (scope) scopes.add(scope)
        } else issue = '页码更新包含其他计算'
      }
      if (!relative && !fixed.length) continue
      for (const { node, index } of lookups) {
        if (!destinations.has(position(index) ?? '')) {
          if (indexOf(index) !== undefined) pin(index)
          else if (index.type !== 'BinaryExpression' || !['+', '-'].includes(index.operator)
            || ref(index.left) !== cursor || number(index.right) !== 1)
            issue = '无法确认 ' + source(node) + ' 读取的是固定页还是相对位置'
        }
      }
      for (const node of reads) {
        const use = parent(node)
        const method = property(node.property, node.computed)
        if (use?.type === 'AssignmentExpression' && use.left === node || use?.type === 'CallExpression'
          && method && /^(?:sort|reverse|push|pop|shift|unshift|splice|copyWithin|fill)$/.test(method))
          issue = '程序会自行增删或排列页面'
      }
      if (pages.some(page => !pure(page.node)) || assignments.some(a => a.type === 'AssignmentExpression' && ref(a.left) === identity))
        issue = '页面内容在运行时创建或替换'
      const guards = directGuards(ast, writes)
      for (const node of nodes) {
        if (node.type === 'SwitchStatement' && destinations.has(position(node.discriminant) ?? '')) {
          for (const branch of node.cases) if (branch.test) pin(branch.test)
        }
        if (node.type !== 'BinaryExpression') continue
        const right = indexOf(node.right), left = indexOf(node.left)
        if (right === undefined && left === undefined) continue
        const value = right === undefined ? node.left : node.right
        const compared = right === undefined ? node.right : node.left
        const comparedRef = position(compared)
        if (comparedRef && destinations.has(comparedRef)) {
          if (['===', '!==', '==', '!='].includes(node.operator)) {
            const edge = (comparedRef === cursor || records.tuples && parameters.has(comparedRef))
              && edgeComparison(node, indexOf(value)!, pages.length, movements, ast)
            if (edge === 'ambiguous') issue = '无法确认 ' + source(node) + ' 判断的是页面还是前后边界'
            else if (edge && indexOf(value) === pages.length - 1) lastIndex.push(value)
            else if (!edge) pin(value)
          } else if (['<', '>', '<=', '>='].includes(node.operator) && indexOf(value)! > 0) {
            structureIssue = '页码范围由 ' + source(node) + ' 决定，请在源码中调整页数。'
          }
          continue
        }
        if (number(value) === undefined) continue
        const scope = enclosing(node)
        if (!scope || !['<', '>', '<=', '>=', '===', '!=='].includes(node.operator) || !scopes.has(scope) && !guards.has(scope)) continue
        let owner = parent(node)
        while (owner?.type === 'LogicalExpression') owner = parent(owner)
        if (owner?.type !== 'IfStatement' && owner?.type !== 'ConditionalExpression') continue
        const guard = guards.has(scope) && scope.type === 'FunctionDeclaration' ? scope : undefined
        if (guard && (owner.type !== 'IfStatement' || owner.test !== node || parent(owner) !== guard.body
          || (owner.consequent.type === 'BlockStatement' ? owner.consequent.body.at(-1) : owner.consequent)?.type !== 'ReturnStatement')) continue
        conditions.push({ key: key(value), label: (guard ? guard.id?.name + ' · ' : '') + source(node), value: number(value)!, node: value,
          fields: guard && guardFields(guard, ast),
          description: conditionDescription(node, owner, ast) })
      }
      if (!relative) issue = '未找到相对前进或后退'
      // The cursor will denote a new position. Keep every use of that position
      // outside the moved list addressing its original slot. No assumption
      // about the ownership, length or other readers of the indexed object.
      if (!allIndices) {
        allIndices = [...indices.values()]
        const arrayReads = allIndices.filter(use => use.owner && arrayIds.has(use.owner))
        allIndices.push(...lookupArguments(ast, arrayReads, assigned))
      }
      const ordinalUses = [...new Map(allIndices
        .filter(use => use.owner !== identity && destinations.has(position(use.index) ?? ''))
        .map(use => [use.index, use])).values()]
      // Inserting a row changes the array length. It is only independent if
      // the page owns its data and no parallel table relies on that ordinal.
      if (!issue && !structureIssue) {
        const alias = nodes.find(n => n.type === 'VariableDeclarator' && n.init && ref(n.init) === identity
          || n.type === 'AssignmentExpression' && ref(n.right) === identity)
        const initial = nodes.find(n => n.type === 'VariableDeclarator' && ref(n.id) === cursor)
        const shared = ordinalUses[0]?.node ?? alias
        if (shared) structureIssue = '页面还与 ' + source(shared) + ' 共用位置，请在源码中调整页数。'
        else if (initial?.type !== 'VariableDeclarator' || !initial.init || indexOf(initial.init) === undefined)
          structureIssue = '初始页由程序计算，请在源码中调整页数。'
        else if (pages.some(p => !p.identityNode || !p.titleNode))
          structureIssue = '页面缺少独立的标识或标题，请在源码中增删。'
        else {
          if (indexOf(initial.init)) pin(initial.init)
          const actions = new Set(fixed.map(f => f.node))
          const used = new Set(pages.map(p => p.id))
          for (const page of pages) {
            const same = page.identityNode === page.titleNode
            const base = page.id + (same ? ' 副本' : '-copy')
            let id = base, number = 2
            while (used.has(id)) id = base + (same ? ' ' : '-') + number++
            page.copyId = id
            const dependency = [...pinned].find(([node, id]) => id === page.id && !actions.has(node) && !insidePage(page, node, ast))
            if (pages.length === 1) page.deleteIssue = '这是最后一页。'
            else if (dependency) page.deleteIssue = '源码中的 ' + source(parent(dependency[0]) ?? dependency[0]) + ' 仍依赖此页。请先修改该处。'
          }
        }
      }
      const pageReads = reads.flatMap(node => {
        const read = indices.get(node)
        return read && ref(node.object) === identity && position(read.index) === cursor ? [read.node] : []
      })
      // Cycling a setting (e.g. a theme or a brush) also uses modulo
      // arithmetic. For anonymous rows require more than a one-way cycle
      // whose consumers only extract values from individual properties.
      const plan = { cursor, name: source(list.id), pageReads,
        ordinalUses, fixed, conditions, pinned, pages, orderIssue: issue, structureIssue, lastIndex }
      if (identityField === undefined && !records.tuples && !fixed.length && drives && movements.size === 1 &&
          writes.length === 1 && writes[0].type === 'AssignmentExpression' &&
          writes[0].right.type === 'BinaryExpression' && writes[0].right.operator === '%' &&
          pageReads.every(read => {
            const use = parent(read)
            if (use?.type === 'MemberExpression') return true
            if (use?.type !== 'VariableDeclarator') return false
            const alias = ref(use.id)
            return !!alias && nodes.every(n => n === use.id || ref(n) !== alias || parent(n)?.type === 'MemberExpression')
          })) {
        if (includeCycles) cycles.push(plan)
      } else candidates.push({ cursor, drives, plan })
    }
  }
  // A companion column may also contain unique strings or records. Reading
  // it with a cursor does not own a route whose destination or wraparound is
  // computed from another table. Never resolve ties across distinct cursors.
  const bound = new Set(candidates.filter(c => c.drives).map(c => c.cursor))
  const plans = candidates.filter(c => c.drives || !bound.has(c.cursor)).map(c => c.plan)
  plans.push(...dispatchRoutes(ast))
  // An anonymous cycle can supply a caption when there is no page route.
  // It must not hide the route already shown in the page panel.
  if (!plans.length) plans.push(...cycles)
  return plans.length === 1 ? { ...plans[0], ast } : undefined
}

// A guard may reject a move with a bare return. The caller can observe the
// actual value only for a plain top-level variable, never an object getter.
function previewCursor(ast: Syntax, setter: string) {
  const { parent, ref, enclosing, bindingAt, script } = ast
  const candidates = new Set<string>()
  for (const n of ast.nodes) {
    if (n.type !== 'AssignmentExpression' || n.operator !== '=' || n.left.type !== 'Identifier') continue
    const fn = enclosing(n)
    if (fn?.type !== 'FunctionDeclaration' || fn.id?.name !== setter || fn.params.length !== 1 ||
        parent(fn)?.type !== 'Program' || script(fn).module || script(fn).attribute ||
        !writesPagePosition(ast,n,fn.params[0])) continue
    const id = bindingAt(n.left,n.left.name), decl = id && parent(id)
    if (!id || decl?.type !== 'VariableDeclarator' || decl.id !== id || script(id).module || script(id).attribute) continue
    const statement = parent(decl)
    if (statement?.type === 'VariableDeclaration' && parent(statement)?.type === 'Program') candidates.add(n.left.name)
  }
  if (candidates.size === 1) return [...candidates][0]
}

export function inspectProgramRoutes(html: string, kind: 'html' | 'module' = 'html', entryHtml?: string,
  inspectMenu?:(ast:Syntax)=>void, inspectSyntax?:(ast:Syntax, complete:boolean)=>void): ProgramRoutes | undefined {
  const source = sourcePlan(html, kind, entryHtml)
  if (source) inspectSyntax?.(source.ast, source.complete)
  const plan = source?.plan
  if (source && !plan && !source.sections?.routes.previewFunction && html.includes('dataset')) inspectMenu?.(source.ast)
  const previewFunction = plan
    ? plan.previewBinding?.name ?? (plan.cursor && previewSetter(plan.ast, plan.cursor))
    : source?.sections?.routes.previewFunction
  const cursor = source && previewFunction && !plan?.previewBinding && previewCursor(source.ast,previewFunction)
  if (!plan) {
    const sections = source?.sections?.routes
    return cursor && sections ? { ...sections, previewCursor:cursor } : sections
  }
  return {
    previewFunction,
    ...(cursor && { previewCursor:cursor }),
    ...(plan.previewBinding && { previewBinding:plan.previewBinding }),
    name: plan.name,
    pages: plan.pages.map(({ id, title, fields, copyId, deleteIssue }) => ({
      id, title, fields: fields.map(({ key, value }) => ({ key, value })), copyId, deleteIssue,
    })),
    fixed: plan.fixed.map(({ key, label, target, title, pageId }) => ({ key, label, target, title, pageId })),
    conditions: plan.conditions.map(({ key, label, value, description, fields }) => ({ key, label, value, description,
      ...(fields?.length && { feedback: fields.map(({ key, label, value }) => ({ key, label, value })) }) })),
    relative: !plan.orderIssue, orderIssue: plan.orderIssue, structureIssue: plan.structureIssue,
  }
}

/** The caller owns the revision check and the single history transaction. */
export function applyProgramRouteEdit(html: string, edit: ProgramRouteEdit, kind: 'html' | 'module' = 'html', entryHtml?: string): string | undefined {
  return applyProgramRouteEdits(html, [edit], kind, entryHtml)
}

/** Resolve every target against one snapshot. When a page moves, edits to its
 * own fields and internal links move with the record, including fixed links. */
export function applyProgramRouteEdits(html: string, edits: readonly ProgramRouteEdit[], kind: 'html' | 'module' = 'html',
  entryHtml?: string, elementsChanged?: DOMPageChanges): string | undefined {
  const source = sourcePlan(html, kind, entryHtml, edits.length > 0 && edits.every(edit => edit.kind === 'field'))
  if (source?.sections && edits.length === 1) return source.sections.edit(edits[0], elementsChanged)
  const plan = source?.plan
  if (!plan || !edits.length) return
  const { orderIssue, pages, fixed, ast, conditions, pinned } = plan
  const orders = edits.filter(edit => edit.kind === 'order')
  const resize = edits.find(edit => edit.kind === 'duplicate' || edit.kind === 'delete')
  const ids = orders[0]?.ids ?? pages.map(page => page.id)
  if (orders.length && (orders.length !== 1 || orderIssue || ids.length !== pages.length
    || new Set(ids).size !== pages.length || pages.some(page => !ids.includes(page.id)))) return
  if (plan.editTable && (resize || orders.length)) {
    if (orderIssue || resize && (plan.structureIssue || edits.length !== 1)) return
    const result = plan.editTable(html, edits)
    const next = result && analyzeProgramRoutes(result, kind, entryHtml)
    const count = pages.length + (resize?.kind === 'duplicate' ? 1 : resize ? -1 : 0)
    if (next && next.editTable && next.pages.length === count) return result
    return
  }
  const { patches, replace: replaceInSource, apply } = routeSource(html, ast)
  const children = new Map<Page, Patch[]>()
  let duplicate: { page: Page; at: number; indent: string; changes: Patch[] } | undefined
  const replace = (node: AnyNode, text: string) => {
    const owner = (orders.length || resize) && pages.find(page => insidePage(page, node, ast))
    if (owner) {
      const inside = children.get(owner) ?? []
      inside.push({ start: node.start - owner.node.start, end: node.end - owner.node.start, text })
      children.set(owner, inside)
    } else replaceInSource(node,text)
  }
  if (resize) {
    // One size change per source snapshot. Keep sibling comments, whitespace
    // and unrelated code intact; literal offsets are local to this revision.
    const index = ids.indexOf(resize.id), page = pages[index]
    if (edits.length !== 1 || orderIssue || plan.structureIssue || !page?.copyId || !page.identityNode || !page.titleNode) return
    const script = ast.script(page.node)
    if (script.attribute) return
    const { start, end } = page.node
    if (resize.kind === 'duplicate') {
      // A findIndex key can be the displayed title and an answer-map key.
      // The duplicate needs exactly one fresh name, not overlapping edits.
      const same = page.identityNode === page.titleNode
      const title = resize.title?.trim() ?? (same ? page.copyId : page.title + ' 副本')
      if (!title || /[<>]/.test(title)) return
      const copyId = same ? title : page.copyId
      if (ids.includes(copyId)) return
      const local = (node: AnyNode, value: string) => ({ start: node.start - start, end: node.end - start, text: literal(value) })
      const indent = /\r?\n[\t ]*$/.exec(script.code.slice(0, start))?.[0] ?? ' '
      const changes = [local(page.identityNode, copyId)]
      if (!same) changes.push(local(page.titleNode,title))
      duplicate = { page, at: script.offset + end, indent, changes }
      ids.splice(index + 1, 0, copyId)
    } else {
      if (page.deleteIssue) return
      ids.splice(index, 1)
      const incoming = fixed.filter(action => action.target === resize.id && action.pageId !== resize.id)
      for (const node of pinned.keys()) if (insidePage(page, node, ast)) pinned.delete(node)
      if (incoming.length && !resize.redirect || resize.redirect !== undefined && !ids.includes(resize.redirect)) return
      for (const action of incoming) {
        pinned.delete(action.node)
        replace(action.node, action.numeric ? String(ids.indexOf(resize.redirect!)) : literal(resize.redirect!))
      }
      const next = pages[index + 1]
      const left = next ? end : pages[index - 1].node.end, right = next ? next.node.start : start
      const separator = script.code.slice(left, right)
      const comma = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*,/.exec(separator)
      if (!comma) return
      const at = script.offset + left
      if (/^\s*,\s*$/.test(separator)) patches.push({ start: at, end: script.offset + right, text: '' })
      else patches.push({ start: at + comma[0].length - 1, end: at + comma[0].length, text: '' })
      replace(page.node, '')
    }
    for (const node of plan.lastIndex ?? []) replace(node, String(ids.length - 1))
  }
  for (const edit of edits) switch (edit.kind) {
    case 'duplicate': case 'delete': case 'order': break
    case 'field': {
      const field = pages.find(p => p.id === edit.id)?.fields.find(f => f.key === edit.key)
      if (!field || typeof edit.value !== typeof field.value || typeof edit.value === 'number' && !Number.isFinite(edit.value)) return
      replace(field.node, literal(edit.value))
      break
    }
    case 'fixed': {
      const action = fixed.find(a => a.key === edit.key)
      const index = ids.indexOf(edit.target)
      if (!action || index < 0) return
      pinned.delete(action.node)
      replace(action.node, action.numeric ? String(index) : literal(edit.target))
      break
    }
    case 'condition': {
      const condition = conditions.find(c => c.key === edit.key)
      if (!condition || !Number.isFinite(edit.value)) return
      if (edit.value !== condition.value) replace(condition.node, String(edit.value))
      for (const change of edit.feedback ?? []) {
        const field = condition.fields?.find(item => item.key === change.key)
        if (!field || typeof field.value !== typeof change.value) return
        if (typeof change.value === 'number') {
          if (!Number.isFinite(change.value)) return
          replace(field.node, String(change.value))
        } else if (field.node.type === 'TemplateElement') {
          replace(field.node, literal(change.value).slice(1, -1).replace(/[`$]/g, '\\$&'))
        } else replace(field.node, literal(change.value))
      }
      break
    }
    default: return
  }
  if (orders.length || resize) {
    for (const [node, id] of pinned) {
      const index = ids.indexOf(id)
      if (index < 0) return
      if (index !== pages.findIndex(page => page.id === id)) replace(node, String(index))
    }
  }
  if (orders.length && plan.ordinalUses?.length) {
    const positions = ids.map(id => pages.findIndex(page => page.id === id))
    for (const { node: access, index: property } of plan.ordinalUses) {
      // Compose consecutive permutations in ordinary JS. Returning to the
      // original order removes the indirection, including after reopening.
      const offsets = access.type === 'MemberExpression' && access.object.type === 'ArrayExpression' && access.object.elements.map(number)
      const mapped = offsets && offsets.length === pages.length && positions.every(index => offsets.includes(index))
      const order = mapped ? positions.map(index => offsets[index]) : positions
      const key = ast.source(property)
      replace(mapped ? access : property, order.every((index, i) => index === i) ? key : JSON.stringify(order) + '[' + key + ']')
    }
  }
  // A copied handler keeps the same destinations as the original. Translate
  // the page-local uses first, then give the copy its own title and identity.
  if (duplicate) {
    const { page, at, indent, changes } = duplicate
    const clone = splice(ast.source(page.node), [...changes, ...(children.get(page) ?? [])])
    if (!clone) return
    patches.push({ start: at, end: at, text: ',' + indent + clone })
  }
  if (orders.length || children.size) {
    const sequence = orders.length ? ids : pages.map(page => page.id)
    for (const [index, id] of sequence.entries()) {
      const page = pages.find(p => p.id === id)!
      if (resize?.kind === 'delete' && resize.id === page.id) continue
      if (pages[index] === page && !children.has(page)) continue
      const text = splice(ast.source(page.node), children.get(page) ?? [])
      if (text === undefined) return
      replace(pages[index].node, text)
    }
  }
  const result = apply()
  if (resize && result) {
    // Parenthesized expressions can use a comma as an operator instead of
    // separating array rows. Confirm the resulting identities before writing.
    const next = analyzeProgramRoutes(result, kind, entryHtml)
    if (!next || next.pages.length !== ids.length || next.pages.some((page, i) => page.id !== ids[i])) return
  }
  return result
}
