import { cssImportReferences, cssUrlReferences } from '../../shared/composition/projectReferences'
import { markdownResourceReferences } from '../../shared/document/markdownResourceReferences'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { moduleSourceNames } from '../../shared/html/modules/modulePath'
import { sourceImports } from '../../shared/html/modules/sourceSyntax'
import { mapSrcsetUrls } from '../../shared/html/responsiveImage'
import { publicReadings } from '../delivery/workbook'
import { fetchDataMime } from '../htmlImport/staticDataFetch'
import { classicTableImports, glxImportMapBindings, glxScriptResources, glxSitePath, hasWorkbookSnapshot } from './glxSitePath'
import type { ProjectData } from './guolingProject'
import { pathKey } from './projectPaths'

export { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'

type ScriptContext = { owner: string; module: boolean; bindings?: Record<string, string>; workbookResponse: boolean }

/** Follow actual package dependencies, not ordinary hyperlinks or strings
 * that happen to look like filenames. The compiler owns missing-file errors. */
export function deliveryFiles(project: ProjectData, roots: Set<string>, dependency?: (path: string, root: string) => void,
  edge?: (path: string, owner: string) => void) {
  const all = [...Object.keys(project.files), ...project.manifest.media ?? []]
  const paths = new Map(all.map(path => [pathKey(path), path]))
  const needed = new Set<string>()
  const contexts = new Map<ScriptContext | undefined, Set<string>>()
  let root: string, referring: string
  function follow(owner: string, value: string, context?: ScriptContext, kind?: 'data' | 'import') {
    const ref = value.trim()
    const relative = ref.startsWith('/') ? glxSitePath(owner, ref) : localReference(owner, ref)
    if (!relative || (kind === 'data' && !fetchDataMime(relative))) return
    const name = kind === 'import' && /^(?:\.{1,2}\/|\/)/.test(ref)
      ? moduleSourceNames(relative).find(candidate => Object.hasOwn(project.files, candidate)) ?? relative
      : relative
    const path = paths.get(pathKey(name))
    if (path) include(path, context)
  }
  function include(path: string, context?: ScriptContext) {
    // The logical URL may be resolved through <base> or an import map.
    // Report the actual referring file, including duplicate incoming edges.
    const ownerFile = referring
    edge?.(path, ownerFile)
    visit(path, context)
    referring = ownerFile
  }
  function css(path: string, text: string) {
    for (const { reference } of [...cssImportReferences(text), ...cssUrlReferences(text, true)]) follow(path, reference)
  }
  function script(path: string, text: string, context?: ScriptContext) {
    // A shared script can fetch different data in two documents. Only import.meta.url
    // addresses are relative to the module, even for nested imports.
    const resources = context && glxScriptResources(text, project.files, context)
    if (context && resources) {
      for (const { reference, moduleAsset } of resources.fetches)
        follow(moduleAsset ? path : context.owner, reference, undefined, 'data')
      for (const asset of resources.assets) {
        if ('reference' in asset) follow(context.owner, asset.reference)
        else if ('choices' in asset) for (const reference of asset.choices) follow(context.owner, reference)
        else for (const { path } of asset.entries) include(path)
      }
    }
    if (context?.module === false && path === context.owner) {
      for (const { reference } of classicTableImports(text)) follow(path, reference, context, 'import')
      return
    }
    if (!/\b(?:export|import|require|URL)\b/.test(text)) return
    const refs = sourceImports(text, undefined, literal => follow(path, String(literal.value)))
    for (const ref of refs ?? []) {
      if (context?.bindings && Object.hasOwn(context.bindings, ref)) follow(context.owner, context.bindings[ref], context)
      else follow(path, ref, context, 'import')
    }
  }
  function document(path: string, html: string) {
    const { tokens } = scanHtmlSource(html)
    const owner = htmlOwner(path, tokens)
    const bindings = /importmap/i.test(html) ? glxImportMapBindings(html) : undefined
    const workbookResponse = !!publicReadings(project, path).length || hasWorkbookSnapshot(tokens)
    const module = { owner, bindings, workbookResponse, module: true }
    const classic = { owner, workbookResponse, module: false }
    for (const [i, token] of tokens.entries()) {
      if (token.kind !== 'start-tag') continue
      const name = token.name!
      const attr = (key: string) => token.attributes?.find(a => a.name === key)?.decodedValue?.trim()
      const src = attr('src'), style = attr('style'), poster = attr('poster')
      const type = name === 'script' ? attr('type')?.split(';')[0].toLowerCase() : undefined
      const context = type === 'module' ? module : !type || /^(?:text|application)\/(?:java|ecma)script$/.test(type) ? classic : undefined
      if (style) css(owner, style)
      for (const attr of token.attributes ?? [])
        if (/^on[a-z]+$/i.test(attr.name) && attr.decodedValue) script(owner, attr.decodedValue, classic)
      if (poster) follow(owner, poster)
      if (name === 'iframe' && attr('srcdoc') !== undefined) document(owner, attr('srcdoc')!)
      else if (src && name === 'script' && context) follow(owner, src, context)
      else if (src && ['img', 'video', 'audio', 'source', 'track', 'iframe'].includes(name)) follow(owner, src)
      if (name === 'link' && attr('rel')?.toLowerCase() === 'stylesheet') follow(owner, attr('href') ?? '')
      if (name === 'image') follow(owner, attr('href') || attr('xlink:href') || '')
      if (name === 'source' || name === 'img') mapSrcsetUrls(attr('srcset') ?? '', url => { follow(owner, url); return undefined })
      const next = tokens[i + 1]
      if (next?.kind !== 'raw-text') continue
      const body = html.slice(next.span.start, next.span.end)
      if (name === 'style') css(owner, body)
      if (name === 'script' && !src && context) script(owner, body, context)
    }
  }
  function visit(path: string, context?: ScriptContext) {
    let seen = contexts.get(context)
    if (!seen) contexts.set(context, seen = new Set())
    if (seen.has(path)) return
    seen.add(path)
    if (!roots.has(path) && !needed.has(path)) dependency?.(path, root)
    needed.add(path)
    referring = path
    const value = project.files[path]
    if (typeof value !== 'string') return
    if (/\.html?$/i.test(path)) document(path, value)
    else if (/\.css$/i.test(path)) css(path, value)
    else if (/\.[cm]?[jt]sx?$/i.test(path)) script(path, value, context)
    else if (/\.(?:md|markdown)$/i.test(path))
      for (const ref of markdownResourceReferences(value, p => p)) follow(path, ref)
  }
  for (root of roots) visit(root)
  return needed
}
