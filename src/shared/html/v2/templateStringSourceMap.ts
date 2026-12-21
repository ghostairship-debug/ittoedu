import type { AnyNode, Literal, TemplateElement, TemplateLiteral } from 'acorn'
import { parse, parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5'
import { escapeHtmlText } from '../htmlSourceEscaping'
import type { ComponentAuthorRecord } from '../preview/contracts'
import { boundTextOrigin } from '../htmlTextOrigin'
import { documentWrites } from './documentWrites'
import { isFunction, number, property, scripts, string, syntax, type Syntax } from '../programRouteSyntax'

type ElementHint = { tag?: string; className?: string; id?: string }
type Route = { pageIndex?: number; routeLabel?: string }

/** rawText is one DOM Text node's data. Ancestors are a contiguous local
 * path, outermost first, ending with the immediate parent. Pages are zero-based. */
export type TemplateStringHit = Route & ElementHint & {
  tag: string
  rawText: string
  scope?: 'instance' | 'shared-template'
  ancestors?: readonly ElementHint[]
}

type Span = { start: number; end: number; kind: 'html-text' | 'template-quasi' | 'string-argument'; quote?: string }
type Rejection = {
  status: 'rejected'
  level: 'L3'
  reason: 'ambiguous' | 'dynamic-expression' | 'stale-or-not-found' | 'repeated-instance'
}

const attr = (el: Html.Element, key: string) => el.attrs.find(a => a.name === key)?.value

function matches(el: Html.Element | undefined, hint: ElementHint) {
  if (!el || (hint.tag && el.tagName.toLowerCase() !== hint.tag.toLowerCase())) return false
  if (hint.id !== undefined && attr(el, 'id') !== hint.id) return false
  const classes = attr(el, 'class')?.split(/\s+/)
  return !hint.className || hint.className.split(/\s+/).every(name => classes?.includes(name))
}

function sectionRoute(section: Html.Element): Route {
  const siblings = section.parentNode?.childNodes.filter(el => 'tagName' in el && el.tagName === 'section')
  return { pageIndex: siblings?.indexOf(section), routeLabel: attr(section, 'aria-label') ?? attr(section, 'title') }
}

type Resolve = (node: AnyNode) => AnyNode
const member = (node: AnyNode) => node.type === 'MemberExpression' ? property(node.property, node.computed) : undefined

// Follow stable lexical bindings only. A function name may be reassigned even
// when its declaration is hoisted. Never use another scope's same-named value.
function bindings(ast: Syntax): Resolve {
  const changed = new Set<AnyNode>()
  for (const node of ast.nodes) {
    let target: AnyNode | undefined = node.type === 'AssignmentExpression' ? node.left
      : node.type === 'UpdateExpression' ? node.argument : undefined
    const propertyWrite = target?.type === 'MemberExpression'
    while (target?.type === 'MemberExpression') target = target.object
    if (target?.type !== 'Identifier') continue
    const id = ast.bindingAt(target, target.name)
    const decl = id && ast.parent(id)
    if (id && (!propertyWrite || decl?.type === 'VariableDeclarator' && decl.init?.type === 'ArrayExpression')) changed.add(id)
  }
  return node => {
    const seen = new Set<AnyNode>()
    while (node.type === 'Identifier') {
      const id = ast.bindingAt(node, node.name)
      if (!id || changed.has(id) || seen.has(id)) break
      seen.add(id)
      const decl = ast.parent(id)
      if (decl?.type === 'FunctionDeclaration' && decl.id === id) return decl
      if (decl?.type !== 'VariableDeclarator' || !decl.init || decl.id !== id) break
      const statement = ast.parent(decl)
      if (statement?.type !== 'VariableDeclaration' || statement.kind !== 'const' && !isFunction(decl.init)) break
      node = decl.init
    }
    return node
  }
}

function returned(fn: AnyNode) {
  if (!isFunction(fn) || fn.async || fn.generator) return
  if (fn.body.type !== 'BlockStatement') return fn.body
  const statements = fn.body.body
  const last = statements.at(-1)
  if (last?.type === 'ReturnStatement' && !statements.slice(0, -1).some(stmt => stmt.type === 'ReturnStatement'))
    return last.argument
}

// Only inline a transparent, single-use text wrapper. No calls are executed,
// and a literal merely occurring somewhere in an expression is never writable.
function textWrapper(ast: Syntax, expr: AnyNode, resolve: Resolve) {
  if (expr.type !== 'CallExpression' || expr.callee.type !== 'Identifier' || expr.arguments.length !== 1) return
  const fn = resolve(expr.callee)
  if (!isFunction(fn) || fn.params.length !== 1 || fn.body.type === 'BlockStatement' && fn.body.body.length !== 1) return
  const param = fn.params[0]
  if (param.type !== 'Identifier') return
  const result = returned(fn)
  if (result?.type !== 'TemplateLiteral' || result.expressions.length !== 1) return
  const use = result.expressions[0]
  if (use.type !== 'Identifier' || ast.bindingAt(use, use.name) !== param) return
  return result
}

type Piece = { from: number; to: number; node: TemplateElement | Literal; markup?: boolean }

// Parse the cooked HTML once per template. Gaps are deliberately unmapped:
// a text node spanning even one unknown interpolation cannot be written.
function project(template: TemplateLiteral | Literal, ast: Syntax, resolve: Resolve) {
  let markup = ''
  const pieces: Piece[] = []
  const nested: AnyNode[] = []
  function append(value: string, node: Piece['node']) {
    const from = markup.length
    markup += value
    pieces.push({ from, to: markup.length, node })
  }
  if (template.type === 'Literal') {
    markup = String(template.value)
    pieces.push({ from: 0, to: markup.length, node: template, markup: true })
    return { markup, pieces, nested }
  }
  for (const [i, quasi] of template.quasis.entries()) {
    append(quasi.value.cooked!, quasi)
    const expr = template.expressions[i]
    if (!expr) break
    const wrapper = textWrapper(ast, expr, resolve)
    if (!wrapper || expr.type !== 'CallExpression') {
      markup += '\uFFFC'
      nested.push(expr)
      continue
    }
    markup += wrapper.quasis[0].value.cooked
    const arg = expr.arguments[0]
    if (arg.type === 'Literal' && typeof arg.value === 'string') append(arg.value, arg)
    else markup += '\uFFFC'
    markup += wrapper.quasis[1].value.cooked
  }
  return { markup, pieces, nested }
}

// Select the actual renderer slot in table[i](), table[i][slot]() or
// const [, render] = table[i]. A sibling function is not a render source.
function routeRenderers(ast: Syntax, resolve: Resolve, callee: AnyNode) {
  let row = callee
  let slot: number | string | undefined
  if (callee.type === 'Identifier') {
    const id = ast.bindingAt(callee, callee.name)
    const pattern = id && ast.parent(id)
    if (!id || pattern?.type !== 'ArrayPattern') return
    const decl = ast.parent(pattern)
    const statement = decl && ast.parent(decl)
    if (decl?.type !== 'VariableDeclarator' || !decl.init || statement?.type !== 'VariableDeclaration'
      || statement.kind !== 'const') return
    slot = pattern.elements.findIndex(el => el === id)
    row = resolve(decl.init)
  } else if (callee.type === 'MemberExpression') {
    const object = resolve(callee.object)
    if (object.type === 'MemberExpression') {
      slot = member(callee) ?? number(resolve(callee.property))
      if (slot === undefined) return
      row = object
    }
  }
  if (row.type !== 'MemberExpression' || !row.computed) return
  const table = resolve(row.object)
  if (table.type !== 'ArrayExpression' || table.elements.some(el => el?.type === 'SpreadElement')) return
  const index = resolve(row.property)
  const selected = number(index) ?? (string(index) != null ? Number(string(index)) : undefined)
  const routes: { fn: AnyNode; route: Route }[] = []
  for (const [pageIndex, entry] of table.elements.entries()) {
    if (!entry || selected !== undefined && selected !== pageIndex) continue
    let renderer: AnyNode | null | undefined = entry
    let label: AnyNode | null | undefined
    if (entry.type === 'ArrayExpression' && slot !== undefined) {
      renderer = entry.elements[Number(slot)]
      label = entry.elements[0]
    } else if (entry.type === 'ObjectExpression' && slot !== undefined) {
      renderer = undefined
      for (const field of entry.properties) {
        if (field.type !== 'Property') continue
        const key = property(field.key, field.computed)
        if (key === slot) renderer = field.value
        if (key === 'label' || key === 'title') label = field.value
      }
    }
    if (renderer) routes.push({ fn: resolve(renderer), route: { pageIndex, routeLabel: string(label) ?? undefined } })
  }
  return routes
}

// A created page needs an actual insertion into a document-backed parent.
function domReceiver(ast: Syntax, resolve: Resolve, ids: Map<string, string>, inactive: (node: AnyNode) => boolean) {
  const global = (id: AnyNode, name: string) =>
    id.type === 'Identifier' && id.name === name && ast.bindingAt(id, name) === undefined
  function direct(node: AnyNode) {
    if (node.type === 'Identifier') return ids.has(node.name) && global(node, node.name)
    if (node.type === 'MemberExpression') return global(resolve(node.object), 'document')
      && ['body', 'head', 'documentElement'].includes(member(node) ?? '')
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression'
      || !global(resolve(node.callee.object), 'document')) return false
    const method = member(node.callee), arg = string(node.arguments[0])
    if (method === 'getElementById') return arg == null || ids.has(arg)
    return method === 'querySelector' && (!arg || !/^#[\w\p{L}-]+$/u.test(arg) || ids.has(arg.slice(1)))
  }
  const mounted = new Set<AnyNode>()
  const replaced = new Set<AnyNode>()
  for (const node of ast.nodes) {
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && node.left.computed) {
      let origin = resolve(node.left.object)
      while (!replaced.has(origin)) {
        replaced.add(origin)
        if (origin.type !== 'Identifier') break
        const id = ast.bindingAt(origin, origin.name)
        const decl = id && ast.parent(id)
        if (decl?.type !== 'VariableDeclarator' || decl.id !== id || !decl.init) break
        origin = resolve(decl.init)
      }
    }
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression'
      || !['append', 'appendChild', 'prepend'].includes(member(node.callee) ?? '') || inactive(node)) continue
    const host = resolve(node.callee.object)
    // Allow a simple lookup helper such as id => document.getElementById(id).
    const parent = host.type === 'CallExpression' ? returned(resolve(host.callee)) ?? host : host
    if (direct(parent)) for (const arg of node.arguments) mounted.add(resolve(arg))
  }
  return function accepts(target: AnyNode, indexed = false): boolean {
    const node = resolve(target)
    if (direct(node)) return true
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression')
      return member(node.callee) === 'createElement' && global(resolve(node.callee.object), 'document') && mounted.has(node)
    if (indexed || node.type !== 'MemberExpression' || !node.computed) return false
    const origin = resolve(node.object)
    if (origin.type !== 'CallExpression' || replaced.has(origin)) return false
    if (member(origin.callee) === 'map' && origin.arguments[0]) {
      const item = returned(resolve(origin.arguments[0]))
      return !!item && accepts(item, true)
    }
    return origin.callee.type === 'MemberExpression' && member(origin.callee) === 'querySelectorAll'
      && global(resolve(origin.callee.object), 'document')
  }
}

