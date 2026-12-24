import type { AnyNode } from 'acorn'
import { canvasDrawing, canvasLists, suggestClickAreas, type ClickArea } from './programCanvasAreas'
import { isFunction, number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'

export type Scalar = string | number | boolean
export type ProgramCell = { sheet: string; cell: string }
export type ProgramReading = {
  reading: ProgramCell
  address: string
  assetId?: string
  current?: ProgramCell
  value: number | boolean | string
}

export function selectedProgramCell(cells: ProgramReading[], ref?: ProgramCell) {
  return ref && cells.find(({ reading }) => reading.sheet === ref.sheet && reading.cell === ref.cell)
}

type Field = { key: string; value: Scalar; source?: string; area?: ClickArea; reading?: ProgramCell }
type Span = { start: number; end: number; subtract?: boolean
  term?: { start: number; end: number; origin: string } }
export interface ProgramDataRows {
  name: string
  key: string
  rows: { id: string; title: string; fields: Field[]; offsets?: Partial<Record<'x' | 'y', Field>> }[]
  orderIssue?: string
  localWindow?: boolean
  drawing?: boolean
}
export type ProgramDataEdit =
  | { kind: 'order'; group: string; ids: string[] }
  | ({ kind: 'move'; group: string; id: string; moveArea?: string } & ({ x: number; y: number } | { dx: number; dy: number }))
  | { kind: 'field'; group: string; id: string; key: string; value: Scalar; moveArea?: string }
  | { kind: 'cell'; group: string; id: string; key: string; value: Scalar; reading?: ProgramCell }

export function scalar(node: AnyNode): Scalar | undefined {
  if (node.type === 'Literal' && typeof node.value === 'boolean') return node.value
  const value = number(node)
  return value !== undefined && Number.isFinite(value) ? value : string(node) ?? undefined
}

// The field itself contains the read. A plain source directory without the
// workbook can still run using the value at the time of linking.
function cellRead(node: AnyNode, ast: Syntax) {
  if (node.type !== 'ConditionalExpression' || ast.bindingAt(node, 'window') !== undefined) return
  const isBook = (expr: AnyNode) => expr.type === 'MemberExpression' && property(expr.property, expr.computed) === 'workbook'
    && expr.object.type === 'Identifier' && expr.object.name === 'window'
  const read = node.consequent
  if (!isBook(node.test) || read.type !== 'CallExpression' || read.arguments.length !== 1 ||
    read.callee.type !== 'MemberExpression' || property(read.callee.property, read.callee.computed) !== 'cell') return
  const open = read.callee.object
  if (open.type !== 'CallExpression' || open.arguments.length !== 1 || open.callee.type !== 'MemberExpression'
    || property(open.callee.property, open.callee.computed) !== 'sheet' || !isBook(open.callee.object)) return
  const sheet = string(open.arguments[0]), cell = string(read.arguments[0]), value = scalar(node.alternate)
  if (sheet && cell && value !== undefined) return { reading: { sheet, cell }, value }
}

/** Only a linked number needs a value. A page using the raw cell API can
 * intentionally read null, for example to count empty rows. */
export function linkedProgramNumbers(html: string, modules: { text: string }[]) {
  const ast = syntax([...scripts(html).inputs, ...modules.flatMap(({ text }) => scripts(text, 'module').inputs)])
  const numbers: ProgramCell[] = []
  for (const node of ast.nodes) {
    const field = cellRead(node, ast)
    if (typeof field?.value === 'number') numbers.push(field.reading)
  }
  return numbers
}

/** Follow the actual declaration, including a nested configuration property
 * or an immediate map. Keep the calculation outside the editable literals. */
function declaration(cursor: AnyNode, ast: Syntax) {
  const keys: string[] = []
  for (;;) {
    const parent = ast.parent(cursor)
    const input = ast.script(cursor)
    if (input.dataId !== undefined && cursor === input.root) {
      const name = JSON.stringify([input.dataId, ...keys])
      return { name, binding: name, external: true }
    }
    if (parent?.type === 'AssignmentExpression' && parent.operator === '=' && parent.right === cursor &&
      parent.left.type === 'MemberExpression' && parent.left.object.type === 'Identifier') {
      const root = parent.left.object.name, key = property(parent.left.property, parent.left.computed)
      if (!key || !['window', 'globalThis', 'self'].includes(root) || ast.bindingAt(parent, root) !== undefined) return
      const name = [root, key, ...keys].join('.')
      // Public data can be consumed through aliases or another script.
      return { name, binding: 'global:' + name, external: true }
    }
    if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && cursor === parent.init) {
      const binding = ast.ref(parent.id)
      if (binding) return { name: [parent.id.name, ...keys].join('.'),
        binding: binding + keys.map(key => '/' + JSON.stringify(key)).join('') }
      return
    }
    if (parent?.type !== 'Property' || parent.value !== cursor) return
    const key = property(parent.key, parent.computed), object = ast.parent(parent)
    if (!key || object?.type !== 'ObjectExpression' || object.properties.some(other =>
      other.type !== 'Property' || other !== parent && (!property(other.key, other.computed) || property(other.key, other.computed) === key))) return
    keys.unshift(key)
    cursor = object
  }
}

