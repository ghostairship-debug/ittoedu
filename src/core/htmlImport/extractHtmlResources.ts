import { fetchDataMime, moduleUrlLiteral as staticModuleUrl, staticDataFetch, staticString } from './staticDataFetch'
import { extensionOf, imageDirectoryEntries, mediaTypeForFile, mediaTypeForPath } from './resourceMedia'
import { childModuleDocumentPath } from '../../shared/html/modules/modulePath'
import { localModulePath, moduleBindingKey } from '../../shared/html/modules/moduleGraph'
import { localJsonImportEdits } from '../../shared/html/modules/moduleMetadata'
import { classicScriptPath, resolveHtmlBase, resolveRelative, resolveResourcePath, resolveSitePath } from '../../shared/html/resourcePath'
import { parseHtmlStartTag, readHtmlRawText, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { htmlBaseHref, parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { isHtmlTextReader } from '../../shared/html/liveTextReader'
import { createHash } from 'node:crypto'
import { parse } from 'acorn'
import { decodeHTMLAttribute as decodeEntities } from 'entities'
import { parse as parseBabel } from '@babel/parser'
import { parseSourceSyntax, typeOnlyModuleReference } from '../../shared/html/modules/sourceSyntax'
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5'
import { decodeCssReference, imageSetStringStarts } from '../../shared/composition/projectReferences'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { analyzeJavaScriptClosure, CSS_RESOURCE_PROPERTIES, LOCAL_MEDIA_RESOLVER_PREFIX, nonResourceStyle } from './javascriptClosureProof'
import type { RemoteReference as Remote } from './types'
import type {
  ExtractedResource,
  ExtractedResourceOrigin,
  ExtractHtmlResourcesInput,
  ExtractHtmlResourcesResult,
  ImportDiagnostic,
  RemoteReference,
  HtmlResourceSource,
} from './types'

export type { ExtractedResource, ExtractedResourceOrigin, ExtractHtmlResourcesInput, ExtractHtmlResourcesResult, ImportDiagnostic, RemoteReference }

/** A URL grants only its recognized consumer; links, strings and remote scripts grant nothing. */
export function htmlResourceSources(references: readonly RemoteReference[]): HtmlResourceSource[] {
  const sources = new Map<string, HtmlResourceSource>()
  for (const reference of references) {
    const { usage } = reference
    if (!['image', 'media', 'stylesheet', 'font'].includes(usage)) continue
    try {
      const url = new URL(reference.url.startsWith('//') ? `https:${reference.url}` : reference.url)
      if (url.protocol !== 'https:' || url.username || url.password) continue
      const source = { url: url.href, usage: usage as HtmlResourceSource['usage'] }
      sources.set(`${usage}\n${source.url}`, source)
    } catch { /* Invalid URLs remain in the source, without a network grant. */ }
  }
  return [...sources.values()]
}

type Context = ExtractedResourceOrigin['context']
type Usage = Remote['usage']
type EmbeddedModule = { embedded: string; portable?: boolean }
type Sink = {
  embeddedModules?: Map<string, EmbeddedModule | undefined>
  /** Script-created image URLs are relative to their document, even in a linked script. */
  documentBase?: string
  /** Only portable captures bind fetch. Its relative URLs use the document, even in external scripts. */
  fetchBase?: string
  workbookResponse?: boolean
  javascriptAnalysisCache?: JavaScriptAnalysisCache
  onJavaScriptAnalysis?: ExtractHtmlResourcesInput['onJavaScriptAnalysis']
  resources: Map<string, ExtractedResource>
  remoteReferences: RemoteReference[]
  diagnostics: ImportDiagnostic[]
  modules: Map<string, string>
  frameModules?: Map<string, Map<string, string>>
  cssStack: Set<string>
  htmlStack: Set<string>
  domElements: Map<string, Usage>
  /** An undefined binding reserves the name until the parser reaches its map. */
  moduleAliases: Map<string, string | EmbeddedModule | undefined>
  localReferences: Set<string>
  csvImports?: Set<string>
  classicImports?: Map<string, Map<string, string>>
  parserDocument?: string
  resourceReferences?: ExtractHtmlResourcesInput['resourceReferences']
  closedDirectories?: ReadonlySet<string>
  caseInsensitiveFiles?: boolean
  javascriptSerial?: number
}
type DataHit = {
  kind: 'media' | 'non-base64' | 'unsupported' | 'invalid'
  mime: string
  bytes?: Uint8Array
  end: number
  text: string
}
type ParsedAttr = {
  name: string
  rawName: string
  hasValue: boolean
  quote: '"' | "'" | ''
  rawValue: string
  value: string
  changed: boolean
  drop: boolean
}
type StartTag = { rawName: string; name: string; attrs: ParsedAttr[]; end: number; selfClosing: boolean }

const TOKEN = /[!#$%&'*+.^_`|~0-9A-Za-z-]/
const RAW_TEXT = new Set(['title', 'textarea', 'noscript'])
/** Diagnostics of an unproven script that still reach the import result. */
const reportedReference = (item: ImportDiagnostic) => item.level === 'error' || item.code === 'missing-relative-resource'
/** Written source file of a local iframe document inlined as srcdoc. */
export const EMBEDDED_SOURCE_ATTRIBUTE = 'data-guoling-source'
/** Logical directory for an entry in a nested document; never a filesystem grant. */
export const MODULE_BASE_ATTRIBUTE = 'data-guoling-module-base'

const clip = (value: string, max = 64) => value.length <= max ? value : value.slice(0, max)
const copyBytes = (bytes: Uint8Array) => new Uint8Array(bytes)
const placeholder = (key: string) => `cw-resource:${key}`
const createSink = (): Sink => ({ resources: new Map(), remoteReferences: [], diagnostics: [], modules: new Map(), cssStack: new Set(), htmlStack: new Set(), domElements: new Map(), moduleAliases: new Map(), localReferences: new Set() })

/** The existing parser owns both rewriting and dependency discovery. Retained
 * files can seed one capture without accidentally publishing unused History. */
function siblingResource(sink: Sink, siblings: Map<string, Uint8Array>, key: string | null): Uint8Array | undefined {
  if (!key) return undefined
  sink.localReferences.add(key)
  return siblings.get(key)
}

function addDiagnostic(sink: Sink, level: ImportDiagnostic['level'], code: string, message: string, reference?: string) {
  if (code === 'unsupported-dynamic-url-sink' || code === 'dynamic-html-preserved')
    message += '；这是静态依赖分析未覆盖的动态内容，未证明运行失败，请以真实预览和运行错误为准'
  const diagnostic: ImportDiagnostic = reference === undefined ? { level, code, message } : { level, code, message, reference }
  sink.diagnostics.push(diagnostic)
  return diagnostic
}

function addResource(sink: Sink, bytes: Uint8Array, mediaType: string, origin: ExtractedResourceOrigin): string {
  const key = createHash('sha256').update(bytes).digest('hex')
  const existing = sink.resources.get(key)
  if (existing) existing.origins.push(origin)
  else sink.resources.set(key, { key, mediaType, bytes: copyBytes(bytes), origins: [origin] })
  return key
}

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// parseDataUri has already limited the payload to the base64 alphabet,
// padding and optional HTML whitespace. Validate the last quantum directly
// instead of encoding the entire decoded file again to check its pad bits.
function decodeBase64(payload: string, allowWhitespace: boolean): Uint8Array | null {
  const compact = allowWhitespace ? payload.replace(/[\t\n\f\r ]/g, '') : payload
  const pad = compact.indexOf('=')
  if (pad !== -1 && (compact.length % 4 || compact.length - pad > 2 || !/^={1,2}$/.test(compact.slice(pad)))) return null
  const end = pad === -1 ? compact.length : pad
  const tail = end % 4
  if (tail === 1 || tail && (base64Alphabet.indexOf(compact[end - 1]) & (tail === 2 ? 15 : 3))) return null
  return Buffer.from(compact, 'base64')
}

function parseDataUri(text: string, index: number, allowWhitespace: boolean): DataHit | null {
  if (text.slice(index, index + 5).toLowerCase() !== 'data:') return null
  let j = index + 5
  const readToken = () => {
    const start = j
    while (j < text.length && TOKEN.test(text[j])) j++
    return text.slice(start, j)
  }
  const type = readToken()
  if (!type) return null
  if (text[j] === '\\' && text[j + 1] === '/') j += 2
  else if (text[j] === '/') j++
  else return null
  const subtype = readToken()
  if (!subtype) return null
  const mime = `${type}/${subtype}`.toLowerCase()
  let base64 = false
  while (text[j] === ';') {
    if (text.slice(j, j + 8).toLowerCase() === ';base64,') { base64 = true; j += 8; break }
    j++
    if (!readToken()) return null
    if (text[j] !== '=') continue
    j++
    const quote = text[j]
    if (quote === '"' || quote === "'") {
      j++
      while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? 2 : 1
      if (text[j] !== quote) return null
      j++
    } else if (!readToken()) return null
  }
  if (!base64) {
    if (text[j] !== ',') return null
    j++
    while (j < text.length && !/[\t\n\f\r ]/.test(text[j])) j++
    return { kind: 'non-base64', mime, end: j, text: text.slice(index, j) }
  }
  const dataStart = j
  const end = allowWhitespace ? /[^A-Za-z0-9+/=\t\n\f\r ]/g : /[^A-Za-z0-9+/=]/g
  end.lastIndex = j
  j = end.exec(text)?.index ?? text.length
  while (j > dataStart && /[\t\n\f\r ]/.test(text[j - 1])) j--
  const uriText = text.slice(index, j)
  const bytes = decodeBase64(text.slice(dataStart, j), allowWhitespace)
  if (!bytes) return { kind: 'invalid', mime, end: j, text: uriText }
  if (!/^(image|audio|video|font)\//.test(mime)) return { kind: 'unsupported', mime, end: j, text: uriText }
  return { kind: 'media', mime, bytes, end: j, text: uriText }
}

function dataUriReplacement(hit: DataHit, context: Context, sink: Sink): { replacement: string; changed: boolean } {
  const reference = clip(hit.text)
  if (hit.kind === 'media' && hit.bytes) {
    return { replacement: placeholder(addResource(sink, hit.bytes, hit.mime, { kind: 'data-uri', context, reference })), changed: true }
  }
  const invalid = hit.kind === 'invalid'
  addDiagnostic(
    sink,
    invalid ? 'error' : 'info',
    invalid ? 'invalid-base64' : hit.kind === 'unsupported' ? 'unsupported-data-uri-type' : 'non-base64-data-uri',
    invalid ? 'data URI 的 base64 无法解码，已保留原文' : hit.kind === 'unsupported' ? `未抽取 ${hit.mime} data URI` : '非 base64 data URI 已保留',
    reference,
  )
  return { replacement: hit.text, changed: false }
}

function normalizeKey(key: string): string {
  const parts: string[] = []
  for (const part of key.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (parts.length === 0) return key.replace(/\\/g, '/'); parts.pop(); continue }
    parts.push(part)
  }
  return parts.join('/')
}

function siblingMap(files: ReadonlyMap<string, Uint8Array> | undefined): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>()
  if (!files) return map
  for (const [key, bytes] of files) {
    const normalized = normalizeKey(key)
    if (!map.has(normalized)) map.set(normalized, bytes)
  }
  return map
}

function directoryOf(key: string): string {
  const index = key.lastIndexOf('/')
  return index === -1 ? '' : key.slice(0, index)
}

function managedMediaType(type: string): boolean {
  return /^(image|audio|video|font)\//.test(type) || type.includes('font') || type.includes('woff')
}

/** Source-file capture shares the same admitted media types as HTML resource preparation. */
export const isManagedHtmlMediaPath = (reference: string): boolean => managedMediaType(mediaTypeForPath(reference))

const jsString = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c')

/** Like static resource lookup, resolve a local path without its query and
 * carry the fragment onto the delivered URL. Leave an unknown URL intact. */
export function dynamicImageResolver(urls: ReadonlyMap<string, string>, name = '', foldCase = false) {
  // A supplied file set can still distinguish A and a. Decode the variable
  // filename only: the proven prefix is the same authored URL in both keys.
  const fold = (path: string) => path.normalize().toUpperCase().normalize()
  if (foldCase && new Set([...urls.keys()].map(fold)).size !== urls.size) foldCase = false
  const suffix = foldCase ? '.normalize().toUpperCase().normalize()' : ''
  const cases = [...urls].map(([path, url]) =>
    `case ${jsString(foldCase ? fold(path) : path)}:return ${jsString(url)}+fragment;`).join('')
  return `function ${name}(url){if(typeof url!=="string")return url;
    const i=url.indexOf("#"),fragment=i<0?"":url.slice(i),path=url.split(/[?#]/,1)[0],start=path.lastIndexOf("/")+1;
    let key=path;try{key=path.slice(0,start)+decodeURIComponent(path.slice(start))}catch{}
    switch(key${suffix}){${cases}default:return url;}}`
}

export function resolvedUrlExpression(expression: string, replacements: ReadonlyMap<string, string>) {
  const branches = [...replacements].map(([before, after]) => `__cwUrl===${jsString(before)}?${jsString(after)}:`).join('')
  return `(__cwUrl=>${branches}__cwUrl)(${expression})`
}

export { resolveRelative, resolveResourcePath }

function rewriteRelative(reference: string, context: Context, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>): { value: string; changed: boolean } {
  const key = resolveResourcePath(baseDir, reference)
  const bytes = siblingResource(sink, siblings, key)
  if (!key || !bytes) {
    addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到相对资源 ${clip(reference, 180)}，已保留引用作为待填位置`, key ?? reference)
    return { value: reference, changed: false }
  }
  const mediaType = mediaTypeForFile(key)
  if (!managedMediaType(mediaType)) {
    addDiagnostic(sink, 'warning', 'unmanaged-relative-resource', `本地资源 ${clip(reference, 120)} 的类型暂不能作为受管素材，已保留原引用；课件中无法解析该引用，请内联内容或改用受支持媒体`, reference)
    return { value: reference, changed: false }
  }
  return {
    value: placeholder(addResource(sink, bytes, mediaType, { kind: 'relative', context, reference, path: key })) + (reference.match(/#[^?]*/)?.[0] ?? ''),
    changed: true,
  }
}

function rewriteSingleUrl(rawUrl: string, context: Context, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>, allowWhitespace: boolean, usage: Usage = 'unknown'): { value: string; changed: boolean } {
  let start = 0, end = rawUrl.length
  while (start < end && /[\t\n\f\r ]/.test(rawUrl[start])) start++
  while (end > start && /[\t\n\f\r ]/.test(rawUrl[end - 1])) end--
  const lead = rawUrl.slice(0, start), trail = rawUrl.slice(end)
  const core = rawUrl.slice(lead.length, rawUrl.length - trail.length)
  if (!core || core.startsWith('#')) return { value: rawUrl, changed: false }
  if (/^https?:\/\//i.test(baseDir) && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(core)) {
    const absolute = new URL(core, baseDir).href
    const result = rewriteSingleUrl(absolute, context, '', sink, siblings, allowWhitespace, usage)
    return { value: lead + result.value + trail, changed: true }
  }
  if (core.startsWith('//')) {
    const normalized = `https:${core}`
    sink.remoteReferences.push({ url: normalized, context, usage })
    return { value: lead + normalized + trail, changed: true }
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(core)) {
    if (core.startsWith('cw-resource:')) {
      const resource = sink.resourceReferences?.get(core)
      if (resource) {
        // Existing project references already carry author asset identity. Byte
        // deduplication may share storage, but must not merge two such sources.
        addResource(sink, resource.bytes, resource.mediaType, { kind: 'relative', context, reference: core })
        return { value: rawUrl, changed: false }
      }
      addDiagnostic(sink, 'warning', 'unresolved-project-resource', '当前工程没有此资源引用；原引用已保留，可从当前工程选择资源后继续修改', core)
      return { value: rawUrl, changed: false }
    }
    if (/^https?:/i.test(core)) { sink.remoteReferences.push({ url: core, context, usage }); return { value: rawUrl, changed: false } }
    if (/^data:/i.test(core)) {
      const hit = parseDataUri(core, 0, allowWhitespace)
      if (!hit) return { value: rawUrl, changed: false }
      const applied = dataUriReplacement(hit, context, sink)
      if (!applied.changed) return { value: rawUrl, changed: false }
      return { value: lead + applied.replacement + core.slice(hit.end) + trail, changed: true }
    }
    addDiagnostic(sink, 'error', 'unsupported-url-scheme', `不支持资源协议 ${clip(core, 180)}`, core)
    return { value: rawUrl, changed: false }
  }
  const relative = rewriteRelative(core, context, baseDir, sink, siblings)
  return relative.changed ? { value: lead + relative.value + trail, changed: true } : { value: rawUrl, changed: false }
}

// Search once for the next delimiter, even in multi-megabyte data URLs.
// A backslash protects the next character from terminating a quoted string.
function quotedEnd(text: string, from: number, quote: string): number {
  const boundary = quote === '"' ? /["\\]/g : /['\\]/g
  boundary.lastIndex = from
  while (boundary.test(text)) {
    if (text[boundary.lastIndex - 1] === quote) return boundary.lastIndex - 1
    boundary.lastIndex++
  }
  return text.length
}

function readUrlCall(text: string, index: number): { inner: string; quote: '"' | "'" | ''; end: number } | null {
  let j = index + 3
  while (j < text.length && /[\t\n\f\r ]/.test(text[j])) j++
  if (text[j] !== '(') return null
  j++
  while (j < text.length && /[\t\n\f\r ]/.test(text[j])) j++
  let quote: '"' | "'" | '' = ''
  if (text[j] === '"' || text[j] === "'") { quote = text[j] as '"' | "'"; j++ }
  const innerStart = j
  if (quote) {
    j = quotedEnd(text, j, quote)
    const innerEnd = j
    if (text[j] === quote) j++
    while (j < text.length && /[\t\n\f\r ]/.test(text[j])) j++
    if (text[j] === ')') j++
    return { inner: text.slice(innerStart, innerEnd), quote, end: j }
  }
  const boundary = /[)\\\t\n\f\r ]/g
  while (j < text.length) {
    boundary.lastIndex = j
    j = boundary.exec(text)?.index ?? text.length
    if (text[j] === '\\') {
      const escape = /^\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\r\n\f])/i.exec(text.slice(j))
      j += escape?.[0].length ?? 1
    } else break
  }
  const innerEnd = j
  while (j < text.length && /[\t\n\f\r ]/.test(text[j])) j++
  if (text[j] === ')') j++
  return { inner: text.slice(innerStart, innerEnd), quote, end: j }
}

function renderUrl(quote: '"' | "'" | '', value: string): string {
  if (!quote && /^[^\s"'()\\]+$/.test(value)) return `url(${value})`
  const used = quote || '"'
  const escaped = value.replace(/\\/g, '\\\\').replaceAll(used, `\\${used}`)
  return `url(${used}${escaped}${used})`
}

function readRemote(text: string, index: number): { url: string; end: number } | null {
  const prev = index > 0 ? text[index - 1] : ''
  if (prev && /[A-Za-z0-9:/]/.test(prev)) return null
  const head = text.slice(index, index + 8).toLowerCase()
  if (head.startsWith('http://') || head.startsWith('https://')) {
    let j = index
    while (j < text.length && !/[\s"'`<>\\)]/.test(text[j])) j++
    return j > index ? { url: text.slice(index, j), end: j } : null
  }
  if (!text.startsWith('//', index)) return null
  const match = /^\/\/(?:localhost|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::\d+)?(?:\/[^\s"'`<>\\)]*)?/i.exec(text.slice(index))
  return match ? { url: match[0], end: index + match[0].length } : null
}

function rewriteEmbedded(text: string, context: Context, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>, includeLinks: boolean): string {
  const token = includeLinks ? /data:|(?<![a-z0-9_%-])url(?=[\t\n\f\r ]*\()|(?:https?:)?\/\//gi : /data:/gi
  const parts: string[] = []
  let cursor = 0
  let i = 0
  let changed = false
  while (i < text.length) {
    token.lastIndex = i
    const match = token.exec(text)
    if (!match) break
    const next = match.index, head = match[0].toLowerCase()
    if (head === 'data:') {
      const hit = parseDataUri(text, next, false)
      if (!hit) { i = next + 5; continue }
      const applied = dataUriReplacement(hit, context, sink)
      if (applied.changed) {
        changed = true
        parts.push(text.slice(cursor, next), applied.replacement)
        cursor = hit.end
      }
      i = hit.end
      continue
    }
    if (head === 'url') {
      const call = readUrlCall(text, next)
      if (!call) { i = next + 3; continue }
      const inner = rewriteSingleUrl(call.inner, context, baseDir, sink, siblings, Boolean(call.quote))
      if (inner.changed) {
        changed = true
        parts.push(text.slice(cursor, next), renderUrl(call.quote, inner.value.trim()))
        cursor = call.end
      }
      i = call.end > next ? call.end : next + 3
      continue
    }
    const remote = readRemote(text, next)
    if (remote) {
      sink.remoteReferences.push({ url: remote.url, context, usage: context === 'css-url' ? 'image' : 'unknown' })
      i = remote.end
      continue
    }
    i = next + 1
  }
  if (!changed) return text
  parts.push(text.slice(cursor))
  return parts.join('')
}

function cssUrlUsage(css: string, at: number, propertyHint?: string): Usage {
  const before = css.slice(0, at)
  const block = before.lastIndexOf('{')
  const rule = before.slice(Math.max(0, before.lastIndexOf('}', block) + 1), block).trim()
  const declaration = before.slice(Math.max(block + 1, before.lastIndexOf(';') + 1), at)
  const property = (declaration.includes(':') ? declaration.split(':')[0] : propertyHint ?? '')
    .replace(/^style\./, '').replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`).trim().toLowerCase()
  if (/@font-face\b/i.test(rule) && property === 'src') return 'font'
  if (/^(?:background(?:-image)?|border-image(?:-source)?|list-style(?:-image)?|content|cursor|mask(?:-image|-border(?:-source)?)?|fill|stroke|filter|clip-path|marker(?:-start|-mid|-end)?)$/.test(property)) return 'image'
  return 'unknown'
}

function importConditions(value: string): { layer?: string; supports?: string; media: string } | null {
  let rest = value.replace(/\/\*[\s\S]*?\*\//g, '').trim()
  const take = (name: string): string | null => {
    const match = new RegExp(`^${name}\\s*\\(`, 'i').exec(rest)
    if (!match) return null
    let depth = 1, i = match[0].length
    const start = i
    for (; i < rest.length; i++) {
      if (rest[i] === '"' || rest[i] === "'") {
        const quote = rest[i++]
        while (i < rest.length && rest[i] !== quote) i += rest[i] === '\\' ? 2 : 1
      } else if (rest[i] === '(') depth++
      else if (rest[i] === ')' && --depth === 0) break
    }
    if (depth !== 0) return null
    const content = rest.slice(start, i).trim()
    rest = rest.slice(i + 1).trim()
    return content
  }
  let layer: string | undefined, supports: string | undefined
  if (/^layer\s*\(/i.test(rest)) { const name = take('layer'); if (name === null) return null; layer = name }
  else if (/^layer\b/i.test(rest)) { layer = ''; rest = rest.slice(5).trim() }
  if (/^supports\s*\(/i.test(rest)) { const condition = take('supports'); if (condition === null) return null; supports = condition }
  return { layer, supports, media: rest }
}

export function wrapCssImport(source: string, value: string): string | undefined {
  const conditions = importConditions(value)
  if (!conditions) return undefined
  let result = source
  if (conditions.media) result = `@media ${conditions.media}{${result}}`
  if (conditions.supports !== undefined) {
    const condition = /^[\w-]+\s*:/.test(conditions.supports) ? `(${conditions.supports})` : conditions.supports
    result = `@supports ${condition}{${result}}`
  }
  return conditions.layer === undefined ? result : `@layer${conditions.layer ? ` ${conditions.layer}` : ''}{${result}}`
}

function rewriteCss(css: string, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>, propertyHint?: string): string {
  const token = /\/\*|["']|(?<![a-z0-9_%-])url(?=[\t\n\f\r ]*\()|@import|data:/gi
  const parts: string[] = []
  let cursor = 0
  let i = 0
  let changed = false
  const imageSetStrings = /image-set\(/i.test(css) ? imageSetStringStarts(css) : undefined
  while (i < css.length) {
    token.lastIndex = i
    const hitToken = token.exec(css)
    if (!hitToken) break
    const next = hitToken.index, head = hitToken[0].toLowerCase()
    if (css.startsWith('/*', next)) {
      const end = css.indexOf('*/', next + 2)
      i = end === -1 ? css.length : end + 2
      continue
    }
    const quote = css[next]
    if (quote === '"' || quote === "'") {
      let j = quotedEnd(css, next + 1, quote)
      const closed = j < css.length
      if (closed) j++
      const inner = css.slice(next + 1, closed ? j - 1 : j)
      const rewritten = imageSetStrings?.has(next)
        ? rewriteSingleUrl(inner, 'css-url', baseDir, sink, siblings, false, 'image').value
        : rewriteEmbedded(inner, 'css-url', baseDir, sink, siblings, false)
      if (rewritten !== inner) {
        changed = true
        parts.push(css.slice(cursor, next), quote + rewritten + (closed ? quote : ''))
        cursor = j
      }
      i = j
      continue
    }
    if (head === '@import') {
      const match = /^@import\s+(?:url\(\s*(['"]?)([^)'"\s]+)\1\s*\)|(['"])([^'"]+)\3)\s*([^;]*);/i.exec(css.slice(next))
      if (!match) { addDiagnostic(sink, 'warning', 'unsupported-css-import', '无法解析 CSS @import'); i = next + 7; continue }
      const reference = match[2] ?? match[4]
      const conditions = importConditions(match[5] ?? '')
      const key = resolveResourcePath(baseDir, reference)
      const bytes = siblingResource(sink, siblings, key)
      if (/^https?:|^\/\//i.test(reference) || /^https?:\/\//i.test(baseDir)) {
        const rewritten = rewriteSingleUrl(reference, 'css-url', baseDir, sink, siblings, false, 'stylesheet')
        if (rewritten.changed) {
          changed = true
          parts.push(css.slice(cursor, next), match[0].replace(reference, rewritten.value))
          cursor = next + match[0].length
        }
      }
      else if (!key || !bytes) addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到相对资源 ${clip(reference, 180)}，已保留引用作为待填位置`, key ?? reference)
      else if (sink.cssStack.has(key)) addDiagnostic(sink, 'warning', 'css-import-cycle', `CSS @import 循环: ${key}`, reference)
      else if (!conditions) addDiagnostic(sink, 'warning', 'unsupported-css-import', 'CSS @import 条件无法解析，已保留原文；本地样式不能加载，请内联对应样式', reference)
      else {
        sink.cssStack.add(key)
        let imported = rewriteCss(decodeText(bytes, false, sink, key), directoryOf(key), sink, siblings)
        sink.cssStack.delete(key)
        changed = true
        imported = wrapCssImport(imported, match[5] ?? '')!
        parts.push(css.slice(cursor, next), imported)
        cursor = next + match[0].length
      }
      i = next + match[0].length
      continue
    }
    if (head === 'url') {
      const call = readUrlCall(css, next)
      if (!call) { i = next + 3; continue }
      const inner = rewriteSingleUrl(decodeCssReference(call.inner), 'css-url', baseDir, sink, siblings, Boolean(call.quote), cssUrlUsage(css, next, propertyHint))
      if (inner.changed) {
        changed = true
        parts.push(css.slice(cursor, next), renderUrl(call.quote, inner.value.trim()))
        cursor = call.end
      }
      i = call.end > next ? call.end : next + 3
      continue
    }
    const hit = parseDataUri(css, next, false)
    if (!hit) { i = next + 5; continue }
    const applied = dataUriReplacement(hit, 'css-url', sink)
    if (applied.changed) {
      changed = true
      parts.push(css.slice(cursor, next), applied.replacement)
      cursor = hit.end
    }
    i = hit.end
  }
  if (!changed) return css
  parts.push(css.slice(cursor))
  return parts.join('')
}

