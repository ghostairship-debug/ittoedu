import type { DocumentResources } from '../workbench/document'
import { moduleImportReferences } from '../runtime/moduleImportReferences'
import { sourceImports } from './modules/sourceSyntax'
import { moduleSourceNames } from './modules/modulePath'
import { scanHtmlSource } from './htmlSourceScanner'

export type PageSource = { path: string; text: string; script: boolean }

// A standalone document cannot have a linked local writer. In particular,
// do not parse an inline bundle to look up modules that are not in the project.
export function linkedEditorScripts(entry: string, html: string, files: Record<string, string | Uint8Array>) {
  if (!/<script\b/i.test(html) || !Object.keys(files).some(name => /\.[cm]?js$/i.test(name) && typeof files[name] === 'string')) return []
  const linked = referencedSources(html, entry, name => typeof files[name] === 'string' ? files[name] : undefined)
  return linked.files.filter(file => file.script && /\.[cm]?js$/i.test(file.path))
}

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
export function referencedSources(html: string, entry: string, read: (path: string) => string | undefined,
  options?: { projectSources: boolean }) {
  const root = 'https://page.invalid/content/'
  const files = new Map<string, PageSource>()
  let complete = true
  const local = (ref: string) => /^\.{1,2}\//.test(ref) || options?.projectSources && /^\/(?!\/)/.test(ref)
  const imports = (code: string, base: string) => {
    if (!/\b(?:import|export)\b/.test(code)) return
    try {
      for (const { reference } of moduleImportReferences(code)) {
        if (reference && local(reference)) include(reference, base, true, true)
        else complete = false
      }
    } catch {
      // The JS scanner does not parse JSX and TypeScript. Follow their
      // statically imported local originals without claiming a complete graph.
      complete = false
      if (options?.projectSources || /\.(?:[jt]sx|[cm]?ts)$/i.test(new URL(base).pathname))
        for (const request of sourceImports(code) ?? []) if (local(request)) include(request, base, true, true)
    }
  }
  function include(reference: string, base: string, script: boolean, imported = false) {
    try {
      const projectRoot = options?.projectSources && base.startsWith(root) && /^\/(?!\/)/.test(reference)
      const url = projectRoot ? new URL('.' + reference, root) : new URL(reference, base)
      if (!url.href.startsWith(root)) { complete = false; return }
      const name = decodeURIComponent(url.pathname.slice('/content/'.length))
      for (const path of imported ? moduleSourceNames(name) : [name]) {
        if (files.has(path)) return
        const text = read(path)
        if (text === undefined) continue
        files.set(path, { path, text, script })
        if (script) {
          const parent = root + path.split('/').map(encodeURIComponent).join('/')
          if (options?.projectSources && /\.vue$/i.test(path)) {
            for (const token of scanHtmlSource(text).tokens) if (token.rawKind === 'script')
              imports(text.slice(token.span.start, token.span.end), parent)
          } else imports(text, parent)
        }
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