function owner(array: AnyNode, ast: Syntax) {
  const member = ast.parent(array)
  let orderIssue: string | undefined
  if (member?.type === 'MemberExpression' && property(member.property, member.computed) === 'map') {
    const call = ast.parent(member)
    if (call?.type !== 'CallExpression' || call.callee !== member) return
    const callback = call.arguments[0]
    if (!(callback?.type === 'ArrowFunctionExpression' || callback?.type === 'FunctionExpression') || callback.params.length > 1)
      orderIssue = '派生计算可能依赖原行号，请在源码中核对。'
    array = call
  }
  const list = declaration(array, ast)
  return list && { ...list, orderIssue: list.external ? '全局数据可在其他脚本中按行号使用。此处可修改字段。' : orderIssue }
}

function checkOrder(binding: string, ast: Syntax) {
  const fixed = '程序按固定行号读取数据。请在源码中一起调整引用。'
  const indices = new Set<string>()
  const rowIndices = new Set<string>()
  let iterated = false
  for (const node of ast.nodes) {
    if (node.type === 'VariableDeclarator' && node.init && ast.ref(node.init) === binding ||
        node.type === 'AssignmentExpression' && (ast.ref(node.right) === binding || ast.ref(node.left) === binding) ||
        node.type === 'CallExpression' && node.arguments.some(arg => ast.ref(arg) === binding))
      return '此列表另有引用，请在源码中核对顺序。'
    if (node.type !== 'MemberExpression' || ast.ref(node.object) !== binding) continue
    const action = property(node.property, node.computed)
    if (action === 'length') continue
    if (action === 'map' || action === 'forEach') {
      const call = ast.parent(node)
      if (call?.type !== 'CallExpression' || call.callee !== node) return fixed
      iterated = true
      const callback = call.arguments[0]
      const position = isFunction(callback) && callback.params[1]
      const index = position && ast.ref(position.type === 'AssignmentPattern' ? position.left : position)
      if (index) rowIndices.add(index)
      continue
    }
    if (action === 'filter' || action === 'find' || action === 'findIndex' || action === 'some' || action === 'every') continue
    const index = node.computed && ast.ref(node.property)
    if (!index) return fixed
    indices.add(index)
  }
  if (indices.size || rowIndices.size) for (const node of ast.nodes) {
    // A parallel column indexed by the same callback parameter would keep
    // its old positions while the rows moved. Keep field edits independent.
    if (node.type === 'MemberExpression' && ast.ref(node.object) !== binding) {
      const call = ast.parent(node)
      const position = node.computed && !string(node.property) ? node.property
        : property(node.property, node.computed) === 'at' && call?.type === 'CallExpression' && call.callee === node
          ? call.arguments[0] : undefined
      if (position && rowIndices.has(ast.ref(position) ?? ''))
        return '程序用同一行号读取另一组数据。请在源码中一起调整，避免错位。'
    }
    if (isFunction(node) && node.params.some(param => {
      const id = ast.ref(param.type === 'AssignmentPattern' ? param.left : param)
      return id && indices.has(id) && !rowIndices.has(id)
    })) return '程序还按传入的行号取值，请在源码中核对引用。'
    if (node.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(node.operator) &&
        (indices.has(ast.ref(node.left) ?? '') && (number(node.right) ?? -1) >= 0 ||
          indices.has(ast.ref(node.right) ?? '') && (number(node.left) ?? -1) >= 0)) return fixed
    const value = node.type === 'VariableDeclarator' ? node.init : node.type === 'AssignmentExpression' ? node.right
      : node.type === 'Property' ? node.value : undefined
    if (!value || (number(value) ?? -1) < 0 && !/^\d+$/.test(string(value) ?? '')) continue
    const variable = node.type === 'AssignmentExpression' ? ast.ref(node.left) : declaration(value, ast)?.binding
    if (variable && indices.has(variable)) return fixed
  }
  return iterated ? undefined : '未找到按当前顺序展示此列表的代码。'
}