type JavaScriptNode = { type: string; start: number; end: number; [key: string]: unknown }

function modulepreloadShape(node: JavaScriptNode): string {
  return JSON.stringify(node, (key, value: unknown) => {
    if (['start', 'end', 'raw'].includes(key)) return undefined
    if (value && typeof value === 'object' && (value as JavaScriptNode).type === 'TemplateLiteral') {
      const template = value as JavaScriptNode
      if ((template.expressions as JavaScriptNode[]).length === 0) {
        return { type: 'Literal', value: (template.quasis as Array<{ value: { cooked: string | null } }>)[0].value.cooked }
      }
    }
    return value
  })
}

// Only these complete, inert-on-supported-host IIFEs are exempt, never a guard-shaped substring.
// Keep identifiers and every executable AST field: broader Vite variants need their own evidence.
const modulepreloadShapes = new Set([
  // Vite 8.4 inlines the request options into its preload callback.
  '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))t(e);new MutationObserver(e=>{for(let n of e)if(n.type===`childList`)for(let e of n.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&t(e)}).observe(document,{childList:!0,subtree:!0});function t(e){var t;if(e.ep)return;e.ep=!0;let n=(t={},e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),t.credentials=e.crossOrigin===`use-credentials`?`include`:e.crossOrigin===`anonymous`?`omit`:`same-origin`,t);fetch(e.href,n)}})();',
  '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);new MutationObserver(e=>{for(let t of e)if(t.type===`childList`)for(let e of t.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&n(e)}).observe(document,{childList:!0,subtree:!0});function t(e){let t={};return e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),e.crossOrigin===`use-credentials`?t.credentials=`include`:e.crossOrigin===`anonymous`?t.credentials=`omit`:t.credentials=`same-origin`,t}function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}})();',
  '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);function n(e){if(e.ep)return;e.ep=!0;let n={credentials:`same-origin`};fetch(e.href,n)}})();',
].map(code => modulepreloadShape(((parse(code, { ecmaVersion: 'latest' }) as unknown as JavaScriptNode).body as JavaScriptNode[])[0].expression as JavaScriptNode)))

