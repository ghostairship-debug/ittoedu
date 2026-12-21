import type { AnyNode } from 'acorn'
import { selectOne } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { analyzeRouteSyntax } from './programRoutes'
import { number, property, scripts, string, syntax, type Syntax } from './programRouteSyntax'
import { writeProgramValue } from './programDataRows'
import { editProgramStructure } from './programStructure'

type AuthorScenePart = { tag: string; id: string; path: number[] }
type Element = DOM['element']

// A direct read of a scalar on a local record need not be a page route.
// Follow the actual binding, never another literal with the displayed value.
function recordRead(ast: Syntax, ref: AnyNode, record: AnyNode, key: string) {
  if (ref.type !== 'Identifier' || record.type !== 'ObjectExpression') return
  let node: AnyNode | undefined
  for (const field of record.properties) {
    if (field.type !== 'Property') return
    const name = property(field.key, field.computed)
    if (!name) return
    if (name !== key) continue
    if (node || field.kind !== 'init') return
    node = field.value
  }
  if (!node) return
  const value = number(node) ?? string(node)
  if (value === undefined || typeof value === 'number' && !Number.isFinite(value)) return
  const binding = ast.bindingAt(ref, ref.name)
  if (!binding) return
  for (const use of ast.nodes) {
    if (use === binding || use.type !== 'Identifier' || use.name !== ref.name || ast.bindingAt(use, ref.name) !== binding) continue
    const access = ast.parent(use)
    if (access?.type !== 'MemberExpression' || access.object !== use) return
    const name = property(access.property, access.computed)
    const parent = ast.parent(access)
    if (parent?.type === 'CallExpression' && parent.callee === access) return
    if (name && name !== key) continue
    if (parent?.type === 'AssignmentExpression' && parent.left === access || parent?.type === 'UpdateExpression'
      || parent?.type === 'UnaryExpression' && parent.operator === 'delete') return
  }
  return { name: ref.name, key, node, value, record }
}

// Use the same document nodes for text writes and source edits. Keep the
// expression with its destination, including a second writer to the same place.
function documentWrites(html: string, ast: Syntax) {
  const constants = new Map<string, AnyNode>()
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || !node.init) continue
    const parent = ast.parent(node), key = ast.ref(node.id)
    if (key && parent?.type === 'VariableDeclaration' && parent.kind === 'const') constants.set(key, node.init)
  }
  const resolve = (node: AnyNode) => constants.get(ast.ref(node) ?? '') ?? node
  // Resolve both DOM APIs against the same nodes in document order. A second
  // writer using e.g. strong#total and one using the id share a destination.
  type Target = { part: AuthorScenePart; elementPath: number[]; leaf: boolean }
  const document = parse(html, { treeAdapter: adapter })
  function query(selector: string) {
    try { return selectOne<DOM['node'], Element>(selector, document) }
    catch { return null } // A malformed or unsupported selector has no proven target.
  }
  const body = query('body')
  if (!body) return
  const ids = new Map<string, Element>()
  const targets = new Map<Element, Target>()
  function visit(node: Element, path: number[], elementPath: number[]) {
    const tag = node.name, id = node.attribs.id ?? ''
    if (id && !ids.has(id)) ids.set(id, node)
    let index = 0
    node.children.forEach((child, i) => {
      if (adapter.isElementNode(child)) visit(child, [...path, i], [...elementPath, index++])
    })
    targets.set(node, { part: { tag, id, path }, elementPath, leaf: !index })
  }
  visit(body, [], [])
  const assignments: Array<{ node: AnyNode; target: Target; prop: string }> = []
  for (const node of ast.nodes) {
    const left = node.type === 'AssignmentExpression' ? node.left : node.type === 'CallExpression' ? node.callee : undefined
    if (left?.type !== 'MemberExpression') continue
    const prop = property(left.property, left.computed)
    if (!prop || !(node.type === 'CallExpression' ? ['replaceChildren', 'append', 'prepend'] : ['textContent', 'innerText', 'innerHTML']).includes(prop)) continue
    const lookup = resolve(left.object)
    if (lookup.type !== 'CallExpression' || lookup.callee.type !== 'MemberExpression') continue
    const { object, property: method, computed } = lookup.callee
    if (object.type !== 'Identifier' || object.name !== 'document' || ast.ref(object)) continue
    const arg = string(lookup.arguments[0]), fn = property(method, computed)
    const element = arg && (fn === 'getElementById' ? ids.get(arg) : fn === 'querySelector' ? query(arg) : undefined)
    const target = element && targets.get(element)
    if (target) assignments.push({ node, target, prop })
  }
  return { resolve, assignments }
}

/** A complete literal written directly or via a constant has a checkable
 * destination. A spare value or a competing writer cannot prove a revision. */
export function literalDestination(html: string, ast: Syntax, literal: AnyNode) {
  const parent = ast.parent(literal)
  if (parent?.type === 'ConditionalExpression' || parent?.type === 'LogicalExpression') return null
  const factory = parent?.type === 'ArrowFunctionExpression' ? parent
    : parent?.type === 'ReturnStatement' ? ast.enclosing(parent) : undefined
  // A call names the function, not the branch that produced this row.
  if (parent?.type === 'ReturnStatement' && ast.nodes.some(node => node !== parent
    && node.type === 'ReturnStatement' && ast.enclosing(node) === factory)) return null
  const owner = factory ? ast.parent(factory) : parent
  if (owner?.type !== 'VariableDeclarator' && owner?.type !== 'AssignmentExpression'
    && factory?.type !== 'FunctionDeclaration') return
  const dom = documentWrites(html, ast)
  if (!dom) return null
  const use = dom.assignments.find(({ node, prop }) => {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || prop !== 'innerHTML') return false
    const value = dom.resolve(node.right)
    if (!factory) return value === literal
    if (value.type !== 'CallExpression') return false
    const callee = dom.resolve(value.callee)
    return callee === factory || factory.type === 'FunctionDeclaration' && callee.type === 'Identifier'
      && ast.bindingAt(callee, callee.name) === factory.id
  })
  if (!use || dom.assignments.some(other => other.target === use.target && other !== use)) return null
  return { ...use.target, complete: string(literal) !== undefined }
}