/** A const binding alone does not make an object immutable. Follow only
 * literal declarations whose uses are reads or object spreads. */
function literalSources(ast: Syntax) {
  const sources = new Map<string, Extract<AnyNode, { type: 'ObjectExpression' | 'ArrayExpression' }>>()
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || ast.script(node).attribute ||
      node.init?.type !== 'ObjectExpression' && node.init?.type !== 'ArrayExpression') continue
    const declaration = ast.parent(node), id = ast.ref(node.id)
    if (id && declaration?.type === 'VariableDeclaration' && declaration.kind === 'const') sources.set(id, node.init)
  }
  for (const node of ast.nodes) {
    if (node.type !== 'Identifier') continue
    const id = ast.ref(node)
    if (!id || !sources.has(id)) continue
    const use = ast.parent(node)
    if (use?.type === 'VariableDeclarator' && use.id === node ||
      use?.type === 'Property' && !use.computed && use.key === node && !use.shorthand ||
      use?.type === 'SpreadElement' && ast.parent(use)?.type === 'ObjectExpression') continue
    if (use?.type === 'CallExpression' && use.arguments[0] === node && use.callee.type === 'MemberExpression') {
      const { object, property: method, computed } = use.callee
      if (object.type === 'Identifier' && object.name === 'Object' && !ast.bindingAt(object, object.name)
        && ['keys', 'values', 'entries'].includes(property(method, computed) ?? '')) continue
    }
    if (use?.type === 'MemberExpression') {
      if (use.property === node && !use.computed) continue
      const operation = ast.parent(use)
      if (!(operation?.type === 'AssignmentExpression' && operation.left === use ||
        operation?.type === 'UpdateExpression' || operation?.type === 'UnaryExpression' && operation.operator === 'delete' ||
        operation?.type === 'CallExpression' && operation.callee === use)) continue
    }
    sources.delete(id)
  }
  return sources
}

function inspect(html: string, pageName?: string, kind: 'html' | 'module' = 'html') {
  const ast = syntax(scripts(html, kind).inputs)
  const groups = programDataDeclarations(ast, pageName)
  const drawing = kind === 'module' && html.includes('fillRect') && canvasDrawing(ast)
  if (drawing && drawing.rectangles.size) groups.push({
    model: drawing.model, values: drawing.values, nodes: [...drawing.rectangles.keys()],
    binding: drawing.context, offset: 0, untrackedReads: true,
  })
  return groups
}

function lookupKey(ast: Syntax, source: AnyNode) {
  const member = ast.parent(source)
  if (member?.type !== 'MemberExpression' || member.object !== source) return
  const action = property(member.property, member.computed), call = ast.parent(member)
  if (action !== 'find' && action !== 'findIndex' || call?.type !== 'CallExpression' || call.callee !== member) return
  const predicate = call.arguments[0]
  if (!isFunction(predicate) || predicate.params.length !== 1 || predicate.params[0].type !== 'Identifier') return
  const row = ast.ref(predicate.params[0]), body = predicate.body
  const test = body.type !== 'BlockStatement' ? body : body.body.length === 1 && body.body[0].type === 'ReturnStatement'
    ? body.body[0].argument : null
  if (!row || test?.type !== 'BinaryExpression' || test.operator !== '===') return
  const field = (node: AnyNode) => node.type === 'MemberExpression' && ast.ref(node.object) === row
    ? property(node.property, node.computed) : undefined
  const left = field(test.left), right = field(test.right), key = left || right
  if (!key || left && right) return
  const value = left ? test.right : test.left
  const probe = ast.ref(value)
  if (scalar(value) !== undefined || probe && probe !== row && !probe.startsWith(row + '/')) return key
}

