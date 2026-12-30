import { basename, posix } from 'node:path'
import type { TransformOptions } from 'esbuild'
import { parse } from 'acorn'
import { decodeHTMLAttribute } from 'entities'
import { browserCompatibilityTarget } from '../../shared/browser/browserCompatibility'
import { csvModule, loadRuntimeEsbuild, sourceLoader } from './esbuildRuntime'
import type { WebModuleGraph } from '../../shared/html/modules/moduleGraph'
import { classicScriptUrl, portableModuleMap } from '../../shared/html/modules/portablePrograms'
import { classicScriptPath } from '../../shared/html/resourcePath'
import { sourceImports, type SourceSyntaxNode } from '../../shared/html/modules/sourceSyntax'
import { markJsxRows } from '../../shared/html/modules/glxJsxRows'
import { moduleSourceNames } from '../../shared/html/modules/modulePath'
import { moduleImportReferences } from '../../shared/runtime/moduleImportReferences'
import { Marked } from 'marked'
import { cssUrlReferences } from '../../shared/composition/projectReferences'
import { renderReaderMath } from '../../shared/document/readerMath'
import { tableHtml } from '../../shared/document/html'
import { parseDocumentMarkdown } from '../../shared/document/markdown'
import { renderDocumentMath } from '../../shared/document/render'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../shared/html/responsiveImage'
import type { ProjectData } from '../v2/guolingProject'
import { assertSourcePath, sourceIndex, SourcePathError } from '../v2/projectPaths'
import { htmlSourceLocation } from '../v2/htmlLocation'
import { legacyConsumerId, legacyRuleScript } from '../../shared/html/v2/legacyReplay'
import { publicReadings } from './workbook'
import { fetchDataMime } from '../htmlImport/staticDataFetch'
import { mediaTypeForFile } from '../htmlImport/resourceMedia'
import { dynamicImageResolver, resolvedUrlExpression } from '../htmlImport/extractHtmlResources'
import { classicTableImports, glxImportMapBindings, glxScriptResources, glxSitePath, hasWorkbookSnapshot } from '../v2/glxSitePath'

export const safeTransformOptions = Object.freeze({
  target: browserCompatibilityTarget,
  minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: true, legalComments: 'none', charset: 'utf8',
} satisfies TransformOptions)

export const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** The same text projection is used for previews and offline delivery. */
export async function renderTextOriginal(source: string, path: string): Promise<string> {
  const text = source.replace(/^\uFEFF/, '')
  let body = '<pre>' + escapeHtml(text) + '</pre>'
  if (/\.(?:md|markdown)$/i.test(path)) {
    const markdown = new Marked({
      renderer: {
        html: token => escapeHtml(token.text),
        code(token) {
          // A table with spans or a disabled header is saved as a document object.
          if (token.lang !== 'cw-object-v1') return false
          const parsed = parseDocumentMarkdown(token.raw, { target: 'file', createId: () => crypto.randomUUID() })
          if (parsed.status !== 'valid') return false
          const [block] = parsed.document.content.blocks
          return block?.type === 'table' ? tableHtml(block, 'reader') : false
        },
      },
      extensions: [{
        name: 'formula', level: 'inline', start: value => value.indexOf('$'),
        tokenizer(value) {
          const found = /^\$\$([\s\S]+?)\$\$|^\$(?!\s)([^$\n]+?)(?<!\s)\$/.exec(value)
          if (found) return { type: 'formula', raw: found[0], latex: found[1] ?? found[2], display: !!found[1] }
        },
        renderer(token) {
          try { return renderDocumentMath(token.latex, token.display) }
          catch { return escapeHtml(token.raw) }
        },
      }],
    })
    body = await markdown.parse(text)
  }
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'body{margin:auto;padding:1.5em;max-width:70ch;line-height:1.7;overflow-wrap:anywhere;font-family:system-ui,sans-serif}' +
    'pre{white-space:pre-wrap}img{max-width:100%}table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:.35em .65em}' +
    '</style></head><body>' + body + '</body></html>'
}

const editor = /domTextOverrides|source-guoling\.|\.guoling[\\/]/i
const editorAttribute = /^data-guoling-(?:editor|source|project|override|workbook-snapshot|module-base)(?:-|$)/
const original = /\.(?:xls[xmb]?|doc[xm]?|ppt[xm]?|glx)$/i

export function readerOnly(html: string) {
  if (editor.test(html) || legacyRuleScript.test(html)) throw new Error('读者内容中仍有无法安全分离的工程元数据或覆盖回放脚本')
  return html
}

export async function minify(code: string, loader: 'js' | 'css' = 'js') {
  const { transform } = await loadRuntimeEsbuild()
  const result = await transform(code, { ...safeTransformOptions, loader })
  return readerOnly(result.code.trimEnd())
}