// Use the same cursor and literals as page reordering. Project direct text
// writes only. No program creation, event dispatch or call to the renderer.
export function routeTextBindings(html: string, module?: string) {
  const { inputs, labels } = scripts(module ?? html, module === undefined ? 'html' : 'module')
  if (!inputs.length) return
  const ast = syntax(inputs)
  const plan = analyzeRouteSyntax(ast, labels)
  const dom = documentWrites(html, ast)
  if (!dom) return
  const { resolve, assignments } = dom
  const writes = new Map<AuthorScenePart, { key: string; elementPath: number[] }>()
  const records = new Map<AuthorScenePart, NonNullable<ReturnType<typeof recordRead>>>()
  const destinations = new Map<AuthorScenePart, number[]>()
  for (const { node, target, prop } of assignments) {
    if (!target.leaf || !/^(?:h[1-6]|p|output|span|strong|div|main|small)$/.test(target.part.tag)) continue
    // A computed or conditional second write can replace an earlier direct
    // value, even when its result happens to equal a different row's text.
    if (destinations.has(target.part)) { writes.delete(target.part); records.delete(target.part); continue }
    destinations.set(target.part, target.elementPath)
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || ast.parent(node)?.type !== 'ExpressionStatement'
      || prop !== 'textContent' || node.right.type !== 'MemberExpression') continue
    const key = property(node.right.property, node.right.computed)
    if (!key) continue
    const receiver = resolve(node.right.object)
    if (plan?.pageReads?.includes(receiver)) writes.set(target.part, { key, elementPath: target.elementPath })
    else {
      const direct = recordRead(ast, node.right.object, receiver, key)
      if (direct) records.set(target.part, direct)
    }
  }
  return { ast, pages: plan?.pages ?? [], name: plan?.name, writes, records, destinations }
}

/** A rendered string alone cannot locate program data. Resolve the real DOM
 * destination and the indexed read first, then disambiguate its records. */
type ProgramHit = { domPath: readonly { name: string; index: number }[]; rawText?: string }
type Script = { path: string; text: string }

export function programTextLookup(html: string, modules: readonly Script[]) {
  const writers = [{ path: '', text: html }, ...modules].flatMap(file => {
    const bindings = routeTextBindings(html, file.path ? file.text : undefined)
    if (!bindings) return []
    return [...bindings.destinations].map(([part, elementPath]) => ({
      file, tag: part.tag, key: bindings.writes.get(part)?.key, direct: bindings.records.get(part), elementPath, bindings,
    }))
  })
  return ({ domPath, rawText }: ProgramHit) => {
    const body = domPath.findIndex(step => step.name === 'body')
    if (body < 0) return
    const path = domPath.slice(body + 1)
    const matches = writers.filter(({ tag, elementPath }) =>
      tag === path.at(-1)?.name && elementPath.length === path.length
      && elementPath.every((index, i) => index === path[i].index))
    // No assignment and an ambiguous assignment are different: a generic
    // overlay on the latter would change every row that reuses this element.
    if (!matches.length) return
    if (matches.length !== 1) return null
    const { file, key, direct, bindings: { pages, ast, name } } = matches[0]
    if (direct) {
      if (String(direct.value) !== rawText) return null
      const script = ast.script(direct.node)
      if (script.attribute) return null
      const span = (part: AnyNode) => ({ from: script.offset + part.start, to: script.offset + part.end })
      return { file, id: direct.name, key: direct.key, value: rawText, literal: direct.value,
        range: span(direct.node), context: [span(direct.record)],
        identity: { file: file.path, name: direct.name, field: direct.key } }
    }
    if (!key) return null
    const rows = pages.filter(page => page.fields.some(field => field.key === key && field.value === rawText))
    if (rows.length !== 1) return null
    const node = rows[0].fields.find(field => field.key === key)!.node
    const script = ast.script(node)
    const range = script.attribute ? undefined : { from: script.offset + node.start, to: script.offset + node.end }
    const property = ast.parent(node)
    const owner = property?.type === 'Property' ? property : node
    const context = script.attribute ? [] : [owner, rows[0].node].map(part =>
      ({ from: script.offset + part.start, to: script.offset + part.end }))
    const identity = rows[0].identityNode ? { file: file.path, name, row: rows[0].id, field: key } : undefined
    return { file, id: rows[0].id, key, value: rawText, range, context, identity }
  }
}

export function programTextField(html: string, modules: readonly Script[], report: ProgramHit) {
  return programTextLookup(html, modules)(report) ?? undefined
}

export type ProgramTextHit = NonNullable<ReturnType<typeof programTextField>>

/** A double click and an ordinary reply edit the same scalar, including its type. */
export function replaceProgramText(hit: ProgramTextHit, value: string) {
  if (hit.literal !== undefined && hit.range) {
    const next = typeof hit.literal === 'number' ? Number(value) : value
    if (typeof next === 'number' && (!Number.isFinite(next) || String(next) !== value.trim())) return
    return writeProgramValue(hit.file.text, { start: hit.range.from, end: hit.range.to }, next)
  }
  return editProgramStructure(hit.file.text, { kind: 'field', id: hit.id, key: hit.key, value }, hit.file.path ? 'module' : 'html')
}