const candidateKey = (key: string) => /^(id|key|slug|code)$/i.test(key)

// A positional number may also look like a key. Follow the actual
// object painted or returned by the point lookup.
function canvasKeys(ast: Syntax, reader: AnyNode) {
  const row = ast.ref(reader), keys = new Set<string>()
  for (const use of ast.nodes) {
    if (use !== reader && (!row || use.type !== 'Identifier' || ast.ref(use) !== row)) continue
    const access = ast.parent(use)
    if (access?.type === 'MemberExpression' && access.object === use) {
      const key = property(access.property, access.computed)
      if (!key) return
      if (!candidateKey(key)) continue
      const action = ast.parent(access)
      if (action?.type === 'AssignmentExpression' && action.left === access ||
        action?.type === 'UpdateExpression' || action?.type === 'UnaryExpression' && action.operator === 'delete') return
      keys.add(key)
    } else if (use !== reader && !(access && 'test' in access && access.test === use ||
      access?.type === 'LogicalExpression' && access.left === use ||
      access?.type === 'MemberExpression' && !access.computed && access.property === use)) return
  }
  if (keys.size) return keys
}

// Only narrow competing keys when every reference to this declaration
// is accounted for. An alias or opaque callback can use another key.
function lookupKeys(ast: Syntax, binding: string, readers?: Map<AnyNode, AnyNode>) {
  const keys = new Set<string>()
  let complete = true
  for (const node of ast.nodes) {
    const ref = ast.ref(node)
    if (!ref || ref !== binding && !binding.startsWith(ref + '/')) continue
    const parent = ast.parent(node)
    if (parent?.type === 'VariableDeclarator' && parent.id === node ||
      parent?.type === 'Property' && !parent.computed && parent.key === node && !parent.shorthand ||
      parent?.type === 'MemberExpression' && !parent.computed && parent.property === node) continue
    // A static path is checked at the member itself. Passing its owner
    // elsewhere can also expose the nested list under a different name.
    if (ref !== binding) {
      if (parent?.type !== 'MemberExpression' || !property(parent.property, parent.computed)) complete = false
      continue
    }
    const reader = readers?.get(node)
    if (reader) {
      const consumed = canvasKeys(ast, reader)
      if (!consumed) complete = false
      else for (const key of consumed) keys.add(key)
      continue
    }
    const key = lookupKey(ast, node)
    if (key) keys.add(key)
    else complete = false
  }
  return { keys, complete }
}

function mergeKeys(fields: Field[], candidates: Field[], reads?: ReturnType<typeof lookupKeys>) {
  if (!reads?.keys.size || !candidates.length) return candidates
  const lookedUp = fields.filter(f => reads.keys.has(f.key))
  if (lookedUp.length !== reads.keys.size) return []
  // A predicate can also be a status filter. It can distinguish two
  // candidate keys, but cannot on its own replace a different record key.
  return reads.complete && lookedUp.some(f => candidates.includes(f)) ? lookedUp : [...new Set([...candidates, ...lookedUp])]
}

// In a dictionary the enclosing property identifies the record, including
// after a source reorder. Keep its key inside the row's merge span.
function dataEntries(node: AnyNode) {
  if (node.type === 'ArrayExpression') return node.elements
  if (node.type !== 'ObjectExpression') return
  const names = new Set<string>()
  for (const item of node.properties) {
    if (item.type !== 'Property' || item.kind !== 'init') return
    const name = property(item.key, item.computed)
    if (!name || name === '__proto__' || names.has(name)) return
    names.add(name)
  }
  return node.properties
}

type LiteralList = Extract<AnyNode, { type: 'ArrayExpression' }>
function literalSequence(node: AnyNode, ast: Syntax): node is LiteralList {
  return node.type === 'ArrayExpression' && node.elements.every(value =>
    value && (scalar(value) !== undefined || cellRead(value, ast)))
}

