import type { AnyNode, Node, VariableDeclarator } from 'acorn'
import { string, number, property, isFunction, scripts, syntax, type Script, type Syntax } from './programRouteSyntax'
import { dispatchRoutes } from './programRouteDispatch'
import { escapeHtmlAttribute } from './htmlSourceEscaping'

/** A projection of the current source revision. Keys of actions and conditions
 * are source addresses in this revision, never persisted navigation state. */
export interface ProgramRoutes {
  name: string
  pages: { id: string; title: string; fields: { key: string; value: string }[] }[]
  fixed: { key: string; label: string; target: string; title?: string }[]
  conditions: { key: string; label: string; value: number; description?: string }[]
  relative: boolean
  orderIssue?: string
}

export type ProgramRouteEdit =
  | { kind: 'order'; ids: string[] }
  | { kind: 'fixed'; key: string; target: string }
  | { kind: 'field'; id: string; key: string; value: string }
  | { kind: 'condition'; key: string; value: number }

type Span = Pick<Node, 'start' | 'end'>
type Patch = Span & { text: string }
export interface Page {
  id: string
  title: string
  node: AnyNode
  fields: { key: string; value: string; node: AnyNode }[]
}

type FixedAction = ProgramRoutes['fixed'][number] & { node: AnyNode; numeric: boolean }
type Condition = ProgramRoutes['conditions'][number] & { node: AnyNode }
export interface RoutePlan {
  name: string
  pages: Page[]
  fixed: FixedAction[]
  conditions: Condition[]
  orderIssue?: string
  pinned: Map<AnyNode, string>
}
const identity = ['id', 'key', 'slug', 'code', 'route']
const names = ['title', 'heading', 'label', 'name', 'caption']
const copy = /(?:title|heading|label|name|caption|text|body|description|desc|hint|note|feedback|success|error|failure|message|answer|wrong|correct|prompt|question|summary|detail|subtitle|help|tip|intro|explanation|content|task)$/i
function pagesOf(list: VariableDeclarator, syntax: Syntax, lookupField?: string) {
  if (list.init?.type !== 'ArrayExpression' || list.init.elements.length < 2) return
  const pages: Page[] = []
  let identityField: string | undefined
  for (const node of list.init.elements) {
    if (!node) return
    const fields: Page['fields'] = []
    let id = string(node), field = id ? '' : undefined
    if (node.type === 'ObjectExpression') {
      const values = new Map<string, AnyNode>()
      for (const item of node.properties) {
        if (item.type !== 'Property' || item.kind !== 'init') return
        const key = property(item.key, item.computed)
        if (!key || values.has(key)) return
        values.set(key, item.value)
        const value = string(item.value)
        if (value != null && copy.test(key) && !/[<>]/.test(value)) fields.push({ key, value, node: item.value })
      }
      field = lookupField ?? identity.find(name => values.has(name))
      if (field) id = string(values.get(field))
      else if (fields.length) id = '@' + syntax.key(node) // current syntax only, never a stored page ID
    }
    if (!id || !id.trim() || pages.length && field !== identityField || pages.some(page => page.id === id)) return
    identityField = field
    const title = names.map(name => fields.find(f => f.key === name)?.value).find(Boolean) || fields[0]?.value || id
    pages.push({ id, title, node, fields: fields.filter(f => f.key !== field) })
  }
  return { pages, identityField }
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
    case 'TemplateLiteral': return !node.expressions.length
    case 'ObjectExpression': return node.properties.every(p => p.type === 'Property' && !p.computed && pure(p.value))
    case 'ArrayExpression': return node.elements.every(pure)
    default: return false
  }
}

