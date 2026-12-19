import type { AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { analyzeRouteSyntax } from './programRoutes'
import { property, scripts, string, syntax } from './programRouteSyntax'

type AuthorScenePart = { tag: string; id: string; path: number[] }
type Element = DefaultTreeAdapterTypes.Element

// Use the same cursor and literals as page reordering. Project direct text
// writes only. No program creation, event dispatch or call to the renderer.
export function routeTextBindings(html: string, module?: string) {
  const { inputs, labels } = scripts(module ?? html, module === undefined ? 'html' : 'module')
  if (!inputs.length) return
  const ast = syntax(inputs)
  const plan = analyzeRouteSyntax(ast, labels)
  const constants = new Map<string, AnyNode>()
  for (const node of ast.nodes) {
    if (node.type !== 'VariableDeclarator' || !node.init) continue
    const parent = ast.parent(node), key = ast.ref(node.id)
    if (key && parent?.type === 'VariableDeclaration' && parent.kind === 'const') constants.set(key, node.init)
  }
  const resolve = (node: AnyNode) => constants.get(ast.ref(node) ?? '') ?? node
  const targets = new Map<string, { part: AuthorScenePart; elementPath: number[] } | null>()
  function visit(node: Element, path: number[], elementPath: number[]) {
    const tag = node.tagName, id = node.attrs.find(a => a.name === 'id')?.value ?? ''
    const hit = node.childNodes.some(child => 'tagName' in child) ? null : { part: { tag, id, path }, elementPath }
    for (const key of id ? [tag, '#' + id] : [tag]) if (!targets.has(key)) targets.set(key, hit)
    let index = 0
    node.childNodes.forEach((child, i) => {
      if ('tagName' in child) visit(child, [...path, i], [...elementPath, index++])
    })
  }
  const root = parse(html).childNodes.find((n): n is Element => n.nodeName === 'html')
  const body = root?.childNodes.find((n): n is Element => n.nodeName === 'body')
  if (!body) return
  visit(body, [], [])
  const writes = new Map<AuthorScenePart, { key: string; elementPath: number[] }>()
  const destinations = new Map<AuthorScenePart, number[]>()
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
    const target = arg && targets.get(fn === 'getElementById' ? '#' + arg : fn === 'querySelector' ? arg : '')
    if (!target || !/^(?:h[1-6]|p|output|span|strong|div|main|small)$/.test(target.part.tag)) continue
    // A computed or conditional second write can replace an earlier direct
    // value, even when its result happens to equal a different row's text.
    if (destinations.has(target.part)) { writes.delete(target.part); continue }
    destinations.set(target.part, target.elementPath)
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || ast.parent(node)?.type !== 'ExpressionStatement'
      || prop !== 'textContent' || node.right.type !== 'MemberExpression' || !plan?.pageReads?.includes(resolve(node.right.object))) continue
    const key = property(node.right.property, node.right.computed)
    if (!key) continue
    writes.set(target.part, { key, elementPath: target.elementPath })
  }
  return { ast, pages: plan?.pages ?? [], name: plan?.name, writes, destinations }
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
      file, tag: part.tag, key: bindings.writes.get(part)?.key, elementPath, bindings,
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
    const { file, key, bindings: { pages, ast, name } } = matches[0]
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