// Nested records have their own identities. A literal vector stays with its row.
function nestedCollection(node: AnyNode, ast: Syntax) {
  if (node.type === 'ArrayExpression') return node.elements.some(child => child?.type === 'ObjectExpression')
  return node.type === 'ObjectExpression' && node.properties.some(field => field.type === 'Property' &&
    (field.value.type === 'ObjectExpression' || field.value.type === 'ArrayExpression'
      && !literalSequence(field.value, ast)))
}

export function programDataDeclarations(ast: Syntax, pageName?: string, forMerge = false) {
  const sources = literalSources(ast)
  const canvas = canvasLists(ast)
  const groups: { model: ProgramDataRows; nodes: AnyNode[]; values: Map<string, Span>[]; offset: number; binding: string
    untrackedReads: boolean; after?: string }[] = []
  const covered = new Set<AnyNode>()
  const shared = new Set<string>()
  for (const node of ast.nodes) {
    if (covered.has(node)) continue
    const entries = dataEntries(node)
    if (!entries?.length || ast.script(node).attribute) continue
    const items = node.type === 'ObjectExpression' ? node.properties.filter(item =>
      item.type === 'Property' && !nestedCollection(item.value, ast)) : entries
    if (!items.length) continue
    const named = node.type === 'ObjectExpression'
    // A named call can wrap the actual array. Match its input for source
    // merging only. The result of the call need not expose the same records.
    const parent = ast.parent(node)
    const wrapped = forMerge && parent?.type === 'CallExpression' && parent.arguments.length === 1 && parent.arguments[0] === node
    const list = owner(wrapped ? parent : node, ast)
    if (!list || list.name === pageName) continue
    // A literal sequence has slots in this revision, not durable row keys.
    // Leave cross-revision edits to the ordinary source merge.
    const sequence = !named && items[0]?.type !== 'ObjectExpression'
    if (sequence && forMerge) continue
    const dictionary = named && items.some(item => item?.type === 'Property' && item.value.type !== 'ObjectExpression')
    if (!forMerge && (sequence || dictionary) && sources.get(list.binding) !== node) continue
    const rows: ProgramDataRows['rows'] = [], nodes: AnyNode[] = [], values: Map<string, Span>[] = []
    // An immediate map can redefine a lookup field on its result.
    const paired = canvas && (list.binding === canvas.drawing || list.binding === canvas.hit)
    const reads = !named && !wrapped && !list.external && (forMerge || paired) && parent?.type !== 'MemberExpression'
      ? lookupKeys(ast, list.binding, canvas?.readers) : undefined
    let unresolved = false, positional = sequence
    for (const item of items) {
      const name = item?.type === 'Property' ? property(item.key, item.computed) : undefined
      const row = item?.type === 'Property' ? item.value : item
      if (!row) break
      const editable = new Map<string, Field & { sequence?: LiteralList }>(), entries = new Map<string, Span>()
      const add = (key: string, value: Scalar, node: AnyNode, source?: string, reading?: ProgramCell) => {
        const offset = ast.script(node).offset
        editable.set(key, { key, value, ...(source && { source }), ...(reading && { reading }) })
        entries.set(key, { start: offset + node.start, end: offset + node.end })
      }
      if (sequence || name && row.type !== 'ObjectExpression') {
        const linked = cellRead(row, ast)
        const value = linked?.value ?? scalar(row)
        // A computed property has its own key but no editable literal. A
        // positional list cannot skip an item without shifting later items.
        if (value === undefined && !name) break
        const reading = linked?.reading
        if (value !== undefined) add('值', value, row, reading && reading.sheet + '!' + reading.cell, reading)
        // Keep the property's spelling and its value together when the author changes key order.
        rows.push({ id: name ? JSON.stringify(['entry', name]) : '@' + ast.key(row),
          title: name ?? String(value), fields: [...editable.values()] })
        nodes.push(item ?? row)
        values.push(entries)
        continue
      }
      if (row.type !== 'ObjectExpression') break
      // JavaScript applies properties left to right. An unknown spread can
      // mask earlier values, never later explicit overrides.
      for (const item of row.properties) {
        if (item.type === 'SpreadElement') {
          const object = sources.get(ast.ref(item.argument) ?? '')
          if (object?.type !== 'ObjectExpression') { unresolved = true; editable.clear(); continue }
          const keys = new Set<string>()
          const pure = object.properties.every(p => {
            if (p.type !== 'Property' || p.computed || p.kind !== 'init' || scalar(p.value) === undefined) return false
            const key = property(p.key, false)
            if (!key || key === '__proto__' || keys.has(key)) return false
            keys.add(key)
            return true
          })
          if (!pure) unresolved = true
          else shared.add(ast.ref(item.argument)!)
          for (const p of object.properties) {
            const key = p.type === 'Property' && property(p.key, p.computed)
            if (!key || p.type !== 'Property') editable.clear()
            else if (pure) add(key, scalar(p.value)!, p.value, ast.source(item.argument) + '.' + key)
            else editable.delete(key)
          }
          continue
        }
        const key = property(item.key, item.computed), value = scalar(item.value)
        const read = cellRead(item.value, ast)
        if (!key) { unresolved = true; editable.clear() }
        else if (read && key !== '__proto__') add(key, read.value, item.value, read.reading.sheet + '!' + read.reading.cell, read.reading)
        else if (literalSequence(item.value, ast) && item.kind === 'init'
          && key !== '__proto__' && !candidateKey(key)) {
          positional = true
          // Only the complete literal has an identity across revisions.
          if (forMerge) add(key, ast.source(item.value), item.value)
          else editable.set(key, { key, value: '', sequence: item.value })
        } else if (value === undefined || item.kind !== 'init' || key === '__proto__') { unresolved = true; editable.delete(key) }
        else add(key, value, item.value)
      }
      // Expand slots after resolving overrides and spreads. An actual field
      // named e.g. "days[0]" must never be redirected to a different value.
      for (const [key, field] of editable) {
        if (!field.sequence) continue
        editable.delete(key)
        field.sequence.elements.forEach((element, index) => {
          const slot = key + '[' + index + ']'
          if (!element || editable.has(slot)) return
          const linked = cellRead(element, ast), reading = linked?.reading
          add(slot, linked?.value ?? scalar(element)!, element, reading && reading.sheet + '!' + reading.cell, reading)
        })
      }
      const fields = [...editable.values()]
      if (name && item) {
        rows.push({ id: JSON.stringify(['property', name]), title: name, fields })
        nodes.push(item)
        values.push(entries)
        continue
      }
      const label = ['title', 'name', 'label', 'caption'].map(key => fields.find(f => f.key === key)?.value).find(Boolean)
      const candidates = fields.filter(f => candidateKey(f.key))
      // A paired move transfers a change between lists, just as a merge
      // transfers it between revisions. Neither can rely on field order.
      const keys = forMerge || paired ? mergeKeys(fields, candidates, reads) : candidates.slice(0, 1)
      const parts = keys.map(f => f.key + ':' + JSON.stringify(f.value)).sort()
      const complete = parts.length && (!forMerge || !keys.some(f => f.source))
      const id = !complete ? '@' + ast.key(row) : parts.length === 1 ? parts[0] : JSON.stringify(parts)
      rows.push({ id, title: String(label ?? keys[0]?.value ?? fields[0]?.value ?? '由程序生成'), fields: fields.filter(f => !keys.includes(f)) })
      nodes.push(row)
      values.push(entries)
    }
    if (rows.length !== items.length || !forMerge && new Set(rows.map(row => row.id)).size !== rows.length ||
      (named || unresolved) && !rows.some(row => row.fields.length)) continue
    // Key fields are deliberately not editable. Keep them visible when two
    // captions coincide; never present a syntax offset as a business key.
    const titles = new Set<string>(), repeated = new Set<string>()
    for (const row of rows) {
      if (titles.has(row.title)) repeated.add(row.title)
      titles.add(row.title)
    }
    for (const row of rows) if (repeated.has(row.title) && !row.id.startsWith('@')) row.title += ' · ' + row.id
    const orderIssue = named ? '按属性名定位，修改可用的字段。'
      : positional ? '按原位置修改初值，其他条目不移位。'
      : list.orderIssue || (unresolved ? '有些字段由程序生成。请在源码中核对顺序。' : checkOrder(list.binding, ast))
    const model = { name: list.name, key: ast.key(node), rows, orderIssue,
      ...(ast.bindingAt(node, 'window') !== undefined && { localWindow: true }) }
    if (named) for (const item of nodes) if (item.type === 'Property') covered.add(item.value)
    const group = { model, nodes, values, offset: ast.script(node).offset, binding: list.binding,
      untrackedReads: forMerge && !named && !reads?.complete }
    if (!forMerge || entries.length === items.length) {
      groups.push(group)
      continue
    }
    // The panel shows the siblings together. Only merge contiguous spans,
    // leaving the intervening list to its own keys and lookup rules.
    let start = 0, end = 0, after = ''
    for (const entry of [...entries, null]) {
      if (entry && entry === nodes[end]) { end++; continue }
      if (start < end) groups.push({ ...group, after, nodes: nodes.slice(start, end), values: values.slice(start, end),
        model: { ...model, rows: rows.slice(start, end) } })
      start = end
      if (entry?.type === 'Property') after = property(entry.key, entry.computed)!
    }
  }
  if (forMerge) groups.sort((a, b) => a.offset + a.nodes[0].start - (b.offset + b.nodes[0].start))
  // A spread already exposes the common values at their shared source.
  const visible = forMerge || !shared.size ? groups : groups.filter(group => !shared.has(group.binding))
  if (canvas) suggestClickAreas(ast, visible, canvas)
  return visible
}

