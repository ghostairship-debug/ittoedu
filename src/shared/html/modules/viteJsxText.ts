import { SourceMap } from 'node:module'
import path from 'node:path'
import { parseSourceSyntax, type SourceSyntaxNode } from './sourceSyntax'
import type { HtmlJsxCallSite, HtmlJsxText } from '../preview/contracts'
import { resolveModuleSourceFile } from './htmlPreviewResources'
import { directJsxComponent, directTextWrite, jsxCallText, localTextWrite, locateJsxData, type JsxModule } from './jsxData'
import { locateVueText } from './viteVueText'

export type ViteTextLookup = { call: HtmlJsxCallSite; tag: string; value: string }
export type ViteJsxMaps = Map<string, { name: string; encoded: string }>

/** Keep the map that generated this frame. Re-fetching it later can target a
 * different module revision. Delay decoding and parsing until the author asks. */
export function rememberJsxMap(maps: ViteJsxMaps, url: string, resource: string, base: string, body: Uint8Array) {
  const pathname = new URL(resource).pathname
  if (!pathname.startsWith(base) || !/\.(?:[jt]sx?|[cm][jt]s|vue)$/i.test(pathname)) return
  try {
    const name = decodeURIComponent(pathname.slice(base.length))
    if (/[\\:\0]/.test(name) || name.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) return
    const encoded = /\/\/# sourceMappingURL=data:application\/json(?:;charset=[^;]+)?;base64,([\w+/=]+)\s*$/.exec(new TextDecoder().decode(body))?.[1]
    if (encoded) maps.set(url, { name, encoded })
  } catch { /* A missing or nonstandard map does not affect preview. */ }
}

// Only a top-level write executes once per module. Keep the location on the
// actual text node: repeated labels and later replacement nodes cannot borrow it.
function moduleWrites(tree: SourceSyntaxNode) {
  return (tree.body as SourceSyntaxNode[]).flatMap(statement => {
    if (statement.type !== 'ExpressionStatement') return []
    const expression = statement.expression as SourceSyntaxNode
    const write = directTextWrite(expression)
    if (!write) return []
    const { line, column } = (expression.loc as { start: { line: number; column: number } }).start
    return [{ ...write, line, column, end: statement.end }]
  })
}

export function instrumentDomTextPreview(maps: ViteJsxMaps, url: string, body: Uint8Array) {
  if (!/\.[cm]?[jt]s$/i.test(maps.get(url)?.name ?? '')) return body
  let code = new TextDecoder().decode(body)
  if (!/\.(?:textContent|innerText)\s*=/.test(code)) return body
  const tree = parseSourceSyntax(code)
  if (!tree) return body
  const writes = moduleWrites(tree)
  if (!writes.length) return body
  for (const { receiver, line, column, end } of writes.reverse()) {
    const name = code.slice(receiver.start, receiver.end)
    const mark = ';if(' + name + ' instanceof globalThis.Element && ' + name + '.firstChild?.nodeType===3)'
      + 'globalThis.Reflect.set(' + name + '.firstChild,globalThis.Symbol.for("guoling.dom.call"),'
      + '{url:import.meta.url,line:' + line + ',column:' + (column + 1) + '});'
    code = code.slice(0, end) + mark + code.slice(end)
  }
  return new TextEncoder().encode(code)
}

function findJsxElement(root: unknown, line: number, column: number): SourceSyntaxNode | undefined {
  if (!root || typeof root !== 'object') return
  const node = root as SourceSyntaxNode
  if (node.type === 'JSXElement') {
    const loc = node.loc as { start: { line: number; column: number } }
    if (loc.start.line === line && loc.start.column === column) return node
  }
  for (const child of Object.values(node)) {
    const found = findJsxElement(child, line, column)
    if (found) return found
  }
}

function readModule({ name, encoded }: { name: string; encoded: string }) {
  const payload = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  const source = payload.sourcesContent?.[0]
  if (payload.sources.length !== 1 || path.basename(payload.sources[0]) !== path.basename(name)
    || typeof source !== 'string') return
  const tree = parseSourceSyntax(source)
  if (tree) return { payload, module: { name, source, tree } }
}

/** Only use the files actually served in this frame. Multiple revisions or
 * multiple candidates for an extensionless import need a refresh or source edit. */