type Call = Extract<AnyNode, { type: 'CallExpression' }>
function iterator(call: Call) {
  const method = member(call.callee)
  if (method === 'from' && call.callee.type === 'MemberExpression' && call.callee.object.type === 'Identifier'
    && call.callee.object.name === 'Array') return call.arguments[1]
  if (['map', 'flatMap', 'forEach', 'reduce', 'reduceRight'].includes(method ?? '')) return call.arguments[0]
}

function renderedTemplates(ast: Syntax, ids: Map<string, string>, source: string) {
  const resolve = bindings(ast)
  const calls = new Map<AnyNode, Call | 'multiple' | 'iterator'>()
  const events = new Set<AnyNode>()
  const objectMethodCalls = new Set<AnyNode>()
  function callable(value: AnyNode) {
    const fn = resolve(value)
    if (fn.type !== 'MemberExpression') return fn
    const object = resolve(fn.object), key = member(fn)
    if (object.type !== 'ObjectExpression' || key === undefined) return fn
    const field = object.properties.find(p => p.type === 'Property' && property(p.key, p.computed) === key)
    return field?.type === 'Property' ? resolve(field.value) : fn
  }
  function inactive(node: AnyNode) {
    for (let owner = ast.parent(node); owner; node = owner, owner = ast.parent(owner)) {
      if ((owner.type === 'IfStatement' || owner.type === 'ConditionalExpression') && owner.test.type === 'Literal'
        && node === (owner.test.value ? owner.alternate : owner.consequent)) return true
      if ((owner.type === 'WhileStatement' || owner.type === 'ForStatement') && owner.test?.type === 'Literal'
        && !owner.test.value && node === owner.body) return true
      if (owner.type === 'LogicalExpression' && owner.operator === '&&' && owner.left.type === 'Literal'
        && !owner.left.value && node === owner.right) return true
      if (isFunction(owner) && !calls.has(owner) && !events.has(owner)) return true
    }
    return false
  }
  // Revisit only pending sites as functions become reachable. Count each call once.
  const pending = new Set(ast.nodes.filter(node => node.type === 'CallExpression' || node.type === 'AssignmentExpression'))
  let changed
  do {
    const before = calls.size + events.size
    for (const node of pending) {
      if (inactive(node)) continue
      pending.delete(node)
      if (node.type === 'AssignmentExpression') {
        if (/^on[a-z]+$/.test(member(node.left) ?? '')) events.add(callable(node.right))
        continue
      }
      const fn = callable(node.callee)
      if (node.callee.type === 'MemberExpression' && resolve(node.callee.object).type === 'ObjectExpression')
        objectMethodCalls.add(fn)
      if (isFunction(fn) && calls.get(fn) !== 'iterator') calls.set(fn, calls.has(fn) ? 'multiple' : node)
      if ((fn.type === 'Identifier' ? fn.name : member(fn)) === 'addEventListener' && node.arguments[1])
        events.add(callable(node.arguments[1]))
      const callback = iterator(node)
      if (callback) calls.set(callable(callback), 'iterator')
    }
    changed = calls.size + events.size !== before
  } while (changed)
  const accepts = domReceiver(ast, resolve, ids, inactive)
  function repeatedAt(node: AnyNode, dispatch = false, seen = new Set<AnyNode>()): boolean {
    for (let owner = ast.parent(node); owner; owner = ast.parent(owner)) {
      if (owner.type === 'TemplateLiteral'
        || ['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'].includes(owner.type))
        return true
      if (!isFunction(owner)) continue
      const site = calls.get(owner)
      if (site === 'iterator' || site === 'multiple'
        && (!dispatch || ast.parent(owner)?.type === 'Property' || objectMethodCalls.has(owner))) return true
      if (site && site !== 'multiple' && !seen.has(site)) {
        seen.add(site)
        if (repeatedAt(site, dispatch, seen)) return true
      }
    }
    return false
  }

  // Work backwards from HTML values, never from arbitrary strings in the
  // script. Two paths to one source are shared, not two ambiguous spans.
  type Projection = ReturnType<typeof project> & { routes: Route[]; repeated: boolean; competing: boolean }
  const projections = new Map<TemplateLiteral | Literal, Projection>()
  const active = new Set<AnyNode>()
  // A later, non-template assignment can replace the entire rendered subtree.
  // Carry the actual sink through function calls and const aliases, even when
  // the other writer has no literal that the template mapper could project.
  const writers = documentWrites(source, ast, true)?.assignments.filter(({ node, prop }) =>
    !inactive(node) && prop !== 'append' && prop !== 'prepend') ?? []
  let competing = false
  function follow(value: AnyNode | null | undefined, route: Route, repeated: boolean) {
    if (!value) return
    const node = resolve(value)
    if (active.has(node)) return
    // Only multi-page dispatch can be navigation. Keep repetition at both
    // the use and the definition, including any already found upstream.
    const fn = node.type === 'CallExpression' ? resolve(node.callee) : undefined
    const pages = fn && routeRenderers(ast, resolve, fn)
    const dispatch = !!pages && pages.length > 1
    repeated ||= repeatedAt(value, dispatch) || node !== value && repeatedAt(node, dispatch)
    if (node.type === 'TemplateLiteral' || node.type === 'Literal' && typeof node.value === 'string' && node.value.includes('</')) {
      let projection = projections.get(node)
      if (!projection) {
        projection = { ...project(node, ast, resolve), routes: [], repeated, competing }
        projections.set(node, projection)
      } else projection.repeated = true
      projection.competing ||= competing
      if (projection.routes.includes(route)) return
      projection.routes.push(route)
      for (const expr of projection.nested) follow(expr, route, true)
    } else if (node.type === 'BinaryExpression' && node.operator === '+') {
      // An accumulator can append a complete template. Never reconstruct
      // markup from string fragments or infer the value of a dynamic operand.
      active.add(node)
      follow(node.left, route, repeated)
      follow(node.right, route, repeated)
      active.delete(node)
    } else if (node.type === 'CallExpression' && fn) {
      active.add(node)
      const callback = iterator(node)
      if (isFunction(fn)) follow(returned(fn), route, repeated)
      else if (fn.type === 'MemberExpression' && member(fn) === 'join') follow(fn.object, route, repeated)
      else if (callback && member(fn) !== 'forEach') {
        const result = returned(resolve(callback))
        if (member(fn) === 'flatMap' && result?.type === 'ArrayExpression') {
          for (const item of result.elements) follow(item, route, true)
        } else follow(result, route, true)
      } else for (const page of pages ?? []) follow(returned(page.fn), page.route, repeated)
      active.delete(node)
    }
  }
  for (const node of ast.nodes) {
    const target = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : undefined
    if (target?.type !== 'MemberExpression') continue
    const key = member(target)
    const value = node.type === 'AssignmentExpression' && ['=', '+='].includes(node.operator)
      && (key === 'innerHTML' || key === 'outerHTML') ? node.right
      : node.type === 'CallExpression' && key === 'insertAdjacentHTML' ? node.arguments[1] : undefined
    if (value && !ast.script(node).attribute && !inactive(node) && accepts(target.object)) {
      const sink = writers.find(write => write.node === node)
      competing = !!sink && writers.some(other => other !== sink && other.prop !== 'insertAdjacentHTML' &&
        other.target.start <= sink.target.start && other.target.end >= sink.target.end)
      follow(value, {}, node.type === 'AssignmentExpression' && node.operator === '+=')
    }
  }
  return projections.values()
}