/** Direct scalar properties only. The observed object identity selects a
 * declaration. An inherited, derived or workbook value has no such range. */
export function textRecordDeclarations(ast: Syntax, keys?: Set<string>) {
  const records: { node: AnyNode; id: string; fields: Map<string, { span: Span; value: string | number }> }[] = []
  for (const group of programDataDeclarations(ast)) {
    for (const [index, row] of group.model.rows.entries()) {
      const node = group.nodes[index]
      if (node.type !== 'ObjectExpression' || row.id.startsWith('@')) continue
      const fields = new Map<string, { span: Span; value: string | number }>()
      for (const field of row.fields) {
        const span = group.values[index].get(field.key)
        if (span && (!keys || keys.has(field.key)) && !field.source && !field.reading && typeof field.value !== 'boolean')
          fields.set(field.key, { span, value: field.value })
      }
      if (fields.size) records.push({ node, id: group.model.name + ' · ' + row.id, fields })
    }
  }
  for (const node of ast.nodes) {
    if (node.type !== 'ObjectExpression' || ast.parent(node)?.type !== 'VariableDeclarator') continue
    const owner = declaration(node, ast)
    if (!owner) continue
    const seen = new Set<string>(), fields = new Map<string, { span: Span; value: string | number }>()
    for (const item of node.properties) {
      const key = item.type === 'Property' && property(item.key, item.computed)
      if (!key || seen.has(key)) { fields.clear(); break }
      seen.add(key)
      const value = scalar(item.value)
      if ((!keys || keys.has(key)) && !candidateKey(key) && (typeof value === 'string' || typeof value === 'number')) {
        const offset = ast.script(node).offset
        fields.set(key, { value, span: { start: offset + item.value.start, end: offset + item.value.end } })
      }
    }
    if (fields.size) records.push({ node, id: owner.name, fields })
  }
  return records
}

