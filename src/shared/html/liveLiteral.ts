import { parse, type AnyNode } from 'acorn'
import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { decodeHtmlEntities, HTML_VOID_ELEMENTS, scanHtmlSource } from './htmlSourceScanner'
import { isFunction, number, property, string, syntax, type Script, type Syntax } from './programRouteSyntax'
import { indexedRenderers } from './programViewTable'
import { numberFormats, replaceFormattedNumber, type FormattedNumber } from './formattedNumber'
import { legacyConsumerId, legacyRuleScript } from './v2/legacyReplay'
import type { LiveTarget } from './liveTarget'

type Target = { tag: string; text: string; selector: string; index?: number; guard?: LiveTarget['guard'] }
type Tag = {
  name: string; attrs: Map<string, string>; position?: number; rows?: Map<string, string>[]
  required?: string; uniqueHost?: boolean
  positionKey?: boolean; toggles?: Set<string>; recordClass?: boolean; idParts?: [string, string]
}
type Range = { from: number; to: number }
type Label = Range & { quote: string; text: string; record?: boolean }
type Run = Label | AnyNode
type Caption = {
  path: Tag[]; left: Label[]; right: Label[]; prefix: string; suffix: string
  repeated: boolean; owner?: number; fallback?: string
}
type Attribute = '"' | "'" | ''
type ChildFactory = { callee: string; method: string }
type Entry = Range & { text: string; path: Tag[]; quote: string; html: boolean; shared: boolean; attr?: Attribute; numeric?: boolean; formatted?: FormattedNumber; local?: boolean; firstText?: boolean; splittable?: boolean; factory?: ChildFactory; jsxLiteral?: boolean; mount?: string; row?: { prop: string; id: string } }
type Index = Map<string, Entry[]>
type Scope = Map<AnyNode, AnyNode>
type ArgumentKey = { name: string; node: AnyNode; required?: boolean }

const normalized = (text: string) => text.trim().replace(/\s+/g, ' ')
const slot = /^\u0000(\d+)\u0000$/
const keyOf = (node: AnyNode) => node.type === 'MemberExpression' ? property(node.property, node.computed) : undefined

function callName(node: AnyNode) {
  if (node.type !== 'CallExpression') return
  const callee = node.callee.type === 'SequenceExpression' ? node.callee.expressions.at(-1)! : node.callee
  return callee.type === 'Identifier' ? callee.name.replace(/^_/, '') : keyOf(callee)
}

const factory = /^(jsx|jsxs|jsxDEV|createElement)$/

