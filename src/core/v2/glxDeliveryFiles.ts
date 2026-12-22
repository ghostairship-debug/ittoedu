import { cssImportReferences, cssUrlReferences } from '../../shared/composition/projectReferences'
import { markdownResourceReferences } from '../../shared/document/markdownResourceReferences'
import { scanHtmlSource, type HtmlSourceToken } from '../../shared/html/htmlSourceScanner'
import { webModuleCompilationInput } from '../../shared/html/modules/moduleGraph'
import { sourceImports } from '../../shared/html/modules/sourceSyntax'
import { mapSrcsetUrls } from '../../shared/html/responsiveImage'
import type { ProjectData } from './guolingProject'
import { pathKey } from './projectPaths'

/** Project paths use forward slashes on every host. Keep encoded local file
 * names out of browser URL resolution (same semantics as ReaderSources.path). */
export function localReference(owner: string, value: string) {
  const ref = value.trim().split(/[?#]/)[0]
  if (!ref || /^(?:[a-z][\w+.-]*:|\/)/i.test(ref)) return
  let decoded: string
  try { decoded = decodeURIComponent(ref) } catch { return }
  if (decoded.startsWith('/')) return
  const parts = owner.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '..') { if (!parts.pop()) return }
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

export function htmlOwner(owner: string, tokens: readonly HtmlSourceToken[]) {
  const base = tokens.find(t => t.kind === 'start-tag' && t.name === 'base' && t.attributes?.some(a => a.name === 'href'))
  const href = base?.attributes?.find(a => a.name === 'href')?.decodedValue?.trim().split(/[?#]/)[0]
  if (!href) return owner
  const ref = /(?:^|\/)(?:\.{1,2})?$/.test(href) ? href + '/index.html' : href
  return localReference(owner, ref) ?? owner
}

type Imports = { path: string; bindings: Record<string, string> }

/** Follow actual package dependencies, not ordinary hyperlinks or strings
 * that happen to look like filenames. The compiler owns missing-file errors. */
export function deliveryFiles(project: ProjectData, roots: Set<string>, dependency?: (path: string, root: string) => void,
  edge?: (path: string, owner: string) => void) {
  const all = [...Object.keys(project.files), ...project.manifest.media ?? []]
  const paths = new Map(all.map(path => [pathKey(path), path]))
  const needed = new Set<string>()
  const contexts = new Set<string>()
  let root: string, referring: string
  function follow(owner: string, value: string, imports?: Imports) {
    const relative = localReference(owner, value)
    const path = relative && paths.get(pathKey(relative))
    if (path) {
      // The logical URL may be resolved through <base> or an import map.
      // Report the actual referring file, including duplicate incoming edges.
      const ownerFile = referring
      edge?.(path, ownerFile)
      visit(path, imports)
      referring = ownerFile
    }
  }
  function css(path: string, text: string) {
    for (const { reference } of [...cssImportReferences(text), ...cssUrlReferences(text)]) follow(path, reference)
  }
  function script(path: string, text: string, imports?: Imports) {
    if (!/\b(?:export|import|require|URL)\b/.test(text)) return
    const refs = sourceImports(text, undefined, literal => follow(path, String(literal.value)))
    for (const ref of refs ?? []) {
      if (imports && Object.hasOwn(imports.bindings, ref)) follow(imports.path, imports.bindings[ref], imports)
      else follow(path, ref, imports)
    }
  }
  function document(path: string, html: string) {
    const { tokens } = scanHtmlSource(html)
    const owner = htmlOwner(path, tokens)
    const bindings = /importmap/i.test(html) ? webModuleCompilationInput({ html })?.documentContexts['']?.bindings : undefined
    const imports = bindings ? { path, bindings } : undefined
    for (const [i, token] of tokens.entries()) {
      if (token.kind !== 'start-tag') continue
      const name = token.name!
      const attr = (key: string) => token.attributes?.find(a => a.name === key)?.decodedValue?.trim()
      const src = attr('src'), style = attr('style'), poster = attr('poster')
      if (style) css(owner, style)
      if (poster) follow(owner, poster)
      if (name === 'iframe' && attr('srcdoc') !== undefined) document(owner, attr('srcdoc')!)
      else if (src && ['img', 'video', 'audio', 'source', 'track', 'iframe', 'script'].includes(name))
        follow(owner, src, name === 'script' ? imports : undefined)
      if (name === 'link' && attr('rel')?.toLowerCase() === 'stylesheet') follow(owner, attr('href') ?? '')
      if (name === 'image') follow(owner, attr('href') || attr('xlink:href') || '')
      if (name === 'source' || name === 'img') mapSrcsetUrls(attr('srcset') ?? '', url => { follow(owner, url); return undefined })
      const next = tokens[i + 1]
      if (next?.kind !== 'raw-text') continue
      const body = html.slice(next.span.start, next.span.end)
      if (name === 'style') css(owner, body)
      if (name === 'script' && !src && attr('type')?.toLowerCase() === 'module') script(owner, body, imports)
    }
  }
  function visit(path: string, imports?: Imports) {
    const key = JSON.stringify([path, imports?.path])
    if (contexts.has(key)) return
    contexts.add(key)
    if (!roots.has(path) && !needed.has(path)) dependency?.(path, root)
    needed.add(path)
    referring = path
    const value = project.files[path]
    if (typeof value !== 'string') return
    if (/\.html?$/i.test(path)) document(path, value)
    else if (/\.css$/i.test(path)) css(path, value)
    else if (/\.[cm]?[jt]sx?$/i.test(path)) script(path, value, imports)
    else if (/\.(?:md|markdown)$/i.test(path))
      for (const ref of markdownResourceReferences(value, p => p)) follow(path, ref)
  }
  for (root of roots) visit(root)
  return needed
}
