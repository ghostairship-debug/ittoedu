import type { AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { analyzeProgramRoutes } from './programRoutes'
import { property, string } from './programRouteSyntax'

type AuthorScenePart = { tag: string; id: string; path: number[] }
type Element = DefaultTreeAdapterTypes.Element

// Use the same cursor and literals as page reordering. Project direct text
// writes only. No program creation, event dispatch or call to the renderer.
export function routeTextBindings(html: string, module?: string) {
  const plan = analyzeProgramRoutes(module ?? html, module === undefined ? 'html' : 'module')
  if (!plan?.pageReads?.length) return
  const { ast, pages, pageReads } = plan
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
  for (const node of ast.nodes) {
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || ast.parent(node)?.type !== 'ExpressionStatement') continue
    const { left, right } = node
    if (left.type !== 'MemberExpression' || property(left.property, left.computed) !== 'textContent'
      || right.type !== 'MemberExpression' || !pageReads.includes(resolve(right.object))) continue
    const key = property(right.property, right.computed), lookup = resolve(left.object)
    if (!key || lookup.type !== 'CallExpression' || lookup.callee.type !== 'MemberExpression') continue
    const { object, property: method, computed } = lookup.callee
    if (object.type !== 'Identifier' || object.name !== 'document' || ast.ref(object)) continue
    const arg = string(lookup.arguments[0]), fn = property(method, computed)
    const target = arg && targets.get(fn === 'getElementById' ? '#' + arg : fn === 'querySelector' ? arg : '')
    if (!target || !/^(?:h[1-6]|p|output|span|strong|div|main|small)$/.test(target.part.tag)) continue
    if (writes.has(target.part)) return
    writes.set(target.part, { key, elementPath: target.elementPath })
  }
  return { ast, pages, writes }
}

/** A rendered string alone cannot locate program data. Resolve the real DOM
 * destination and the indexed read first, then disambiguate its records. */
type ProgramHit = { domPath: readonly { name: string; index: number }[]; rawText?: string }
type Script = { path: string; text: string }

export function programTextLookup(html: string, modules: readonly Script[]) {
  const writers = [{ path: '', text: html }, ...modules].flatMap(file => {
    const bindings = routeTextBindings(html, file.path ? file.text : undefined)
    if (!bindings) return []
    return [...bindings.writes].map(([part, { key, elementPath }]) => ({
      file, tag: part.tag, key, elementPath, pages: bindings.pages,
    }))
  })
  return ({ domPath, rawText }: ProgramHit) => {
    const body = domPath.findIndex(step => step.name === 'body')
    if (body < 0) return
    const path = domPath.slice(body + 1)
    const matches = writers.filter(({ tag, elementPath }) =>
      tag === path.at(-1)?.name && elementPath.length === path.length
      && elementPath.every((index, i) => index === path[i].index))
    if (matches.length !== 1) return
    const { file, key, pages } = matches[0]
    const rows = pages.filter(page => page.fields.some(field => field.key === key && field.value === rawText))
    if (rows.length === 1) return { file, id: rows[0].id, key }
  }
}

export function programTextField(html: string, modules: readonly Script[], report: ProgramHit) {
  return programTextLookup(html, modules)(report)
}
