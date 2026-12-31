import { createReadStream, promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { sourceResourceFiles } from '../documentSourceResources'
import { htmlResourceSources } from '../../../core/htmlImport/extractHtmlResources'
import { analyzeHtmlResources } from '../htmlImport/htmlResourceAnalysis'
import { captureHtmlClosure, readHtmlMediaDirectory } from '../htmlImport/readHtmlClosure'
import type { HtmlResourceSource } from '../../../core/htmlImport/types'
import { isContainedPath } from './htmlPreviewProtocol'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.avif': 'image/avif',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
  '.csv': 'text/csv; charset=utf-8', '.glb': 'model/gltf-binary',
}

export function htmlPreviewContentType(filename: string): string | null {
  return TYPES[path.extname(filename).toLowerCase()] ?? null
}

function mediaAuthorities(mediaUrls: readonly string[]): string[] {
  return [...new Set(mediaUrls.flatMap(value => {
    try {
      const url = new URL(value)
      const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1]
      return url.protocol === 'https:' && !url.username && !url.password && authority ? [authority] : []
    }
    catch { return [] }
  }))]
}

function normalizeFragment(value: string, authorities: readonly string[]): string {
  let normalized = value
  for (const authority of authorities) {
    const escaped = authority.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    normalized = normalized.replace(new RegExp(`(^|[^:])//(${escaped})(?=/|[?#]|$)`, 'gi'),
      (_full, prefix: string, host: string) => `${prefix}https://${host}`)
  }
  return normalized
}

/** The response is normalized; the canonical HTML/CSS bytes remain unchanged. */
export function normalizeHtmlPreviewMediaReferences(source: string, mediaUrls: readonly string[]): string {
  const authorities = mediaAuthorities(mediaUrls)
  if (!authorities.length || !source.includes('//')) return source
  const spans: Array<{ start: number; end: number }> = []
  for (const token of scanHtmlSource(source).tokens) {
    if (token.kind === 'start-tag') {
      for (const attribute of token.attributes ?? []) {
        if (attribute.valueSpan && ['src', 'srcset', 'poster', 'href', 'style'].includes(attribute.name)) spans.push(attribute.valueSpan)
      }
    } else if (token.kind === 'raw-text' && (token.rawKind === 'style' || token.rawKind === 'script')) spans.push(token.span)
  }
  let output = source
  for (const span of spans.reverse()) {
    const original = source.slice(span.start, span.end)
    const replacement = normalizeFragment(original, authorities)
    if (replacement !== original) output = output.slice(0, span.start) + replacement + output.slice(span.end)
  }
  return output
}

export function normalizeCssPreviewMediaReferences(source: string, mediaUrls: readonly string[]): string {
  return normalizeFragment(source, mediaAuthorities(mediaUrls))
}

/** The lexical check is followed by a fresh realpath on every resource read. */
export async function resolveHtmlPreviewResource(rootRealPath: string, relativePath: string): Promise<string | null> {
  if (!rootRealPath) return null
  const target = path.resolve(rootRealPath, ...relativePath.split('/'))
  if (!isContainedPath(rootRealPath, target)) return null
  try {
    const real = await fs.realpath(target)
    if (!isContainedPath(rootRealPath, real)) return null
    const stat = await fs.stat(real)
    return stat.isFile() ? real : null
  } catch { return null }
}

const resourceDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type ResourceCollection = { sources: HtmlResourceSource[]; dependencies: ReadonlyMap<string, string>;
  localReferences?: readonly string[]; csvImports?: readonly string[] }

/** An untitled lease has no directory. Resource-only edits advance the same
 * revision as source edits, so its file map and remote grants advance together. */