// Keep editor offsets intact. Parse event bodies in function context, but
// never emit a wrapper: browser scope, this, event and return belong to HTML.
async function lowerClassicSource(code: string, eventBody: boolean, stripComments = false) {
  try {
    const prefix = eventBody ? 'function handler(event){' : ''
    const comments: { start: number; end: number }[] = []
    parse(eventBody ? prefix + code + '\n}' : code, { ecmaVersion: 2023,
      onComment: stripComments ? (_, __, start, end) => comments.push({ start: start - prefix.length, end: end - prefix.length }) : undefined })
    for (const { start, end } of comments.reverse()) {
      // A comment separates tokens; a multiline comment can also trigger ASI.
      const gap = /[\r\n\u2028\u2029]/.test(code.slice(start, end)) ? '\n' : ' '
      code = code.slice(0, start) + gap + code.slice(end)
    }
    return code
  } catch {
    const { transform } = await loadRuntimeEsbuild()
    const result = await transform(code, { target: browserCompatibilityTarget, charset: 'utf8' })
    return result.code.trimEnd()
  }
}

/** resolveMedia returns an already packaged location, never an author file path or blob contents. */
export type ResolveMedia = (path: string) => { url: string; mime: string }

/** A binary original already in the workspace has no streaming media grant. */
export function inlineMedia(project: ProjectData, path: string) {
  const bytes = project.files[path]
  if (!(bytes instanceof Uint8Array) || project.manifest.media?.includes(path)) return
  const mime = mediaTypeForFile(path)
  if (/^(audio|video)\//.test(mime)) return { mime, url: 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64') }
}

export function mediaSource(path: string, resolve?: ResolveMedia) {
  if (original.test(path)) throw new Error('不能将工程原件作为媒体交付 ' + path)
  const media = resolve?.(path)
  if (!media || original.test(media.url) || !/^(?:video|audio|image)\/[\w.+-]+$/i.test(media.mime)) {
    throw new Error('缺少交付媒体句柄 ' + path)
  }
  assertSourcePath(media.url)
  return { ...media, url: media.url.split('/').map(encodeURIComponent).join('/') }
}

const inlineAsset = /\.(?:jpe?g|gif|png|webp|avif|svg|ico|bmp|apng|woff2?|otf|ttf|vtt)$/i
const local = (ref: string) => !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(ref)

// esbuild only resolves url() tokens. Expose quoted image-set candidates to
// the same resolver, keeping their CSS escapes and nested type() intact.
function cssImageUrls(code: string) {
  if (!/image-set\s*\(/i.test(code)) return code
  for (const { start, end } of cssUrlReferences(code, true).reverse()) {
    if (code[start] === '"' || code[start] === "'")
      code = code.slice(0, start) + 'url(' + code.slice(start, end) + ')' + code.slice(end)
  }
  return code
}

type ReaderImportMap = { document: string; bindings: Readonly<Record<string, string>> }
type ReaderDocument = { owner: string; workbookResponse: boolean }
type ReaderEntry = { path: string; inline?: string; loader: 'js' | 'css'; suffix?: string; alias?: string }
export type PreviewImageUrl = (path: string, mime: string, value: Uint8Array) => string | undefined

// Serialized into the reader. Attribute getters run once, and failures reject
// the import promise before the bundled JSON module is evaluated.
async function importLocalJson(options: { with?: object }, load: () => Promise<unknown>) {
  const attributes = options?.with
  const fields = attributes && (({}).constructor as ObjectConstructor).entries(attributes)
  if (!fields || fields.length !== 1 || fields[0]![0] !== 'type' || fields[0]![1] !== 'json')
    throw new TypeError('JSON 模块需要 type 为 json 的导入属性')
  return load()
}

export class ReaderSources {
  private readonly resolve
  readonly externalHosts = new Set<string>()
  readonly diagnostics: string[] = []

  noteExternal(ref: string) {
    if (!/^(?:https?:)?\/\//i.test(ref)) return
    try { this.externalHosts.add(new URL(ref, 'https://reader.invalid').host) }
    catch { this.externalHosts.add('未知地址') }
  }
  constructor(private project: ProjectData, private mediaUrl?: (path: string) => string,
    readonly markTextOrigins?: (source: string) => string, readonly preview?: { imageUrl?: PreviewImageUrl }) {
    this.resolve = sourceIndex([...Object.keys(project.files), ...project.manifest.media ?? []])
  }

  path(owner: string, ref: string, imported = false) {
    let name: string
    if (ref.startsWith('/')) {
      const address = glxSitePath(owner, ref)
      if (!address) throw new SourcePathError('missing-source', ref)
      name = address
    } else {
      let address: string
      try { address = decodeURIComponent(ref.split(/[?#]/, 1)[0]!) }
      catch { throw new SourcePathError('missing-source', ref) }
      if (address.startsWith('/')) throw new SourcePathError('missing-source', ref)
      name = posix.join(posix.dirname(owner), address)
    }
    if (imported && /^(?:\.{1,2}\/|\/)/.test(ref)) {
      const file = moduleSourceNames(name).find(path => Object.hasOwn(this.project.files, path))
      if (file) return this.resolve(file)
    }
    return this.resolve(name)
  }

  providesWorkbook(owner: string) {
    return publicReadings(this.project, owner).length > 0
  }

  pageLink(owner: string, ref: string, current?: string) {
    if (!/\.html?(?:[?#]|$)/i.test(ref)) return
    // Authored hyperlinks may also address files outside the slide deck.
    // A path by itself cannot disambiguate two pages sharing one source.
    let path: string
    try { path = this.path(owner, ref) } catch { return }
    if (path === current && ref.includes('#')) return 'href="' + escapeHtml(ref.slice(ref.indexOf('#'))) + '"'
    if (this.project.deck.pages.length < 2) return
    const targets = this.project.deck.pages.filter(page => page.path === path)
    if (targets.length === 1) return 'href="#" data-jump="' + escapeHtml(targets[0].id) + '"'
  }

  text(path: string) {
    if (original.test(path)) throw new Error('不能将工程原件作为网页源码交付 ' + path)
    const value = this.project.files[path]
    if (typeof value === 'string') return value
    if (!(value instanceof Uint8Array)) throw new Error('缺少内容 ' + path)
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  }

  asset(path: string, imageUrl?: PreviewImageUrl) {
    const value = this.project.files[path]
    if (inlineAsset.test(path) && value?.length) {
      if (typeof value !== 'string' && value[0] === 0x50 && value[1] === 0x4b && value[2] === 3 && value[3] === 4)
        throw new Error('不能将压缩包内嵌为媒体 ' + path)
      const ext = posix.extname(path).toLowerCase().slice(1)
      const mime = ext === 'vtt' ? 'text/vtt' : ext === 'svg' ? 'image/svg+xml' :
        /^(woff2?|otf|ttf)$/.test(ext) ? 'font/' + ext : 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
      const url = typeof value !== 'string' && imageUrl?.(path, mime, value)
      return url || 'data:' + mime + ';base64,' + Buffer.from(value).toString('base64')
    }
    const binary = inlineMedia(this.project, path)
    if (binary) return binary.url
    if (!this.mediaUrl || original.test(path)) throw new Error('缺少交付媒体句柄 ' + path)
    return this.mediaUrl(path)
  }

  assetUrl(owner: string, ref: string, imageUrl?: PreviewImageUrl) {
    const fragment = ref.indexOf('#')
    try {
      return this.asset(this.path(owner, ref), imageUrl) + (fragment < 0 ? '' : ref.slice(fragment))
    } catch (error) {
      // Keep the rest of a partially copied page editable. Preserve the broken
      // media element (alt text, error handlers), not a synthetic replacement.
      if (this.preview && error instanceof SourcePathError && error.reason === 'missing-source') return 'data:,'
      throw error
    }
  }

  // GLX retains editable scripts and files separately. Only project literal
  // references into the reader, using the same lexical facts as import.
  scriptResources(code: string, { owner, workbookResponse }: ReaderDocument, modulePath?: string) {
    const resources = glxScriptResources(code, this.project.files, { owner, workbookResponse, module: !!modulePath })
    if (!resources) return code
    const edits: { start: number; end: number; value: string }[] = []
    for (const { reference, moduleAsset, start, end } of resources.fetches) {
      if (!local(reference)) continue
      let path: string
      try { path = this.path(moduleAsset && modulePath ? modulePath : owner, reference) }
      catch {
        // Optional requests can have an authored fallback. Keep those requests intact.
        if (fetchDataMime(reference)) this.diagnostics.push('脚本数据未找到，保留原请求 ' + reference)
        continue
      }
      const mime = fetchDataMime(path), value = this.project.files[path]
      if (mime && value !== undefined) edits.push({ start, end,
        value: JSON.stringify('data:' + mime + ';base64,' + Buffer.from(value).toString('base64')) })
    }
    for (const source of resources.assets) {
      const { start, end } = source
      if ('reference' in source || 'choices' in source) {
        const urls = new Map<string, string>()
        for (const ref of 'reference' in source ? [source.reference] : source.choices) {
          try { urls.set(ref, this.assetUrl(owner, ref)) }
          catch (error) {
            if (!(error instanceof SourcePathError) || error.reason !== 'missing-source') throw error
            this.diagnostics.push('脚本资源未找到，保留原引用 ' + ref)
          }
        }
        if (urls.size) edits.push({ start, end, value: 'reference' in source
          ? JSON.stringify(urls.get(source.reference))
          : resolvedUrlExpression(code.slice(start, end), urls) })
        continue
      }
      const urls = new Map<string, string>()
      for (const { path, reference } of source.entries) urls.set(reference, this.asset(path))
      if (urls.size) edits.push({ start, end, value:
        `(${dynamicImageResolver(urls, '', true)})(${code.slice(start, end)})` })
      else this.diagnostics.push('脚本图片目录中没有可用图片，保留原引用 ' + source.directory)
    }
    for (const edit of edits.sort((a, b) => b.start - a.start))
      code = code.slice(0, edit.start) + edit.value + code.slice(edit.end)
    return code
  }

  private mappedModule(ref: string, map?: ReaderImportMap) {
    if (!map || !Object.hasOwn(map.bindings, ref)) return
    const target = map.bindings[ref]!
    return /^data:/i.test(target) ? { path: target, external: true }
      : { path: this.path(map.document, target), namespace: 'project' }
  }

  // The bundled script runs from a data URL. Resolve static asset URLs against
  // the original module before bundling, keeping URL objects and authored code intact.
  private moduleSource(path: string, code: string, map?: ReaderImportMap) {
    const typed = /\.(?:[cm]?ts|tsx)$/i.test(path)
    const importsJson = code.includes('import') && (!!map || /\.json/i.test(code))
    if (!importsJson && !(code.includes('URL') && code.includes('meta')) && !(typed && code.includes('export') && code.includes('type'))) return code
    const edits: { from: number; to: number; value: string }[] = []
    sourceImports(code, undefined, (literal, base) => {
      const ref = literal.value as string
      const file = ref.split(/[?#]/, 1)[0]
      if (!local(ref) || (!inlineAsset.test(file) && !/\.(?:mp3|wav|ogg|m4a|mp4|webm)$/i.test(file))) return
      const url = this.assetUrl(path, ref)
      edits.push({ from: literal.start, to: literal.end, value: JSON.stringify(url) })
      if (local(url)) edits.push({ from: base.start, to: base.end, value: 'document.baseURI' })
    }, typed ? node => {
      // esbuild resolves "export { type X } from ..." before erasing it.
      // No runtime module exists for a declaration-only dependency.
      edits.push({ from: node.start, to: node.end, value: 'export {};' })
    } : undefined, importsJson ? (literal, dynamic) => {
      const options = dynamic?.options as SourceSyntaxNode | undefined
      const ref = literal.value as string
      if (!dynamic || !options) return
      try {
        const mapped = this.mappedModule(ref, map)
        const target = mapped ? !mapped.external && mapped.path : local(ref) && this.path(path, ref, true)
        if (!target || sourceLoader(target) !== 'json') return
      } catch { return } // Keep optional requests for missing files catchable.
      // esbuild leaves import('./data.json', options) relative to the generated
      // data URL. Give it a static request while retaining the authored options.
      edits.push({ from: dynamic.start, to: options.start, value: `(${importLocalJson.toString()})((` },
        { from: options.end, to: dynamic.end, value: `),()=>import(${JSON.stringify(ref)},{with:{type:"json"}}))` })
    } : undefined)
    for (const edit of edits.sort((a, b) => b.from - a.from))
      code = code.slice(0, edit.from) + edit.value + code.slice(edit.to)
    return code
  }

  // One parser document owns one graph, even when it starts several scripts.
  // Keep each authored script slot; only the generated modules share chunks.
  private async build(entries: Map<number, ReaderEntry>, document: ReaderDocument, map?: ReaderImportMap) {
    const { build } = await loadRuntimeEsbuild()
    const result = await build({
      ...safeTransformOptions, bundle: true, write: false, logLevel: 'silent', format: 'esm',
      outdir: 'reader', splitting: entries.size > 1,
      entryPoints: [...entries.keys()].map(id => ({ in: String(id), out: 'entry-' + id })),
      plugins: [{ name: 'project', setup: api => {
        api.onResolve({ filter: /.*/ }, args => {
          if (args.kind === 'entry-point') {
            const entry = entries.get(Number(args.path))!
            return entry.inline === undefined ? { path: entry.path, namespace: 'project', suffix: entry.suffix }
              : { path: args.path, namespace: 'inline' }
          }
          if (['import-statement', 'dynamic-import'].includes(args.kind)) {
            const mapped = this.mappedModule(args.path, map)
            if (mapped) return mapped
          }
          if (!local(args.path)) {
            this.noteExternal(args.path)
            return { path: args.path, external: true }
          }
          const owner = args.namespace === 'project' ? args.importer : entries.get(Number(args.importer))!.path
          if (args.kind === 'url-token') return { path: this.assetUrl(owner, args.path), external: true }
          return { path: this.path(owner, args.path, args.kind === 'import-statement' || args.kind === 'dynamic-import'),
            namespace: 'project', suffix: args.path.match(/[?#].*$/)?.[0] }
        })
        api.onLoad({ filter: /.*/, namespace: 'inline' }, args => {
          const { path, inline, loader } = entries.get(Number(args.path))!
          return { contents: loader === 'js' ? this.moduleSource(path, this.scriptResources(inline!, document, path), map) : inline, loader }
        })
        api.onLoad({ filter: /.*/, namespace: 'project' }, args => {
          if (inlineAsset.test(args.path)) return { contents: this.asset(args.path), loader: 'text' }
          if (/\.csv$/i.test(args.path)) return csvModule(this.text(args.path))
          const loader = sourceLoader(args.path)
          if (!loader) throw new Error('不支持的导入 ' + args.path)
          const original = this.text(args.path)
          const body = this.markTextOrigins ? markJsxRows(args.path, original) : original
          if (loader === 'css') return { contents: cssImageUrls(body), loader }
          return { contents: loader === 'json' ? body : this.moduleSource(args.path, this.scriptResources(body, document, args.path), map), loader }
        })
      } }],
    })
    // Outputs are virtual. No node resolution, disk reads or Office originals.
    return new Map(result.outputFiles.map(file => [basename(file.path), readerOnly(file.text)]))
  }

  async stylesheet(code: string, path: string) {
    code = cssImageUrls(code)
    // Native preview needs no CSS lowering. Keep the bundler for imports and
    // paths that still need a project lookup (including escaped CSS names).
    if (this.preview && !/@import|\\/i.test(code) && !editor.test(code) &&
        !/url\s*\(\s*(?:["']\s*)?(?!data:|blob:|#|[\s"'])/i.test(code)) return code
    if (!/@import|url\s*\(/i.test(code)) return minify(code, 'css')
    const files = await this.build(new Map([[0, { path, inline: code, loader: 'css' }]]), { owner: path, workbookResponse: false })
    const text = files.get('entry-0.css')
    if (text === undefined || files.size !== 1) throw new Error('样式表需要额外交付文件 ' + path)
    return text
  }

  async scripts(entries: Map<number, ReaderEntry>, map: ReaderImportMap | undefined, document: ReaderDocument) {
    const files = await this.build(entries, document, map)
    const graph: WebModuleGraph = { entries: {}, modules: {} }
    const code = new Map<number, string>()
    for (const [id] of entries) graph.entries[id] = 'entry-' + id + '.js'
    for (const [file, js] of files) {
      if (!file.endsWith('.js')) continue
      const style = files.get(file.slice(0, -3) + '.css')
      const css = style && JSON.stringify(style).replaceAll('<', '\\u003c')
      const body = (css ? '{const s=document.createElement("style");s.textContent=' + css + ';document.head.append(s)}' : '') + js
      const imports = entries.size === 1 ? [] : moduleImportReferences(body).flatMap(({ start, end, reference }) => {
        if (!reference?.startsWith('./') || !files.has(reference.slice(2))) return []
        return [{ start, end, path: reference.slice(2) }]
      })
      graph.modules[file] = { code: body, imports }
    }
    const aliases = new Map<string, string>()
    for (const [id, entry] of entries) if (entry.alias) aliases.set(entry.alias, graph.entries[id])
    const shared = entries.size > 1 || aliases.size ? portableModuleMap(graph, aliases) : undefined
    for (const [id, entry] of entries) {
      const path = graph.entries[id]
      if (!graph.modules[path]) throw new Error('模块需要额外交付文件 ' + entry.path)
      code.set(id, shared ? 'import ' + JSON.stringify(shared.names.get(path)) + ';' : graph.modules[path].code)
    }
    return { code, element: shared?.element ?? '' }
  }
}

// A srcdoc's fallback base URL is the outer reader. Keep the author's href
// and let native same-document navigation handle scrolling, :target and history.
export const srcdocFragmentClick = `event => {
  if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const link = event.target.closest?.('a[href],area[href]')
  const href = link?.getAttribute('href').trim()
  if (!href?.startsWith('#') || link.hasAttribute('download')) return
  const doc = link.ownerDocument
  const target = link.getAttribute('target') ?? doc.querySelector('base[target]')?.target
  if ((target && target.toLowerCase() !== '_self') || doc.querySelector('base[href]')) return
  event.preventDefault()
  doc.location.assign('about:srcdoc' + href)
}`

/** Preserve authored markup, script order, classic script globals and inert
 * script types. Rebuilding the document through a DOM would add an HTML shell. */
export async function compileHtml(html: string, owner = '', sources?: ReaderSources, setup = '',
  srcdocChain?: string[], childSetup = '', diagnostics = sources?.diagnostics): Promise<string> {
  const ancestors = srcdocChain ?? [owner]
  if (/cw-html-(?:authoring-|frame-bootstrap)|--flow-bilateral|cw-paragraph-image-layout|__cwPageTextOverrides/.test(html)) {
    const { refreshHtmlAuthoringConsumer, analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID } =
      await import('../../shared/html/htmlAuthoringRecords.js')
    html = refreshHtmlAuthoringConsumer(html)
    // Only the reader copy omits unresolved editor data. Keep the original
    // intact and tell the author which material didn't reach the reader.
    if (html.includes(HTML_AUTHORING_DATA_ID)) {
      const analysis = analyzeHtmlAuthoringRecords(html), block = analysis.legacyData()
      if (block) {
        const count = Object.keys(analysis.authoringRecords).length
        diagnostics?.push((owner ? owner + ' ' : '网页') + '有 ' + count + ' 处旧手改仅保留在原稿中，读者页面未显示。')
        html = html.slice(0, block.start) + html.slice(block.end)
      }
    }
  }
  if (sources?.markTextOrigins && /\.html?$/i.test(owner)) html = sources.markTextOrigins(html)
  html = renderReaderMath(html)
  const { tokens } = scanHtmlSource(html)
  if (srcdocChain && tokens.some(t => t.kind === 'start-tag' && (t.name === 'a' || t.name === 'area') &&
      t.attributes?.some(a => a.name === 'href' && a.decodedValue?.includes('#')))) {
    const listen = `addEventListener('DOMContentLoaded', () => addEventListener('click', ${srcdocFragmentClick}), {once:true})`
    setup += '<script>' + await minify(listen) + '</script>'
  }
  const workbookResponse = !!sources && (sources.providesWorkbook(owner) || hasWorkbookSnapshot(tokens))
  const location = sources && htmlSourceLocation(owner, tokens)
  if (location) owner = location.owner
  const document = { owner, workbookResponse }
  const slice = (n: number) => html.slice(tokens[n].span.start, tokens[n].span.end)
  const entries = new Map<number, ReaderEntry>()
  const classic = new Map<number, string>()
  let readsCurrentScript = false
  const tables = new Map<string, string>()
  if (sources) tokens.forEach(({ kind, name, attributes = [] }, index) => {
    if (kind !== 'start-tag' || name !== 'script' || attributes.some(a => editorAttribute.test(a.name))) return
    const attr = (key: string) => attributes.find(a => a.name === key)?.decodedValue?.trim()
    if (legacyConsumerId.test(attr('id') ?? '')) return
    const type = attr('type')?.split(';')[0].toLowerCase()
    const ref = attr('src')
    if (type !== 'module') {
      if (type && !/^(?:text|application)\/(?:java|ecma)script$/.test(type) || ref && !local(ref)) return
      const script = ref ? sources.path(owner, ref) : owner
      let code = ref ? sources.text(script) : tokens[index + 1]?.kind === 'raw-text' ? slice(index + 1) : ''
      readsCurrentScript ||= code.includes('currentScript')
      // Keep the script classic. Its imported table joins the module build,
      // with the same URL and object identity as a static ES import.
      for (const { reference, start, end } of classicTableImports(code).reverse()) {
        const path = sources.path(script, reference)
        const suffix = reference.match(/[?#].*$/)?.[0]
        const url = path + (suffix ?? '')
        let alias = tables.get(url)
        if (!alias) {
          alias = 'reader-table-' + tables.size
          tables.set(url, alias)
          entries.set(-tables.size, { path, loader: 'js', alias, suffix })
        }
        code = code.slice(0, start) + JSON.stringify(alias) + code.slice(end)
        classic.set(index, code)
      }
      return
    }
    if (ref) {
      if (!local(ref)) return
      const path = sources.path(owner, ref)
      if (!/\.[cm]?[jt]sx?$/i.test(path)) throw new Error('网页代码文件类型错误 ' + path)
      entries.set(index, { path, loader: 'js' })
    } else if (tokens[index + 1]?.kind === 'raw-text' && !legacyRuleScript.test(slice(index + 1))) {
      const inline = slice(index + 1)
      // A self-contained module can run as authored in the editing browser.
      // Keep its script position, scope and deferred execution intact.
      if ((!sources.preview && !sources.markTextOrigins) || /\b(?:import|export)\b/.test(inline))
        entries.set(index, { path: owner, loader: 'js', inline })
    }
  })
  // Bundles often contain the word "importmap" in strings or comments.
  // Only a real map can contribute bindings to this document's entries.
  const hasMap = entries.size && tokens.some(t => t.kind === 'start-tag' && t.name === 'script' &&
    t.attributes?.some(a => a.name === 'type' && a.decodedValue?.trim().toLowerCase() === 'importmap'))
  // ReaderSources.path owns the GLX document and site roots. Keep the URL
  // spelling here so a site-root alias does not become document-relative.
  const bindings = hasMap ? glxImportMapBindings(html) : undefined
  const importMap = bindings && { document: owner, bindings }
  const scripts = sources && entries.size ? await sources.scripts(entries, importMap, document) : undefined
  let output = '', imageIndex = 0
  for (let i = 0; i < tokens.length; i++) {
    const { kind, name, attributes = [], span } = tokens[i]
    if (kind === 'comment') continue
    if (setup && !(kind === 'doctype' || kind === 'text' && !slice(i).trim() ||
      kind === 'start-tag' && ['html', 'head', 'meta', 'base'].includes(name!))) {
      output += setup
      setup = ''
    }
    if (kind !== 'start-tag') {
      output += slice(i)
      continue
    }
    const attr = (key: string) => attributes.find(a => a.name === key)?.decodedValue ?? ''
    const type = attr('type').trim().split(';')[0].toLowerCase()
    const script = name === 'script'
    const js = script && (!type || type === 'module' || /^(?:text|application)\/(?:java|ecma)script$/.test(type))
    const css = name === 'style' && (!type || type === 'text/css')
    // A standalone HTML can carry the only executable copy of its table.
    // Drop it only when a linked workbook supplies this page's reader.
    const metadata = attributes.some(a => editorAttribute.test(a.name) &&
      !(js && a.name === 'data-guoling-workbook-snapshot' && !sources?.providesWorkbook(owner)))
    const legacyConsumer = script && (legacyConsumerId.test(attr('id')) || tokens[i + 1]?.kind === 'raw-text' && legacyRuleScript.test(slice(i + 1)))
    if (name === 'meta' && (metadata || editor.test(slice(i)))) continue
    if (script && (metadata || legacyConsumer || type === 'application/json' && tokens[i + 1]?.kind === 'raw-text' && editor.test(slice(i + 1)))) {
      if (tokens[i + 1]?.kind === 'raw-text') i++
      if (tokens[i + 1]?.kind === 'end-tag' && tokens[i + 1].name === name) i++
      continue
    }

    if (scripts?.element && (scripts.code.has(i) || classic.has(i))) {
      output += scripts.element
      scripts.element = ''
    }
    let tag = slice(i)
    for (const a of [...attributes].reverse()) {
      let replacement: string | undefined
      const ref = a.decodedValue?.trim()
      // The packaged media URLs are relative to the reader, not the source.
      if (a === location?.base || editorAttribute.test(a.name)) replacement = ''
      else if (/^on[a-z]+$/i.test(a.name) && a.decodedValue && a.valueSpan) {
        const body = decodeHTMLAttribute(html.slice(a.valueSpan.start, a.valueSpan.end))
        const lowered = await lowerClassicSource(sources?.scriptResources(body, document) ?? body, true, !sources?.markTextOrigins)
        if (lowered !== body) replacement = a.name + '="' + escapeHtml(lowered).replaceAll('\r', '&#13;') + '"'
      } else if (a.name === 'srcdoc' && a.decodedValue) {
        replacement = 'srcdoc="' + escapeHtml(await compileHtml(a.decodedValue, owner, sources, childSetup, ancestors, '', diagnostics)) + '"'
      } else if (name === 'iframe' && a.name === 'src' && attributes.some(item => item.name === 'srcdoc')) {
        replacement = ''
      } else if (sources && ref && a.name === 'srcset' && (name === 'source' || name === 'img')) {
        const candidates = mapSrcsetUrls(ref, url => {
          if (local(url)) return sources.assetUrl(owner, url)
          sources.noteExternal(url)
        })
        replacement = 'srcset="' + escapeHtml(candidates) + '"'
      } else if (sources && ref && a.name === 'style' && /(?:url|image-set)\s*\(/i.test(ref)) {
        let style = ref
        for (const { start, end, reference } of cssUrlReferences(ref, true).reverse()) {
          if (!reference) continue
          if (!local(reference)) { sources.noteExternal(reference); continue }
          style = style.slice(0, start) + 'url(' + JSON.stringify(sources.assetUrl(owner, reference)) + ')' + style.slice(end)
        }
        replacement = 'style="' + escapeHtml(style) + '"'
      } else if (sources && ref && !local(ref)) {
        if (a.name === 'src' && /^(?:script|img|audio|source|video|iframe|track|embed)$/.test(name!) ||
          a.name === 'poster' || name === 'object' && a.name === 'data' ||
          name === 'image' && (a.name === 'href' || a.name === 'xlink:href') ||
          name === 'link' && a.name === 'href' && /\b(?:stylesheet|preload|modulepreload|icon)\b/i.test(attr('rel')))
          sources.noteExternal(ref)
      } else if (sources && ref && local(ref)) {
        const sheet = name === 'link' && a.name === 'href' && attr('rel').toLowerCase() === 'stylesheet'
        if (name === 'a' && a.name === 'href' &&
          !attributes.some(item => ['download', 'data-jump', 'data-camera', 'data-state'].includes(item.name))) {
          replacement = sources.pageLink(owner, ref, ancestors.at(-1))
        } else if (a.name === 'src' && js || sheet) {
          const path = sources.path(owner, ref)
          if (sheet ? !/\.css$/i.test(path) : !/\.[cm]?[jt]sx?$/i.test(path)) throw new Error('网页代码文件类型错误 ' + path)
          let bundled: string
          if (sheet) bundled = await sources.stylesheet(sources.text(path), path)
          else if (type === 'module') bundled = scripts!.code.get(i)!
          else {
            let code = sources.scriptResources(classic.get(i) ?? sources.text(path), document)
            if (readsCurrentScript) {
              const page = owner.replace(/^web\/[^/]+\//, '')
              const directory = page.slice(0, Math.max(0, page.lastIndexOf('/')))
              code = classicScriptUrl(code, classicScriptPath(directory, ref), a.decodedValue)
            }
            bundled = await minify(code)
          }
          const uri = 'data:text/' + (sheet ? 'css' : 'javascript') + ';charset=utf-8,' + encodeURIComponent(bundled)
          replacement = a.name + '="' + escapeHtml(uri) + '"'
        } else if (name === 'iframe' && a.name === 'src' && /\.html?(?:[?#]|$)/i.test(ref)) {
          const path = sources.path(owner, ref)
          if (ancestors.includes(path)) throw new Error('嵌套网页循环引用 ' + path)
          const nested = await compileHtml(sources.text(path), path, sources, '', [...ancestors, path], '', diagnostics)
          replacement = 'srcdoc="' + escapeHtml(nested) + '"'
        } else if (a.name === 'poster' || a.name === 'src' && ['img', 'source', 'audio', 'video', 'track'].includes(name!) ||
          name === 'image' && (a.name === 'href' || a.name === 'xlink:href')) {
          // A desktop preview can serve large rasters directly. Keep canvas
          // readback working even in the editor's opaque sandbox.
          const imageUrl = name === 'img' && !attr('srcset') && attr('crossorigin').toLowerCase() !== 'use-credentials'
            ? sources.preview?.imageUrl : undefined
          const url = sources.assetUrl(owner, ref, imageUrl)
          const cors = imageUrl && !url.startsWith('data:') && !attributes.some(a => a.name === 'crossorigin')
          replacement = (cors ? 'crossorigin="anonymous" ' : '') + a.name + '="' + escapeHtml(url) + '"'
        }
      }
      if (replacement !== undefined) {
        // The scanner's span covers the name only. Include the assignment,
        // value and closing quote so the author source cannot trail a new URL.
        const end = a.valueSpan ? a.valueSpan.end + (a.quote && html[a.valueSpan.end] === a.quote ? 1 : 0) : a.span.end
        tag = tag.slice(0, a.span.start - span.start) + replacement + tag.slice(end - span.start)
      }
    }
    // A script may move identical images after parsing. Only the editing
    // preview needs to retain which image in the original source was moved.
    if (name === 'img' && sources?.markTextOrigins)
      tag = tag.replace(/^<img/i, match => match + ' data-guoling-source-image="' + imageIndex++ + '"')
    output += tag
    if ((js || css) && tokens[i + 1]?.kind === 'raw-text') {
      const raw = classic.get(i) ?? slice(i + 1)
      i++
      const code = sources && js && !scripts?.code.has(i - 1) ? sources.scriptResources(raw, document, type === 'module' ? owner : undefined) : raw
      // The local sheet carries per-view conditions next to each rule.
      // A CSS minifier discards those comments and changes the source that
      // a subsequent hot edit must match. Its writer never emits asset URLs.
      if (css && attr('id') === 'gl-live-style' && code.startsWith('@layer gl-live{')) {
        output += code
        continue
      }
      // Leave unfinished inline drafts editable even if they cannot yet run.
      output += sources && css ? await sources.stylesheet(code, owner) :
        scripts?.code.has(i - 1) ? scripts.code.get(i - 1)! :
        (sources?.preview || sources?.markTextOrigins) && type === 'module' ? code :
        sources?.preview || sources?.markTextOrigins ? await lowerClassicSource(code, false).catch(() => code) :
        await minify(code, css ? 'css' : 'js')
    }
  }
  return readerOnly(output + setup)
}