export function inspectProgramDataRows(html: string, pageName?: string, kind: 'html' | 'module' = 'html'): ProgramDataRows[] {
  return inspect(html, pageName, kind).map(group => group.model)
}

/** A search address is in the current source, never the displayed order of
 * the list. Ambiguous shared literals keep their ordinary source selection. */
export function programListsAt(source: string, pageName: string | undefined, kind: 'html' | 'module',
  range?: { from: number; to: number }) {
  const groups = inspect(source, pageName, kind)
  const hits: { group: string; row: string; field: string }[] = []
  if (range && range.from < range.to) for (const { model, values } of groups) {
    values.forEach((fields, index) => {
      for (const [field, span] of fields) if (span.start <= range.from && span.end >= range.to)
        hits.push({ group: model.key, row: model.rows[index].id, field })
    })
  }
  return { lists: groups.map(group => group.model), target: hits.length === 1 ? hits[0] : undefined }
}

/** The caller checks the exact current HTML before applying the returned
 * source through its normal document transaction. */
export function writeProgramValue(source: string, { start, end, subtract }: Span, value: Scalar) {
  let encoded = JSON.stringify(subtract && typeof value === 'number' ? -value : value).replace(/</g, '\\u003c')
  if (encoded.startsWith('-') && source[start - 1] === '-') encoded = ' ' + encoded
  return source.slice(0, start) + encoded + source.slice(end)
}

