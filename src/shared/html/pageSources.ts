import type { DocumentResources } from '../workbench/document'
import { moduleImportReferences } from '../runtime/moduleImportReferences'
import { sourceImports } from './modules/sourceSyntax'
import { moduleSourceNames } from './modules/modulePath'
import { scanHtmlSource } from './htmlSourceScanner'

export type PageSource = { path: string; text: string; script: boolean }

/** Follow page references through files already held by this document.
 * Never look up a workspace file just because it has the same basename. */
export function pageSources(html: string, resources: DocumentResources) {
  return referencedSources(html, '', path => {
    const bytes = resources.assets[path]
    if (Object.hasOwn(resources.assets, path) && bytes)
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  })
}

/** Resolve actual imports in either the document's resources or its adopted project files. */
export function referencedSources(html: string, entry: string, read: (path: string) => string | undefined) {
  const root = 'https://page.invalid/content/'
  const files = new Map<string, PageSource>()
  let complete = true
  const imports = (code: string, base: string) => {
    if (!/\b(?:import|export)\b/.test(code)) return
    try {
      for (const { reference } of moduleImportReferences(code)) {
        if (reference?.startsWith('./') || reference?.startsWith('../')) include(reference, base, true, true)
        else complete = false
      }
    } catch {
      // The JS scanner does not parse JSX and TypeScript. Follow their
      // statically imported local originals without claiming a complete graph.
      complete = false
      if (/\.(?:[jt]sx|[cm]?ts)$/i.test(new URL(base).pathname))
        for (const request of sourceImports(code) ?? []) if (/^\.{1,2}\//.test(request)) include(request, base, true, true)
    }
  }
  function include(reference: string, base: string, script: boolean, imported = false) {
    try {
      const url = new URL(reference, base)
      if (!url.href.startsWith(root)) { complete = false; return }
      const name = decodeURIComponent(url.pathname.slice('/content/'.length))
      for (const path of imported ? moduleSourceNames(name) : [name]) {
        if (files.has(path)) return
        const text = read(path)
        if (text === undefined) continue
        files.set(path, { path, text, script })
        if (script) imports(text, root + path.split('/').map(encodeURIComponent).join('/'))
        else if (/@import\b/i.test(text)) complete = false
        return
      }
      complete = false
    } catch { complete = false }
  }
  const { tokens } = scanHtmlSource(html)
  const base = tokens.find(t => t.kind === 'start-tag' && t.name === 'base')?.attributes?.find(a => a.name === 'href')
  let directory = new URL(entry.split('/').map(encodeURIComponent).join('/'), root).href
  if (base?.decodedValue) try { directory = new URL(base.decodedValue, directory).href } catch { complete = false }
  for (const token of tokens) {
    if (token.rawKind === 'script') imports(html.slice(token.span.start, token.span.end), directory)
    if (token.kind !== 'start-tag') continue
    const attr = (name: string) => token.attributes?.find(a => a.name === name)?.decodedValue
    const src = attr('src')
    if (token.name === 'iframe' && src) complete = false
    if (token.name === 'script' && src) include(src, directory, true)
    if (token.name === 'link' && attr('rel')?.toLowerCase().split(/\s+/).includes('stylesheet') && attr('href'))
      include(attr('href')!, directory, false)
  }
  return { complete, files: [...files.values()] }
}

export function replacePageSource(resources: DocumentResources, path: string, text: string): DocumentResources {
  if (!Object.hasOwn(resources.assets, path)) throw new Error('当前网页没有这份源文件。')
  return { ...resources, assets: { ...resources.assets, [path]: new TextEncoder().encode(text) } }
}
