import { SourceMap } from 'node:module'
import path from 'node:path'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from './sourceSyntax'
import type { HtmlJsxText } from '../preview/contracts'
import { resolveModuleSourceFile } from './htmlPreviewResources'
import type { ViteJsxMaps, ViteTextLookup } from './viteJsxText'
import { templateText, walk, type VueImport as Import } from './vueTemplateText'

/** Vue stores a VNode but no creation stack. Wrap only compiled host element
 * calls in a mapped development response. The equal-width callee replacements
 * preserve debugger coordinates. No DOM attributes or author files change. */
export function instrumentVuePreview(maps: ViteJsxMaps, url: string, body: Uint8Array) {
  if (!maps.get(url)?.name.endsWith('.vue') || new URL(url).searchParams.has('type')) return body
  try {
    const code = new TextDecoder().decode(body)
    const end = code.lastIndexOf('//# sourceMappingURL=')
    if (end < 0 || code.includes('__glV')) return body
    const tree = parseSourceSyntax(code.slice(0, end))
    if (!tree) return body
    const render = (tree.body as Node[]).find(n => n.type === 'FunctionDeclaration' && (n.id as Node)?.name === '_sfc_render')
    if (!render) return body
    const parts: string[] = [], wrappers: string[] = []
    let offset = 0
    walk(render, node => {
      if (node.type === 'CallExpression') {
        const fn = node.callee as Node, arg = (node.arguments as Node[])[0]
        if (fn.type === 'Identifier' && ['_createElementVNode', '_createElementBlock'].includes(String(fn.name))
          && arg?.type === 'Literal' && typeof arg.value === 'string') {
          const name = '__glV' + wrappers.length
          const { line, column } = (fn.loc as { start: { line: number; column: number } }).start
          parts.push(code.slice(offset, fn.start), name.padEnd(fn.end - fn.start))
          offset = fn.end
          // Cached subtrees are cloned on mount and Vue drops custom VNode
          // fields. Keep the site on private host props, never the user's object.
          wrappers.push('function ' + name + '(...a){const v=' + fn.name + '(...a);'
            + 'v.props={...v.props,[Symbol.for("guoling.vue.call")]:{url:import.meta.url,line:' + line + ',column:' + (column + 1) + '}};return v}')
        }
      }
    })
    if (!wrappers.length) return body
    return new TextEncoder().encode(parts.join('') + code.slice(offset, end) + '\n' + wrappers.join('\n') + '\n' + code.slice(end))
  } catch { return body }
}

export async function locateVueText(root: string, served: { name: string; encoded: string }, lookup: ViteTextLookup, imported?: Import): Promise<HtmlJsxText | null> {
  const { call } = lookup
  try {
    const payload = JSON.parse(Buffer.from(served.encoded, 'base64').toString('utf8'))
    const point = new SourceMap(payload).findEntry(call.line - 1, call.column - 1)
    if (!('originalLine' in point) || point.generatedLine !== call.line - 1 || point.generatedColumn !== call.column - 1
      || payload.sources.length !== 1 || path.basename(point.originalSource) !== path.basename(served.name)) return null
    const template = payload.sourcesContent?.[0]
    if (typeof template !== 'string') return null
    const lines = template.split('\n')
    const at = lines.slice(0, point.originalLine).reduce((n, line) => n + line.length + 1, point.originalColumn)
    const located = templateText(template, at, lookup, imported)
    if (!located) return null
    const { module, ...span } = located
    const { name, source } = module ?? { name: served.name, source: template }
    const file = await resolveModuleSourceFile(root, name)
    if (!file) return null
    return { path: file, name, source, line: source.slice(0, span.from).split('\n').length, ...span }
  } catch { return null }
}
