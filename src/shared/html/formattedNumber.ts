import type { AnyNode } from 'acorn'
import { isFunction, number, property, string, type Syntax } from './programRouteSyntax'

type Scope = Map<AnyNode, AnyNode>
type Span = { from: number; to: number }
type Format = { prefix: string; suffix: string; clock?: true; start?: Span; separator?: string }
export type FormattedNumber = Span & Format & { text: string }

function seconds(value: string) {
  const parts = /^(\d{2}|[1-9]\d{2,}):([0-5]\d)$/.exec(value)
  if (parts) return Number(parts[1]) * 60 + Number(parts[2])
}
function clock(n: number) {
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
}

export function replaceFormattedNumber(source: string, field: FormattedNumber, value: string) {
  const { prefix, suffix, start, separator, from, to } = field
  const invalid = () => new Error('这段文字与数据联动，请保留原格式，例如“' + field.text + '”。')
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) throw invalid()
  const raw = value.slice(prefix.length, value.length - suffix.length)
  const numberText = start && separator ? raw.slice(5 + separator.length) : raw
  const amount = field.clock ? seconds(numberText) : Number(numberText)
  if (amount == null || !Number.isFinite(amount) || amount <= 0 || field.clock && !Number.isSafeInteger(amount) ||
    (field.clock ? clock(amount) : String(amount)) !== numberText) throw invalid()
  if (start && separator) {
    const time = raw.slice(0, 5), begin = seconds(time)
    if (begin == null || raw.slice(5, 5 + separator.length) !== separator ||
      begin >= amount || amount > 24 * 60) throw new Error('请保留原有时间格式，结束时间需晚于开始时间。')
    // The start and duration belong to the same record. Keep the expression
    // computing end time, validation, sorting and every other read intact.
    source = source.slice(0, start.from) + time + source.slice(start.to)
    return source.slice(0, from) + (amount - begin) + source.slice(to)
  }
  return source.slice(0, from) + amount + source.slice(to)
}

const method = (n: AnyNode, name: string) => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' &&
  property(n.callee.property, n.callee.computed) === name ? n.callee.object : undefined