function embeddedModuleSource(url: string) {
  const match = /^data:(?:text|application)\/(?:java|ecma)script(?:;charset=utf-8)?(;base64)?,/i.exec(url)
  if (!match) return
  const payload = url.slice(match[0].length)
  if (match[1]) {
    if (/[^a-zA-Z0-9+/=]/.test(payload)) return
    const bytes = decodeBase64(payload, false)
    return bytes ? new TextDecoder().decode(bytes) : undefined
  }
  const source = new URL(url)
  source.hash = ''
  try { return decodeURIComponent(source.href.slice(match[0].length)) } catch { return }
}

// A previously exported page can contain a graph of data: modules. Its
// bare imports use the page's map, but a data: URL has no relative base.
function embeddedModuleIsPortable(url: string, sink: Sink) {
  const isolated = createSink()
  isolated.embeddedModules = new Map([[url, undefined]])
  isolated.moduleAliases = sink.moduleAliases
  isolated.javascriptAnalysisCache = sink.javascriptAnalysisCache
  for (const target of isolated.embeddedModules.keys()) {
    const code = embeddedModuleSource(target)
    if (code === undefined || rewriteJavaScript(code, 'module', '', isolated, new Map()) !== code) return false
  }
  // A computed property assignment in a math library is subject to the
  // same warning as one in an inline module. It is not a missing file.
  const warnings = isolated.diagnostics.filter(d => d.code === 'unsupported-dynamic-url-sink' || d.code === 'dynamic-html-preserved')
  sink.diagnostics.push(...warnings)
  if (warnings.length !== isolated.diagnostics.length || isolated.remoteReferences.length || isolated.localReferences.size) return false
  // Reuse shared dependencies only after checking the entire graph, including cycles.
  for (const alias of isolated.embeddedModules.values()) if (alias) alias.portable = true
  return true
}

export const isRawTextModule = (url: string) => /\.(?:csv|txt|svg)\?raw$/i.test(url)

