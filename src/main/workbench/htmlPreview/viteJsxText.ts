import { SourceMap } from 'node:module'
import path from 'node:path'
import { parseSourceSyntax, type SourceSyntaxNode } from '../../../core/components/compilation/liveSourceReferences'
import type { HtmlJsxText, HtmlPreviewRequest } from '../../../shared/workbench/htmlPreview'
import { resolveHtmlPreviewResource } from './htmlPreviewResources'

type Lookup = Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>
export type ViteJsxMaps = Map<string, { name: string; encoded: string }>

/** Keep the map that generated this frame. Re-fetching it later can target a
 * different module revision. Delay decoding and parsing until the author asks. */
export function rememberJsxMap(maps: ViteJsxMaps, url: string, resource: string, base: string, body: Uint8Array) {
  const pathname = new URL(resource).pathname
  if (!pathname.startsWith(base) || !/\.[jt]sx$/i.test(pathname)) return
  try {
    const name = decodeURIComponent(pathname.slice(base.length))
    if (/[\\:\0]/.test(name) || name.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) return
    const encoded = /\/\/# sourceMappingURL=data:application\/json(?:;charset=[^;]+)?;base64,([\w+/=]+)\s*$/.exec(new TextDecoder().decode(body))?.[1]
    if (encoded) maps.set(url, { name, encoded })
  } catch { /* A missing or nonstandard map does not affect preview. */ }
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

/** The map supplies coordinates, never the path to open. Match a real served
 * module, the host element and the specific child, not another equal string. */
export async function locateJsxText(root: string, maps: ViteJsxMaps, { call, tag, value }: Lookup): Promise<HtmlJsxText | null> {
  const served = maps.get(call.url)
  if (!served) return null
  try {
    const payload = JSON.parse(Buffer.from(served.encoded, 'base64').toString('utf8'))
    const point = new SourceMap(payload).findEntry(call.line - 1, call.column - 1)
    if (!('originalLine' in point) || point.generatedLine !== call.line - 1
      || payload.sources.length !== 1 || path.basename(point.originalSource) !== path.basename(served.name)) return null
    const source = payload.sourcesContent?.[0]
    if (typeof source !== 'string') return null
    const line = point.originalLine + 1
    const element = findJsxElement(parseSourceSyntax(source), line, point.originalColumn)
    if (!element || (element.openingElement as { name: { name?: string } }).name.name !== tag) return null
    const children = (element.children as SourceSyntaxNode[]).filter(child =>
      !(child.type === 'JSXText' && /^[ \t]*[\r\n]\s*$/.test(String(child.value)))
      && !(child.type === 'JSXExpressionContainer' && (child.expression as SourceSyntaxNode).type === 'JSXEmptyExpression'))
    const child = children[call.child]
    if (!child || children.length !== call.count) return null
    const expression = child.type === 'JSXExpressionContainer'
    const literal = expression ? child.expression as SourceSyntaxNode : child
    if (literal.type !== (expression ? 'Literal' : 'JSXText') || literal.value !== value) return null
    const file = await resolveHtmlPreviewResource(root, served.name)
    if (!file || path.relative(root, file).split(path.sep).join('/') !== served.name) return null
    return { path: file, name: served.name, line, source, from: literal.start, to: literal.end, expression }
  } catch { return null }
}