// A reversible display is a projection of a particular data literal. Never
// infer the input from a coincidentally matching price, period or duration.
export function numberFormats(ast: Syntax, read: (node: AnyNode | undefined, row: Scope) => AnyNode | undefined,
  scopes: (loop?: AnyNode) => Scope[] | undefined) {
  const start = (node: AnyNode) => ast.script(node).offset + node.start
  const ref = (n: AnyNode | undefined) => n?.type === 'Identifier' ? ast.bindingAt(n, n.name) : undefined
  const builtin = (n: AnyNode, name: string) => n.type === 'Identifier' && n.name === name && !ref(n)
  function callback(n: AnyNode) {
    if (n.type !== 'CallExpression' || n.arguments.length !== 1) return
    const id = ref(n.callee)
    const decl = id && ast.parent(id)
    const fn = decl?.type === 'VariableDeclarator' ? decl.init : decl
    if (!fn || !isFunction(fn) || fn.params.length !== 1 || fn.params[0].type !== 'Identifier') return
    if (decl?.type === 'VariableDeclarator') {
      const parent = ast.parent(decl)
      if (parent?.type !== 'VariableDeclaration' || parent.kind !== 'const') return
    }
    const b = fn.body
    const body = b.type === 'BlockStatement'
      ? b.body.length === 1 && b.body[0].type === 'ReturnStatement' && b.body[0].argument : b
    if (body) return { body, param: fn.params[0], input: n.arguments[0] }
  }

  // Recognize floor(n / 60) and n % 60 with zero padding. Both must use
  // exactly the same parameter, even when padding lives in a helper.
  function unpad(n: AnyNode): AnyNode | undefined {
    const helper = callback(n)
    const call = helper?.body ?? n
    const stringify = method(call, 'padStart')
    if (call.type !== 'CallExpression' || call.arguments.length !== 2 ||
      number(call.arguments[0]) !== 2 || string(call.arguments[1]) !== '0' ||
      stringify?.type !== 'CallExpression' || !builtin(stringify.callee, 'String') || stringify.arguments.length !== 1) return
    const value = stringify.arguments[0]
    return helper ? ref(value) === helper.param ? helper.input : undefined : value
  }
  function clockInput(node: AnyNode) {
    const fn = callback(node)
    if (!fn) return
    const { body, param } = fn
    let high: AnyNode, low: AnyNode
    if (body.type === 'TemplateLiteral' && body.expressions.length === 2 &&
      body.quasis.map(q => q.value.cooked).join('|') === '|:|') {
      [high, low] = body.expressions
    } else if (body.type === 'BinaryExpression' && body.operator === '+' &&
      body.left.type === 'BinaryExpression' && body.left.operator === '+' && string(body.left.right) === ':') {
      high = body.left.left
      low = body.right
    } else return
    const floor = unpad(high), rem = unpad(low)
    const math = floor && method(floor, 'floor')
    if (floor?.type !== 'CallExpression' || floor.arguments.length !== 1 || !math || !builtin(math, 'Math')) return
    const div = floor.arguments[0]
    if (div.type === 'BinaryExpression' && div.operator === '/' && number(div.right) === 60 && ref(div.left) === param &&
      rem?.type === 'BinaryExpression' && rem.operator === '%' && number(rem.right) === 60 && ref(rem.left) === param)
      return fn.input
  }

  // A named map callback can receive a projection rather than the original
  // row. Sorting changes its position, never its key or literal fields.
  const mapped = new Map<AnyNode, Scope[]>()
  let callers: Map<AnyNode, AnyNode | null> | undefined
  function rows(loop: AnyNode) {
    if (loop.type !== 'FunctionDeclaration') return scopes(loop) ?? []
    const param = loop.params[0]
    if (!loop.id || param?.type !== 'Identifier') return []
    const cached = mapped.get(loop)
    if (cached) return cached
    const result: Scope[] = []
    mapped.set(loop, result)
    if (!callers) {
      callers = new Map()
      for (const node of ast.nodes) {
        if (node.type !== 'CallExpression' || !method(node, 'map')) continue
        const id = ref(node.arguments[0])
        if (id) callers.set(id, callers.has(id) ? null : node)
      }
    }
    const call = callers.get(loop.id)
    if (!call) return result
    let list = read(method(call, 'map'), new Map())
    if (list) list = method(list, 'sort') ?? list
    if (list?.type !== 'CallExpression' || !method(list, 'map')) return result
    const fn = list.arguments[0]
    if (!isFunction(fn)) return result
    let body: AnyNode = fn.body
    if (body.type === 'BlockStatement') {
      const tail = body.body.at(-1)
      if (tail?.type !== 'ReturnStatement' || !tail.argument ||
        body.body.slice(0, -1).some(s => s.type !== 'VariableDeclaration' || s.kind !== 'const')) return result
      body = tail.argument
    }
    if (body.type === 'ObjectExpression') for (const scope of scopes(list) ?? [])
      result.push(new Map(scope).set(param, body))
    return result
  }

  function range(n: AnyNode, scope: Scope) {
    if (n.type !== 'BinaryExpression' || n.operator !== '+' || n.left.type !== 'BinaryExpression' ||
      n.left.operator !== '+') return
    const separator = string(n.left.right)
    const time = read(n.left.left, scope), value = string(time)
    if (!time || !separator || !value || value.length !== 5 || seconds(value) == null || !belongs(time, scope)) return
    const end = read(clockInput(n.right), scope)
    if (end?.type !== 'BinaryExpression' || end.operator !== '+') return
    const begin = read(end.left, scope)
    if (begin?.type !== 'BinaryExpression' || begin.operator !== '+' ||
      begin.left.type !== 'BinaryExpression' || begin.left.operator !== '*' || number(begin.left.right) !== 60) return
    const major = ref(begin.left.left), minor = ref(begin.right)
    const pattern = major && ast.parent(major)
    if (!major || !minor || pattern?.type !== 'ArrayPattern' || pattern.elements[0] !== major || pattern.elements[1] !== minor) return
    const decl = ast.parent(pattern)
    if (decl?.type !== 'VariableDeclarator' || decl.init?.type !== 'CallExpression' ||
      decl.init.arguments.length !== 1 || !builtin(decl.init.arguments[0], 'Number')) return
    const split = method(decl.init, 'map')
    if (split?.type !== 'CallExpression' || split.arguments.length !== 1 || string(split.arguments[0]) !== ':' ||
      read(method(split, 'split'), scope) !== time || ast.source(time).slice(1, -1) !== value) return
    const from = start(time) + 1
    return { amount: read(end.right, scope), start: { from, to: from + 5 }, value, separator }
  }

  function belongs(literal: AnyNode, scope: Scope) {
    // A shared configuration value read inside every row is not that row's
    // price. A direct tuple cell or an own field of its object is.
    const parent = ast.parent(literal)
    const owner = parent?.type === 'Property' ? ast.parent(parent) : parent
    for (const node of scope.values()) if (node === literal || node === owner) return true
    return false
  }

  function field(expression: AnyNode, scope: Scope, prefix: string, suffix: string) {
    const node = read(expression, scope)
    if (!node) return
    const interval = range(node, scope)
    const input = clockInput(node)
    let literal = interval ? interval.amount : input ? read(input, scope) : node
    if (node.type === 'TemplateLiteral' && node.expressions.length === 1) {
      prefix += node.quasis[0].value.cooked ?? ''
      suffix = (node.quasis[1].value.cooked ?? '') + suffix
      literal = read(node.expressions[0], scope)
    }
    if ((!input && !interval && !prefix && !suffix) || literal?.type !== 'Literal' || typeof literal.value !== 'number') return
    const parent = ast.parent(literal)
    if (!(parent?.type === 'Property' && parent.value === literal || parent?.type === 'ArrayExpression')) return
    const amount = literal.value
    if (!Number.isFinite(amount) || amount <= 0 || (input || interval) && !Number.isSafeInteger(amount)) return
    // A tuple cell may itself be a formatted template that refers to a
    // constant configuration value, e.g. a labeled duration in an info list.
    const cell = node.type === 'TemplateLiteral' && belongs(node, scope)
    if (!cell && !belongs(literal, scope)) return
    const from = start(literal)
    const formatted = interval ? interval.value + interval.separator + clock(seconds(interval.value)! + amount)
      : input ? clock(amount) : String(amount)
    const data: FormattedNumber = { from, to: from + literal.end - literal.start, text: prefix + formatted + suffix,
      prefix, suffix, ...(input || interval ? { clock: true } : {}),
      ...(interval && { start: interval.start, separator: interval.separator }) }
    return { scope, literal, data, cell }
  }
  // A generated accessible name can locate a row even without data-id.
  // The row's own name and this exact numeric source must both participate.
  // Unknown values, translated labels and independent UI state are opaque.
  function label(node: AnyNode, scope: Scope, literal: AnyNode) {
    const parent = ast.parent(literal)
    if (parent?.type !== 'Property') return
    const row = ast.parent(parent)
    let name = false, amount = false
    function part(n: AnyNode): string | undefined {
      if (n.type === 'BinaryExpression' && n.operator === '+') {
        const left = part(n.left), right = part(n.right)
        if (left != null && right != null) return left + right
      } else if (n.type === 'TemplateLiteral') {
        let result = n.quasis[0].value.cooked ?? ''
        for (const [i,expr] of n.expressions.entries()) {
          const value = part(expr)
          if (value == null) return
          result += value + n.quasis[i+1].value.cooked
        }
        return result
      } else if (n.type === 'MemberExpression' && read(n.object, scope) === row) {
        const field = read(n, scope)
        if (field === literal) { amount = true; return String(number(field)) }
        const value = string(field)
        if (value?.trim()) { name = true; return value }
      } else return string(n) ?? undefined
    }
    const value = part(node)
    if (name && amount) return value
  }
  function fields(expression: AnyNode, loop?: AnyNode, prefix = '', suffix = '', entries?: Scope[]) {
    if (!loop || !['CallExpression', 'MemberExpression', 'Identifier'].includes(expression.type)) return []
    if (expression.type === 'CallExpression' && !clockInput(expression)) return []
    const result: NonNullable<ReturnType<typeof field>>[] = []
    for (const row of entries ?? rows(loop)) {
      const candidate = field(expression, row, prefix, suffix)
      if (candidate) result.push(candidate)
    }
    return result
  }
  return { fields, label }
}