export function writeProgramCell(html: string, span: Span, reading: ProgramCell, value: Scalar) {
  const quote = (value: Scalar) => JSON.stringify(value).replace(/</g, '\\u003c')
  const call = 'window.workbook.sheet(' + quote(reading.sheet) + ').cell(' + quote(reading.cell) + ')'
  return html.slice(0, span.start) + 'window.workbook ? ' + call + ' : ' + quote(value) + html.slice(span.end)
}

export function applyProgramDataEdit(html: string, edit: ProgramDataEdit, kind: 'html' | 'module' = 'html'): string | undefined {
  const groups = inspect(html, undefined, kind)
  const group = groups.find(group => group.model.key === edit.group)
  if (!group) return
  const { nodes, values, model, offset } = group
  if (edit.kind !== 'order') {
    const index = model.rows.findIndex(row => row.id === edit.id)
    if (edit.kind === 'cell') {
      const field = model.rows[index]?.fields.find(field => field.key === edit.key)
      const span = values[index]?.get(edit.key)
      if (!span || !field || field.source && !field.reading || model.drawing || model.localWindow || typeof field.value !== typeof edit.value) return
      if (!edit.reading) return field.reading ? writeProgramValue(html, span, edit.value) : undefined
      return writeProgramCell(html, span, edit.reading, edit.value)
    }
    const changes: (Span & { value: Scalar })[] = []
    const relative = edit.kind === 'move' && 'dx' in edit
    const fields = edit.kind === 'field' ? [edit] : relative ? [{ key: 'x', value: edit.dx }, { key: 'y', value: edit.dy }]
      : [{ key: 'x', value: edit.x }, { key: 'y', value: edit.y }]
    const row = model.rows[index]
    for (const { key, value: input } of fields) {
      const field = row?.fields.find(field => field.key === key) ?? (relative && (key === 'x' || key === 'y') ? row?.offsets?.[key] : undefined)
      const value = relative && typeof field?.value === 'number' && typeof input === 'number' ? field.value + input : input
      const span = values[index]?.get(key)
      if (!field || field.reading || !span || typeof field.value !== typeof value || typeof value === 'number' && !Number.isFinite(value)) return
      if (edit.kind === 'move' && (field.source || typeof value !== 'number')) return
      if (field.value === value) continue
      changes.push({ ...span, value })
      if (edit.moveArea !== undefined) {
        const area = field.area
        if (!area || area.group !== edit.moveArea || typeof field.value !== 'number' || typeof value !== 'number') return
        const target = groups.find(item => item.model.key === area.group)
        const position = target?.values[target.model.rows.findIndex(row => row.id === edit.id)]?.get(area.key)
        const next = area.origin + (value - field.value)
        if (!position || !Number.isFinite(next)) return
        changes.push({ ...position, value: next })
      }
    }
    for (const change of changes.sort((a, b) => b.start - a.start))
      html = writeProgramValue(html, change, change.value)
    return html
  }
  if (model.orderIssue || edit.ids.length !== nodes.length || new Set(edit.ids).size !== nodes.length) return
  const source = new Map(model.rows.map((row, i) => [row.id, html.slice(offset + nodes[i].start, offset + nodes[i].end)]))
  let result = '', end = 0
  for (const [i, node] of nodes.entries()) {
    const part = source.get(edit.ids[i])
    if (!part) return
    result += html.slice(end, offset + node.start) + part
    end = offset + node.end
  }
  return result + html.slice(end)
}