// parse5 offsets count cooked UTF-16 units. Acorn has already checked the
// escapes, so only their widths (including CRLF and continuations) matter.
function rawOffset(raw: string, cooked: number) {
  let offset = cooked
  for (const match of raw.matchAll(/\\(?:u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|\r\n|[\s\S])|\r\n/g)) {
    if (match.index >= offset) break
    const escape = match[0]
    const width = /^\\[\n\r\u2028\u2029]/.test(escape) ? 0
      : escape.startsWith('\\u{') && parseInt(escape.slice(3), 16) > 0xffff ? 2 : 1
    offset += escape.length - width
  }
  return offset
}

function scriptSpan(ast: Syntax, pieces: Piece[], start: number, end: number): Span | undefined {
  const part = pieces.find(p => p.from <= start && p.to >= end)
  if (!part) return
  const { node, from, to } = part
  const base = ast.script(node).offset + node.start
  if (node.type === 'Literal') {
    if (part.markup) {
      const literal = ast.source(node), raw = literal.slice(1, -1)
      return { kind: 'string-argument', quote: literal[0],
        start: base + 1 + rawOffset(raw, start - from), end: base + 1 + rawOffset(raw, end - from) }
    }
    if (start !== from || end !== to) return
    return { kind: 'string-argument', start: base + 1, end: base + node.end - node.start - 1 }
  }
  const raw = ast.source(node)
  return { kind: 'template-quasi', start: base + rawOffset(raw, start - from), end: base + rawOffset(raw, end - from) }
}