/** Mark before descending so cyclic imports keep one editable source file. */
function collectModule(reference: string, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>): void {
  const key = resolveResourcePath(baseDir, reference)
  if (!key) {
    addDiagnostic(sink, 'warning', 'unresolved-module-reference', `模块引用无法从当前资源根读取：${reference}；源码已保留`, reference)
    return
  }
  // Keep a raw string separate from any image or parsed table at the same path.
  const raw = isRawTextModule(reference) && localModulePath(reference, baseDir + '/', true)
  if (sink.modules.has(raw || key)) return
  const bytes = siblingResource(sink, siblings, key)
  if (!bytes) {
    addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到本地模块 ${key}；原引用与其他内容已保留`, key)
    return
  }
  if (raw) {
    sink.modules.set(raw, 'export default ' + jsString(decodeText(bytes, false, sink, key)))
    return
  }
  // A direct media import provides its URL as the module's default value.
  // Keep the original bytes in the resource table, never parse them as JS.
  if (isManagedHtmlMediaPath(key)) {
    const url = placeholder(addResource(sink, bytes, mediaTypeForPath(key), {
      kind: 'relative', context: 'js-string', reference, path: key,
    }))
    sink.modules.set(key, 'export default ' + JSON.stringify(url))
    return
  }
  const source = decodeText(bytes, false, sink, key)
  sink.modules.set(key, source)
  // Data records are leaves, even when a cell happens to contain JS.
  if (/\.(?:csv|json)$/i.test(key)) return
  sink.modules.set(key, extensionOf(key) === 'css' ? rewriteCss(source, directoryOf(key), sink, siblings)
    : rewriteJavaScript(source, 'module', directoryOf(key), sink, siblings, `模块 ${key}`, /\.(?:[cm]?ts|[jt]sx)$/i.test(key)))
}

type JavaScriptAnalysis = {
  root: JavaScriptNode; closureProof: ReturnType<typeof analyzeJavaScriptClosure>
  constants?: Map<string, string>
}
/** This cache contains no filenames, bytes, permission decisions or rewritten URLs. */
export type JavaScriptAnalysisCache = Map<'script' | 'module' | 'typed', Map<string, JavaScriptAnalysis>>

function rewriteJavaScript(code: string, sourceType: 'script' | 'module', baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>, scriptLabel = '脚本', typed = false,
  inline?: { at: number; ranges: ExtractHtmlResourcesResult['textRanges'] }): string {
  type Node = JavaScriptNode
  let acornSource: string | undefined = code
  // Retain offsets into the author's source. Only the delivery compiler emits JS.
  const syntax = (body: string): Node => {
    try { return parse(body, { ecmaVersion: 'latest', sourceType, allowHashBang: true }) as unknown as Node }
    catch (error) {
      acornSource = undefined
      if (typed) {
        const program = parseSourceSyntax(body)
        if (program) return program
      } else if (/\baccessor\b/.test(body)) {
        return parseBabel(body, { sourceType, attachComment: false,
          plugins: ['estree', 'decoratorAutoAccessors'] }).program as unknown as Node
      }
      throw error
    }
  }
  const syntaxKind = typed ? 'typed' : sourceType
  let analysis: JavaScriptAnalysis
  try {
    let cache = sink.javascriptAnalysisCache?.get(syntaxKind)
    if (sink.javascriptAnalysisCache && !cache) { cache = new Map(); sink.javascriptAnalysisCache.set(syntaxKind, cache) }
    const cached = cache?.get(code)
    sink.onJavaScriptAnalysis?.(!!cached)
    if (cached) analysis = cached
    else {
      const root = syntax(code)
      const inertPolyfills = new Set<Node>()
      for (const statement of root.body as Node[]) {
        if (statement.type !== 'ExpressionStatement') continue
        const top = statement.expression as Node
        // Vite can join the polyfill and the first application call with a comma.
        for (const expression of top.type === 'SequenceExpression' ? top.expressions as Node[] : [top]) {
          if (expression.type === 'CallExpression' && (expression.callee as Node).type === 'FunctionExpression'
            && modulepreloadShapes.has(modulepreloadShape(expression))) inertPolyfills.add(expression)
        }
      }
      analysis = { root, closureProof: analyzeJavaScriptClosure(root, inertPolyfills, acornSource) }
      cache?.set(code, analysis)
    }
  } catch (error) {
    const diagnostic = addDiagnostic(sink, 'error', 'script-parse', `${scriptLabel} 无法解析: ${String(error)}；请修正该脚本的语法后重试`)
    if (inline && error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number')
      diagnostic.scriptOffset = inline.at + error.pos
    return code
  }
  const { root, closureProof } = analysis
  const preserveScript = closureProof.frameworkError || closureProof.capabilityErrors.length > 0
  const outputSink = sink
  if (preserveScript) {
    addDiagnostic(sink, 'warning', closureProof.frameworkError ? 'unsupported-framework-resource-input' : 'unsupported-dynamic-url-sink',
      '无法静态证明该脚本的全部资源引用闭合；可识别的静态资源仍会收集，其余动态引用保留原代码并在运行时核查')
    // Unknown operations remain diagnostic. Independent literal resource sinks
    // still have a concrete closure and are captured by the traversal below.
  }
  const edits = new Map<string, { start: number; end: number; value: string }>()
  let conflictingEdits = false
  const addEdit = (edit: { start: number; end: number; value: string }) => {
    const key = `${edit.start}:${edit.end}`, previous = edits.get(key)
    if (previous && previous.value !== edit.value) {
      conflictingEdits = true
      addDiagnostic(sink, 'warning', 'conflicting-js-rewrite', '同一脚本值在不同资源上下文中需要不同改写')
      return
    }
    edits.set(key, edit)
  }
  const handled = new Set<Node>()
  // Resolve only unambiguous top-level const strings. A shadow, reassignment or
  // non-literal initializer makes a sink unknown and therefore a clear failure.
  const { declarations, ambiguous, resolverNames, mediaDeclarators } = closureProof.names
  const constants = analysis.constants ?? new Map<string, string>()
  if (!analysis.constants) for (const statement of root.body as Node[]) if (statement.type === 'VariableDeclaration' && statement.kind === 'const') {
    for (const declarator of statement.declarations as Node[]) {
      const id = declarator.id as Node, initial = declarator.init as Node | undefined
      if (id.type === 'Identifier' && initial) {
        const value = staticString(initial)
        if (value !== null) constants.set(String(id.name), value)
      }
    }
  }
  if (!analysis.constants) {
    for (const name of constants.keys()) if (declarations.get(name) !== 1 || ambiguous.has(name)) constants.delete(name)
    analysis.constants = constants
  }
  const dynamicUrls = new Map<string, string>()
  sink.javascriptSerial = (sink.javascriptSerial ?? 0) + 1
  const resolverBase = `${LOCAL_MEDIA_RESOLVER_PREFIX}${sink.javascriptSerial}_`
  let dynamicResolver = resolverBase + '0'
  for (let index = 1; resolverNames.has(dynamicResolver); index++) dynamicResolver = resolverBase + index
  const isDocumentCreateElement = (call: Node): boolean => {
    if (call.type !== 'CallExpression') return false
    const callee = call.callee as Node
    return callee.type === 'MemberExpression' && closureProof.memberName(callee) === 'createElement'
      && (callee.object as Node).type === 'Identifier' && (callee.object as Node).name === 'document'
      && !declarations.has('document')
  }
  const mediaBindings = new Map<string, Usage>()
  const domLookupUsage = (call: Node | undefined): Usage => {
    if (call?.type !== 'CallExpression') return 'unknown'
    const callee = call.callee as Node
    if (callee.type !== 'MemberExpression' || (callee.object as Node)?.type !== 'Identifier' || (callee.object as Node).name !== 'document' || declarations.has('document')) return 'unknown'
    const method = closureProof.memberName(callee), argument = (call.arguments as Node[])[0], id = argument && staticString(argument)
    return id && method === 'getElementById' ? sink.domElements.get(id) ?? 'unknown'
      : id?.startsWith('#') && method === 'querySelector' ? sink.domElements.get(id.slice(1)) ?? 'unknown' : 'unknown'
  }
  const collectMediaBindings = (node: Node): void => {
    if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier') {
      const name = String((node.id as Node).name)
      const init = node.init as Node | undefined
      const ctor = init?.type === 'NewExpression' ? (init.callee as Node).name : undefined
      let usage: Usage = ctor === 'Image' && !declarations.has('Image') ? 'image'
        : ctor === 'Audio' && !declarations.has('Audio') ? 'media' : 'unknown'
      if (init && isDocumentCreateElement(init)) {
        const tag = (init.arguments as Node[])[0]
        const value = tag && staticString(tag)?.toLowerCase()
        usage = value === 'img' ? 'image' : value === 'audio' || value === 'video' ? 'media' : value === 'script' ? 'script' : 'unknown'
      }
      if (usage === 'unknown') usage = domLookupUsage(init)
      if (usage !== 'unknown' && declarations.get(name) === 1 && !ambiguous.has(name)) mediaBindings.set(name, usage)
    }
  }
  for (const node of mediaDeclarators) collectMediaBindings(node)
  const targetUsage = (receiver: Node | undefined, name: string): Usage => {
    if (name !== 'src' && name !== 'srcset') return 'unknown'
    if (receiver?.type === 'Identifier') {
      const usage = mediaBindings.get(String(receiver.name)) ?? 'unknown'
      return name === 'srcset' && usage !== 'image' ? 'unknown' : usage
    }
    if (receiver && isDocumentCreateElement(receiver)) {
      const tag = (receiver.arguments as Node[])[0]
      const value = tag && staticString(tag)?.toLowerCase()
      return value === 'img' ? 'image' : name === 'src' && (value === 'audio' || value === 'video') ? 'media'
        : name === 'src' && value === 'script' ? 'script' : 'unknown'
    }
    if (receiver) return domLookupUsage(receiver)
    return 'unknown'
  }
  // These helpers own one script's resource context, not a traversal node.
  const memberName = (member: Node): string | null => closureProof.memberName(member) ?? null
  const literalValue = (value: Node): string | null => {
    if (value.type === 'Literal' && typeof value.value === 'string') return value.value
    if (value.type === 'TemplateLiteral' && (value.expressions as Node[]).length === 0) return ((value.quasis as Array<{ value: { cooked: string | null } }>)[0]?.value.cooked) ?? null
    return null
  }
  const writeString = (value: Node, next: string) => {
    handled.add(value)
    addEdit({ start: value.start, end: value.end, value: jsString(next) })
  }
  const moduleUrlLiteral = (value: Node) => sourceType === 'module' ? staticModuleUrl(value, closureProof) : undefined
  const capturedFetch = new Set<Node>()
  // A library can provide an optional loader (e.g. Three.js FileLoader).
  // A caller-supplied URL in a method is not a missing dependency of the
  // module itself. Keep static requests and eager calls on the normal path.
  const optionalLoader = (call: Node): boolean => {
    if (!sink.embeddedModules) return false
    const url = (call.arguments as Node[])[0]
    if (url?.type !== 'Identifier' || closureProof.urlInput(url).kind === 'proven-resource') return false
    for (let parent = closureProof.parentOf(call); parent; parent = closureProof.parentOf(parent))
      if (parent.type === 'MethodDefinition') return true
    return false
  }
  const captureFetch = (call: Node): boolean => {
    if (sink.fetchBase === undefined) return false
    const item = staticDataFetch(call, closureProof, { module: sourceType === 'module', workbookResponse: sink.workbookResponse })
    if (!item) return false
    if (item.supplied) return true
    const { target, reference, moduleAsset } = item
    const key = resolveSitePath(moduleAsset ? baseDir : sink.fetchBase, reference)
    if (!key || !fetchDataMime(key)) return false
    const bytes = siblingResource(sink, siblings, key)
    if (bytes) writeString(target, placeholder(addResource(sink, bytes, mediaTypeForPath(key),
      { kind: 'relative', context: 'js-string', reference })))
    else addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到本地数据文件 ${key}，已保留原请求`, key)
    return true
  }
  const preserveDynamicHtml = (name: string) => addDiagnostic(sink, 'warning', 'dynamic-html-preserved',
    `${name} 的动态内容保留原代码执行；运行时生成的资源未作静态收集`)
  const embeddedSink = (value: Node, kind: 'css' | 'html', name: string) => {
    if (kind === 'css') {
      const proof = closureProof.cssInput(value)
      if (proof.kind === 'proven-resource') {
        const local: Array<{ start: number; end: number; value: string }> = [], projected = new Map<string, string>()
        for (const literal of proof.literals) {
          const text = literalValue(literal)!
          const next = rewriteCss(text, baseDir, sink, siblings, name)
          if (text === next) continue
          if (literal.start >= value.start && literal.end <= value.end)
            local.push({ start: literal.start, end: literal.end, value: jsString(next) })
          else projected.set(text, next)
        }
        // Only this CSS consumer acquires substitutions. A shared literal
        // declaration may also be visible text or be used by another sink.
        if (projected.size) {
          let expression = code.slice(value.start, value.end)
          for (const edit of local.sort((a, b) => b.start - a.start))
            expression = expression.slice(0, edit.start - value.start) + edit.value + expression.slice(edit.end - value.start)
          const branches = [...projected].map(([before, after]) => `__cwCss===${jsString(before)}?${jsString(after)}:`).join('')
          addEdit({ start: value.start, end: value.end, value: `(__cwCss=>${branches}__cwCss)(${expression})` })
        } else for (const edit of local) addEdit(edit)
        return
      }
    }
    const text = literalValue(value) ?? (value.type === 'Identifier' ? constants.get(String(value.name)) ?? null : null)
    if (text === null) {
      if (kind === 'html') preserveDynamicHtml(name)
      else addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', `无法静态解析 ${name} 的资源内容`)
      return
    }
    const next = kind === 'css' ? rewriteCss(text, baseDir, sink, siblings, name) : transformHtml(text, sink, siblings, baseDir, true)
    writeString(value, next)
  }
  const rewriteUrl = (url: string, name: string, usage: Usage, base = baseDir): string => {
    if (!url.trim() || url.trim().startsWith('#')) return url
    if (name === 'srcset') return rewriteSrcset(url, baseDir, sink, siblings, usage)
    if (/^data:/i.test(url.trim())) return rewriteEmbedded(url, 'js-string', baseDir, sink, siblings, true)
    return rewriteSingleUrl(url, 'js-string', base, sink, siblings, false, usage).value
  }
  const moduleMediaUrl = (value: Node): boolean => {
    const first = moduleUrlLiteral(value)
    if (!first) return false
    const reference = staticString(first)
    if (reference === null) return false
    const relative = resolveResourcePath(baseDir, reference)
    if (!relative || !managedMediaType(mediaTypeForFile(relative))) return false
    if (handled.has(first)) return true
    const mediaType = mediaTypeForFile(relative)
    const usage: Usage = mediaType.startsWith('image/') ? 'image' : mediaType.startsWith('font/') ? 'font' : 'media'
    // The constructor and its URL-object semantics stay intact; only its known local asset is bound.
    writeString(first, rewriteUrl(reference, 'URL', usage))
    return true
  }
  const imageDirectory = (prefix: string) => {
    const directory = resolveRelative(sink.documentBase ?? baseDir, prefix)
    if (!directory) return false
    let found = false
    for (const { path, mime, reference } of imageDirectoryEntries(siblings.keys(), directory, prefix)) {
      found = true
      const bytes = siblingResource(sink, siblings, path)!
      dynamicUrls.set(reference, placeholder(addResource(sink, bytes, mime, { kind: 'relative', context: 'js-string', reference, path })))
    }
    if (!found || sink.closedDirectories && !sink.closedDirectories.has(directory))
      addDiagnostic(sink, 'warning', 'missing-relative-directory', '动态图片引用的本地目录尚未闭合；原程序保留', directory)
    return found
  }
  const urlSink = (value: Node, name: string, usage: Usage = 'unknown') => {
    if (moduleMediaUrl(value)) return
    const source = closureProof.imageSources.get(value)
    if (source && 'directory' in source) {
      if (imageDirectory(source.directory)) {
        addEdit({ start: value.start, end: value.end, value: `${dynamicResolver}(${code.slice(value.start, value.end)})` })
        handled.add(value)
      }
      return
    }
    const media = closureProof.mediaSources.get(value)
    const dom = closureProof.domSources.get(value)
    const reference = typeof media === 'string' ? media : source?.reference
    if (reference && resolveResourcePath('', reference)) {
      const result = rewriteSingleUrl(reference, 'js-string', sink.documentBase ?? baseDir, sink, siblings, false, media ? 'media' : 'image')
      if (result.changed) writeString(value, result.value)
      return
    }
    const base = media || dom ? sink.documentBase ?? baseDir : baseDir
    const url = typeof dom === 'string' ? dom
      : literalValue(value) ?? (value.type === 'Identifier' ? constants.get(String(value.name)) ?? null : null)
    if (url === null) {
      const proof = closureProof.urlInput(value)
      const choices = Array.isArray(dom) ? dom : proof.kind === 'proven-resource' ? proof.literals.map(literal => literalValue(literal)!) : undefined
      if (choices) {
        const replacements = new Map<string, string>()
        for (const before of choices) {
          const after = rewriteUrl(before, name, usage, base)
          if (before !== after) replacements.set(before, after)
        }
        if (replacements.size) {
          addEdit({ start: value.start, end: value.end,
            value: resolvedUrlExpression(code.slice(value.start, value.end), replacements) })
          handled.add(value)
        }
        return
      }
      addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', `无法静态解析 ${name} 的动态资源地址`); return
    }
    writeString(value, rewriteUrl(url, name, usage, base))
  }
  const visit = (node: Node) => {
    if (node.type === 'NewExpression' || node.type === 'MemberExpression') moduleMediaUrl(node)
    // An authored HTML image template can name an actual local directory while
    // its filename comes from a callback or dataset. Capture only that explicit
    // media directory; do not infer arbitrary strings or execute the program.
    if (node.type === 'TemplateLiteral') {
      const expressions = node.expressions as Node[], quasis = node.quasis as Array<Node & { value: { cooked: string | null } }>
      const hole = (index: number) => `__cw_media_${index}__`
      const template = quasis.map((part, index) => (part.value.cooked ?? '') + (index < expressions.length ? hole(index) : '')).join('')
      // An output assignment can start or end with a caption next to a
      // computed value. Only project literal portions of text nodes, never
      // the interpolation, markup, an attribute, or a URL template.
      const parent = closureProof.parentOf(node)
      const display = inline?.ranges && parent?.type === 'AssignmentExpression' && parent.operator === '=' &&
        parent.right === node && ['innerHTML', 'outerHTML', 'innerText', 'textContent'].includes(memberName(parent.left as Node) ?? '')
      if (inline?.ranges && expressions.length && (display || template.includes('<') && template.includes('>'))) {
        const { tokens, diagnostics } = scanHtmlSource(template)
        let part = 0, offset = 0
        if (!diagnostics.length) for (const token of tokens) {
          if (token.kind !== 'text') continue
          const { start, end } = token.span
          if (template[start - 1] !== '>' && !(display && start === 0)) continue
          if (template[end] !== '<' && !(display && end === template.length)) continue
          while (part < quasis.length && offset < end) {
            const literal = quasis[part], cooked = literal.value.cooked ?? ''
            const limit = offset + cooked.length
            const left = Math.max(start, offset), right = Math.min(end, limit)
            if ((display || left === start && right === end) && left < right && right - left <= 1024 &&
                cooked === code.slice(literal.start, literal.end)) {
              const text = template.slice(left, right)
              if (text.trim() && isPlainRecordText(text)) {
                const at = inline.at + literal.start - offset
                inline.ranges.push({ start: at + left, end: at + right })
              }
            }
            if (limit >= end) break
            offset = limit + hole(part++).length
          }
        }
      }
      if (template.includes('<img')) {
        const inspectTemplate = (element: DefaultTreeAdapterTypes.Node): void => {
          if ('tagName' in element && element.tagName === 'img') {
            const src = element.attrs.find(attribute => attribute.name === 'src')?.value
            const match = src && /^__cw_media_(\d+)__([^"'<>]*)$/.exec(src)
            if (match) {
              const index = Number(match[1]), expression = expressions[index]!, suffix = match[2]!, prefix = closureProof.localUrlPrefix(expression)
              if (prefix && code.slice(quasis[index + 1]!.start, quasis[index + 1]!.start + suffix.length) === suffix && imageDirectory(prefix)) {
                addEdit({ start: expression.start, end: expression.end, value: `${dynamicResolver}(${code.slice(expression.start, expression.end)}${suffix ? `+${JSON.stringify(suffix)}` : ''})` })
                if (suffix) addEdit({ start: quasis[index + 1]!.start, end: quasis[index + 1]!.start + suffix.length, value: '' })
              }
            }
          }
          if ('childNodes' in element) for (const child of element.childNodes) inspectTemplate(child)
        }
        inspectTemplate(parseHtml(template))
      }
    }
    if (['ImportDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) || (node.type === 'ExportNamedDeclaration' && node.source)) {
      if (typeOnlyModuleReference(node)) return
      const source = node.source as Node | undefined
      const reference = source && staticString(source)
      const alias = reference && sink.moduleAliases.size > 0 && !(sink.embeddedModules && /^(?:\.{1,2}\/|\/)/.test(reference))
        ? sink.moduleAliases.get(moduleBindingKey(reference, baseDir + '/')) : undefined
      if (sink.embeddedModules && reference && /^data:/i.test(reference) && !alias) {
        if (!sink.embeddedModules.has(reference)) sink.embeddedModules.set(reference, undefined)
        return
      }
      if (alias && typeof alias === 'object') {
        if (alias.portable) return
        if (sink.embeddedModules) sink.embeddedModules.set(alias.embedded, alias)
        else if (!(alias.portable ??= embeddedModuleIsPortable(alias.embedded, sink)))
          addDiagnostic(outputSink, 'warning', 'unresolved-module-reference',
            `未确认内嵌模块 ${clip(reference!, 100)} 能独立运行，保留原映射`, reference!)
        return
      }
      if (alias || reference && /^(?:\.{1,2}\/|\/(?!\/))/.test(reference)) {
        // Import-map targets are relative to the document, not a linked script.
        const specifier = alias || reference!, base = alias ? sink.documentBase ?? '' : baseDir
        collectModule(specifier, base, outputSink, siblings)
        const key = resolveResourcePath(base, specifier)
        if (key) {
          // Keep query and fragment identity but allocate just one alias for
          // spellings that the module compiler resolves to the same URL.
          const url = localModulePath(specifier, base ? base + '/__document.html' : '', true) ?? key
          if (/\.csv$/i.test(key) || isRawTextModule(url)) (sink.csvImports ??= new Set()).add(url)
          // A classic script may move from a subdirectory into the HTML
          // itself. Bind its original URL before that base is lost.
          if (source && sourceType === 'script' && sink.fetchBase !== undefined) {
            const document = sink.parserDocument ?? ''
            const documents = sink.classicImports ??= new Map()
            const imports = documents.get(document) ?? new Map<string, string>()
            documents.set(document, imports)
            let name = imports.get(url)
            if (!name) {
              name = 'reader-import-' + imports.size
              while (sink.moduleAliases.has(name)) name = '_' + name
              imports.set(url, name)
            }
            writeString(source, name)
            if (node.options && extensionOf(key) === 'json' && sink.modules.has(key))
              localJsonImportEdits(node).forEach(addEdit)
          }
        }
      } else {
        addDiagnostic(outputSink, 'warning', 'unresolved-module-reference',
          `模块引用 ${reference ? clip(reference, 100) : '（运行时动态表达式）'} 已保留；仅可静态读取的本地模块进入工程，其他依赖在运行时报告`, reference ?? undefined)
        if (reference && /^(?:\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(reference)) {
          const diagnosticSink = createSink()
          rewriteSingleUrl(reference, 'js-string', baseDir, diagnosticSink, siblings, false, 'script')
          outputSink.diagnostics.push(...diagnosticSink.diagnostics.filter(reportedReference))
          outputSink.remoteReferences.push(...diagnosticSink.remoteReferences)
        }
      }
    }
    if (node === root) {
      for (const definition of closureProof.exclusiveDefinitions) urlSink(definition.value, definition.name, definition.usage)
      for (const definition of closureProof.deadDefinitions) writeString(definition, '')
      type Transform = { path: string[]; before: string; after: string }
      const targets = new Map<Node, { local: Map<Node, string>; transforms: Transform[] }>()
      const inputs = [
        ...closureProof.resourceInputs.filter(input => !closureProof.definitionBackedUses.has(input.value)).map(input => ({ ...input, path: [] as string[], kind: 'url' as const })),
        ...closureProof.embeddedInputs,
      ]
      for (const input of inputs) {
        if (input.proof.kind !== 'proven-resource') {
          if (input.kind === 'html') preserveDynamicHtml(input.name)
          else addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', `无法静态解析 ${input.name} 的资源内容`)
          continue
        }
        for (const literal of input.proof.literals) {
          const before = literalValue(literal)!
          const after = input.kind === 'url' ? rewriteUrl(before, input.name, input.usage)
            : input.kind === 'css' ? rewriteCss(before, baseDir, sink, siblings, input.name) : transformHtml(before, sink, siblings, baseDir, true)
          const owned = input.value.start <= literal.start && literal.end <= input.value.end
          if (before === after) continue
          const target = targets.get(input.value) ?? { local: new Map<Node, string>(), transforms: [] }
          if (owned) {
            const previous = target.local.get(literal)
            if (previous !== undefined && previous !== after) { conflictingEdits = true; addDiagnostic(sink, 'warning', 'conflicting-js-rewrite', '同一资源使用位置需要不同改写') }
            target.local.set(literal, after)
          } else target.transforms.push({ path: input.path, before, after })
          targets.set(input.value, target)
        }
      }
      const mapValue = (expression: string, transforms: Transform[]) => {
        const values = new Map<string, string>()
        for (const item of transforms) {
          const previous = values.get(item.before)
          if (previous !== undefined && previous !== item.after) { conflictingEdits = true; addDiagnostic(sink, 'warning', 'conflicting-js-rewrite', '同一资源使用位置需要不同改写') }
          values.set(item.before, item.after)
        }
        const branches = [...values].map(([before, after]) => `__cwField===${jsString(before)}?${jsString(after)}:`).join('')
        return branches ? `(__cwField=>${branches}__cwField)(${expression})` : expression
      }
      for (const [value, target] of targets) {
        let expression = code.slice(value.start, value.end)
        for (const [literal, after] of [...target.local].sort(([a], [b]) => b.start - a.start))
          expression = expression.slice(0, literal.start - value.start) + jsString(after) + expression.slice(literal.end - value.start)
        const direct = target.transforms.filter(item => item.path.length === 0)
        if (direct.length) expression = mapValue(expression, direct)
        const fields = [...new Set(target.transforms.filter(item => item.path.length === 1).map(item => item.path[0]))]
        if (fields.length) expression = `(__cwValue=>({...__cwValue,${fields.map(field => `[${jsString(field)}]:${mapValue(`__cwValue[${jsString(field)}]`, target.transforms.filter(item => item.path[0] === field))}`).join(',')}}))(${expression})`
        addEdit({ start: value.start, end: value.end, value: expression })
      }
    }
    if (node.type === 'AssignmentExpression' && !closureProof.auditedNode(node)) {
      const left = node.left as Node, right = node.right as Node
      const property = left.property as Node | undefined
      const name = memberName(left) ?? (left.computed && property?.type === 'Identifier' ? constants.get(String(property.name)) ?? null : null)
      const dataTarget = left.type === 'MemberExpression' && closureProof.dataReceiver(left.object as Node)
      if (left.type === 'MemberExpression' && left.computed && name === null && !dataTarget && !(property?.type === 'Literal' && typeof property.value === 'number'))
        addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', '无法静态确定计算属性写入是否为资源入口')
      if (!dataTarget && name && ['src', 'srcset', 'href', 'poster', 'data', 'action', 'formAction'].includes(name)) {
        if (node.operator !== '=') addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', `无法静态解析 ${name} 的复合写入`)
        else urlSink(right, name, targetUsage(left.object as Node | undefined, name))
      }
      const htmlTarget = !dataTarget && !!name && ['innerHTML', 'outerHTML', 'srcdoc'].includes(name)
      const cssTarget = !dataTarget && (name === 'cssText' || (left.type === 'MemberExpression' && closureProof.styleReceiver(left.object as Node) && !nonResourceStyle(name)))
      if (htmlTarget) embeddedSink(right, 'html', name!)
      else if (cssTarget && node.operator !== '=') addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', '资源内容的复合写入无法静态解析')
      else if (cssTarget) embeddedSink(right, 'css', name ?? 'style')
    }
    if (node.type === 'AssignmentExpression' && closureProof.auditedNode(node) && node.operator === '=') {
      const name = memberName(node.left as Node)
      if (name && ['src', 'srcset', 'href', 'poster', 'data', 'action', 'formAction'].includes(name)
        && closureProof.internalSink(node).kind === 'unknown') urlSink(node.right as Node, name, targetUsage((node.left as Node).object as Node | undefined, name))
    }
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = node.callee as Node | undefined
      const name = callee?.type === 'Identifier' ? String(callee.name) : callee ? memberName(callee) : null
      if (name && ['fetch', 'importScripts', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'XMLHttpRequest', 'sendBeacon'].includes(name)) {
        const modulepreloadPolyfill = name === 'fetch' && closureProof.inInert(node)
        if (name === 'fetch' && !modulepreloadPolyfill && callee && (closureProof.forwardsFetch(callee) || captureFetch(node))) capturedFetch.add(callee)
        else if (name === 'fetch' && !modulepreloadPolyfill && callee && optionalLoader(node)) {
          capturedFetch.add(callee)
          addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', '内嵌模块提供动态加载功能，使用加载器时请断网核对资源')
        }
        else if (!modulepreloadPolyfill) addDiagnostic(sink, 'warning', 'unsupported-network-sink', `脚本网络/动态调用保留原样执行: ${name}；本地相对数据不会打包，fetch/EventSource/WebSocket 仅允许工程声明的精确 HTTPS/WSS 源，远程脚本/模块/Worker 被 CSP 阻止；请内联数据或使用已声明源`)
      }
      if (node.type === 'NewExpression' && name === 'Audio' && (node.arguments as Node[])[0]) urlSink((node.arguments as Node[])[0], 'Audio', declarations.has('Audio') ? 'unknown' : 'media')
      if (name === 'setAttribute') {
        const args = node.arguments as Node[]
        const attribute = args[0] ? (literalValue(args[0]) ?? (args[0].type === 'Identifier' ? constants.get(String(args[0].name)) : undefined))?.toLowerCase() : undefined
        if (!attribute && !closureProof.auditedNode(node)) addDiagnostic(sink, 'warning', 'unsupported-dynamic-url-sink', '无法静态确定 setAttribute 的属性；保留原代码执行，运行时资源未静态收集')
        if (attribute && ['src', 'srcset', 'href', 'poster', 'data', 'action', 'formaction'].includes(attribute) && args[1]) urlSink(args[1], attribute, targetUsage(callee?.object as Node | undefined, attribute))
        if (attribute && (attribute === 'style' || CSS_RESOURCE_PROPERTIES.has(attribute)) && args[1]) embeddedSink(args[1], 'css', attribute)
        if (attribute === 'srcdoc' && args[1]) embeddedSink(args[1], 'html', attribute)
      }
      if (!closureProof.auditedNode(node)) {
        const args = node.arguments as Node[]
        if (name === 'setProperty' && args[1] && !nonResourceStyle(args[0] ? literalValue(args[0]) : null)) embeddedSink(args[1], 'css', 'style.setProperty')
        if (name === 'insertRule' && args[0]) embeddedSink(args[0], 'css', 'stylesheet.insertRule')
        if (name === 'insertAdjacentHTML' && args[1]) embeddedSink(args[1], 'html', name)
      }
    }
  }
  // A rewrite owns its whole subtree. Propagate that fact in the lexical
  // index's preorder instead of recursively discovering the same children.
  for (const node of closureProof.nodes) {
    if (handled.size) {
      if (handled.has(node)) continue
      if (handled.has(closureProof.parentOf(node)!)) { handled.add(node); continue }
    }
    switch (node.type) {
      case 'MemberExpression':
        if (sourceType === 'module') visit(node)
        break
      case 'Program': case 'AssignmentExpression': case 'CallExpression': case 'NewExpression':
      case 'TemplateLiteral': case 'ImportDeclaration': case 'ImportExpression':
      case 'ExportAllDeclaration': case 'ExportNamedDeclaration': visit(node)
    }
  }
  if (inline?.ranges) for (const slot of closureProof.unusedDisplayText()) {
    if (slot.end - slot.start > 1024 || !isPlainRecordText(code.slice(slot.start + 1, slot.end - 1))) continue
    inline.ranges.push({ start: inline.at + slot.start + 1, end: inline.at + slot.end - 1 })
  }
  if (closureProof.networkCalls.some(node => !capturedFetch.has(node))) addDiagnostic(sink, 'warning', 'unsupported-network-sink', '脚本网络调用已保留；fetch/EventSource/WebSocket 仅可连接工程声明的精确 HTTPS/WSS 源，本地相对数据不会打包，远程脚本/模块/Worker 被 CSP 阻止；请内联本地数据或使用已声明的连接源')
  if (dynamicUrls.size) {
    const insertion = (root.body as Node[]).find(statement => !statement.directive)?.start ?? code.length
    addEdit({ start: insertion, end: insertion, value: dynamicImageResolver(dynamicUrls, dynamicResolver, sink.caseInsensitiveFiles) + '\n' })
  }
  if (edits.size === 0 || conflictingEdits) return code
  const ordered = [...edits.values()].sort((a, b) => b.start - a.start)
  if (ordered.some((edit, index) => index > 0 && edit.end > ordered[index - 1].start)) {
    addDiagnostic(sink, 'warning', 'conflicting-js-rewrite', '脚本资源改写区间重叠')
    return code
  }
  let result = code
  for (const edit of ordered) result = result.slice(0, edit.start) + edit.value + result.slice(edit.end)
  try { if (result !== code) syntax(result) } catch (error) {
    addDiagnostic(sink, 'warning', 'script-rewrite', `资源改写后脚本无法解析: ${String(error)}`)
    return code
  }
  return result
}
function neutralizeScriptClose(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

function neutralizeStyleClose(css: string): string {
  return css.replace(/<\/style/gi, '\\003c/style')
}

function decodeText(bytes: Uint8Array, html = false, sink?: Sink, reference?: string): string {
  const { text, notices } = decodeHtmlSource(bytes, html)
  for (const notice of notices) if (sink) addDiagnostic(sink, 'warning', 'source-encoding', notice, reference)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function parseStartTag(html: string, index: number): StartTag | null {
  const tag = parseHtmlStartTag(html, index)
  if (!tag) return null
  return {
    rawName: tag.rawName,
    name: tag.name,
    attrs: tag.attributes.map(attribute => ({
      name: attribute.name,
      rawName: attribute.rawName,
      hasValue: attribute.valueSpan !== undefined,
      quote: attribute.quote,
      rawValue: attribute.valueSpan ? html.slice(attribute.valueSpan.start, attribute.valueSpan.end) : '',
      value: attribute.decodedValue ?? '',
      changed: false,
      drop: false,
    })),
    end: tag.end,
    selfClosing: tag.selfClosing,
  }
}

function readRaw(html: string, from: number, tag: string): { body: string; closeStart: number; closeEnd: number; closed: boolean } {
  const raw = readHtmlRawText(html, from, tag)
  if (!raw.close) return { body: html.slice(from), closeStart: html.length, closeEnd: html.length, closed: false }
  return { body: html.slice(raw.body.start, raw.body.end), closeStart: raw.close.start, closeEnd: raw.close.end, closed: true }
}

function escapeAttr(value: string, quote: '"' | "'"): string {
  const escaped = value.replace(/&/g, '&amp;')
  return quote === '"' ? escaped.replace(/"/g, '&quot;') : escaped.replace(/'/g, '&apos;')
}

function rebuildStart(tag: StartTag, selfClosing: boolean): string {
  let out = `<${tag.rawName}`
  for (const attribute of tag.attrs) {
    if (attribute.drop) continue
    out += ` ${attribute.rawName}`
    if (!attribute.hasValue && !attribute.changed) continue
    const quote = attribute.quote || '"'
    const raw = attribute.changed ? escapeAttr(attribute.value, quote) : attribute.rawValue
    out += `=${quote}${raw}${quote}`
  }
  out += selfClosing ? ' />' : '>'
  return out
}

function attributeBy(attrs: ParsedAttr[], name: string): ParsedAttr | undefined {
  return attrs.find(attribute => attribute.name === name)
}

function relHas(attrs: ParsedAttr[], token: string): boolean {
  const rel = attributeBy(attrs, 'rel')
  return Boolean(rel?.hasValue && decodeEntities(rel.rawValue).toLowerCase().split(/\s+/).includes(token))
}

export function javascriptKind(typeValue: string | null): 'script' | 'module' | 'other' {
  if (typeValue === null) return 'script'
  const type = decodeEntities(typeValue).trim().toLowerCase()
  if (!type || /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/.test(type)) return 'script'
  if (type === 'module') return 'module'
  return 'other'
}

function attributeUsage(tag: StartTag, attribute: string, parent: string | null): Usage {
  if (attribute === 'poster') return tag.name === 'video' ? 'image' : 'unknown'
  if (tag.name === 'img' || tag.name === 'image' || tag.name === 'feimage' || tag.name === 'picture' || tag.name === 'input' && attributeBy(tag.attrs, 'type')?.rawValue.toLowerCase() === 'image') return 'image'
  if (tag.name === 'audio' || tag.name === 'video') return attribute === 'srcset' ? 'unknown' : 'media'
  if (tag.name === 'source') return attribute === 'srcset' ? parent === 'picture' ? 'image' : 'unknown'
    : parent === 'audio' || parent === 'video' ? 'media' : 'unknown'
  if (tag.name === 'link' && relHas(tag.attrs, 'icon')) return 'image'
  if (tag.name === 'link' && relHas(tag.attrs, 'stylesheet')) return 'stylesheet'
  if (tag.name === 'link' && relHas(tag.attrs, 'modulepreload')) return 'script'
  if (tag.name === 'link' && relHas(tag.attrs, 'preload')) {
    const as = attributeBy(tag.attrs, 'as')?.rawValue.toLowerCase()
    return as === 'image' ? 'image' : as === 'audio' || as === 'video' ? 'media' : as === 'font' ? 'font' : as === 'style' ? 'stylesheet' : as === 'script' ? 'script' : 'unknown'
  }
  return 'unknown'
}

function rewriteAttributes(tag: StartTag, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>,
  handlerAliases: Sink['moduleAliases'], href: boolean, parent: string | null = null) {
  for (const attribute of tag.attrs) {
    if (!attribute.hasValue || attribute.drop) continue
    if (attribute.name === 'src' || attribute.name === 'poster' || (href && attribute.name === 'href')) {
      const result = rewriteSingleUrl(decodeEntities(attribute.rawValue), 'html-attr', baseDir, sink, siblings, true, attributeUsage(tag, attribute.name, parent))
      if (!result.changed) continue
      attribute.value = result.value.trim()
      attribute.changed = true
    } else if (attribute.name === 'srcset') {
      const decoded = decodeEntities(attribute.rawValue)
      const next = rewriteSrcset(decoded, baseDir, sink, siblings, attributeUsage(tag, attribute.name, parent))
      if (next === decoded) continue
      attribute.value = next
      attribute.changed = true
    } else if (attribute.name === 'style') {
      const decoded = decodeEntities(attribute.rawValue)
      const next = rewriteCss(decoded, baseDir, sink, siblings)
      if (next === decoded) continue
      attribute.value = next
      attribute.changed = true
    } else if (/^on[a-z]+$/i.test(attribute.name)) {
      const decoded = decodeEntities(attribute.rawValue), prefix = 'function __guoling_handler(event){', suffix = '\n}'
      // A moved button resolves import() at click time. Keep the earlier
      // script parser's active bindings separate from the handler's map.
      const active = sink.moduleAliases
      sink.moduleAliases = handlerAliases
      const next = rewriteJavaScript(prefix + decoded + suffix, 'script', baseDir, sink, siblings, `事件 ${attribute.name}`).slice(prefix.length, -suffix.length)
      sink.moduleAliases = active
      if (next !== decoded) { attribute.value = next; attribute.changed = true }
    }
  }
}

function rewriteSrcset(value: string, baseDir: string, sink: Sink, siblings: Map<string, Uint8Array>, usage: Usage = 'image'): string {
  const parts: string[] = []
  let cursor = 0
  let i = 0
  let changed = false
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++
    if (i >= value.length) break
    const urlStart = i
    const hit = /^data:/i.test(value.slice(i, i + 5)) ? parseDataUri(value, i, false) : null
    let urlEnd = hit ? hit.end : i
    if (!hit) while (urlEnd < value.length && !/[\s,]/.test(value[urlEnd])) urlEnd++
    const result = rewriteSingleUrl(value.slice(urlStart, urlEnd), 'srcset', baseDir, sink, siblings, false, usage)
    if (result.changed) {
      changed = true
      parts.push(value.slice(cursor, urlStart), result.value.trim())
      cursor = urlEnd
    }
    i = urlEnd
    while (i < value.length && value[i] !== ',') i++
  }
  if (!changed) return value
  parts.push(value.slice(cursor))
  return parts.join('')
}

function keptStyleAttributes(attrs: ParsedAttr[]): ParsedAttr[] {
  return attrs.filter(attribute => ['media', 'title', 'id', 'class', 'nonce'].includes(attribute.name)).map(attribute => ({ ...attribute }))
}

/** Preserve JS quoting, template syntax, HTML tokenizer state and URL-shaped
 * strings. Only ranges excluded by the dependency analysis can vary. */
export const isPlainRecordText = (text: string) => !/[\r\n\u2028\u2029\x00\\<>`${}/:]/.test(text)

function transformHtml(html: string, sink: Sink, siblings: Map<string, Uint8Array>, baseDir = '', embedded = false,
  ranges?: ExtractHtmlResourcesResult['textRanges'], documentPath?: string): string {
  const priorFetchBase = sink.fetchBase
  const priorDocument = sink.parserDocument
  sink.parserDocument = documentPath ?? priorDocument
  const priorModules = sink.modules
  // A shared file can consume different import maps and document-relative URLs.
  // Keep cycle detection local to each parser document while reusing syntax analysis.
  if (documentPath) {
    sink.modules = new Map()
    sink.frameModules ??= new Map()
    sink.frameModules.set(documentPath, sink.modules)
  }
  if (!embedded && priorFetchBase !== undefined) sink.fetchBase = baseDir
  const tree = parseHtmlSourceDocument(html)
  const reference = htmlBaseHref(tree)?.trim()
  let localBase = false
  if (reference && !/^[?#]/.test(reference)) {
    if (sink.fetchBase !== undefined) {
      const dir = resolveHtmlBase(sink.fetchBase, reference)
      sink.fetchBase = dir === null || dir === '..' || dir.startsWith('../') ? undefined : dir
    }
    const base = resolveHtmlBase(baseDir, reference)
    if (/^https?:\/\//i.test(reference)) { baseDir = new URL(reference).href; localBase = true }
    else if (base !== null) { baseDir = base; localBase = true }
  }
  const priorDom = sink.domElements, priorAliases = sink.moduleAliases, priorResponse = sink.workbookResponse
  const priorBase = sink.documentBase
  sink.documentBase = baseDir
  sink.workbookResponse = false
  sink.domElements = new Map(); sink.moduleAliases = new Map()
  const framePaths = new Map<number, string>()
  const importMaps = new Map<number, string[]>(), handlerAliases: Sink['moduleAliases'] = new Map()
  const metadata = (node: DefaultTreeAdapterTypes.Node): void => {
    if ('tagName' in node) {
      if (node.tagName === 'iframe' && documentPath !== undefined && node.sourceCodeLocation)
        framePaths.set(node.sourceCodeLocation.startOffset, childModuleDocumentPath(documentPath, framePaths.size))
      if (node.tagName === 'script' && node.attrs.some(a => a.name === 'data-guoling-workbook-snapshot' && a.value === 'workbook.json'))
        sink.workbookResponse = true
      const id = node.attrs.find(attribute => attribute.name === 'id')?.value
      if (id) sink.domElements.set(id, sink.domElements.has(id) ? 'unknown' : ['img', 'image', 'feimage'].includes(node.tagName.toLowerCase()) ? 'image' : ['audio', 'video'].includes(node.tagName.toLowerCase()) ? 'media' : 'unknown')
      if (node.tagName === 'script' && node.sourceCodeLocation && node.namespaceURI === 'http://www.w3.org/1999/xhtml'
        && node.attrs.find(attribute => attribute.name === 'type')?.value.trim().toLowerCase() === 'importmap'
        && !node.attrs.some(attribute => attribute.name === 'src')) {
        // A new button can precede the original reader's map. Reserve names
        // now without making a later map active for an earlier script.
        try {
          const body = node.childNodes.map(child => child.nodeName === '#text' ? (child as DefaultTreeAdapterTypes.TextNode).value : '').join('')
          const imports = JSON.parse(body).imports ?? {}
          const names: string[] = []
          for (const [alias, target] of Object.entries(imports)) {
            const name = moduleBindingKey(alias, baseDir + '/')
            if (handlerAliases.has(name)) continue
            names.push(name)
            sink.moduleAliases.set(name, undefined)
            handlerAliases.set(name, typeof target !== 'string' ? undefined
              : resolveResourcePath(baseDir, target) ? target : /^data:/i.test(target) ? { embedded: target } : undefined)
          }
          importMaps.set(node.sourceCodeLocation.startOffset, names)
        } catch { addDiagnostic(sink, 'warning', 'importmap-parse', '本地模块别名表无法解析，原文已保留') }
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(metadata)
  }
  // Embedded assets are often much larger than the DOM used for ID and
  // import-map lookup. Reuse the editor's raw-text-aware parse here.
  metadata(tree)
  if (framePaths.size) sink.javascriptAnalysisCache ??= new Map()
  const parts: string[] = []
  const classicScripts: { tag: StartTag; index: number; src: string }[] = []
  let readsCurrentScript = false
  let i = 0
  let mediaParent: string | null = null
  let scriptNumber = 0
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4)
      const stop = end === -1 ? html.length : end + 3
      const body = html.slice(i + 4, end === -1 ? html.length : end)
      parts.push('<!--', body, end === -1 ? '' : '-->')
      i = stop
      continue
    }
    if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
      const end = html.indexOf('>', i)
      const stop = end === -1 ? html.length : end + 1
      parts.push(html.slice(i, stop))
      i = stop
      continue
    }
    if (html.startsWith('</', i)) {
      const end = html.indexOf('>', i)
      const stop = end === -1 ? html.length : end + 1
      const closing = /^<\/\s*([a-z][\w:-]*)/i.exec(html.slice(i, stop))?.[1]?.toLowerCase()
      if (closing === mediaParent) mediaParent = null
      parts.push(html.slice(i, stop))
      i = stop
      continue
    }
    if (html[i] !== '<') {
      const end = html.indexOf('<', i)
      const stop = end === -1 ? html.length : end
      parts.push(html.slice(i, stop))
      i = stop
      continue
    }
    const tagStart = i
    const tag = parseStartTag(html, i)
    if (!tag) { parts.push(html[i]); i++; continue }
    // Portable pages embed their resources, but links and form submissions
    // still use the authored base URL and target. Project imports rebase URLs.
    if (localBase && tag.name === 'base') {
      if (priorFetchBase !== undefined) parts.push(html.slice(tagStart, tag.end))
      i = tag.end
      continue
    }
    if (tag.attrs.some(attribute => /^(onload|onerror)$/i.test(attribute.name))) addDiagnostic(sink, 'warning', 'early-event-handler',
      'onload/onerror 等加载期事件尽力绑定，个别时序可能漏触发；关键初始化请改用脚本内 addEventListener 或立即执行')
    if (['picture', 'audio', 'video'].includes(tag.name) && !tag.selfClosing) mediaParent = tag.name
    if (embedded && (tag.name === 'script' || tag.attrs.some(attribute => /^on[a-z]/i.test(attribute.name)))) addDiagnostic(sink, 'warning', 'unsupported-html-capability', '动态 HTML 中的脚本和内联事件按原样保留，由宿主预览/Player 决定是否可执行')
    if (tag.name === 'iframe') {
      const src = attributeBy(tag.attrs, 'src')
      const srcdoc = attributeBy(tag.attrs, 'srcdoc')
      if (srcdoc) {
        srcdoc.value = transformHtml(decodeEntities(srcdoc.rawValue), sink, siblings, baseDir, false, undefined, framePaths.get(tagStart))
        srcdoc.hasValue = true
        srcdoc.changed = true
        if (src) src.drop = true
      } else if (src?.hasValue && ['html', 'htm'].includes(extensionOf(decodeEntities(src.rawValue)))) {
        const reference = decodeEntities(src.rawValue).trim()
        const key = resolveResourcePath(baseDir, reference)
        const bytes = siblingResource(sink, siblings, key)
        if (bytes && key) {
          if (sink.htmlStack.has(key)) addDiagnostic(sink, 'error', 'recursive-html-document', `嵌入 HTML 循环引用，无法建立离线文档：${key}`, reference)
          else {
            sink.htmlStack.add(key)
            const content = transformHtml(decodeText(bytes, true, sink, key), sink, siblings, directoryOf(key), false, undefined, framePaths.get(tagStart))
            sink.htmlStack.delete(key)
            src.drop = true
            // The embedded document keeps the name of the file it came from.
            tag.attrs.push({ name: EMBEDDED_SOURCE_ATTRIBUTE, rawName: EMBEDDED_SOURCE_ATTRIBUTE, hasValue: true, quote: '"', rawValue: '', value: key, changed: true, drop: false })
            tag.attrs.push({ name: 'srcdoc', rawName: 'srcdoc', hasValue: true, quote: '"', rawValue: '', value: content, changed: true, drop: false })
          }
        } else if (key) addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到嵌入 HTML ${clip(reference, 180)}，已保留为待填组件`, key)
      }
      // Independent local documents become ordinary srcdoc before carrier selection.
      // Remote and unsupported embeddings retain their existing diagnostic and source.
      if (!tag.attrs.some(attribute => attribute.name === 'srcdoc' && attribute.hasValue)) addDiagnostic(sink, 'warning', 'unsupported-html-capability', '<iframe> 已保留；预览与发布播放器的 CSP 阻止外部嵌入页面，请改为普通链接或本地 HTML 文档')
    }
    if (['base', 'object', 'embed'].includes(tag.name)) addDiagnostic(sink, 'warning', 'unsupported-html-capability', `<${tag.name}> 已保留；预览与发布播放器的 CSP 阻止外部嵌入页面，请改为普通链接或内联内容`)
    if (tag.name === 'meta' && /refresh/i.test(attributeBy(tag.attrs, 'http-equiv')?.rawValue ?? '')) addDiagnostic(sink, 'warning', 'unsupported-html-capability', 'meta refresh 已保留；宿主预览/Player 可能忽略自动跳转')
    if (RAW_TEXT.has(tag.name)) {
      const raw = readRaw(html, tag.end, tag.name)
      if (!raw.closed) addDiagnostic(sink, 'warning', 'unclosed-element', `未闭合的 <${tag.name}>`)
      parts.push(html.slice(tagStart, tag.end), raw.body)
      if (raw.closed) parts.push(html.slice(raw.closeStart, raw.closeEnd))
      i = raw.closeEnd
      continue
    }
    if (tag.name === 'style' && !tag.selfClosing) {
      const raw = readRaw(html, tag.end, 'style')
      if (!raw.closed) addDiagnostic(sink, 'warning', 'unclosed-element', '未闭合的 <style>')
      parts.push(html.slice(tagStart, tag.end), rewriteCss(raw.body, baseDir, sink, siblings))
      if (raw.closed) parts.push(html.slice(raw.closeStart, raw.closeEnd))
      i = raw.closeEnd
      continue
    }
    if (tag.name === 'link') {
      const href = attributeBy(tag.attrs, 'href')
      const stylesheet = relHas(tag.attrs, 'stylesheet')
      const modulepreload = relHas(tag.attrs, 'modulepreload')
      const managed = stylesheet || relHas(tag.attrs, 'icon') || relHas(tag.attrs, 'preload') || modulepreload
      if (href?.hasValue && (modulepreload || relHas(tag.attrs, 'preload'))) {
        const decoded = decodeEntities(href.rawValue).trim()
        const data = /^data:/i.test(decoded) ? parseDataUri(decoded, 0, true) : null
        const remoteMedia = /^https:|^\/\//i.test(decoded) && ['image', 'audio', 'video', 'font', 'style'].includes(attributeBy(tag.attrs, 'as')?.rawValue.toLowerCase() ?? '')
        if (!managedMediaType(mediaTypeForPath(decoded)) && data?.kind !== 'media' && !remoteMedia) {
          const key = resolveResourcePath(baseDir, decoded)
          // Keep the existing bad-input diagnostics even when the performance hint is omitted.
          if (!siblingResource(sink, siblings, key)) rewriteSingleUrl(decoded, 'html-attr', baseDir, sink, siblings, true, attributeUsage(tag, 'href', mediaParent))
          addDiagnostic(sink, 'warning', 'resource-hint-omitted', `已移除非受管素材的加载提示 ${clip(decoded, 120)}；不影响页面正文，脚本或样式请内联`, decoded)
          i = tag.end
          continue
        }
        const result = rewriteSingleUrl(decoded, 'html-attr', baseDir, sink, siblings, true, attributeUsage(tag, 'href', mediaParent))
        if (result.changed) { href.value = result.value; href.changed = true }
        parts.push(tag.attrs.some(attribute => attribute.changed) ? rebuildStart(tag, tag.selfClosing) : html.slice(tagStart, tag.end))
        i = tag.end
        continue
      }
      if (href?.hasValue && stylesheet && extensionOf(decodeEntities(href.rawValue)) === 'css') {
        const decoded = decodeEntities(href.rawValue).trim()
        const key = resolveResourcePath(baseDir, decoded)
        const bytes = siblingResource(sink, siblings, key)
        if (/^https?:/i.test(decoded) || decoded.startsWith('//') || /^https?:\/\//i.test(baseDir)) {
          const rewritten = rewriteSingleUrl(decoded, 'html-attr', baseDir, sink, siblings, true, 'stylesheet')
          if (rewritten.changed) { href.value = rewritten.value; href.changed = true }
        }
        else if (bytes && key) {
          const css = neutralizeStyleClose(rewriteCss(decodeText(bytes, false, sink, key), directoryOf(key), sink, siblings))
          if (attributeBy(tag.attrs, 'disabled')) {
            href.value = `data:text/css;charset=utf-8,${encodeURIComponent(css)}`; href.changed = true
            parts.push(rebuildStart(tag, tag.selfClosing)); i = tag.end; continue
          }
          parts.push(rebuildStart({ rawName: 'style', name: 'style', attrs: keptStyleAttributes(tag.attrs), end: 0, selfClosing: false }, false))
          parts.push(css, '</style>')
          i = tag.end
          continue
        } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded) && !decoded.startsWith('#')) {
          addDiagnostic(sink, 'warning', 'missing-relative-resource', `找不到相对资源 ${clip(decoded, 180)}，已保留引用`, key ?? decoded)
        }
        if (managed) rewriteAttributes(tag, baseDir, sink, siblings, handlerAliases, false)
        parts.push(tag.attrs.some(attribute => attribute.changed) ? rebuildStart(tag, tag.selfClosing) : html.slice(tagStart, tag.end))
        i = tag.end
        continue
      }
      if (managed) rewriteAttributes(tag, baseDir, sink, siblings, handlerAliases, true)
      parts.push(tag.attrs.some(attribute => attribute.changed) ? rebuildStart(tag, tag.selfClosing) : html.slice(tagStart, tag.end))
      i = tag.end
      continue
    }
    if (tag.name === 'script' && !tag.selfClosing) {
      scriptNumber++
      const src = attributeBy(tag.attrs, 'src')
      const raw = readRaw(html, tag.end, 'script')
      if (!raw.closed) addDiagnostic(sink, 'warning', 'unclosed-element', '未闭合的 <script>')
      let body = raw.body
      let inlined = false
      // Only a preceding, parser-active map can supply an embedded module.
      // Later maps cannot replace a binding that the browser already has.
      for (const alias of importMaps.get(tagStart) ?? []) {
        const target = handlerAliases.get(alias)
        // An embedded graph checked against a later handler map may still
        // have unresolved dependencies at this earlier script position.
        sink.moduleAliases.set(alias, typeof target === 'object' ? { embedded: target.embedded } : target)
      }
      if (baseDir && (importMaps.has(tagStart) || javascriptKind(attributeBy(tag.attrs, 'type')?.rawValue ?? null) === 'module')) {
        const existing = attributeBy(tag.attrs, MODULE_BASE_ATTRIBUTE)
        if (existing) { existing.value = baseDir; existing.changed = true }
        else tag.attrs.push({ name: MODULE_BASE_ATTRIBUTE, rawName: MODULE_BASE_ATTRIBUTE, hasValue: true, quote: '"', rawValue: '', value: baseDir, changed: true, drop: false })
      }
      if (src?.hasValue) {
        const decoded = decodeEntities(src.rawValue).trim()
        if (/^https?:|^\/\//i.test(decoded)) addDiagnostic(sink, 'warning', 'remote-script', `远程脚本已保留: ${clip(decoded, 180)}；预览与发布播放器的 CSP 阻止远程脚本加载，请内联该库或改用本地脚本文件`, decoded)
        if (/^data:/i.test(decoded)) addDiagnostic(sink, 'warning', 'unsupported-script-source', 'data URI 脚本源保留原文；不对其重写资源闭包', clip(decoded))
        const key = resolveResourcePath(baseDir, decoded)
        const bytes = siblingResource(sink, siblings, key)
        const moduleScript = javascriptKind(attributeBy(tag.attrs, 'type')?.rawValue ?? null) === 'module'
        if (moduleScript && !/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(decoded)) {
          // Keep the module script URL and its directory relation in author HTML.
          collectModule(decoded, baseDir, sink, siblings)
        } else if (bytes && key && ['js', 'mjs'].includes(extensionOf(decoded))) {
          const type = attributeBy(tag.attrs, 'type')?.rawValue ?? null
          const scriptKind = javascriptKind(type)
          const base = directoryOf(key)
          const source = decodeText(bytes, false, sink, key)
          const preparedSource = scriptKind === 'other'
            ? source
            : rewriteJavaScript(source, scriptKind === 'module' ? 'module' : 'script', base, sink, siblings, `第 ${scriptNumber} 个 <script>（${key}）`)
          if (scriptKind === 'script') {
            readsCurrentScript ||= source.includes('currentScript')
            classicScripts.push({ tag, index: parts.length, src: decodeEntities(src.rawValue) })
          }
          body = neutralizeScriptClose(preparedSource)
          if (scriptKind === 'script' && /<\/script/i.test(preparedSource)) {
            tag.attrs.push({ name: 'data-guoling-classic-source', rawName: 'data-guoling-classic-source', hasValue: true, quote: '"', rawValue: '', value: JSON.stringify(preparedSource), changed: true, drop: false }); body = ''
          }
          src.drop = true
          if (scriptKind !== 'module' && attributeBy(tag.attrs, 'defer') && !attributeBy(tag.attrs, 'async')) tag.attrs.push({
            name: 'data-cw-defer', rawName: 'data-cw-defer', hasValue: false, quote: '', rawValue: '', value: '', changed: true, drop: false,
          })
          if (scriptKind === 'script' && attributeBy(tag.attrs, 'async')) tag.attrs.push({
            name: 'data-cw-async', rawName: 'data-cw-async', hasValue: false, quote: '', rawValue: '', value: '', changed: true, drop: false,
          })
          inlined = true
        } else if (bytes && key) {
          addDiagnostic(sink, 'warning', 'unsupported-script-source', `脚本文件类型未内联: ${key}；保留外部引用`, decoded)
        } else if (!/^https?:|^\/\//i.test(decoded)) {
          const result = rewriteSingleUrl(decoded, 'html-attr', baseDir, sink, siblings, true, 'script')
          if (result.changed) { src.value = result.value.trim(); src.changed = true }
        }
      }
      if (!inlined && !src?.hasValue) {
        const baseKind = javascriptKind(attributeBy(tag.attrs, 'type')?.hasValue ? attributeBy(tag.attrs, 'type')!.rawValue : null)
        if (baseKind === 'script') readsCurrentScript ||= body.includes('currentScript')
        body = neutralizeScriptClose(baseKind === 'other' || isHtmlTextReader(html, tagStart, raw.closeEnd)
          ? body
          : rewriteJavaScript(body, baseKind === 'module' ? 'module' : 'script', baseDir, sink, siblings, `第 ${scriptNumber} 个 <script>`, false,
            documentPath === '' ? { at: tag.end, ranges } : undefined))
      }
      const start = tag.attrs.some(attribute => attribute.changed || attribute.drop) ? rebuildStart(tag, false) : html.slice(tagStart, tag.end)
      parts.push(start, body)
      if (raw.closed) parts.push(html.slice(raw.closeStart, raw.closeEnd))
      i = raw.closeEnd
      continue
    }
    rewriteAttributes(tag, baseDir, sink, siblings, handlerAliases, tag.name === 'image' || tag.name === 'feimage' || tag.name === 'use', mediaParent)
    if (tag.name === 'image' || tag.name === 'feimage' || tag.name === 'use') {
      const xlink = attributeBy(tag.attrs, 'xlink:href')
      if (xlink?.hasValue) {
        const result = rewriteSingleUrl(decodeEntities(xlink.rawValue), 'html-attr', baseDir, sink, siblings, false, tag.name !== 'use' ? 'image' : 'unknown')
        if (result.changed) { xlink.value = result.value; xlink.changed = true }
      }
    }
    parts.push(tag.attrs.some(attribute => attribute.changed || attribute.drop) ? rebuildStart(tag, tag.selfClosing) : html.slice(tagStart, tag.end))
    i = tag.end
  }
  // A helper in a different script can inspect its caller's currentScript.
  // Keep both the resolved URL and the authored attribute when they differ.
  if (readsCurrentScript) for (const { tag, index, src } of classicScripts) {
    const url = classicScriptPath(baseDir, src.trim())
    const mark = (name: string, value: string) => tag.attrs.push({
      name, rawName: name, hasValue: true, quote: '"', rawValue: '', value, changed: true, drop: false,
    })
    mark('data-guoling-classic-url', url)
    if (url !== src) mark('data-guoling-classic-src', src)
    parts[index] = rebuildStart(tag, false)
  }
  sink.domElements = priorDom; sink.moduleAliases = priorAliases; sink.fetchBase = priorFetchBase; sink.documentBase = priorBase
  sink.workbookResponse = priorResponse
  sink.parserDocument = priorDocument
  sink.modules = priorModules
  return parts.join('')
}

