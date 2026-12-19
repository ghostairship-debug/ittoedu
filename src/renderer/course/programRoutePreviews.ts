import type { AnyNode } from 'acorn'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { verifiedAuthorRoute, type AuthorScenePart } from '../../components/web/authoringLocation'
import { analyzeProgramRoutes } from '../../shared/html/programRoutes'
import { property, string } from '../../shared/html/programRouteSyntax'
import type { ProgramLocation, ProgramLocationText } from './programDiscovery'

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

export function routeTextPreviews(html: string): ProgramLocation[] {
  const bindings = routeTextBindings(html)
  if (!bindings) return []
  const { ast, pages, writes } = bindings
  const result: ProgramLocation[] = []
  for (const page of pages) {
    const preview: AuthorScenePart[] = [], texts: ProgramLocationText[] = []
    let titlePath: number[] | undefined
    for (const [part, { key, elementPath }] of writes) {
      const field = page.fields.find(f => f.key === key)
      if (!field || typeof field.value !== 'string') continue
      const path = [...part.path, 0], offset = ast.script(field.node).offset
      if (field.node === page.titleNode) titlePath = path
      texts.push({ path, elementPath, textIndex: 0, text: field.value, sharedWith: [],
        source: { from: offset + field.node.start, to: offset + field.node.end } })
      preview.push({ ...part, children: field.value.replaceAll('&', '&amp;').replaceAll('<', '&lt;') })
    }
    if (!titlePath) return []
    const location: ProgramLocation = { id: 'route:' + page.id, title: page.title, titlePath, texts,
      stable: !!page.identityNode, detail: '仅预览页面文字，不执行跳转', steps: [], reset: { path: [], label: '' },
      expected: { path: titlePath, text: page.title } }
    result.push(verifiedAuthorRoute(html, location, preview))
  }
  for (const scene of result) for (const field of scene.texts) {
    field.sharedWith = result.filter(other => other !== scene && other.texts.some(candidate =>
      candidate.text === field.text && candidate.path.join('.') === field.path.join('.'))).map(other => other.id)
  }
  return result
}
