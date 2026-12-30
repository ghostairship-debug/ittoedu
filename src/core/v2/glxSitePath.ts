import type { HtmlSourceToken } from '../../shared/html/htmlSourceScanner'
import { htmlModuleImportMapBindings, localModulePath } from '../../shared/html/modules/moduleGraph'
import { parseSourceSyntax } from '../../shared/html/modules/sourceSyntax'
import { moduleImportReferences } from '../../shared/runtime/moduleImportReferences'
import { resolveRelative, resolveResourcePath } from '../../shared/html/resourcePath'
import { analyzeJavaScriptClosure } from '../htmlImport/javascriptClosureProof'
import { imageDirectoryEntries, mediaTypeForFile } from '../htmlImport/resourceMedia'
import { staticDataFetches } from '../htmlImport/staticDataFetch'
import type { ProjectData } from './guolingProject'
import { pathKey } from './projectPaths'

/** Root-relative URLs belong to the imported site, not another site's folder. */
export function glxSitePath(owner: string, ref: string): string | undefined {
  const path = resolveResourcePath('', ref)
  if (!path) return
  const prefix = /^web\/[^/]+\//.exec(owner)?.[0] ?? ''
  return prefix + path
}

/** Preserve the distinction between /label.js and ./label.js until the owner is known. */
export function glxImportMapBindings(html: string) {
  // Embedded modules own their URL. Looking up the alias in the project
  // would either lose it or substitute a different file with the same name.
  return htmlModuleImportMapBindings(html, target => /^data:/i.test(target) || localModulePath(target, '', true) ? target : undefined)
}

export function hasWorkbookSnapshot(tokens: readonly HtmlSourceToken[]) {
  return tokens.some(t => t.kind === 'start-tag' && t.name === 'script'
    && t.attributes?.some(a => a.name === 'data-guoling-workbook-snapshot' && a.decodedValue === 'workbook.json'))
}

/** Only import() can name a module in classic JS. Keep fetch and require intact. */
export function classicTableImports(code: string) {
  if (!code.includes('import') || !/\.csv/i.test(code)) return []
  try {
    return moduleImportReferences(code).flatMap(({ reference, start, end }) =>
      reference && /^(?:\.{1,2}\/|\/(?!\/))[^?#]+\.csv(?:[?#]|$)/i.test(reference)
        ? [{ reference, start, end }] : [])
  } catch { return [] }
}

type ScriptAsset = { start: number; end: number } & (
  { reference: string } | { choices: string[] } | { directory: string; entries: Iterable<{ reference: string; path: string }> }
)

/** The reader and the scoped project projection must agree about script dependencies. */
export function glxScriptResources(code: string, files: ProjectData['files'],
  context: { owner: string; workbookResponse: boolean; module: boolean }) {
  if (!code.includes('fetch') && !code.includes('Audio') &&
    (!/src/i.test(code) || !/Image|createElement|getElementById|querySelector/.test(code))) return
  const root = parseSourceSyntax(code)
  if (!root) return
  const proof = analyzeJavaScriptClosure(root)
  const assets: ScriptAsset[] = []
  for (const sources of [proof.mediaSources, proof.domSources]) {
    const accepts = sources === proof.domSources ? /^(audio|video|image)\// : /^(audio|video)\//
    const media = (reference: string) => {
      const path = resolveResourcePath('', reference)
      return path && accepts.test(mediaTypeForFile(path))
    }
    for (const [{ start, end }, reference] of sources) {
      if (typeof reference === 'string') {
        if (media(reference)) assets.push({ start, end, reference })
      } else {
        const choices = reference.filter(media)
        if (choices.length) assets.push({ start, end, choices })
      }
    }
  }
  for (const [{ start, end }, source] of proof.imageSources) {
    if ('reference' in source) {
      const { reference } = source
      const path = resolveResourcePath('', reference)
      if (path && mediaTypeForFile(path).startsWith('image/'))
        assets.push({ start, end, reference })
    } else {
      const { directory } = source
      const base = context.owner.slice(0, context.owner.lastIndexOf('/') + 1)
      const folder = resolveRelative(base, directory)
      if (folder) assets.push({ start, end, directory, entries: imageDirectoryEntries(Object.keys(files), folder, directory, pathKey) })
    }
  }
  return { assets, fetches: staticDataFetches(proof, context) }
}