export function createDraftHtmlPreviewResources() {
  let current: { linkedSourceVersion?: string; revision: number; files: Map<string, Uint8Array>; sources?: Promise<HtmlResourceSource[]>; csvImports?: string[] } | undefined
  function forSnapshot(snapshot: DocumentSnapshot) {
    if (current?.revision !== snapshot.revision) {
      current = { revision: snapshot.revision, files: sourceResourceFiles(snapshot.model.resources) }
    }
    return current
  }
  return {
    read: (snapshot: DocumentSnapshot, relativePath: string) => forSnapshot(snapshot).files.get(relativePath),
    csvImports: () => current?.csvImports,
    localFiles: async () => ({ linkedSourceVersion: current?.linkedSourceVersion }),
    collect(source: string, snapshot: DocumentSnapshot) {
      const draft = forSnapshot(snapshot)
      return draft.sources ??= analyzeHtmlResources({ html: source, siblingFiles: draft.files })
        .then(result => {
          const linked = new Map<string, Uint8Array>()
          for (const name of result.localReferences) {
            const bytes = draft.files.get(name)
            if (bytes) linked.set(name, bytes)
          }
          draft.linkedSourceVersion = linkedSourceVersion(linked)
          draft.csvImports = result.csvImports?.filter(name => draft.files.has(name.split(/[?#]/, 1)[0]!))
          return htmlResourceSources(result.remoteReferences)
        })
    },
  }
}

type OpenedDependencies = {
  read(filename: string): Promise<DocumentSnapshot | undefined>
  files: Map<string, Uint8Array>
}
type ReadCurrent = (relative: string, filename: string) => Promise<Uint8Array | undefined>

const isSource = (filename: string) => /\.(?:css|m?js|html?|svg|json|csv|txt)$/i.test(filename)

// Include every referenced asset, independent of extension or read order.
export function linkedSourceVersion(files: ReadonlyMap<string, Uint8Array | string>) {
  const sources: [string, string][] = []
  for (const [name, value] of files) if (value !== 'missing')
    sources.push([name, typeof value === 'string' ? value : resourceDigest(value)])
  if (!sources.length) return
  return createHash('sha256').update(JSON.stringify(sources.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest('hex')
}

/** Follow local source references only. The same HTML parser resolves nested CSS, scripts and frames for export. */
async function collectResourceSources(source: string, root: string, current?: ReadCurrent,
  extractResources = analyzeHtmlResources): Promise<ResourceCollection> {
  const dependencies = new Map<string, string>()
  const result = await captureHtmlClosure({ html: source, portableData: true, extractResources,
    readRelativeDirectory: relative => readHtmlMediaDirectory(root, root, relative),
    readRelative: async relative => {
      if (!isSource(relative)) return
      dependencies.set(relative, 'missing')
      const target = await resolveHtmlPreviewResource(root, relative)
      if (!target) return
      const bytes = await current?.(relative, target) ?? new Uint8Array(await fs.readFile(target))
      dependencies.set(relative, resourceDigest(bytes))
      return bytes
    } })
  return { sources: htmlResourceSources(result.remoteReferences), dependencies,
    localReferences: result.localReferences, csvImports: result.csvImports }
}

export async function collectHtmlPreviewResourceSources(source: string, rootRealPath: string): Promise<HtmlResourceSource[]> {
  return (await collectResourceSources(source, rootRealPath)).sources
}

/** Refresh the selected draft bytes and their media grants together on each entry load. */
export function createHtmlPreviewResourceCollector(
  captured?: (source: string, rootRealPath: string) => Promise<ResourceCollection | undefined>,
  opened?: OpenedDependencies,
  extractResources = analyzeHtmlResources,
) {
  let retained: { source: string; root: string; collection: ResourceCollection } | undefined
  let running: { source: string; root: string; promise: Promise<HtmlResourceSource[]> } | undefined
  const collect = (source: string, root: string) => {
    if (running?.source === source && running.root === root) return running.promise
    const promise: Promise<HtmlResourceSource[]> = Promise.resolve().then(async () => {
      const drafts = new Map<string, { filename: string; bytes: Uint8Array }>()
      const current: ReadCurrent | undefined = opened && (async (relative, filename) => {
        const held = drafts.get(relative)
        if (held?.filename === filename) return held.bytes
        const snapshot = await opened.read(filename)
        if (snapshot?.model.kind !== 'text') return
        const bytes = new TextEncoder().encode(snapshot.model.source)
        drafts.set(relative, { filename, bytes })
        return bytes
      })
      const previous = retained?.source === source && retained.root === root ? retained.collection : undefined
      let collection = previous ?? await captured?.(source, root)
      if (collection) for (const [relative, expected] of collection.dependencies) {
        // Session already checked the captured disk files. Its view can still differ from open editors.
        const checkDraft = isSource(relative) ? current : undefined
        if (!previous && !checkDraft) continue
        const target = await resolveHtmlPreviewResource(root, relative)
        const bytes = target ? await checkDraft?.(relative, target) : undefined
        if (!previous && !bytes) continue
        let actual = 'missing'
        try { if (target) actual = resourceDigest(bytes ?? await fs.readFile(target)) } catch { /* Removed dependency. */ }
        if (actual !== expected) { collection = undefined; break }
      }
      collection ??= await collectResourceSources(source, root, current, extractResources)
      if (running?.promise === promise) {
        // A reopened entry can load a newer module graph within the same lease.
        // Its CSV bindings must use this capture, not the original list of data files.
        if (collection !== previous && collection.csvImports) {
          const { dependencies, csvImports } = collection
          collection = { ...collection, csvImports: csvImports.filter(name => {
            const version = dependencies.get(name.split(/[?#]/, 1)[0]!)
            return version !== undefined && version !== 'missing'
          }) }
        }
        retained = { source, root, collection }
        opened?.files.clear()
        for (const [key, { filename, bytes }] of drafts) if (collection.dependencies.has(key)) opened?.files.set(filename, bytes)
      }
      return collection.sources.map(value => ({ ...value }))
    })
    running = { source, root, promise }
    void promise.finally(() => { if (running?.promise === promise) running = undefined }).catch(() => {})
    return promise
  }
  // A captured disk observation already lists the whole dependency closure.
  // A fresh draft analysis tracks only text for invalidation, but also knows
  // which binary references were reached. Never enumerate the project folder.
  async function localFiles() {
    if (!retained) return {}
    const { root, collection } = retained
    const references = collection.localReferences ?? [...collection.dependencies.keys()]
    const versions = new Map(collection.dependencies)
    // Stream binary assets without retaining media in the parser or the lease.
    // A session capture already supplies digests for its entire closure.
    for (const name of references) {
      if (versions.has(name)) continue
      const file = await resolveHtmlPreviewResource(root, name)
      if (!file) continue
      try {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(file)) hash.update(chunk)
        versions.set(name, hash.digest('hex'))
      } catch { /* A removed or unreadable resource is absent from this load. */ }
    }
    const data = /\.(?:csv|json|txt)$/i
    const names = Array.from(references).filter(name => /\.(?:glb|m?js)$/i.test(name) || data.test(name))
    const files = await Promise.all(names.map(name => resolveHtmlPreviewResource(root, name)))
    const localModels = files.flatMap((file, i) => file && /\.glb$/i.test(names[i]) && /\.glb$/i.test(file)
      ? [{ name: names[i], path: file }] : [])
    const localScripts = files.flatMap((file, i) => {
      const name = names[i], version = collection.dependencies.get(name)
      return file && /\.m?js$/i.test(name) && version && version !== 'missing' ? [{ name, path: file, version }] : []
    })
    const localData = files.flatMap((file, i) => file && data.test(names[i]) && collection.dependencies.has(names[i])
      ? [{ name: names[i], path: file }] : [])
    const version = linkedSourceVersion(versions)
    return { ...(version && { linkedSourceVersion: version }), ...(localModels.length && { localModels }), ...(localScripts.length && { localScripts }),
      ...(localData.length && { localData }) }
  }
  return Object.assign(collect, { localFiles, csvImports: () => retained?.collection.csvImports })
}

/** Existing media-only callers keep the same grant scope. New consumers use the typed source declaration. */
export async function collectHtmlPreviewMediaUrls(source: string, rootRealPath: string): Promise<string[]> {
  return [...new Set((await collectHtmlPreviewResourceSources(source, rootRealPath))
    .filter(source => source.usage === 'image' || source.usage === 'media').map(source => source.url))]
}