// Do not build a syntax tree for player bundles or embedded JSON without a
// matching renderer. The index retains just paths and offsets, never the AST.
function renderScripts(html: string, hosts: Map<string, Tag>) {
  const jsx = /\b_?jsx(?:s|DEV)?\b|createElement\)?\s*\(\s*['"`][\w-]+['"`]\s*,\s*(?:null|\{)/
  const markup = /<img\s|<(?!script\b|style\b)[a-z][\w:-]*\s+[^<>]*\b(?:class|id|data-[\w-]+)\s*=[^<>]*>(?!\s*<\/)/i
  const candidates: { code: string; offset: number; module: boolean; renders: boolean }[] = []
  const { tokens } = scanHtmlSource(html)
  const seen = new Set<string>()
  for (const [i, token] of tokens.entries()) {
    if (token.kind === 'start-tag') {
      const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
      const name = token.name!, tagKey = '\0' + name
      const unique = !seen.has(tagKey)
      if (unique || id) {
        const tag = { name, attrs: new Map(token.attributes?.map(a => [a.name, a.decodedValue ?? ''])) }
        if (id) hosts.set(id, tag)
        if (unique) hosts.set(tagKey, tag)
      }
      if (!unique) hosts.delete(tagKey)
      seen.add(tagKey)
    }
    if (token.rawKind !== 'script') continue
    const attrs = tokens[i - 1].attributes ?? []
    const type = attrs.find(a => a.name === 'type')?.decodedValue?.trim().toLowerCase()
    if (attrs.some(a => a.name === 'src' || a.name === 'id' && legacyConsumerId.test(a.decodedValue ?? ''))
      || type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) continue
    const offset = token.span.start, code = html.slice(offset, token.span.end)
    if (legacyRuleScript.test(code)) continue
    const renders = jsx.test(code) || markup.test(code)
      || /\.\s*(?:append|prepend)\s*\(/.test(code) && /\bconst\s+[\w$]+\s*=\s*document\s*\.\s*createElement\s*\(\s*['"`]/.test(code)
      || /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(code) && /<(?!(?:body|head|html|script|style)>)[a-z][\w-]*>[^<]+<\//i.test(code)
    // A classic script may declare the record used by the next renderer.
    if (renders || type !== 'module' && /^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*(?:const|let|var)\s+[\w$]+\s*=\s*[[{'"\x60]/.test(code))
      candidates.push({ code, offset, module: type === 'module', renders })
  }
  const scripts: Script[] = []
  if (candidates.some(s => s.renders)) for (const { code, offset, module } of candidates) {
    try {
      scripts.push({ code, offset, module, root: parse(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script' }) })
    } catch { /* An opaque script cannot supply a source range. */ }
  }
  return scripts
}

function field(node: AnyNode | undefined, key: string) {
  if (node?.type !== 'ObjectExpression') return
  for (let i = node.properties.length - 1; i >= 0; i--) {
    const p = node.properties[i]
    if (p.type !== 'Property') return
    const name = property(p.key, p.computed)
    if (name == null || p.kind !== 'init') return
    if (name === key) return p.value
  }
}

// Follow declarations, direct parameter passing and projections of literal rows.
// No expression is executed. In particular, a displayed value alone never
// chooses a record or an unrelated copy of the same phrase elsewhere.
function records(ast: Syntax, renderedCalls: Map<AnyNode, Set<AnyNode>>) {
  const calls = new Map<AnyNode, AnyNode | null>()
  const repeatedFunctions = new Set<AnyNode>()
  const scalarNames = new Set<string>()
  const references = new Map<AnyNode, number>()
  const writes = new Map<AnyNode, Set<string>>()
  const binding = (node: AnyNode) => node.type === 'Identifier' ? ast.bindingAt(node, node.name) : undefined
  for (const n of ast.nodes) {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && string(n.init) != null)
      scalarNames.add(n.id.name)
    if (n.type === 'Identifier' && scalarNames.has(n.name)) {
      const id = binding(n)
      if (id && id !== n) references.set(id, (references.get(id) ?? 0) + 1)
    }
    if (n.type === 'CallExpression') {
      const repeated = /^(map|forEach|flatMap)$/.test(keyOf(n.callee) ?? '')
      const callee = repeated || factory.test(callName(n) ?? '') ? n.arguments[0] : n.callee
      const id = callee && binding(callee)
      if (id && ast.parent(id)?.type === 'FunctionDeclaration') {
        if (repeated || calls.has(id) && factory.test(callName(n) ?? '')) repeatedFunctions.add(id)
        calls.set(id, repeated || calls.has(id) ? null : n)
      }
    }
    let left = n.type === 'AssignmentExpression' ? n.left
      : n.type === 'UpdateExpression' || n.type === 'UnaryExpression' && n.operator === 'delete' ? n.argument
      : n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && keyOf(n.callee) === 'assign'
        && n.callee.object.type === 'Identifier' && n.callee.object.name === 'Object' ? n.arguments[0]
      : n.type === 'CallExpression' && n.callee.type === 'MemberExpression'
        && /^(push|pop|shift|unshift|sort|reverse|splice|fill|copyWithin)$/.test(keyOf(n.callee) ?? '') ? n.callee.object : undefined
    if (!left) continue
    const key = left.type === 'MemberExpression' && left.object.type === 'MemberExpression' ? '*' : keyOf(left) ?? '*'
    while (left.type === 'MemberExpression') left = left.object
    const id = binding(left)
    if (!id) continue
    writes.set(id, (writes.get(id) ?? new Set()).add(key))
    const callback = ast.parent(id)
    const loop = callback && map(ast.parent(callback))
    if (loop?.param === id) {
      const list = binding(loop.list)
      if (list) writes.set(list, new Set(['*']))
    }
  }

  // A selector such as items.find(row => row.id === selected) ?? items[0]
  // chooses a record. Keep the selection expression
  // live and follow only the requested field on that same collection.
  type Choice = { owner: AnyNode; list: AnyNode }
  const callScopes = new WeakMap<Scope, AnyNode>()
  function reads(node: AnyNode, scope: Scope, key?: ArgumentKey) {
    const choices: Choice[] = []
    const value = read(node, scope, [], 0, choices)
    if (value) return [{ value, scope }]
    const param = binding(node), parent = param && ast.parent(param)
    const fn = parent?.type === 'AssignmentPattern' ? ast.parent(parent) : parent
    if (param && fn && isFunction(fn) && !scope.has(param)) {
      const arg = fn.params.findIndex(p => p === param || p === parent)
      const sites = renderedCalls.get(fn)
      if (arg >= 0 && sites?.size) {
        // A reused rendering function may receive different static fragments
        // from each page. Follow only calls whose return reaches a markup sink.
        const candidates: { value: AnyNode; scope: Scope; address?: string }[] = []
        const computed = new Set<string>()
        for (const site of sites) {
          if (site.type !== 'CallExpression' || site.arguments.some(a => a.type === 'SpreadElement')) return []
          if (!site.arguments[arg]) {
            if (parent?.type === 'AssignmentPattern' && string(parent.right) !== '') return []
            continue
          }
          // Correlate all arguments of the same call. A helper may be used
          // both for static controls and for dynamically computed answers.
          const local = new Map(scope)
          fn.params.forEach((p, i) => {
            const name = p.type === 'AssignmentPattern' ? p.left : p
            const value = site.arguments[i] ?? (p.type === 'AssignmentPattern' ? p.right : undefined)
            if (name.type === 'Identifier' && value) local.set(name, value)
          })
          const address = key && string(read(key.node, local)) || undefined
          const literal = read(node, local)
          if (!literal || string(literal) == null) {
            if (!address) return []
            computed.add(address)
            continue
          }
          callScopes.set(local, site)
          candidates.push({ value: literal, scope: local, address })
        }
        if (key && computed.size) {
          key.required = true
          return candidates.filter(c => c.address && !computed.has(c.address))
        }
        return candidates
      }
    }
    const choice = choices[0]
    if (!choice || choice.list.type !== 'ArrayExpression') return []
    return choice.list.elements.flatMap(row => {
      if (!row || row.type !== 'ObjectExpression') return []
      const local = new Map(scope).set(choice.owner, row)
      const value = read(node, local)
      return value ? [{ value, scope: local }] : []
    })
  }

  function read(node: AnyNode | undefined, scope: Scope, keys: string[] = [], steps = 0, choices?: Choice[]): AnyNode | undefined {
    if (!node || steps > 32) return
    const next = (child?: AnyNode, path = keys) => read(child, scope, path, steps + 1, choices)
    if (node.type !== 'Identifier' && scope.has(node)) return next(scope.get(node))
    if (node.type === 'Identifier') {
      const id = binding(node), parent = id && ast.parent(id)
      if (!id || !parent || writes.get(id)?.has('*') || keys.some(key => writes.get(id)?.has(key))) return
      if (scope.has(id)) return next(scope.get(id))
      if (parent.type === 'VariableDeclarator') return next(parent.init ?? undefined)
      const pattern = parent.type === 'Property' && ast.parent(parent)
      const fn = pattern && pattern.type === 'ObjectPattern' ? ast.parent(pattern) : parent
      if (fn?.type !== 'FunctionDeclaration' || !fn.id) return
      const call = calls.get(fn.id)
      const key = parent.type === 'Property' && property(parent.key, parent.computed)
      if (call?.type !== 'CallExpression' || pattern && !key) return
      const index = fn.params.findIndex(param => param === (pattern || id))
      const component = factory.test(callName(call) ?? '')
      if (component && index !== 0) return
      return next(call.arguments[component ? 1 : index], key ? [key, ...keys] : keys)
    }
    const choice = node.type === 'LogicalExpression' && ['??', '||'].includes(node.operator) ? node.left : node
    if (choices && keys.length && choice.type === 'CallExpression' && choice.callee.type === 'MemberExpression'
      && keyOf(choice.callee) === 'find') {
      const list = read(choice.callee.object, scope)
      if (list?.type !== 'ArrayExpression') return
      if (choice !== node && (node.type !== 'LogicalExpression' || node.right.type !== 'MemberExpression'
        || read(node.right.object, scope) !== list || number(node.right.property) === undefined)) return
      choices.push({ owner: node, list })
      return
    }
    if (node.type === 'MemberExpression') {
      const key = keyOf(node)
      if (key != null) return next(node.object, [key, ...keys])
      if (!node.computed) return
      const column = next(node.property, [])
      const name = string(column)
      if (name != null) return next(node.object, [name, ...keys])
      const index = number(column)
      if (index != null && Number.isSafeInteger(index) && index >= 0) return next(node.object, [String(index), ...keys])
      return
    }
    if (!keys.length) return node
    if (node.type === 'ArrayExpression' && /^(0|[1-9]\d*)$/.test(keys[0]) && !node.elements.some(row => row?.type === 'SpreadElement'))
      return next(node.elements[Number(keys[0])] ?? undefined, keys.slice(1))
    if (node.type === 'ObjectExpression') return next(field(node, keys[0]), keys.slice(1))
    if (node.type === 'CallExpression' && keyOf(node.callee) === 'assign' && node.callee.type === 'MemberExpression'
      && node.callee.object.type === 'Identifier' && node.callee.object.name === 'Object') {
      for (const arg of node.arguments.slice().reverse()) {
        if (arg.type === 'ObjectExpression' && arg.properties.every(p => p.type === 'Property' && !p.computed
          && property(p.key, false) !== keys[0])) continue
        return next(arg)
      }
    }
  }

  function map(node?: AnyNode) {
    if (node?.type !== 'CallExpression' || node.callee.type !== 'MemberExpression'
      || !['map', 'forEach'].includes(keyOf(node.callee) ?? '')) return
    const fn = node.arguments[0]
    if (isFunction(fn) && (fn.params[0]?.type === 'Identifier' || fn.params[0]?.type === 'ArrayPattern'))
      return { param: fn.params[0], index: fn.params[1], body: fn.body, list: node.callee.object }
  }

  function rows(loop: NonNullable<ReturnType<typeof map>>, scope = new Map<AnyNode, AnyNode>()): Scope[] {
    return reads(loop.list, scope).flatMap(({ value: list, scope: local }) => {
      if (list.type === 'ArrayExpression') {
        const indexed = loop.index?.type === 'Identifier' && !list.elements.some(row => row?.type === 'SpreadElement')
        return list.elements.flatMap((row, i) => {
          if (!row || row.type === 'SpreadElement') return []
          const current = new Map(local).set(loop.param, row)
          if (loop.param.type === 'ArrayPattern' && row.type === 'ArrayExpression' &&
            !row.elements.some(el => el?.type === 'SpreadElement')) {
            loop.param.elements.forEach((element, k) => {
              const cell = row.elements[k]
              if (element?.type === 'Identifier' && cell) current.set(element, cell)
            })
          }
          if (indexed && loop.index) current.set(loop.index, { type: 'Literal', value: i, start: loop.index.start, end: loop.index.end })
          return [current]
        })
      }
      const projection = map(list)
      if (!projection || local.has(projection.param)) return []
      const inner = rows(projection, new Map(local).set(projection.param, projection.body))
      return inner.map(row => row.set(loop.param, projection.body))
    })
  }

  function reused(node: AnyNode) {
    const parent = ast.parent(node)
    return parent?.type === 'VariableDeclarator' && (references.get(parent.id) ?? 0) > 1
  }

  const contexts = new Map<AnyNode, Scope[] | undefined>()
  function context(node: AnyNode) {
    const seen = new Set<AnyNode>()
    for (let p = ast.parent(node); p; p = ast.parent(p)) {
      if (p.type === 'FunctionDeclaration' && p.id) {
        const call = calls.get(p.id)
        if (repeatedFunctions.has(p.id)) return p
        if (call && !seen.has(call)) { seen.add(call); p = call; continue }
      }
      if (p.type === 'CallExpression' && /^(map|flatMap|forEach)$/.test(keyOf(p.callee) ?? '')
        || /^(For(Of|In)?|While|DoWhile)Statement$/.test(p.type)) return p
    }
  }
  function scopes(loop?: AnyNode): Scope[] | undefined {
    if (!loop) return
    if (!contexts.has(loop)) {
      const info = map(loop)
      contexts.set(loop, undefined)
      if (info) {
        // A nested list (group.map or group.items.map) reads the enclosing
        // callback's actual row. Independent loops do not form a cross product.
        let owner = info.list
        while (owner.type === 'MemberExpression') owner = owner.object
        const outer = context(loop)
        const parentRow = binding(owner)
        const depends = parentRow && parentRow === map(outer)?.param
        contexts.set(loop, depends ? scopes(outer)?.flatMap(scope => rows(info, scope)) : rows(info))
      }
    }
    return contexts.get(loop)
  }

  // A table may map its rows and its column keys independently. Join them
  // only for the actual row[column] expression. A same-named variable from
  // another callback or a generated row number is not a record address.
  function cellScopes(node: AnyNode, loop?: AnyNode) {
    if (!loop || node.type !== 'MemberExpression' || !node.computed || node.object.type !== 'Identifier' ||
      node.property.type !== 'Identifier') return scopes(loop)
    const outer = context(loop), vertical = map(outer), horizontal = map(loop)
    if (!vertical || !horizontal || binding(node.object) !== vertical.param || binding(node.property) !== horizontal.param)
      return scopes(loop)
    const records = scopes(outer), columns = scopes(loop)
    if (!records?.length || !columns?.length || columns.some(row => row.has(vertical.param))) return columns
    return records.flatMap(row => columns.map(col => new Map([...row,...col])))
  }

  // Accept only the string conversion and HTML entity escaping chain. Other
  // one-argument functions can translate or compute the displayed text.
  function escaped(node: AnyNode) {
    if (node.type !== 'CallExpression' || node.arguments.length !== 1) return
    const id = binding(node.callee), decl = id && ast.parent(id)
    const fn = decl?.type === 'VariableDeclarator' ? decl.init : decl
    if (!fn || !isFunction(fn) || fn.params[0]?.type !== 'Identifier') return
    let value: AnyNode = fn.body
    if (value.type === 'BlockStatement' && value.body.length === 1 && value.body[0].type === 'ReturnStatement'
      && value.body[0].argument) value = value.body[0].argument
    const entities = new Set<string>()
    if (value.type === 'CallExpression' && value.callee.type === 'MemberExpression'
      && /^(replace|replaceAll)$/.test(keyOf(value.callee) ?? '')) {
      const [pattern, convert] = value.arguments
      const regex = pattern?.type === 'Literal' && pattern.value instanceof RegExp && pattern.value
      // Prove every member of a fixed character class maps to the matching
      // HTML entity. No author function or regular expression is executed.
      if (regex && regex.flags === 'g' && /^\[(?:\\?["'&<>])+\]$/.test(regex.source) && isFunction(convert)
        && convert.params[0]?.type === 'Identifier' && convert.body.type === 'MemberExpression'
        && convert.body.computed && binding(convert.body.property) === convert.params[0]) {
        for (const ch of regex.source.slice(1,-1).replaceAll('\\','')) {
          const encoded = string(field(convert.body.object,ch))
          if (!encoded || !/^&(?:#?\w+);$/.test(encoded) || decodeHtmlEntities(encoded) !== ch) return
          entities.add(ch)
        }
        value = value.callee.object
      }
    }
    while (value.type === 'CallExpression' && value.callee.type === 'MemberExpression'
      && /^(replace|replaceAll)$/.test(keyOf(value.callee) ?? '') && /^&(?:#?\w+);$/.test(string(value.arguments[1]) ?? '')) {
      const [pattern, replacement] = value.arguments
      const character = decodeHtmlEntities(string(replacement)!)
      const raw = string(pattern) ?? (pattern?.type === 'Literal' && pattern.value instanceof RegExp
        && pattern.value.global ? pattern.value.source : undefined)
      if (character !== raw) return
      entities.add(character)
      value = value.callee.object
    }
    if (!entities.has('&') || !entities.has('<')) return
    if (value.type === 'CallExpression' && callName(value) === 'String') value = value.arguments[0]
    if (value?.type === 'ConditionalExpression' && string(value.consequent) === '') value = value.alternate
    if (value?.type === 'Identifier' && binding(value) === fn.params[0]) return node.arguments[0]
  }
  return { read, reads, context, scopes, cellScopes, escaped, reused, callScopes }
}

// A computed image key can still select one exact entry of a static asset
// table. Follow only that table, its straight-line Object.assign overrides
// and the single image read. A second use or mutation would couple instances.
function imageTable(ast: Syntax, access: AnyNode) {
  if (access.type !== 'MemberExpression' || !access.computed || access.object.type !== 'Identifier'
    || keyOf(access) != null) return
  const name = access.object.name, id = ast.bindingAt(access.object, name)
  const decl = id && ast.parent(id)
  if (!id || decl?.type !== 'VariableDeclarator' || decl.init?.type !== 'ObjectExpression') return
  const fields = new Map<string, AnyNode>()
  function merge(node: AnyNode) {
    if (node.type !== 'ObjectExpression') return false
    for (const item of node.properties) {
      if (item.type !== 'Property' || item.computed || item.kind !== 'init') return false
      const key = property(item.key, false)
      if (key == null || string(item.value) == null) return false
      fields.set(key, item.value)
    }
    return true
  }
  if (!merge(decl.init)) return
  for (const n of ast.nodes) {
    if (n.type !== 'Identifier' || n.name !== name || n === id || n === access.object) continue
    const p = ast.parent(n)
    if (p?.type === 'MemberExpression' && p.property === n && !p.computed
      || p?.type === 'Property' && p.key === n && !p.computed && !p.shorthand) continue
    if (ast.bindingAt(n, name) !== id) continue
    const statement = p && ast.parent(p)
    if (p?.type !== 'CallExpression' || p.arguments[0] !== n || p.callee.type !== 'MemberExpression'
      || keyOf(p.callee) !== 'assign' || p.callee.object.type !== 'Identifier' || p.callee.object.name !== 'Object'
      || ast.bindingAt(n, 'Object') !== undefined || statement?.type !== 'ExpressionStatement'
      || ast.parent(statement)?.type !== 'Program' || !p.arguments.slice(1).every(merge)) return
  }
  return fields.values()
}



// Start with an actual markup consumer. A string that resembles the current
// DOM, such as a sample, unused fallback or help text, is not an edit source.
function renderOutputs(ast: Syntax, hosts: Map<string, Tag>) {
  // One binding per created node. A later assignment can reuse the element
  // for a computed message, even if its first caption happens to match.
  const created = new Map<AnyNode, { tag: Tag; values: AnyNode[]; replaced?: boolean }>()
  const out = new Map<AnyNode, { host?: Tag; repeated: boolean }>()
  // Distinguish the template that produces a host's first text node from a
  // different assignment to the same host. Store only unique source offsets.
  const writes = new Map<string, number | undefined>()
  const toggles = new Set<string>()
  const returns = new Map<AnyNode, AnyNode[]>()
  const appended = new Map<AnyNode, AnyNode[]>()
  const sinks: { value: AnyNode; host?: Tag }[] = []
  const declaration = (n: AnyNode) => {
    const id = n.type === 'Identifier' && ast.bindingAt(n, n.name)
    return id ? ast.parent(id) : undefined
  }
  // Some charts render one row per own property and use that property
  // name as a CSS class. A state class by itself is never a record key.
  const classRecords = new Map<Tag, NonNullable<ReturnType<typeof classKeys>>>()
  const labels = new Map<Tag, AnyNode | null>()
  function classKeys(n: AnyNode) {
    if (n.type !== 'BinaryExpression' || n.operator !== '+' || n.right.type !== 'Identifier') return
    const prefix = string(n.left)
    if (!prefix?.trim() || !/\s$/.test(prefix)) return
    const id = ast.bindingAt(n.right, n.right.name)
    const pattern = id && ast.parent(id)
    if (pattern?.type !== 'ArrayPattern' || pattern.elements[0] !== id) return
    const declarator = ast.parent(pattern)
    const declarationNode = declarator && ast.parent(declarator)
    const loop = declarationNode && ast.parent(declarationNode)
    if (declarationNode?.type !== 'VariableDeclaration' || declarationNode.kind !== 'const' || loop?.type !== 'ForOfStatement') return
    const right = loop.right
    if (right.type !== 'CallExpression' || right.callee.type !== 'MemberExpression' || keyOf(right.callee) !== 'entries' ||
      right.callee.object.type !== 'Identifier' || right.callee.object.name !== 'Object' || ast.bindingAt(right, 'Object')) return
    const collection = right.arguments[0], ref = collection && declaration(collection)
    const rows = ref?.type === 'VariableDeclarator' ? ref.init : collection
    if (rows?.type !== 'ObjectExpression') return
    const keys = rows.properties.flatMap(p => {
      const key = p.type === 'Property' && property(p.key, p.computed)
      return key && /^[\p{L}_-][\p{L}\p{N}_-]*$/u.test(key) ? [{ key, attrs: new Map([['class', prefix + key]]) }] : []
    })
    if (keys.length) return { loop, collection, param: pattern.elements[1], keys }
  }
  function receiver(n: AnyNode, depth = 0): string | undefined {
    if (depth > 8) return
    if (n.type === 'Identifier') {
      const owner = declaration(n)
      if (!owner && hosts.has(n.name)) return '#' + n.name
      if (owner?.type === 'VariableDeclarator' && owner.init) return receiver(owner.init, depth + 1)
      if (isFunction(owner) && owner.params[0]?.start === ast.bindingAt(n, n.name)?.start) {
        const parent = ast.parent(owner)
        if (parent?.type === 'CallExpression' && parent.callee.type === 'MemberExpression'
          && keyOf(parent.callee) === 'forEach') return receiver(parent.callee.object, depth + 1)
      }
    }
    if (n.type === 'MemberExpression' && n.computed) return receiver(n.object, depth + 1)
    if (n.type !== 'CallExpression') return
    const selector = string(n.arguments[0])
    if (!selector) return
    const method = callName(n)
    if (method === 'getElementById') return '#' + selector
    const owner = declaration(n.callee)
    const getter = owner?.type === 'VariableDeclarator' ? owner.init : owner
    if (getter && isFunction(getter) && getter.params[0]?.type === 'Identifier' && getter.body.type === 'CallExpression' &&
      callName(getter.body) === 'getElementById' && getter.body.arguments[0]?.type === 'Identifier' &&
      getter.body.arguments[0].name === getter.params[0].name) return '#' + selector
    if (method === 'getElementsByClassName') return '.' + selector
    if (method === 'querySelector' || method === 'querySelectorAll' || method === '$') return selector
  }
  function host(node: AnyNode) {
    const selector = receiver(node)
    if (!selector) return
    if (selector.startsWith('#')) return hosts.get(selector.slice(1)) ?? { name: '', attrs: new Map([['id', selector.slice(1)]]) }
    if (/^\.[\w-]+$/.test(selector)) return { name: '', attrs: new Map([['class', selector.slice(1)]]) }
    const mounted = hosts.get('\0' + selector)
    return mounted && { ...mounted, uniqueHost:true }
  }
  for (const n of ast.nodes) {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init?.type === 'CallExpression'
      && n.init.callee.type === 'MemberExpression' && keyOf(n.init.callee) === 'createElement'
      && n.init.callee.object.type === 'Identifier' && n.init.callee.object.name === 'document' && !ast.bindingAt(n, 'document')) {
      const name = string(n.init.arguments[0])?.toLowerCase(), owner = ast.parent(n)
      if (name && owner?.type === 'VariableDeclaration' && owner.kind === 'const' && !/^(script|style|img)$/.test(name))
        created.set(n.id, { tag: { name, attrs: new Map() }, values: [] })
    } else if (n.type === 'ReturnStatement' && n.argument) {
      const fn = ast.enclosing(n)
      if (fn) {
        const list = returns.get(fn) ?? []
        list.push(n.argument)
        returns.set(fn, list)
      }
    } else if (n.type === 'AssignmentExpression' && n.operator === '+=' && n.left.type === 'Identifier') {
      const owner = declaration(n.left)
      if (owner) {
        const list = appended.get(owner) ?? []
        list.push(n.right)
        appended.set(owner, list)
      }
    } else if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression') {
      const prop = keyOf(n.left)
      const ref = created.size > 0 && n.left.object.type === 'Identifier' && ast.bindingAt(n.left.object, n.left.object.name)
      const element = ref ? created.get(ref) : undefined
      if (element && prop) {
        if (prop === 'ariaLabel') labels.set(element.tag, n.operator === '=' && !labels.has(element.tag) ? n.right : null)
        if (prop === 'className' || prop === 'id') {
          const key = prop === 'className' ? 'class' : prop, value = string(n.right)
          if (key === 'class') {
            const identity = n.operator === '=' ? classKeys(n.right) : undefined
            if (identity) classRecords.set(element.tag, identity)
            else classRecords.delete(element.tag)
            element.tag.rows = identity?.keys.map(k => k.attrs)
            element.tag.recordClass = !!identity
          }
          if (value && n.operator === '=') element.tag.attrs.set(key, value)
          else element.tag.attrs.delete(key)
        }
        if (/^(textContent|innerText|outerText|outerHTML)$/.test(prop) || prop === 'innerHTML' && element.values.length)
          element.replaced = true
      }
      if (prop === 'innerHTML' || prop === 'outerHTML' || prop === 'srcdoc')
        sinks.push({ value: n.right, host: prop === 'innerHTML' && n.operator === '=' ? element?.tag ?? host(n.left.object) : undefined })
      if (prop && /^(textContent|innerText|outerText|innerHTML|outerHTML)$/.test(prop)) {
        const selector = receiver(n.left.object)
        if (selector) writes.set(selector, !writes.has(selector) && prop === 'innerHTML' && n.operator === '='
          ? ast.script(n.right).offset + n.right.start : undefined)
      }
    } else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression') {
      const method = keyOf(n.callee)
      if ((method === 'toggle' || method === 'add') && keyOf(n.callee.object) === 'classList') {
        const token = string(n.arguments[0])
        if (token) toggles.add(token)
      }
      const ref = created.size > 0 && n.callee.object.type === 'Identifier' && ast.bindingAt(n.callee.object, n.callee.object.name)
      const element = ref ? created.get(ref) : undefined
      if (element && (method === 'setAttribute' || method === 'removeAttribute') && string(n.arguments[0]) === 'aria-label')
        labels.set(element.tag, method === 'setAttribute' && !labels.has(element.tag) ? n.arguments[1] ?? null : null)
      if (element && (method === 'append' || method === 'prepend')) element.values.push(...n.arguments)
      if (element && method === 'replaceChildren') element.replaced = true
      if (method === 'replaceChildren') {
        const selector = receiver(n.callee.object)
        if (selector) writes.set(selector, undefined)
      }
      if (method && /^(insertAdjacentHTML|write|writeln|html|createContextualFragment|parseFromString|setHTML)$/.test(method)) {
        const value = n.arguments[method === 'insertAdjacentHTML' ? 1 : 0]
        if (value) sinks.push({ value })
      }
    }
  }
  // A second path identifies sharing. Further paths cannot change it.
  const visits = new Map<AnyNode, number>()
  const renderers = indexedRenderers(ast)
  const renderedCalls = new Map<AnyNode, Set<AnyNode>>()
  const repeatedSites = new Set<AnyNode>()
  function collect(n: AnyNode, owner?: Tag) {
    const count = visits.get(n) ?? 0
    if (count >= 2) return
    visits.set(n, count + 1)
    if (n.type === 'TemplateLiteral' || n.type === 'Literal') {
      const previous = out.get(n)
      if (previous) previous.repeated = true
      else out.set(n, { host: owner, repeated: false })
      if (n.type === 'TemplateLiteral') for (const expr of n.expressions) collect(expr)
    } else if (n.type === 'Identifier') {
      const decl = declaration(n)
      if (decl?.type === 'VariableDeclarator') {
        if (decl.init) collect(decl.init, owner)
        for (const value of appended.get(decl) ?? []) collect(value, owner)
      } else if (decl?.type === 'FunctionDeclaration') collect(decl, owner)
    } else if (n.type === 'ConditionalExpression') {
      collect(n.consequent, owner)
      collect(n.alternate, owner)
    } else if (n.type === 'LogicalExpression' || n.type === 'BinaryExpression' && n.operator === '+') {
      collect(n.left, owner)
      collect(n.right, owner)
    } else if (n.type === 'ArrayExpression') {
      for (const item of n.elements) if (item) collect(item, owner)
    } else if (n.type === 'CallExpression') {
      if (count) repeatedSites.add(n)
      if (n.callee.type === 'MemberExpression' && keyOf(n.callee) === 'join') collect(n.callee.object, owner)
      else if (n.callee.type === 'MemberExpression' && keyOf(n.callee) === 'map' && n.arguments[0]) collect(n.arguments[0], owner)
      else if (n.callee.type === 'MemberExpression' && n.callee.computed) {
        const table = n.callee.object.type === 'ArrayExpression' ? n.callee.object.elements : renderers(n.callee)
        if (!table) return
        const index = number(n.callee.property)
        for (const entry of index === undefined ? table : [table[index]]) {
          if (entry && (entry.type === 'Identifier' || isFunction(entry))) collect(entry, owner)
        }
      } else {
        const decl = declaration(n.callee)
        const statement = decl && ast.parent(decl)
        const fn = decl?.type === 'VariableDeclarator' && statement?.type === 'VariableDeclaration' && statement.kind === 'const'
          ? decl.init : decl
        if (fn && isFunction(fn))
          renderedCalls.set(fn, (renderedCalls.get(fn) ?? new Set()).add(n))
        collect(n.callee, owner)
      }
    } else if (isFunction(n)) {
      if (n.body.type !== 'BlockStatement') collect(n.body, owner)
      else for (const value of returns.get(n) ?? []) collect(value, owner)
    }
  }
  for (const sink of sinks) collect(sink.value, sink.host)
  return { out, writes, created, renderedCalls, toggles, repeatedSites, classRecords, labels }
}

// Project only a single, literal list write. Use the same binding and mutation
// checks as live editing. Never execute the author's script to recover a row.
export function literalListMarkup(source: string) {
  const hosts = new Map<string, Tag>()
  const ast = syntax(renderScripts(source, hosts))
  const { writes, renderedCalls } = renderOutputs(ast, hosts)
  const { read, scopes, escaped } = records(ast, renderedCalls)
  const lists = new Map<string, { html: string; fields: Range[] }>()
  for (const node of ast.nodes) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' ||
      keyOf(node.callee) !== 'join' || string(node.arguments[0]) !== '') continue
    const offset = ast.script(node).offset + node.start
    const selector = [...writes].find(([, start]) => start === offset)?.[0]
    const loop = node.callee.object
    if (!selector || loop.type !== 'CallExpression' || keyOf(loop.callee) !== 'map') continue
    const fn = loop.arguments[0]
    if (!isFunction(fn)) continue
    const template = fn.body.type === 'BlockStatement' && fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement'
      ? fn.body.body[0].argument : fn.body
    const rows = scopes(loop)
    if (template?.type !== 'TemplateLiteral' || !rows) continue
    // Equal values in two data records are still independent fields. Keep
    // their spans separate from the text supplied by the common template.
    const fields: Range[] = []
    let html = ''
    const resolved = rows.every(scope => {
      html += template.quasis[0].value.cooked
      for (const [i, expr] of template.expressions.entries()) {
        const safe = escaped(expr)
        const literal = read(safe ?? expr, scope)
        const value = string(literal) ?? number(literal)
        if (value == null) return false
        const from = html.length
        html += safe ? escapeHtmlAttribute(String(value), '"') : String(value)
        fields.push({ from, to: html.length })
        html += template.quasis[i + 1].value.cooked
      }
      return true
    })
    if (resolved) lists.set(selector, { html, fields })
  }
  return lists
}

// Template offsets in Acorn refer to the raw source. A CRLF or an escaped
// quote before a label must not move the write by one character.
function rawOffset(raw: string, cooked: string, at: number) {
  if (raw === cooked) return at
  let result = at
  for (const m of raw.matchAll(/\\(?:\r\n|u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|[\s\S])|\r\n/gi)) {
    if (m.index! >= result) break
    const width = /^\\[\r\n\u2028\u2029]/.test(m[0]) ? 0
      : m[0].startsWith('\\u{') && parseInt(m[0].slice(3), 16) > 65535 ? 2 : 1
    result += m[0].length - width
  }
  return result
}

function indexSource(html: string) {
  const index: Index = new Map(), images: Index = new Map()
  const unresolved: Tag[][] = []
  const captions: Caption[] = []
  const hosts = new Map<string, Tag>()
  const ast = syntax(renderScripts(html, hosts))
  const { out, writes, created, renderedCalls, toggles, repeatedSites, classRecords, labels } = renderOutputs(ast, hosts)
  const { read, reads, escaped, context, scopes, cellScopes, reused, callScopes } = records(ast, renderedCalls)
  const start = (node: AnyNode) => ast.script(node).offset + node.start
  function add(text: string, path: Tag[], range: Range, quote: string, markup: boolean, shared: boolean,
    attr?: Attribute, splittable = false) {
    const image = path.at(-1)?.name === 'img'
    if (image && shared) return
    const target = image ? images : index
    const key = image ? text : normalized(text)
    if (!key || !path.length) return
    const entries = target.get(key) ?? []
    const entry: Entry = { ...range, text, path: path.slice(), quote, html: markup, shared, attr, splittable }
    entries.push(entry)
    target.set(key, entries)
    return entry
  }

  // Several placements of one static property must not rewrite each other.
  // An independent read can be replaced in-place when every use of its
  // immutable record is a display read. Keep interactive reads connected.
  const groups = new Map<string, { entry: Entry; node: AnyNode; canDetach: boolean }[]>()
  function resolveShared() {
    const observed = new Set<AnyNode>()
    const bindings = new Map<AnyNode, AnyNode>()
    const names = new Set<string>()
    for (const group of groups.values()) {
      if (group.length < 2) continue
      for (const { entry, node, canDetach } of group) {
        entry.shared = true
        if (!canDetach || node.type !== 'MemberExpression' || node.object.type !== 'Identifier') continue
        const ref = node.object, id = ast.bindingAt(ref, ref.name)
        const decl = id && ast.parent(id)
        const owner = decl && ast.parent(decl)
        if (!id || decl?.type !== 'VariableDeclarator' || decl.init?.type !== 'ObjectExpression'
          || owner?.type !== 'VariableDeclaration' || owner.kind !== 'const') continue
        names.add(ref.name)
        bindings.set(node, id)
        observed.add(ref)
      }
    }
    if (!bindings.size) return
    const other = new Set<AnyNode>()
    for (const ref of ast.nodes) {
      if (ref.type !== 'Identifier' || !names.has(ref.name) || observed.has(ref)) continue
      const id = ast.bindingAt(ref, ref.name)
      if (id && id !== ref) other.add(id)
    }
    for (const group of groups.values()) for (const { node, entry } of group) {
      const id = bindings.get(node)
      if (!id || other.has(id)) continue
      entry.shared = false
      entry.local = true
      entry.from = start(node)
      entry.to = start(node) + node.end - node.start
    }
  }

  // Shared labels have one source range, but each rendered row has its
  // own key. Keep correlated attributes together and reuse them for all
  // labels under the same record element.
  const bound = new Map<Tag, Tag>()
  const slots = new Map<Tag, AnyNode[]>()
  // Use the same Object.entries binding for both the displayed field and
  // its class. Keep the AST references local to this indexing pass.
  const classRows = new WeakMap<Scope, { tag: Tag; attrs: Map<string, string> }>()
  function entryScopes(node: AnyNode, path: Tag[], loop?: AnyNode) {
    if (loop?.type !== 'ForOfStatement' || node.type !== 'MemberExpression' || node.object.type !== 'Identifier') return
    const param = ast.bindingAt(node.object, node.object.name)
    if (!param) return
    for (const tag of path) {
      const record = classRecords.get(tag)
      if (!record || record.loop !== loop || record.param !== param) continue
      return record.keys.flatMap(({ key, attrs }) => {
        const value = read(record.collection, new Map(), [key])
        if (value?.type !== 'ObjectExpression') return []
        const row: Scope = new Map().set(param, value)
        classRows.set(row, { tag, attrs })
        return [row]
      })
    }
  }
  // A rendered caption can double as a lookup key. Changing the underlying
  // literal would also change the button's action, record identity or target.
  function suppliesKey(path: Tag[], args: AnyNode[], scope: Scope, literal: AnyNode) {
    return path.some(tag => {
      for (const [name, value] of tag.attrs) {
        if (name !== 'id' && name !== 'value' && !name.startsWith('data-')) continue
        for (const match of value.matchAll(/\0(\d+)\0/g)) {
          const arg = (slots.get(tag) ?? args)[+match[1]]
          if (arg && read(escaped(arg) ?? arg, scope) === literal) return true
        }
      }
      return false
    })
  }
  function bindPath(path: Tag[], args: AnyNode[], scope?: Scope, loop?: AnyNode) {
    if (!args.length || !scope && !loop) return path
    const row = scope && classRows.get(scope)
    return path.map(tag => {
      if (row?.tag === tag) return { ...tag, rows: [row.attrs] }
      if (!scope && bound.has(tag)) return bound.get(tag)!
      const keys = [...tag.attrs].filter(([key, value]) =>
        (key === 'id' || key === 'class' || key.startsWith('data-')) && slot.test(value))
      if (!keys.length) return tag
      const attributes = (row: Scope) => {
        const attrs = new Map(tag.attrs)
        for (const [key, value] of keys) {
          const arg = (slots.get(tag) ?? args)[+slot.exec(value)![1]]
          if (!arg) continue
          const v = read(escaped(arg) ?? arg, row)
          const keyValue = string(v) ?? number(v)
          if (keyValue != null) attrs.set(key, String(keyValue))
        }
        return attrs
      }
      if (scope) return { ...tag, attrs: attributes(scope) }
      const rows = scopes(loop)
      const result: Tag = { ...tag, rows: rows?.length ? rows.map(attributes) : undefined }
      const callback = loop?.type === 'CallExpression' ? loop.arguments[0] : undefined
      const index = callback && isFunction(callback) ? callback.params[1] : undefined
      // data-key can be the map callback's position. Swapping two records
      // would make an override on such an address follow the wrong record.
      result.positionKey = keys.some(([key, value]) => {
        if (!/^(?:id|data-(?:[a-z]+-)*(?:id|key|uid|uuid|code|slug|v|row|item|value))$/.test(key)) return false
        const slotArg = (slots.get(tag) ?? args)[+slot.exec(value)![1]]
        const arg = slotArg && (escaped(slotArg) ?? slotArg)
        if (index?.type !== 'Identifier' || arg?.type !== 'Identifier' || arg.name !== index.name) return false
        result.rows?.forEach((row, i) => row.set(key, String(i)))
        return true
      })
      bound.set(tag, result)
      return result
    })
  }

  const formats = numberFormats(ast, read, scopes)
  function formatted(expr: AnyNode, path: Tag[], args: AnyNode[], loop?: AnyNode, prefix = '', suffix = '') {
    let found = false
    for (const { literal, scope, data, cell } of formats.fields(expr, loop, prefix, suffix, entryScopes(expr, path, loop))) {
      if (suppliesKey(path, args, scope, literal)) continue
      const concrete = bindPath(path, args, scope, loop)
      // Composite IDs, such as a fixed prefix and a row key, must match
      // this record exactly. A matching number alone cannot select a row.
      let keyed = classRows.has(scope)
      for (let i = 0; i < path.length; i++) {
        for (const [name, raw] of path[i].attrs) {
          if (!/^(?:id|data-(?:[a-z]+-)*(?:id|key|uid|uuid|code|slug))$/.test(name)) continue
          const marker = /^([^\0]*)\0(\d+)\0([^\0]*)$/.exec(raw)
          if (!marker) continue
          const key = read((slots.get(path[i]) ?? args)[+marker[2]], scope)
          const value = string(key) ?? number(key)
          if (value == null) continue
          const attrs = new Map(concrete[i].attrs).set(name, marker[1] + value + marker[3])
          concrete[i] = { ...concrete[i], attrs, required: name, idParts: undefined }
          keyed = true
          break
        }
      }
      if (!keyed && labels.size) {
        for (const [i,tag] of path.entries()) {
          const label = labels.get(tag)
          if (!label || context(label) !== loop) continue
          const text = formats.label(label, scope, literal)
          if (!text) continue
          concrete[i] = { ...concrete[i], attrs: new Map(concrete[i].attrs).set('aria-label', text), required: 'aria-label' }
          keyed = true
          break
        }
      }
      if (!keyed && !cell) continue
      const entry = add(data.text, concrete, { from: data.from, to: data.to }, '', true, false)
      if (entry) { entry.formatted = data; entry.numeric = true; found = true }
    }
    return found
  }

  // Retain the prop name as well as the record id. Parent components may
  // expose other ids and a duplicated record initially has identical text.
  function jsxRow(node: AnyNode, scope: Scope, literal: AnyNode) {
    if (node.type !== 'MemberExpression' || node.object.type !== 'Identifier') return
    const binding = ast.bindingAt(node.object, node.object.name)
    const param = binding && ast.parent(binding)
    if (param?.type !== 'Property' || ast.parent(param)?.type !== 'ObjectPattern') return
    const prop = property(param.key, param.computed), key = keyOf(node)
    if (!prop || !key || key === 'id') return
    const row = read(node.object, scope)
    if (field(row, key) !== literal) return
    const identity = field(row, 'id'), id = string(identity) ?? number(identity)
    if (id != null) return { prop, id: String(id) }
  }

  function expression(expr: AnyNode, path: Tag[], markup: boolean, args: AnyNode[] = [], attr?: Attribute, repeated = false, factory?: ChildFactory) {
    const loop = context(expr)
    let display = expr, placeholder: string | undefined
    if (loop && expr.type === 'ConditionalExpression') {
      const other = string(expr.alternate)
      placeholder = other ?? string(expr.consequent) ?? undefined
      const branch = other == null ? expr.alternate : expr.consequent
      if (placeholder !== undefined && (escaped(branch) ?? branch).type === 'MemberExpression') display = branch
    }
    const unwrapped = markup ? escaped(display) : undefined
    const node = unwrapped ?? display
    const leaf = path.at(-1)
    let key: ArgumentKey | undefined
    if (leaf && args.length && node.type === 'Identifier') {
      for (const [name, value] of leaf.attrs) {
        const marker = slot.exec(value)
        if (!marker || name !== 'id' && !name.startsWith('data-')) continue
        const arg = (slots.get(leaf) ?? args)[+marker[1]]
        if (arg?.type === 'Identifier' && arg.name !== node.name) { key = { name, node: arg }; break }
      }
    }
    const direct = reads(node, new Map(), key)
    const sources = direct.length ? direct :
      (entryScopes(node, path, loop) ?? cellScopes(node, loop))?.flatMap(scope => reads(node, scope)) ?? []
    const seen = new Set<number>()
    for (const { value: literal, scope } of sources) {
      // Only an actual record property has a numeric source range. A map
      // index, computed total or placeholder must never become an input.
      const numeric = number(literal)
      const owner = numeric != null && ast.parent(literal)
      const isNumber = !!owner && owner.type === 'Property' && owner.value === literal &&
        node.type === 'MemberExpression' && !!scope.size && Number.isFinite(numeric)
      const text = isNumber ? String(numeric) : string(literal)
      if (text == null || placeholder !== undefined && normalized(text) === normalized(placeholder)) continue
      const from = start(literal)
      if (seen.has(from)) continue
      seen.add(from)
      const parameter = node.type === 'Identifier' && ast.bindingAt(node, node.name)
      const perCall = parameter && scope.has(parameter) && direct.length > 0
      const site = callScopes.get(scope)
      const shared = reused(literal) || !!args.length && suppliesKey(path, args, scope, literal)
        || (!!loop || repeated) && direct.length > 0 && !perCall
        || !!site && (repeatedSites.has(site) || !!context(site))
      const concrete = bindPath(path, args, shared ? undefined : scope, loop)
      if (key?.required) {
        if (shared) continue
        concrete[concrete.length - 1] = { ...concrete.at(-1)!, required:key.name }
      }
      const encode = markup && !unwrapped
      if (encode && attr === undefined && /<[a-z]/i.test(text)) {
        addMarkup(literal, concrete, shared)
        continue
      }
      const trim = isNumber ? 0 : 1
      const entry = add(encode ? decodeHtmlEntities(text) : text, concrete, {
        from: from + trim, to: from + literal.end - literal.start - trim,
      }, html[from], encode, shared, encode ? attr : undefined)
      if (entry && isNumber) entry.numeric = true
      if (entry && !markup && node !== literal) entry.row = jsxRow(node, scope, literal)
      if (entry && !markup && node === literal) {
        entry.jsxLiteral = true
        if (factory && !shared) entry.factory = factory
      }
      if (entry && path.at(-1)?.name !== 'img' && node !== literal) {
        // Distinct views may display the same record. Two placements in a
        // single render are separate instances, even with separate maps.
        let rowOwner = scope.size ? ast.parent(loop ?? node) : undefined
        while (rowOwner && !isFunction(rowOwner) && rowOwner.type !== 'ConditionalExpression'
          && rowOwner.type !== 'Program') rowOwner = ast.parent(rowOwner)
        const group = from + ':' + (rowOwner ? start(rowOwner) : '')
        const reads = groups.get(group) ?? []
        reads.push({ entry, node, canDetach: !loop && !scope.size && !shared })
        groups.set(group, reads)
      }
    }
    if (markup && attr === undefined && (!seen.size || sources.some(s => s.value.type === 'TemplateLiteral' && s.value.expressions.length)) &&
      formatted(expr, path, args, loop)) return
    if (!seen.size) unresolved.push(path.slice())
  }

  // A conditional fragment can be returned inside another template. Preserve
  // enclosing roles, including IDs built from a stable record property.
  const embedded = new Map<AnyNode, Tag[]>()
  function labelLiteral(node: AnyNode) {
    const text = node.type === 'TemplateElement' ? node.value.cooked : string(node)
    if (text == null || /<[a-z!/]/i.test(text)) return
    const trim = node.type === 'TemplateElement' ? 0 : 1
    const from = start(node)
    return { from: from + trim, to: from + node.end - node.start - trim,
      quote: trim ? html[from] : '`', text: decodeHtmlEntities(text) }
  }
  // Expand labels on the two sides of a conditional statically. An arithmetic
  // operand stays opaque and is never replaced by the number seen on screen.
  function branchParts(node: AnyNode): Run[] {
    const label = labelLiteral(node)
    if (label) return label.text ? [label] : []
    if (node.type === 'TemplateLiteral' && node.expressions.length === 1) {
      const [left, right] = node.quasis.map(labelLiteral)
      if (left && right) return [left, node.expressions[0], right]
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const right = labelLiteral(node.right)
      if (right) return [...branchParts(node.left), right]
      const left = labelLiteral(node.left)
      if (left) return [left, node.right]
    }
    return [node]
  }
  function enclosingPath(path: Tag[], args: AnyNode[]) {
    return path.map(tag => {
      const id = tag.attrs.get('id')?.match(/^([^\0]*)\0(\d+)\0([^\0]*)$/)
      const key = id && args[+id[2]]
      if (!id || !key || !/^(id|key|uid|uuid|code|slug)$/.test(keyOf(key) ?? '')) return tag
      const owner = { ...tag, idParts: [id[1], id[3]] as [string, string] }
      slots.set(owner, args)
      return owner
    })
  }
  function enclose(expr: AnyNode, path: Tag[], args: AnyNode[]) {
    if (expr.type === 'ConditionalExpression') {
      enclose(expr.consequent, path, args)
      enclose(expr.alternate, path, args)
    } else if (expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression' && keyOf(expr.callee) === 'join') {
      // A row's own template can have no classes at all. Its structural
      // anchor is the containing table or list in the surrounding template.
      const map = expr.callee.object
      if (map.type !== 'CallExpression' || keyOf(map.callee) !== 'map') return
      const fn = map.arguments[0]
      if (!isFunction(fn)) return
      if (fn.body.type !== 'BlockStatement') enclose(fn.body, path, args)
      else for (const stmt of fn.body.body)
        if (stmt.type === 'ReturnStatement' && stmt.argument) enclose(stmt.argument, path, args)
    } else if (expr.type === 'BinaryExpression' && expr.operator === '+' || expr.type === 'Literal' || expr.type === 'TemplateLiteral') {
      embedded.set(expr, enclosingPath(path, args))
    }
  }
  const combined = new Set<AnyNode>()
  function addMarkup(node: AnyNode, container?: Tag[], shared = false) {
    const output = container ? { repeated: shared, host: undefined } : out.get(node)
    if (!output) return
    const loop = context(node)
    const repeated = output.repeated || reused(node) || !!loop
    // A renderer may distribute the same empty-state markup to several
    // permanent panes. Keep this separate from rows in a recycled list.
    let mount: string | undefined
    if (loop?.type === 'CallExpression' && keyOf(loop.callee) === 'forEach') {
      const fn = loop.arguments[0]
      let parent = ast.parent(node)
      while (parent?.type === 'LogicalExpression' || parent?.type === 'ConditionalExpression') parent = ast.parent(parent)
      if (parent?.type === 'AssignmentExpression' && parent.left.type === 'MemberExpression' &&
        keyOf(parent.left) === 'innerHTML' && parent.left.object.type === 'Identifier' && isFunction(fn) &&
        fn.params[0]?.type === 'Identifier' && ast.bindingAt(parent, parent.left.object.name) === fn.params[0]) {
        const list = loop.callee.type === 'MemberExpression' && loop.callee.object
        const selector = list && list.type === 'CallExpression' && string(list.arguments[0])
        if (selector && /^\.[\w-]+$/.test(selector)) mount = selector
      }
    }
    // Parse a concatenation once, keeping every literal's own raw source
    // coordinates. Dynamic parts are opaque slots, never evaluated here.
    let root = node
    if (!container && node.type === 'Literal') {
      let parent = ast.parent(root)
      while (parent?.type === 'BinaryExpression' && parent.operator === '+') {
        root = parent
        parent = ast.parent(root)
      }
      if (root !== node) {
        if (combined.has(root)) return
        combined.add(root)
      }
    }
    const args: AnyNode[] = []
    const parts: { from: number; raw: string; at: number; text: string; quote: string }[] = []
    let content = ''
    function append(q: AnyNode) {
      const text = q.type === 'TemplateElement' ? q.value.cooked : string(q)
      if (q.type === 'BinaryExpression' && q.operator === '+') {
        append(q.left)
        append(q.right)
      } else if (text != null) {
        const from = start(q) + (q.type === 'TemplateElement' ? 0 : 1)
        const raw = html.slice(from, start(q) + q.end - q.start - (q.type === 'TemplateElement' ? 0 : 1))
        parts.push({ from, raw, at: content.length, text, quote: html[start(q.type === 'TemplateElement' ? node : q)] })
        content += text
      } else content += '\0' + (args.push(q) - 1) + '\0'
    }
    if (node.type === 'TemplateLiteral') node.quasis.forEach((q, i) => {
      append(q)
      if (node.expressions[i]) content += '\0' + (args.push(node.expressions[i]) - 1) + '\0'
    })
    else append(root)
    const enclosure = container ?? embedded.get(root)
    const path: Tag[] = enclosure ? enclosure.slice() : output.host ? [output.host] : []
    const counts: number[] = []
    const textParents = new Set<Tag>()
    const segment = ast.parent(node)?.type === 'BinaryExpression'
    const branches = (value: AnyNode): string => value.type === 'ConditionalExpression'
      ? branches(value.consequent) + ' ' + branches(value.alternate) : string(value) ?? ''
    let partIndex = 0
    function literal(at: number, to: number) {
      while (parts[partIndex + 1]?.at <= at) partIndex++
      const part = parts[partIndex]
      if (!part || at < part.at || to > part.at + part.text.length) return
      const offset = (i: number) => part.from + rawOffset(part.raw, part.text, i - part.at)
      return { from: offset(at), to: offset(to), quote: part.quote }
    }
    function addCaption(value: string, at: number, first: boolean) {
      const runs: Run[] = []
      let cursor = 0
      function capture(end: number) {
        if (cursor === end) return true
        const part = literal(at + cursor, at + end)
        if (!part) return false
        runs.push({ ...part, text: decodeHtmlEntities(value.slice(cursor, end)) })
        return true
      }
      for (const marker of value.matchAll(/\0(\d+)\0/g)) {
        const expr = args[+marker[1]]
        if (!expr || !capture(marker.index)) return
        runs.push(expr)
        cursor = marker.index + marker[0].length
      }
      if (!capture(value.length)) return
      const base = enclosingPath(path, args)
      const owner = first && output?.host === path.at(-1) ? start(root) : undefined
      function submit(seq: Run[], fallback?: string, scope?: Scope) {
        const expressions = seq.filter((part): part is AnyNode => 'type' in part)
        if (!expressions.length) return
        // A labelled calculation may begin with a property of the very
        // record that supplies the DOM key. Bind that exact property rather
        // than searching the document for the rendered name.
        if (expressions.length === 2 && expressions[0] === seq[0]) {
          for (const row of entryScopes(expressions[0], path, loop) ?? []) {
            const field = read(expressions[0], row)
            const name = field && labelLiteral(field)
            if (field && name?.text && ast.parent(field)?.type === 'Property' &&
              !suppliesKey(path, args, row, field))
              submit([{ ...name, record: true }, ...seq.slice(1)], fallback, row)
          }
          return
        }
        if (expressions.length !== 1) return
        const i = seq.indexOf(expressions[0])
        const left = seq.slice(0, i) as Label[], right = seq.slice(i + 1) as Label[]
        const prefix = left.map(p => p.text).join(''), suffix = right.map(p => p.text).join('')
        if (!/\p{L}/u.test(prefix + suffix)) return
        const concrete = bindPath(base, args, scope, loop)
        if (scope) {
          const row = classRows.get(scope)!
          const index = base.indexOf(row.tag)
          if (index < 0) return
          concrete[index] = { ...concrete[index], required: 'class' }
        }
        captions.push({ path: concrete, prefix, suffix, left, right, repeated, owner, fallback })
      }
      const branch = runs.findIndex(run => 'type' in run && run.type === 'ConditionalExpression')
      const expr = runs[branch]
      if (!expr || !('type' in expr) || expr.type !== 'ConditionalExpression') return submit(runs)
      for (const candidate of [expr.consequent, expr.alternate]) {
        const other = candidate === expr.consequent ? expr.alternate : expr.consequent
        submit([...runs.slice(0, branch), ...branchParts(candidate), ...runs.slice(branch + 1)],
          runs.length === 1 ? labelLiteral(other)?.text : undefined)
      }
    }
    for (const token of scanHtmlSource(content).tokens) {
      const depth = path.length
      const position = token.kind === 'start-tag' && !args.length && !segment ? (counts[depth] = (counts[depth] ?? 0) + 1) : undefined
      if (token.kind === 'start-tag' && token.name === 'img' && !token.attributes?.some(a => a.name === 'srcset')
        && path.at(-1)?.name !== 'picture') {
        const src = token.attributes?.find(a => a.name === 'src')
        if (!src?.decodedValue || !src.valueSpan) continue
        const route = [...path, { name: 'img', position, attrs: new Map(token.attributes?.map(a => [a.name, a.decodedValue ?? ''])) }]
        const match = slot.exec(src.decodedValue)
        if (match && args[+match[1]]) expression(args[+match[1]], route, true, args, src.quote, repeated)
        else if (!src.decodedValue.includes('\0') && !repeated) {
          const { start: from, end: to } = src.valueSpan
          const piece = literal(from, to)
          if (piece) add(src.decodedValue, route, piece, piece.quote, true, false, src.quote)
        }
      } else if (token.kind === 'start-tag' && !token.selfClosing && !HTML_VOID_ELEMENTS.has(token.name!)) {
        const attrs = new Map(token.attributes?.map(a => [a.name, a.decodedValue ?? '']))
        const roles = attrs.get('class')
        if (roles?.includes('\0')) attrs.set('class', roles.replace(/\0(\d+)\0/g, (marker, i) =>
          args[+i]?.type === 'ConditionalExpression' ? branches(args[+i]) : marker))
        const tag = { name: token.name!, position, attrs, toggles }
        if (args.length) slots.set(tag, args)
        path.push(tag)
      } else if (token.kind === 'end-tag') {
        for (let p = path.length - 1; p >= 0; p--) if (path[p].name === token.name) { path.length = p; break }
        counts.length = path.length + 1
      } else if (token.kind === 'text' && path.length) {
        const parent = path.at(-1)!
        const first = !textParents.has(parent)
        textParents.add(parent)
        const value = content.slice(token.span.start, token.span.end)
        const trimmed = value.trim()
        if (!trimmed) continue
        const match = slot.exec(trimmed)
        if (match && args[+match[1]]) {
          if (args[+match[1]].type === 'ConditionalExpression') addCaption(value, token.span.start, first)
          enclose(args[+match[1]], path, args)
          expression(args[+match[1]], path, true, args, undefined, repeated)
          continue
        }
        if (trimmed.includes('\0')) {
          const part = /^([^\0]*)\0(\d+)\0([^\0]*)$/.exec(trimmed)
          if (part && args[+part[2]] &&
            formatted(args[+part[2]], path, args, loop, decodeHtmlEntities(part[1]), decodeHtmlEntities(part[3]))) continue
          unresolved.push(path.slice())
          // Keep the expression in a mixed run. Its literal neighbours can
          // have a single source even when the value changes every frame.
          addCaption(value, token.span.start, first)
          continue
        }
        const at = token.span.start + value.indexOf(trimmed)
        const piece = literal(at, at + trimmed.length)
        if (piece) {
          const entry = add(decodeHtmlEntities(trimmed), bindPath(path, args, undefined, loop), piece,
            piece.quote, true, repeated, undefined, true)
          if (entry && first) entry.firstText = true
          if (entry && mount) entry.mount = mount
        }
      }
    }
  }

  const jsx = new Map<AnyNode, Tag>()
  const propsArgs: AnyNode[] = []
  for (const n of ast.nodes) {
    if (n.type === 'TemplateLiteral' && ast.parent(n)?.type !== 'TaggedTemplateExpression'
      && n.quasis.some(q => /<[a-z]/i.test(q.value.raw))
      || n.type === 'Literal' && typeof n.value === 'string' && /<[a-z]/i.test(n.value)) {
      addMarkup(n)
    }
    if (n.type !== 'CallExpression') continue
    const name = callName(n)
    if (!name || !factory.test(name)) continue
    const tag = string(n.arguments[0]), props = n.arguments[1]
    if (!tag || !/^[a-z][\w-]*$/i.test(tag)) continue
    const attrs = new Map<string, string>()
    if (props?.type === 'ObjectExpression') for (const p of props.properties) {
      if (p.type !== 'Property') continue
      const key = property(p.key, p.computed)
      if (!key || !/^(className|class|id|data-[\w-]+)$/.test(key)) continue
      const value = p.value
      const text = value.type === 'ConditionalExpression'
        ? [string(value.consequent), string(value.alternate)].filter(Boolean).join(' ')
        : value.type === 'TemplateLiteral' ? value.quasis.map(q => q.value.cooked).join('\0') : string(value)
      if (text) attrs.set(key === 'className' ? 'class' : key, text)
      else if (key.startsWith('data-') || key === 'id') attrs.set(key, '\0' + (propsArgs.push(value) - 1) + '\0')
    }
    const current = { name: tag.toLowerCase(), attrs }
    jsx.set(n, current)
    const path = [current]
    for (let p = ast.parent(n); p; p = ast.parent(p)) if (jsx.has(p)) path.unshift(jsx.get(p)!)
    if (tag === 'img') {
      const src = field(props, 'src')
      if (!src || field(props, 'srcSet') || path.at(-2)?.name === 'picture') continue
      const table = !context(n) && imageTable(ast, src)
      if (table) for (const literal of table) expression(literal, path, false)
      else expression(src, path, false, propsArgs)
      continue
    }
    const children = field(props, 'children')
    const values = children?.type === 'ArrayExpression' ? children.elements
      : children ? [children] : name === 'createElement' ? n.arguments.slice(2) : []
    // Reuse the same factory only for a direct string child. Never put
    // element calls into a data object or duplicate a computed callee.
    const callee = html.slice(start(n.callee), start(n.callee) + n.callee.end - n.callee.start)
    const childFactory = values.length === 1 && name !== 'jsxDEV' &&
      /^(?:0\s*,\s*)?[$\w]+(?:\.[$\w]+)*$/.test(callee) ? { callee, method: name } : undefined
    for (const value of values) if (value && value.type !== 'CallExpression') expression(value, path, false, propsArgs, undefined, false, childFactory)
  }
  const reassigned: Tag[] = []
  for (const { tag, values, replaced } of created.values()) {
    if (!tag.attrs.size || !values.length) continue
    if (replaced) { unresolved.push([tag]); reassigned.push(tag) }
    else for (const value of values) expression(value, [tag], false)
  }
  resolveShared()
  return { index, images, unresolved, writes, reassigned, captions }
}

// Roles with the same full ancestry may alternate fixed and computed
// output. An unrelated view using the same leaf class is not that role.
function conflicted(unresolved: Tag[][], entry: Entry, target: Pick<Target, 'tag' | 'selector' | 'index'>) {
  return unresolved.some(path => path.length === entry.path.length
    // A fixed leading run cannot be a later computed sibling of the
    // same start tag. Never grant this exception by matching text alone.
    && !(entry.firstText && target.index === 0 && path.at(-1) === entry.path.at(-1))
    && path.every((tag, i) => tag.name === entry.path[i].name
      && tag.attrs.get('id') === entry.path[i].attrs.get('id')
      && tag.attrs.get('class') === entry.path[i].attrs.get('class'))
    && matches(path, target))
}

// The live selector may also include an outer mount point, positional pseudo
// classes, or wrappers outside this template. Require a positive structural
// anchor on the leaf or an ancestor, never just a tag and matching text.
function matches(path: Tag[], target: Pick<Target, 'tag' | 'selector'>, exact?: { duplicate?: boolean }, requireKeys = false) {
  const parts = target.selector.match(/(?:\[[^\]]*\]|[^\s>\[])+/g)
  if (!parts?.length || path.at(-1)?.name !== target.tag.toLowerCase()) return false
  if (exact && parts.length > path.length) return false
  let anchored = false
  let cursor = path.length - 1
  let outstanding = requireKeys ? path.filter(tag => tag.required).length : 0
  for (let i = parts.length - 1; i >= 0 && cursor >= 0; i--) {
    const attributes: [string, string][] = []
    const simple = parts[i].replace(/\[([\w-]+)=["']?([^"'\]]*)["']?\]/g, (_, k, v) => {
      attributes.push([k, v])
      return ''
    }).replace(/:.*/, '')
    const position = parts[i].match(/:nth-child\((\d+)\)/)?.[1]
    const name = simple.match(/^[\w-]+/)?.[0]?.toLowerCase()
    const id = simple.match(/#([\p{L}\p{N}_-]+)/u)?.[1]
    const classes = [...simple.matchAll(/\.([\p{L}\p{N}_-]+)/gu)].map(m => m[1])
    let found = false
    for (; cursor >= 0; cursor--) {
      const tag = path[cursor]
      const test = (row: Map<string, string>) =>
        (!tag.required || tag.required === 'id' && !!id && id === row.get('id')
          || tag.required === 'class' && row.get('class')?.split(/\s+/).every(c => classes.includes(c))
          || attributes.some(([key, value]) => key === tag.required && row.get(key) === value))
        && (!id || row.get('id') === id || !exact && tag.idParts && id.startsWith(tag.idParts[0]) &&
          id.endsWith(tag.idParts[1]) && id.length > tag.idParts[0].length + tag.idParts[1].length)
        // An extra state class toggled by this program is not a second
        // template. Still require a matching class from the actual markup.
        && classes.every(k => row.get('class')?.split(/\s+/).includes(k) || tag.toggles?.has(k) &&
          classes.some(c => row.get('class')?.split(/\s+/).includes(c)))
        && attributes.every(([key, value]) => row.get(key) === value || !exact && (!row.has(key) || slot.test(row.get(key)!)))
      const rows = tag.rows ?? [tag.attrs]
      const attrs = rows.find(test)
      if (attrs && (!name || name === tag.name) && (!position || tag.position == null || tag.position === Number(position))) {
        if (exact && rows.length > 1 && rows.filter(test).length > 1) exact.duplicate = true
        // A full path from body through the one known output element is
        // also an anchor, even when the article has no IDs or classes.
        if (id || classes.length || attributes.some(([key, value]) => attrs.get(key) === value)
          || tag.uniqueHost && !cursor && i === 1 && parts[0] === 'body' && parts.length === path.length + 1 &&
            path.every((t,j) => parts[j+1].split(':')[0].toLowerCase() === t.name)) anchored = true
        found = true
        if (requireKeys && tag.required) outstanding--
        cursor--
        break
      }
      if (exact || i === parts.length - 1) return false
    }
    if (!found && (id || classes.length || attributes.length)) return false
  }
  return anchored && !outstanding
}

export function encode(value: string, quote: string) {
  let encoded = JSON.stringify(value).slice(1, -1).replace(/</g, '\\u003c')
  if (quote === "'") encoded = encoded.replace(/'/g, "\\'")
  if (quote === '`') encoded = encoded.replace(/\x60|\$(?=\{)/g, c => '\\' + c)
  return encoded
}

let last: ({ source: string } & ReturnType<typeof indexSource>) | undefined

function cached(source: string) {
  if (last?.source !== source) last = { source, ...indexSource(source) }
  return last
}

/** A rewrite has no live event to prove which renderer was used. Require the
 * whole selector and the literal record key. Do not infer it from its words. */
export function literalTextOwner(source: string) {
  const { index, unresolved, writes } = cached(source)
  return (selector: string) => {
    let found: Entry | undefined
    let uncertain = false, missing = false
    for (const entries of index.values()) for (const entry of entries) {
      const tag = entry.path.at(-1)!.name
      const target = { tag, selector, index: 0 }
      const proof: { duplicate?: boolean } = {}
      if (!matches(entry.path, target, proof)) {
        // A computed key can be unavailable to static inspection (e.g. a
        // list mutated at runtime). This does not prove a record vanished.
        if (matches(entry.path, target)) uncertain = true
        else if (!missing && entry.path.some(node => node.rows)) {
          // This same template still renders, but its known record set
          // no longer contains the requested key.
          missing = matches(entry.path.map(node => node.rows ? { ...node, rows: undefined } : node), target)
        }
        continue
      }
      if (proof.duplicate || entry.path.some(node => node.positionKey)) return null
      if (conflicted(unresolved, entry, target) ||
        found && (found.from !== entry.from || found.to !== entry.to || found.text !== entry.text)) return
      for (const written of writes.keys()) if (written === tag || matches(entry.path, { tag, selector: written })) return
      found = entry
    }
    if (uncertain) return
    if (found) return { text: found.text, tag: found.path.at(-1)!.name }
    if (missing) return null
  }
}

export function replacedCaption(source: string, target: Target) {
  const { reassigned, unresolved, index } = cached(source)
  return reassigned.some(tag => matches([tag], target)) ||
    !!target.index && index.get(normalized(target.text))?.some(e => e.firstText && conflicted(unresolved, e, target))
}

export function captionAroundNumber(source: string, target: Target) {
  if (!/\d/.test(target.text) || !/\p{L}/u.test(target.text)) return
  const { captions, writes } = cached(source)
  const hits = captions.filter(c => target.text !== c.fallback && target.text.startsWith(c.prefix) &&
    target.text.endsWith(c.suffix) && /^-?\d+(?:\.\d+)?$/.test(target.text.slice(c.prefix.length, target.text.length - c.suffix.length))
    && matches(c.path, target, undefined, true))
  if (hits.length !== 1) return
  const { prefix, suffix, left, right, path, owner, repeated } = hits[0]
  const run = target.text.slice(prefix.length, target.text.length - suffix.length)
  const numeric = /-?\d+(?:\.\d+)?/g
  const initial = Array.from(target.text.matchAll(numeric))
  const token = initial.findIndex(item => item.index === prefix.length && item[0] === run)
  if (token < 0) return
  for (const [selector, writer] of writes) {
    if (owner != null && writer === owner) continue
    if (selector === target.tag || matches(path, { tag: target.tag, selector })) return
  }
  const labels = [...left, ...right]
  const key = repeated ? (labels.some(part => part.record) ? '记录名和共用文案' : '共用文案') : '文字'
  return { from: Math.min(...labels.map(p => p.from)), to: Math.max(...labels.map(p => p.to)),
    value: target.text, override: false, linkedNumber: true, program: { record: '程序原文', key: key + '（保留动态数字）' },
    replace(value: string) {
      if (value === target.text) return source
      const numbers = Array.from(value.matchAll(numeric))
      const at = numbers[token]?.index
      if (at === undefined || initial.length !== numbers.length || numbers.some((item, i) => item[0] !== initial[i][0]) ||
          !left.length && value.slice(0, at) !== prefix || !right.length && value.slice(at + run.length) !== suffix)
        throw new Error('请保留程序生成的数字，只修改旁边的文字。')
      const updates: Label[] = []
      function change(parts: Label[], before: string, after: string) {
        if (before === after) return
        let pos = 0
        for (const part of parts) {
          const lead = before.slice(0, pos)
          pos += part.text.length
          const tail = before.slice(pos)
          if (after.length < lead.length + tail.length || !after.startsWith(lead) || !after.endsWith(tail)) continue
          const text = after.slice(lead.length, after.length - tail.length)
          if (part.record && (/<|\r/.test(text) || decodeHtmlEntities(text) !== text))
            throw new Error('记录名称会同时用于网页和纯文字，请使用普通文字。')
          updates.push({ ...part, text })
          return
        }
        throw new Error('请分开修改相邻的文案。')
      }
      change(left, prefix, value.slice(0, at))
      change(right, suffix, value.slice(at + run.length))
      return updates.sort((a, b) => b.from - a.from).reduce((text, p) => text.slice(0, p.from) +
        encode(p.record ? p.text : escapeHtmlText(p.text), p.quote) + text.slice(p.to), source)
    } }
}

export function liveLiteral(source: string, target: Target): (Range & {
  replace: (value: string) => string
  replaceMarkup?: (markup: string) => string
  factory?: ChildFactory
  shared?: boolean
  positionKey?: boolean
  jsxLiteral?: boolean
  keyedClass?: boolean
  linkedNumber?: boolean
  mount?: string
}) | undefined {
  const text = normalized(target.text)
  if (!text || !target.selector) return
  const { index, unresolved, writes } = cached(source)
  let hits = index.get(text)?.filter(entry => matches(entry.path, target, undefined, !!entry.formatted))
  const prop = hits?.[0]?.row?.prop
  if (prop && hits?.every(entry => entry.row?.prop === prop) && target.guard && 'react' in target.guard) {
    try {
      const chain: unknown = JSON.parse(target.guard.react)
      if (!Array.isArray(chain)) return
      const rows = chain.filter(pair => Array.isArray(pair) && pair[0] === prop)
      if (rows.length === 1) hits = hits.filter(entry => entry.row?.id === rows[0][1])
    } catch { return }
  }
  if (!hits?.length || conflicted(unresolved, hits[0], target)) return
  const { from, to, shared, quote, html, local } = hits[0]
  for (const selector of writes.keys())
    if (selector === target.tag || matches(hits[0].path, { tag: target.tag, selector })) return
  if (hits.some(hit => hit.from !== from || hit.to !== to || hit.html !== html)) return
  const replaceMarkup = !shared && hits[0].splittable
    ? (markup: string) => source.slice(0, from) + encode(markup, quote) + source.slice(to)
    : undefined
  const keyedClass = shared && hits[0].path.some(tag => tag.recordClass && tag.rows?.some(row => {
    const keys = row.get('class')!.trim().split(/\s+/)
    return target.selector.split(' > ').some(part => {
      const classes = part.split(':')[0].split('.').slice(1)
      return keys.every(key => classes.includes(key))
    })
  }))
  return { from, to, shared, keyedClass, linkedNumber: hits[0].numeric, mount: hits[0].mount, jsxLiteral: hits[0].jsxLiteral, positionKey: shared && hits[0].path.some(tag => tag.positionKey), replaceMarkup, factory: !shared && !local ? hits[0].factory : undefined, replace(value) {
    if (shared || value === target.text) return source
    if (hits[0].formatted) {
      const data = hits[0].formatted
      return replaceFormattedNumber(source, data, data.text === data.text.trim() ? value.trim() : value)
    }
    if (hits[0].numeric) {
      const next = Number(value)
      if (!Number.isFinite(next) || String(next) !== value) throw new Error('这是数值字段，请输入有效数字。')
      return source.slice(0, from) + value + source.slice(to)
    }
    const encoded = encode(html ? escapeHtmlText(value) : value, local ? '"' : quote)
    return source.slice(0, from) + (local ? '"' + encoded + '"' : encoded) + source.slice(to)
  } }
}

export function liveImage(source: string, target: { selector: string; tag: string; src: string }) {
  if (!target.src || target.tag.toLowerCase() !== 'img') return
  const { images, unresolved } = cached(source)
  const entries = images.get(target.src)
  const hits = entries?.filter(entry => matches(entry.path, target))
  if (!entries || hits?.length !== 1 || conflicted(unresolved, hits[0], target)) return
  const { from, to, quote, attr } = hits[0]
  if (entries.some(entry => entry !== hits[0] && entry.from === from)) return
  return { from, to, replace(value: string) {
    if (value === target.src) return source
    const next = attr === undefined ? value : escapeHtmlAttribute(value, attr)
    return source.slice(0, from) + encode(next, quote) + source.slice(to)
  } }
}