/** 把 HTML 中的内嵌资源和同级文件抽成按内容去重的受管资源，不访问网络或磁盘。 */
export function extractHtmlResources(input: ExtractHtmlResourcesInput): ExtractHtmlResourcesResult {
  const sink = createSink()
  if (input.portableData) sink.fetchBase = ''
  sink.resourceReferences = input.resourceReferences
  sink.closedDirectories = input.closedDirectories
  sink.caseInsensitiveFiles = input.caseInsensitiveFiles
  sink.javascriptAnalysisCache = input.javascriptAnalysisCache
  sink.onJavaScriptAnalysis = input.onJavaScriptAnalysis
  const siblings = siblingMap(input.siblingFiles)
  const ranges: ExtractHtmlResourcesResult['textRanges'] = input.collectTextRanges ? [] : undefined
  const html = transformHtml(input.html, sink, siblings, '', false, ranges, '')
  ranges?.sort((a, b) => a.start - b.start)
  // Preserve one logical file per site path. Only different projections need a local override.
  const moduleOverrides: NonNullable<ExtractHtmlResourcesResult['moduleOverrides']> = {}
  for (const [documentPath, modules] of sink.frameModules ?? []) {
    for (const [name, source] of modules) {
      if (!sink.modules.has(name)) sink.modules.set(name, source)
      else if (sink.modules.get(name) !== source) (moduleOverrides[documentPath] ??= Object.create(null))[name] = source
    }
  }
  return { html, ...(ranges && { textRanges: ranges }), ...(sink.modules.size ? { modules: Object.fromEntries(sink.modules) } : {}),
    ...(sink.csvImports && { csvImports: [...sink.csvImports] }),
    ...(sink.classicImports && { classicImports: Object.fromEntries([...sink.classicImports].map(([document, imports]) =>
      [document, Object.fromEntries([...imports].map(([url, name]) => [name, url]))])) }),
    ...(Object.keys(moduleOverrides).length ? { moduleOverrides } : {}), resources: [...sink.resources.values()],
    remoteReferences: sink.remoteReferences, diagnostics: sink.diagnostics, localReferences: [...sink.localReferences] }
}
