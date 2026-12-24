import { parse, type AnyNode } from 'acorn'
import { escapeHtmlAttribute, escapeHtmlText } from './htmlSourceEscaping'
import { decodeHtmlEntities, HTML_VOID_ELEMENTS, scanHtmlSource } from './htmlSourceScanner'
import { isFunction, number, property, string, syntax, type Script, type Syntax } from './programRouteSyntax'
import { legacyConsumerId, legacyRuleScript } from './v2/legacyReplay'

type Target = { tag: string; text: string; selector: string }
type Tag = { name: string; attrs: Map<string, string>; position?: number; rows?: Map<string, string>[] }
type Range = { from: number; to: number }
type Attribute = '"' | "'" | ''
type Entry = Range & { path: Tag[]; quote: string; html: boolean; shared: boolean; attr?: Attribute; local?: boolean }
type Index = Map<string, Entry[]>
type Scope = Map<AnyNode, AnyNode>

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
      || /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(code) && /<(?!(?:body|head|html|script|style)>)[a-z][\w-]*>[^<]+<\//i.test(code)
    // A classic script may declare the record used by the next renderer.
    if (renders || type !== 'module' && /^\s*(?:const|let|var)\s+[\w$]+\s*=\s*[[{'"\x60]/.test(code))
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
function records(ast: Syntax) {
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
  function reads(node: AnyNode, scope: Scope) {
    const choices: Choice[] = []
    const value = read(node, scope, [], 0, choices)
    if (value) return [{ value, scope }]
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
      return key == null ? undefined : next(node.object, [key, ...keys])
    }
    if (!keys.length) return node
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
    if (isFunction(fn) && fn.params[0]?.type === 'Identifier')
      return { param: fn.params[0], body: fn.body, list: node.callee.object }
  }

  function rows(loop: NonNullable<ReturnType<typeof map>>, scope = new Map<AnyNode, AnyNode>()): Scope[] {
    return reads(loop.list, scope).flatMap(({ value: list, scope: local }) => {
      if (list.type === 'ArrayExpression')
        return list.elements.flatMap(row => row && row.type !== 'SpreadElement' ? [new Map(local).set(loop.param, row)] : [])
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
  function scopes(loop?: AnyNode) {
    if (!loop) return
    if (!contexts.has(loop)) {
      const info = map(loop)
      contexts.set(loop, info && rows(info))
    }
    return contexts.get(loop)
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
  return { read, reads, context, scopes, escaped, reused }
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
  const out = new Map<AnyNode, { host?: Tag; repeated: boolean }>()
  const writes = new Set<string>()
  const returns = new Map<AnyNode, AnyNode[]>()
  const appended = new Map<AnyNode, AnyNode[]>()
  const sinks: { value: AnyNode; host?: Tag }[] = []
  const declaration = (n: AnyNode) => {
    const id = n.type === 'Identifier' && ast.bindingAt(n, n.name)
    return id ? ast.parent(id) : undefined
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
    if (method === 'getElementsByClassName') return '.' + selector
    if (method === 'querySelector' || method === 'querySelectorAll' || method === '$') return selector
  }
  function host(node: AnyNode) {
    const selector = receiver(node)
    if (!selector) return
    if (selector.startsWith('#')) return hosts.get(selector.slice(1)) ?? { name: '', attrs: new Map([['id', selector.slice(1)]]) }
    if (/^\.[\w-]+$/.test(selector)) return { name: '', attrs: new Map([['class', selector.slice(1)]]) }
    return hosts.get('\0' + selector)
  }
  for (const n of ast.nodes) {
    if (n.type === 'ReturnStatement' && n.argument) {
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
      if (prop === 'innerHTML' || prop === 'outerHTML' || prop === 'srcdoc')
        sinks.push({ value: n.right, host: prop === 'innerHTML' && n.operator === '=' ? host(n.left.object) : undefined })
      if (prop && /^(textContent|innerText|outerText|innerHTML|outerHTML)$/.test(prop)) {
        const selector = receiver(n.left.object)
        if (selector) writes.add(selector)
      }
    } else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression') {
      const method = keyOf(n.callee)
      if (method === 'replaceChildren') {
        const selector = receiver(n.callee.object)
        if (selector) writes.add(selector)
      }
      if (method && /^(insertAdjacentHTML|write|writeln|html|createContextualFragment|parseFromString|setHTML)$/.test(method)) {
        const value = n.arguments[method === 'insertAdjacentHTML' ? 1 : 0]
        if (value) sinks.push({ value })
      }
    }
  }
  // A second path identifies sharing. Further paths cannot change it.
  const visits = new Map<AnyNode, number>()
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
      if (n.callee.type === 'MemberExpression' && keyOf(n.callee) === 'join') collect(n.callee.object, owner)
      else if (n.callee.type === 'MemberExpression' && keyOf(n.callee) === 'map' && n.arguments[0]) collect(n.arguments[0], owner)
      else collect(n.callee, owner)
    } else if (isFunction(n)) {
      if (n.body.type !== 'BlockStatement') collect(n.body, owner)
      else for (const value of returns.get(n) ?? []) collect(value, owner)
    }
  }
  for (const sink of sinks) collect(sink.value, sink.host)
  return { out, writes }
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
  const hosts = new Map<string, Tag>()
  const ast = syntax(renderScripts(html, hosts))
  const { out, writes } = renderOutputs(ast, hosts)
  const { read, reads, escaped, context, scopes, reused } = records(ast)
  const start = (node: AnyNode) => ast.script(node).offset + node.start
  function add(text: string, path: Tag[], range: Range, quote: string, markup: boolean, shared: boolean,
    attr?: Attribute) {
    const image = path.at(-1)?.name === 'img'
    if (image && shared) return
    const target = image ? images : index
    const key = image ? text : normalized(text)
    if (!key || !path.length) return
    const entries = target.get(key) ?? []
    const entry: Entry = { ...range, path: path.slice(), quote, html: markup, shared, attr }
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
  function bindPath(path: Tag[], args: AnyNode[], scope?: Scope, loop?: AnyNode) {
    if (!args.length || !scope && !loop) return path
    return path.map(tag => {
      if (!scope && bound.has(tag)) return bound.get(tag)!
      const keys = [...tag.attrs].filter(([key, value]) =>
        (key === 'id' || key === 'class' || key.startsWith('data-')) && slot.test(value))
      if (!keys.length) return tag
      const attributes = (row: Scope) => {
        const attrs = new Map(tag.attrs)
        for (const [key, value] of keys) {
          const arg = args[+slot.exec(value)![1]]
          if (!arg) continue
          const v = read(escaped(arg) ?? arg, row)
          const keyValue = string(v) ?? number(v)
          if (keyValue != null) attrs.set(key, String(keyValue))
        }
        return attrs
      }
      if (scope) return { ...tag, attrs: attributes(scope) }
      const rows = scopes(loop)
      const result = rows?.length ? { ...tag, rows: rows.map(attributes) } : tag
      bound.set(tag, result)
      return result
    })
  }

  function expression(expr: AnyNode, path: Tag[], markup: boolean, args: AnyNode[] = [], attr?: Attribute, repeated = false) {
    const unwrapped = markup ? escaped(expr) : undefined
    const node = unwrapped ?? expr
    const loop = context(expr)
    const direct = reads(node, new Map())
    const sources = direct.length ? direct : scopes(loop)?.flatMap(scope => reads(node, scope)) ?? []
    const seen = new Set<number>()
    for (const { value: literal, scope } of sources) {
      const text = string(literal), from = start(literal)
      if (text == null || seen.has(from)) continue
      seen.add(from)
      const shared = reused(literal) || (!!loop || repeated) && direct.length > 0
      const concrete = bindPath(path, args, shared ? undefined : scope, loop)
      const encode = markup && !unwrapped
      const entry = add(encode ? decodeHtmlEntities(text) : text, concrete, {
        from: from + 1, to: from + literal.end - literal.start - 1,
      }, html[from], encode, shared, encode ? attr : undefined)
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
    if (!seen.size) unresolved.push(path.slice())
  }

  function markup(node: AnyNode) {
    const output = out.get(node)
    if (!output) return
    const loop = context(node)
    const repeated = output.repeated || reused(node) || !!loop
    const args = node.type === 'TemplateLiteral' ? node.expressions : []
    const quasis = node.type === 'TemplateLiteral' ? node.quasis : [node]
    let content = ''
    const parts = quasis.map((q, i) => {
      const text = (q.type === 'TemplateElement' ? q.value.cooked : string(q)) ?? ''
      const from = start(q) + (q.type === 'TemplateElement' ? 0 : 1)
      const raw = html.slice(from, start(q) + q.end - q.start - (q.type === 'TemplateElement' ? 0 : 1))
      const at = content.length
      content += text
      if (args[i]) content += '\0' + i + '\0'
      return { from, raw, at, text }
    })
    const path: Tag[] = output.host ? [output.host] : []
    const counts: number[] = []
    let partIndex = 0
    function offset(at: number) {
      while (parts[partIndex + 1]?.at <= at) partIndex++
      const part = parts[partIndex]
      return part.from + rawOffset(part.raw, part.text, at - part.at)
    }
    for (const token of scanHtmlSource(content).tokens) {
      const depth = path.length
      const position = token.kind === 'start-tag' && !args.length ? (counts[depth] = (counts[depth] ?? 0) + 1) : undefined
      if (token.kind === 'start-tag' && token.name === 'img' && !token.attributes?.some(a => a.name === 'srcset')
        && path.at(-1)?.name !== 'picture') {
        const src = token.attributes?.find(a => a.name === 'src')
        if (!src?.decodedValue || !src.valueSpan) continue
        const route = [...path, { name: 'img', position, attrs: new Map(token.attributes?.map(a => [a.name, a.decodedValue ?? ''])) }]
        const match = slot.exec(src.decodedValue)
        if (match && args[+match[1]]) expression(args[+match[1]], route, true, args, src.quote, repeated)
        else if (!src.decodedValue.includes('\0') && !repeated) {
          const { start: from, end: to } = src.valueSpan
          add(src.decodedValue, route, { from: offset(from), to: offset(to) }, html[start(node)], true, false, src.quote)
        }
      } else if (token.kind === 'start-tag' && !token.selfClosing && !HTML_VOID_ELEMENTS.has(token.name!)) {
        path.push({ name: token.name!, position, attrs: new Map(token.attributes?.map(a => [a.name, a.decodedValue ?? ''])) })
      } else if (token.kind === 'end-tag') {
        for (let p = path.length - 1; p >= 0; p--) if (path[p].name === token.name) { path.length = p; break }
        counts.length = path.length + 1
      } else if (token.kind === 'text' && path.length) {
        const value = content.slice(token.span.start, token.span.end)
        const trimmed = value.trim()
        if (!trimmed) continue
        const match = slot.exec(trimmed)
        if (match && args[+match[1]]) { expression(args[+match[1]], path, true, args, undefined, repeated); continue }
        if (trimmed.includes('\0')) { unresolved.push(path.slice()); continue }
        const at = token.span.start + value.indexOf(trimmed)
        add(decodeHtmlEntities(trimmed), bindPath(path, args, undefined, loop), { from: offset(at), to: offset(at + trimmed.length) },
          html[start(node)], true, repeated)
      }
    }
  }

  const jsx = new Map<AnyNode, Tag>()
  const propsArgs: AnyNode[] = []
  for (const n of ast.nodes) {
    if (n.type === 'TemplateLiteral' && ast.parent(n)?.type !== 'TaggedTemplateExpression'
      && n.quasis.some(q => /<[a-z]/i.test(q.value.raw))
      || n.type === 'Literal' && typeof n.value === 'string' && /<[a-z]/i.test(n.value)) {
      markup(n)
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
    for (const value of values) if (value && value.type !== 'CallExpression') expression(value, path, false, propsArgs)
  }
  resolveShared()
  return { index, images, unresolved, writes }
}

// Roles with the same full ancestry may alternate fixed and computed
// output. An unrelated view using the same leaf class is not that role.
function conflicted(unresolved: Tag[][], entry: Entry, target: Pick<Target, 'tag' | 'selector'>) {
  return unresolved.some(path => path.length === entry.path.length
    && path.every((tag, i) => tag.name === entry.path[i].name
      && tag.attrs.get('id') === entry.path[i].attrs.get('id')
      && tag.attrs.get('class') === entry.path[i].attrs.get('class'))
    && matches(path, target))
}

// The live selector may also include an outer mount point, positional pseudo
// classes, or wrappers outside this template. Require a positive structural
// anchor on the leaf or an ancestor, never just a tag and matching text.
function matches(path: Tag[], target: Pick<Target, 'tag' | 'selector'>) {
  const parts = target.selector.match(/(?:\[[^\]]*\]|[^\s>\[])+/g)
  if (!parts?.length || path.at(-1)?.name !== target.tag.toLowerCase()) return false
  let anchored = false
  let cursor = path.length - 1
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
      const attrs = (tag.rows ?? [tag.attrs]).find(row =>
        (!id || row.get('id') === id)
        && classes.every(k => row.get('class')?.split(/\s+/).includes(k))
        && attributes.every(([key, value]) => !row.has(key) || row.get(key) === value || slot.test(row.get(key)!)))
      if (attrs && (!name || name === tag.name) && (!position || tag.position == null || tag.position === Number(position))) {
        if (id || classes.length || attributes.some(([key, value]) => attrs.get(key) === value)) anchored = true
        found = true
        cursor--
        break
      }
      if (i === parts.length - 1) return false
    }
    if (!found && (id || classes.length || attributes.length)) return false
  }
  return anchored
}

function encode(value: string, quote: string) {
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

export function liveLiteral(source: string, target: Target): (Range & {
  replace: (value: string) => string
  shared?: boolean
}) | undefined {
  const text = normalized(target.text)
  if (!text || !target.selector) return
  const { index, unresolved, writes } = cached(source)
  const hits = index.get(text)?.filter(entry => matches(entry.path, target))
  if (!hits?.length || conflicted(unresolved, hits[0], target)) return
  const { from, to, shared, quote, html, local } = hits[0]
  for (const selector of writes)
    if (selector === target.tag || matches(hits[0].path, { tag: target.tag, selector })) return
  if (hits.some(hit => hit.from !== from || hit.to !== to || hit.html !== html)) return
  return { from, to, shared, replace(value) {
    if (shared || value === target.text) return source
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