function actionLabel(action: AnyNode, ast: Syntax, labels: Map<string, string>) {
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

/** A comparison that stops a forward/backward step at an endpoint is about
 * position. A test on a named destination, e.g. which page needs an answer,
 * is about identity. Don't migrate a possible endpoint check blindly. */
function edgeComparison(test: Extract<AnyNode, { type: 'BinaryExpression' }>, index: number, count: number,
  moves: Map<AnyNode, number>, ast: Syntax) {
  if (index !== 0 && index !== count - 1) return false
  const { parent, enclosing, ref } = ast
  const direction = index === 0 ? -1 : 1
  const equal = test.operator === '===' || test.operator === '=='
  const owner = parent(test)
  if (owner?.type === 'IfStatement' && owner.test === test) {
    const branch = owner.consequent
    const first = branch.type === 'BlockStatement' ? branch.body[0] : branch
    const stops = first?.type === 'ReturnStatement' && !first.argument
    for (const [move, delta] of moves) {
      if (delta !== direction || enclosing(move) !== enclosing(test)) continue
      if (equal && stops && move.start >= branch.end) return true
      if (!equal && move.start >= branch.start && move.end <= branch.end) return true
    }
    if (stops) return 'ambiguous'
  }
  if (owner?.type === 'AssignmentExpression' && owner.left.type === 'MemberExpression'
    && property(owner.left.property, owner.left.computed) === 'disabled') {
    const button = ref(owner.left.object)
    if (equal && button) for (const [move, delta] of moves) {
      const handler = enclosing(move)
      if (!handler || delta !== direction) continue
      const registration = parent(handler)
      const event = registration?.type === 'AssignmentExpression' ? registration.left
        : registration?.type === 'CallExpression' && string(registration.arguments[0]) === 'click' ? registration.callee : undefined
      if (event?.type === 'MemberExpression' && ref(event.object) === button
        && ['onclick', 'addEventListener'].includes(property(event.property, event.computed) ?? '')) return true
    }
    return 'ambiguous'
  }
  return false
}

/** Follow the concrete page read, its cursor writes and any direct setter
 * parameters. Reordering is a source permutation plus a translation of fixed
 * indices. The program still owns all guards, listeners and rendering. */
function analyze(html: string) {
  if (!/<script\b/i.test(html)) return
  const { inputs, labels } = scripts(html)
  const ast = syntax(inputs)
  const { nodes, ref, parent, enclosing, key, source } = ast
  const arrays = nodes.filter((n): n is VariableDeclarator => n.type === 'VariableDeclarator'
    && n.id.type === 'Identifier' && n.init?.type === 'ArrayExpression')
  const accesses = new Map<string, Extract<AnyNode, { type: 'MemberExpression' }>[]>()
  for (const node of nodes) if (node.type === 'MemberExpression') {
    const owner = ref(node.object)
    if (owner) {
      const items = accesses.get(owner) ?? []
      items.push(node)
      accesses.set(owner, items)
    }
  }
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
  const candidates: RoutePlan[] = []
  for (const list of arrays) {
    const identity = ref(list.id)
    if (!identity) continue
    const reads = accesses.get(identity)
    if (!reads?.some(m => m.computed && ref(m.property))) continue
    const lookupKeys = new Set(reads.flatMap(read => {
      const use = parent(read)
      const field = use && lookup(use, ast)?.key
      return field ? [field] : []
    }))
    if (lookupKeys.size > 1) continue
    const records = pagesOf(list, ast, [...lookupKeys][0])
    if (!records) continue
    const cursors = new Set(reads.filter(m => m.computed).map(m => ref(m.property)).filter(Boolean))
    for (const cursor of cursors) {
      if (!cursor) continue
      const writes = assignments.filter(a => ref(a.type === 'AssignmentExpression' ? a.left : a.argument) === cursor)
      // A traversal inside one render (e.g. for (let i=0; ...; i++)) is
      // not a page cursor that lives across actions.
      if (!writes.some(a => enclosing(a) !== enclosing(list) && parent(a)?.type !== 'ForStatement')) continue
      const { pages, identityField } = records
      const fixed: FixedAction[] = []
      const pinned = new Map<AnyNode, string>()
      const conditions: Condition[] = []
      const scopes = new Set<AnyNode>()
      let issue: string | undefined
      let relative = false
      const pin = (node: AnyNode) => {
        const index = indexOf(node)
        if (index !== undefined && pages[index]) pinned.set(node, pages[index].id)
      }
      const movements = new Map<AnyNode, number>()
      const destinations = new Set([cursor])
      const length = (node: AnyNode) => node.type === 'MemberExpression' && ref(node.object) === identity
        && property(node.property, node.computed) === 'length'
      const link = (action: AnyNode, target: AnyNode, numeric: boolean) => {
        const index = indexOf(target)
        const id = numeric ? index === undefined ? undefined : pages[index]?.id : string(target)
        if (id && pages.some(page => page.id === id)) {
          fixed.push({ key: key(target), ...actionLabel(action, ast, labels), target: id, node: target, numeric })
          if (numeric) pin(target)
          return true
        }
        return false
      }
      const route = (action: AnyNode, expr: AnyNode, indexed = true) => {
        const scope = enclosing(action)
        if (scope) scopes.add(scope)
        if (link(action, expr, indexed)) return
        if (indexed && expr.type === 'BinaryExpression' && (expr.operator === '+' || expr.operator === '-')
          && ref(expr.left) === cursor && number(expr.right) === 1) {
          relative = true
          movements.set(action, expr.operator === '+' ? 1 : -1)
          return
        }
        if (indexed && expr.type === 'BinaryExpression' && expr.operator === '%' && length(expr.right)) {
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
          if (method === 'indexOf' && identityField === '' && arg) return route(action, arg, false)
          const match = lookup(expr, ast)
          if (match && match.key === identityField) return route(action, match.value, false)
        }
        // A named function assigning the cursor from a parameter owns that
        // parameter in its local comparisons and in direct callers only.
        if (isFunction(scope) && expr.type === 'Identifier') {
          const index = scope.params.findIndex(param => param.type === 'Identifier' && ref(param) === ref(expr))
          const declaration = parent(scope)
          const name = scope.type === 'FunctionDeclaration' ? scope.id
            : declaration?.type === 'VariableDeclarator' ? declaration.id : undefined
          const binding = name && ref(name)
          if (index >= 0 && binding && ref(expr) && !destinations.has(ref(expr)!)) {
            destinations.add(ref(expr)!)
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
      for (const node of reads) {
        if (node.computed && !destinations.has(ref(node.property) ?? '')) {
          const index = node.property
          if (indexOf(index) !== undefined) pin(index)
          else if (index.type !== 'BinaryExpression' || !['+', '-'].includes(index.operator)
            || ref(index.left) !== cursor || number(index.right) !== 1)
            issue = '无法确认 ' + source(node) + ' 读取的是固定页还是相对位置'
        }
        const use = parent(node)
        const method = property(node.property, node.computed)
        if (use?.type === 'AssignmentExpression' && use.left === node || use?.type === 'CallExpression'
          && method && /^(?:sort|reverse|push|pop|shift|unshift|splice|copyWithin|fill)$/.test(method))
          issue = '程序会自行增删或排列页面'
      }
      if (pages.some(page => !pure(page.node)) || assignments.some(a => a.type === 'AssignmentExpression' && ref(a.left) === identity))
        issue = '页面内容在运行时创建或替换'
      for (const node of nodes) {
        if (node.type === 'SwitchStatement' && destinations.has(ref(node.discriminant) ?? '')) {
          for (const branch of node.cases) if (branch.test) pin(branch.test)
        }
        if (node.type !== 'BinaryExpression') continue
        const right = indexOf(node.right), left = indexOf(node.left)
        if (right === undefined && left === undefined) continue
        const value = right === undefined ? node.left : node.right
        const compared = right === undefined ? node.right : node.left
        const comparedRef = ref(compared)
        if (comparedRef && destinations.has(comparedRef)) {
          if (['===', '!==', '==', '!='].includes(node.operator)) {
            const edge = comparedRef === cursor && edgeComparison(node, indexOf(value)!, pages.length, movements, ast)
            if (edge === 'ambiguous') issue = '无法确认 ' + source(node) + ' 判断的是页面还是前后边界'
            else if (!edge) pin(value)
          }
          continue
        }
        if (number(value) === undefined) continue
        if (!['<', '>', '<=', '>=', '===', '!=='].includes(node.operator) || !scopes.has(enclosing(node)!)) continue
        let owner = parent(node)
        while (owner?.type === 'LogicalExpression') owner = parent(owner)
        if (owner?.type !== 'IfStatement' && owner?.type !== 'ConditionalExpression') continue
        conditions.push({ key: key(value), label: source(node), value: number(value)!, node: value,
          description: conditionDescription(node, owner, ast) })
      }
      if (!relative) issue = '未找到相对前进或后退'
      candidates.push({ name: source(list.id), fixed, conditions, pinned, pages, orderIssue: issue })
    }
  }
  candidates.push(...dispatchRoutes(ast))
  return candidates.length === 1 ? { ...candidates[0], ast } : undefined
}

export function inspectProgramRoutes(html: string): ProgramRoutes | undefined {
  const plan = analyze(html)
  if (!plan) return
  return {
    name: plan.name,
    pages: plan.pages.map(({ id, title, fields }) => ({ id, title, fields: fields.map(({ key, value }) => ({ key, value })) })),
    fixed: plan.fixed.map(({ key, label, target, title }) => ({ key, label, target, title })),
    conditions: plan.conditions.map(({ key, label, value, description }) => ({ key, label, value, description })),
    relative: !plan.orderIssue, orderIssue: plan.orderIssue,
  }
}

function splice(source: string, patches: Patch[]) {
  let boundary = source.length
  for (const patch of patches.sort((a, b) => b.start - a.start)) {
    if (patch.end > boundary) return
    source = source.slice(0, patch.start) + patch.text + source.slice(patch.end)
    boundary = patch.start
  }
  return source
}

function literal(value: string) {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/** The caller owns the revision check and the single history transaction. */
export function applyProgramRouteEdit(html: string, edit: ProgramRouteEdit): string | undefined {
  return applyProgramRouteEdits(html, [edit])
}

/** Resolve every target against one snapshot. When a page moves, edits to its
 * own fields and internal links move with the record, including fixed links. */
export function applyProgramRouteEdits(html: string, edits: readonly ProgramRouteEdit[]): string | undefined {
  const plan = analyze(html)
  if (!plan || !edits.length) return
  const { orderIssue, pages, fixed, ast, conditions, pinned } = plan
  const patches: Patch[] = []
  const attributes = new Map<Script, Patch[]>()
  const orders = edits.filter(edit => edit.kind === 'order')
  const ids = orders[0]?.ids ?? pages.map(page => page.id)
  if (orders.length && (orders.length !== 1 || orderIssue || ids.length !== pages.length
    || new Set(ids).size !== pages.length || pages.some(page => !ids.includes(page.id)))) return
  const children = new Map<Page, Patch[]>()
  const replace = (node: AnyNode, text: string) => {
    const script = ast.script(node)
    const owner = orders.length && pages.find(page => ast.script(page.node) === script
      && page.node.start < node.start && node.end <= page.node.end)
    if (owner) {
      const inside = children.get(owner) ?? []
      inside.push({ start: node.start - owner.node.start, end: node.end - owner.node.start, text })
      children.set(owner, inside)
    } else if (script.attribute) {
      const inside = attributes.get(script) ?? []
      inside.push({ start: node.start, end: node.end, text })
      attributes.set(script, inside)
    } else patches.push({ start: script.offset + node.start, end: script.offset + node.end, text })
  }
  for (const edit of edits) switch (edit.kind) {
    case 'order': break
    case 'field': {
      const field = pages.find(p => p.id === edit.id)?.fields.find(f => f.key === edit.key)
      if (!field || typeof edit.value !== 'string') return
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
      replace(condition.node, String(edit.value))
      break
    }
    default: return
  }
  if (orders.length) {
    for (const [node, id] of pinned) {
      const index = ids.indexOf(id)
      if (index !== pages.findIndex(page => page.id === id)) replace(node, String(index))
    }
    for (const [index, id] of ids.entries()) {
      const page = pages.find(p => p.id === id)!
      if (pages[index] === page && !children.has(page)) continue
      const text = splice(ast.source(page.node), children.get(page) ?? [])
      if (text === undefined) return
      replace(pages[index].node, text)
    }
  }
  for (const [script, edits] of attributes) {
    const value = splice(script.code, edits)
    if (value === undefined) return
    const attribute = script.attribute!
    patches.push({ ...attribute.valueSpan!, text: escapeHtmlAttribute(value, attribute.quote) })
  }
  return splice(html, patches)
}