function importsOf(maps: ViteJsxMaps, from: string) {
  return (request: string): JsxModule | undefined => {
    if (!/^\.\.?\//.test(request)) return
    const base = path.posix.join(path.posix.dirname(from), request)
    const candidates = [...maps.values()].filter(({ name }) => {
      const stem = name.replace(/\.(?:[jt]sx?|[cm][jt]s)$/i, '')
      return name === base || stem === base || stem === base + '/index'
    })
    if (candidates.length === 1) return readModule(candidates[0]!)?.module
  }
}

function mappedElement(maps: ViteJsxMaps, call: NonNullable<ViteTextLookup['call']['owner']>, shared?: ReturnType<typeof readModule>) {
  const served = maps.get(call.url)
  if (!served || !/\.[jt]sx$/i.test(served.name)) return
  const mapped = shared ?? readModule(served)
  if (!mapped) return
  const point = new SourceMap(mapped.payload).findEntry(call.line - 1, call.column - 1)
  if (!('originalLine' in point) || point.generatedLine !== call.line - 1) return
  const element = findJsxElement(mapped.module.tree, point.originalLine + 1, point.originalColumn)
  if (element) return { element, mapped, module: mapped.module, tree: mapped.module.tree, imported: importsOf(maps, served.name) }
}

/** The map supplies coordinates, never the path to open. Match a real served
 * module, the host element and the specific child, not another equal string. */
export async function locateJsxText(root: string, maps: ViteJsxMaps, { call, tag, value }: ViteTextLookup): Promise<HtmlJsxText | null> {
  const served = maps.get(call.url)
  if (!served) return null
  if (served.name.endsWith('.vue')) return locateVueText(root, served, { call, tag, value }, importsOf(maps, served.name))
  try {
    if (call.domWrite) {
      const mapped = readModule(served)
      if (!mapped || call.count !== 1 || call.child !== 0) return null
      const point = new SourceMap(mapped.payload).findEntry(call.line - 1, call.column - 1)
      if (!('originalLine' in point) || point.generatedLine !== call.line - 1 || point.generatedColumn !== call.column - 1) return null
      const { tree } = mapped.module
      const write = moduleWrites(tree).find(w => w.line === point.originalLine + 1 && w.column === point.originalColumn)
      if (!write) return null
      const rhs = write.value
      const data = rhs.type === 'Literal' && rhs.value === value ? { from: rhs.start, to: rhs.end, module: mapped.module }
        : locateJsxData(tree, rhs, value, undefined, { imported: importsOf(maps, served.name) })
      if (!data) return null
      const { source, name } = data.module ?? mapped.module
      const file = await resolveModuleSourceFile(root, name)
      if (!file) return null
      const directCall = localTextWrite(tree, rhs)
      return { path: file, name, line: source.slice(0, data.from).split(/\r\n?|\n/).length,
        source, from: data.from, to: data.to, expression: true, directCall,
        declaration: directCall ? '只修改本次文字赋值。' : '所有使用此字段的位置都会更新。' }
    }
    const host = mappedElement(maps, call)
    if (!host || (host.element.openingElement as { name: { name?: string } }).name.name !== tag) return null
    const { element, tree, imported } = host
    if (call.directReturn && !directJsxComponent(tree, element)) return null
    const children = (element.children as SourceSyntaxNode[]).filter(child =>
      !(child.type === 'JSXText' && /^[ \t]*[\r\n]\s*$/.test(String(child.value)))
      && !(child.type === 'JSXExpressionContainer' && (child.expression as SourceSyntaxNode).type === 'JSXEmptyExpression'))
    const child = children[call.child]
    if (!child || children.length !== call.count) return null
    const expression = child.type === 'JSXExpressionContainer'
    const literal = expression ? child.expression as SourceSyntaxNode : child
    const caller = call.owner && mappedElement(maps, call.owner, call.owner.url === call.url ? host.mapped : undefined)
    const invocation = caller?.tree === tree ? jsxCallText(host.module, element, caller.element, value) : undefined
    const data = !invocation && expression && literal.type !== 'Literal' ? locateJsxData(tree, literal, value, call.reactKey, {
      imported, caller: () => caller,
    }) : null
    if (!invocation && !data && (literal.type !== (expression ? 'Literal' : 'JSXText') || literal.value !== value)) return null
    const { source, name } = data?.module ?? host.module
    const file = await resolveModuleSourceFile(root, name)
    if (!file) return null
    const from = invocation?.from ?? data?.from ?? literal.start
    return { path: file, name, line: source.slice(0, from).split(/\r\n?|\n/).length,
      source, from, to: data?.to ?? literal.end, expression, ...invocation,
      ...(data && { declaration: data.description, jsxAttribute: data.jsxAttribute }) }
  } catch { return null }
}