/** Half-open offsets into this exact source string. No DOM or AST is retained. */
export function locateTemplateStringSource(source: string, hit: TemplateStringHit, record?: ComponentAuthorRecord):
  (Span & { status: 'mapped'; level: 'L1'; scope?: 'shared-template' }) | Rejection {
  // A live producer disambiguates independent dynamic runs. Re-resolve it
  // against this exact draft. It cannot bypass repetition or competing sinks.
  const origin = record && boundTextOrigin(source, record, hit.rawText)
  if (record && !origin) return { status: 'rejected', level: 'L3', reason: 'stale-or-not-found' }
  const found: Span[] = []
  let dynamic = false
  let repeated = false
  const inRoute = (route: Route) => (hit.pageIndex === undefined || hit.pageIndex === route.pageIndex)
    && (hit.routeLabel === undefined || hit.routeLabel === route.routeLabel)

  function inspect(root: Html.ParentNode, locate?: (start: number, end: number) => Span | undefined, shared = false) {
    const path: Html.Element[] = []
    function visit(parent: Html.ParentNode, route: Route) {
      for (const child of parent.childNodes) {
        if ('tagName' in child) {
          if (/^(script|style|noscript|template|iframe|xmp|noembed|noframes|plaintext)$/.test(child.tagName)) continue
          path.push(child)
          visit(child, !locate && child.tagName === 'section' ? sectionRoute(child) : route)
          path.pop()
        } else if ('value' in child && child.sourceCodeLocation && (locate || inRoute(route))) {
          if (!matches(path.at(-1), hit)) continue
          const ancestors = hit.ancestors ?? []
          if (!ancestors.every((hint, i) => matches(path[path.length - 1 - ancestors.length + i], hint))) continue
          const { startOffset: start, endOffset: end } = child.sourceCodeLocation
          const span: Span | undefined = locate ? locate(start, end) : { kind: 'html-text', start, end }
          if (origin && (!span || span.start !== origin.start || span.end !== origin.end)) continue
          if (!span) dynamic = true
          else if (child.value === hit.rawText) {
            found.push(span)
            repeated ||= shared
          }
        }
      }
    }
    visit(root, {})
  }

  inspect(parse(source, { sourceCodeLocationInfo: true }))
  const { inputs, labels } = scripts(source)
  const ast = syntax(inputs)
  for (const projection of renderedTemplates(ast, labels, source)) {
    const { markup, pieces, routes } = projection
    if (markup.includes('<') && routes.some(inRoute)) inspect(parseFragment(markup, { sourceCodeLocationInfo: true }),
      (start, end) => projection.competing ? undefined : scriptSpan(ast, pieces, start, end), projection.repeated)
  }
  if (found.length > 1) return { status: 'rejected', level: 'L3', reason: 'ambiguous' }
  if (repeated && hit.scope !== 'shared-template') return { status: 'rejected', level: 'L3', reason: 'repeated-instance' }
  if (dynamic) return { status: 'rejected', level: 'L3', reason: 'dynamic-expression' }
  if (!found.length) return { status: 'rejected', level: 'L3', reason: 'stale-or-not-found' }
  return { status: 'mapped', level: 'L1', ...found[0], ...(hit.scope === 'shared-template' && { scope: hit.scope }) }
}

/** Re-resolve against the current draft. Never apply an offset from a previous revision. */
export function writeTemplateStringSource(source: string, hit: TemplateStringHit, text: string, record?: ComponentAuthorRecord) {
  const mapped = locateTemplateStringSource(source, hit, record)
  if (mapped.status === 'rejected') return { ...mapped, source }
  const { start, end, kind } = mapped
  let encoded = escapeHtmlText(text)
  if (kind !== 'html-text') {
    encoded = encoded.replaceAll('\\', '\\\\').replaceAll('\n', '\\n')
    if (kind === 'template-quasi') encoded = encoded.replace(/`|\$\{/g, '\\$&')
    else {
      const quote = mapped.quote ?? source[start - 1]
      encoded = mapped.quote ? encoded.replaceAll(quote, quote === '"' ? '&quot;' : '&#39;') : encoded.replaceAll(quote, '\\' + quote)
    }
  }
  return { ...mapped, status: 'applied' as const, source: source.slice(0, start) + encoded + source.slice(end) }
}
