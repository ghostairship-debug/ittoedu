import type { HtmlSourceToken } from '../../shared/html/htmlSourceScanner'
import { htmlModuleImportMapBindings, localModulePath } from '../../shared/html/modules/moduleGraph'
import { parseSourceSyntax } from '../../shared/html/modules/sourceSyntax'
import { resolveRelative, resolveResourcePath } from '../../shared/html/resourcePath'
import { analyzeJavaScriptClosure } from '../htmlImport/javascriptClosureProof'
import { imageDirectoryEntries, mediaTypeForPath } from '../htmlImport/resourceMedia'
import { staticDataFetches } from '../htmlImport/staticDataFetch'
import type { ProjectData } from './guolingProject'

/** Root-relative URLs belong to the imported site, not another site's folder. */
export function glxSitePath(owner: string, ref: string): string | undefined {
  const path = resolveResourcePath('', ref)
  if (!path) return
  const prefix = /^web\/[^/]+\//.exec(owner)?.[0] ?? ''
  return prefix + path
}

/** Preserve the distinction between /label.js and ./label.js until the owner is known. */
export function glxImportMapBindings(html: string) {
  return htmlModuleImportMapBindings(html, target => localModulePath(target, '', true) ? target : undefined)
}

export function hasWorkbookSnapshot(tokens: readonly HtmlSourceToken[]) {
  return tokens.some(t => t.kind === 'start-tag' && t.name === 'script'
    && t.attributes?.some(a => a.name === 'data-guoling-workbook-snapshot' && a.decodedValue === 'workbook.json'))
}

type ScriptImage = { start: number; end: number } & (
  { reference: string } | { directory: string; entries: Iterable<{ reference: string; path: string }> }
)

/** The reader and the scoped project projection must agree about script dependencies. */
export function glxScriptResources(code: string, files: ProjectData['files'],
  context: { owner: string; workbookResponse: boolean; module: boolean }) {
  if (!code.includes('fetch') && (!code.includes('src') || !(code.includes('Image') || code.includes('createElement')))) return
  const root = parseSourceSyntax(code)
  if (!root) return
  const proof = analyzeJavaScriptClosure(root)
  const images: ScriptImage[] = []
  for (const [{ start, end }, source] of proof.imageSources) {
    if ('reference' in source) {
      const { reference } = source
      if (resolveResourcePath('', reference) && mediaTypeForPath(reference).startsWith('image/'))
        images.push({ start, end, reference })
    } else {
      const { directory } = source
      const base = context.owner.slice(0, context.owner.lastIndexOf('/') + 1)
      const folder = resolveRelative(base, directory)
      if (folder) images.push({ start, end, directory, entries: imageDirectoryEntries(Object.keys(files), folder, directory) })
    }
  }
  return { images, fetches: staticDataFetches(proof, context) }
}
