import { tokenizer } from 'acorn'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { escapeHtmlAttribute } from '../../../shared/html/htmlSourceEscaping'
import { baseAttribute, localReference } from '../../../shared/html/v2/glxLocalReference'
import { portablePrograms } from '../../../shared/html/modules/portablePrograms'
import { compileDelivery } from '../../../core/delivery'
import { minify } from '../../../core/delivery/html'
import type { ArtifactGroupInput } from '../../../core/tools/artifactGroup'
import { compileHtmlModules } from './compileHtmlModules'
import { packageHtmlModules } from './packagedModules'
import type { HtmlDocumentExportRequest } from '../../../shared/workbench/htmlDocumentExport'
import { ToolError } from '../../../core/tools/ToolError'
import { UserFacingError } from '../../../shared/errors'
import { HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer } from '../../../shared/html/htmlAuthoringRecords'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { checkGlxReader } from '../delivery/GlxReaderCheck'
import { extractHtmlResources } from '../../../core/htmlImport/extractHtmlResources'
import { relocateAuthorImages } from './authorImages'
import { compressPortableImage } from '../images/imageTranscode'
import { hasMaterialFilePlaceholder, hasMaterialPlaceholder, materialScriptGlobals } from '../images/imageResultSources'
import type { ExtractHtmlResourcesResult } from '../../../core/htmlImport/types'

type OfflineDocument = { sourcePath?: string; filename: string; text: string; closure: ExtractHtmlResourcesResult & { siblingFiles?: ReadonlyMap<string, Uint8Array> } }

function unavailable(reason: string, offline: boolean) {
  return offline
    ? new UserFacingError('未能导出离线网页', '下列内容无法打包到单个 HTML 文件中。' + reason, '请补齐缺少的文件，或将外部资源和数据内嵌到网页中。')
    : new ToolError('workflow-product-contract', '未能把本地依赖打包为单文件 HTML，未写入交付文件，封存候选仍可读取。' + reason)
}

// Video rendering tolerates optional missing assets. The same assembled page
// must still satisfy offline delivery when also used by a standalone player.
export function checkPortableResources(closure: ExtractHtmlResourcesResult, videoWarnings?: string[], offline = true) {
  const missing = closure.diagnostics.filter(issue => ['missing-relative-resource', 'missing-relative-directory',
    'unmanaged-relative-resource', 'unsupported-css-import', 'recursive-html-document', 'unresolved-project-resource',
    'css-import-cycle', 'conflicting-js-rewrite', 'script-rewrite'].includes(issue.code)
    || issue.code === 'unsupported-script-source' && issue.reference && !/^data:/i.test(issue.reference)
    || offline && (issue.level === 'error' || ['remote-script', 'unsupported-network-sink', 'resource-read'].includes(issue.code)
      || issue.code === 'unresolved-module-reference' && issue.reference && !/^data:/i.test(issue.reference)))
  const problems = new Set(missing.map(issue => issue.code === 'unsupported-network-sink'
    ? '脚本需要在运行时请求数据或加载外部程序' : issue.reference ?? issue.message))
  if (offline) for (const resource of closure.remoteReferences) problems.add(resource.url)
  if (!problems.size) return
  if (videoWarnings) videoWarnings.push('视频可能缺少以下资源：' + [...problems].slice(0, 5).map(item => item.slice(0, 120)).join('、'))
  else throw unavailable([...problems].join('、'), offline)
}

export function portableHtmlWarnings(closure: ExtractHtmlResourcesResult): string[] {
  const details = new Set<string>()
  for (const issue of closure.diagnostics) {
    if (!['unsupported-dynamic-url-sink', 'unsupported-framework-resource-input',
      'dynamic-html-preserved', 'unresolved-module-reference', 'unsupported-html-capability'].includes(issue.code)) continue
    // Keep the specific operation once, without repeating the scanner's explanation for every occurrence.
    const detail = issue.code === 'unsupported-html-capability' ? issue.message : issue.message.split('；', 1)[0]
    details.add(detail.length > 96 ? detail.slice(0, 95) + '…' : detail)
  }
  if (!details.size) return []
  const sample = [...details].slice(0, 3).join('、')
  return [`${sample}${details.size > 3 ? '等' + details.size + ' 类情况' : ''}。请断网打开导出的文件确认。`]
}

// Some callers supply the result of extractHtmlResources directly. If a
// new import map requires another parse, keep those captured media too.
function retainedFiles(closure: ExtractHtmlResourcesResult) {
  const files = new Map<string, Uint8Array>()
  for (const [key, code] of Object.entries(closure.modules ?? {})) files.set(key, Buffer.from(code))
  for (const resource of closure.resources) for (const origin of resource.origins)
    if (origin.path) files.set(origin.path, resource.bytes)
  return files
}

// Relative files come only from the capture. An authorized entry path also
// selects the project's installed npm packages, never a sibling from disk.
export async function preparePortableSource(group: ArtifactGroupInput | OfflineDocument) {
  const offline = 'closure' in group
  if (group.text === undefined) throw unavailable('HTML 入口无法解码。', offline)
  const siblings = offline ? group.closure.siblingFiles : group.siblingFiles
  const text = await packageHtmlModules(group.text, undefined, offline ? group.sourcePath : undefined, {
    readModule: async path => {
      const bytes = siblings?.get(path)
      return bytes ? new TextDecoder().decode(bytes) : offline ? group.closure.modules?.[path] : undefined
    },
  })
  const closure = offline && text === group.text ? group.closure
    : extractHtmlResources({ html: text, siblingFiles: siblings ?? (offline ? retainedFiles(group.closure) : undefined), portableData: true })
  const unresolved = closure.diagnostics.find(issue => issue.code === 'unresolved-module-reference' && issue.reference
    && !/^(?:[a-z][\w+.-]*:|[./])/i.test(issue.reference))
  if (unresolved) throw unavailable('未解析模块 ' + unresolved.reference, offline)
  return { text, siblings, closure }
}

export async function preparePortableHtml(group: ArtifactGroupInput | OfflineDocument, warnings: string[] = [],
  options: Pick<HtmlDocumentExportRequest, 'readerProfile'> & { signal?: AbortSignal; video?: boolean } = {}): Promise<Uint8Array> {
  const offline = 'closure' in group
  const error = (reason: string) => unavailable(reason, offline)
  const { text, siblings, closure } = await preparePortableSource(group)
  if (offline && !options.video) warnings.push(...portableHtmlWarnings(closure))
  const globals = materialScriptGlobals(siblings ? text : closure.html, siblings, closure.localReferences)
  if (hasMaterialPlaceholder(text, 'html', globals) || !siblings && hasMaterialPlaceholder(closure.html, 'html', globals)
    || closure.localReferences.some(name => {
      const bytes = siblings?.get(name)
      return bytes && hasMaterialFilePlaceholder(name, bytes, globals)
    }) || [closure.modules, ...Object.values(closure.moduleOverrides ?? {})].some(files =>
      files && Object.entries(files).some(([name, code]) =>
        !/\.(?:csv|json)$/i.test(name) && hasMaterialPlaceholder(code, /\.css$/i.test(name) ? 'css' : 'module', globals))))
    throw error('图片占位符尚未装配。')
  checkPortableResources(closure, options.video ? warnings : undefined, offline)
  // Only reader copies are compiled. Sealed workflow groups retain their original identity.
  const profile = options.readerProfile
  const reader = offline && profile !== 'uncompressed'
  const finish = async (html: string) => {
    // The reader may be renamed. A base pointing to the entry itself must
    // follow it, while a base naming another page still owns relative links.
    if (/<base\b/i.test(html)) {
      const base = baseAttribute(scanHtmlSource(html).tokens)
      if (base?.decodedValue && localReference(group.filename, base.decodedValue) === group.filename) {
        const suffix = base.decodedValue.replace(/^[^?#]*/, '')
        html = html.slice(0, base.span.start) + 'href="' + escapeHtmlAttribute(suffix, '"') + '"' + html.slice(base.span.end)
      }
    }
    if (!reader) {
      if (html.includes(HTML_AUTHORING_DATA_ID) && Object.keys(readHtmlAuthoringRecords(html)).length)
        warnings.push('旧手改记录仍在文件中，未转写到正文的内容不会在独立网页中显示。')
      return encodePortableHtml(html)
    }
    const result = await compileDelivery(html, {
      profile,
      selfCheck: reader => checkGlxReader(reader, { signal: options.signal }),
    })
    warnings.push(...result.diagnostics)
    return encodePortableHtml(result.html)
  }
  const resources = reader ? await Promise.all(closure.resources.map(async resource => ({
    ...resource, ...await compressPortableImage(resource.bytes, resource.mediaType),
  }))) : closure.resources
  // Inline data URLs have no local path but may still need the smaller reader copy.
  if (!closure.localReferences.length && !resources.some((r, i) => r.origins?.length > 1 || r.bytes !== closure.resources[i].bytes))
    return offline || text !== group.text ? finish(refreshHtmlAuthoringConsumer(text)) : group.bytes
  const media = embedHtmlMedia(text, closure, warnings, offline, resources, true)
  const embedModules = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([key, code]) =>
    [key, /\.css$/i.test(key) ? media.embed(code) : /\.(?:csv|json)$/i.test(key) ? code : media.embedScript(code)]))
  const overrides = closure.moduleOverrides && Object.fromEntries(Object.entries(closure.moduleOverrides)
    .map(([documentPath, files]) => [documentPath, embedModules(files)]))
  const modules = closure.modules && embedModules(closure.modules)
  return finish(await portablePrograms(media.page, modules,
    async input => {
      const result = await compileHtmlModules(reader ? { ...input, options: { ...input.options, minify: true } } : input)
      if (result.status === 'ready') {
        for (const issue of result.artifact.diagnostics) {
          const message = issue.file ? issue.file + '：' + issue.message : issue.message
          if (issue.severity === 'error') throw error(message)
          warnings.push(message)
        }
      }
      return result
    },
    error, reader ? minify : undefined, overrides, closure.classicImports))
}

/** Image-only author edits share the resource substitution, without invoking
 * offline module compilation or requiring unrelated dependencies to exist. */
export function embedHtmlMedia(source: string, closure: ExtractHtmlResourcesResult, warnings: string[] = [], offline = false,
  resources = closure.resources, portable = false) {
  // Author bindings below still resolve against the original captured bytes.
  const media = new Map(resources.map(resource =>
    [resource.key, 'data:' + resource.mediaType + ';base64,' + Buffer.from(resource.bytes).toString('base64')]))
  const embed = (text: string) => text.replace(/cw-resource(:|%3A)([a-f0-9]{64})/gi, (raw, colon: string, key: string) => {
    const url = media.get(key.toLowerCase())
    return url ? colon === ':' ? url : encodeURIComponent(url) : raw
  })
  let htmlSource = closure.html
  if (source.includes(HTML_AUTHORING_DATA_ID)) {
    const records = readHtmlAuthoringRecords(source)
    const handled = relocateAuthorImages(source, records, closure, message => warnings.push(message))
    if (handled.size) htmlSource = patchHtmlAuthoringRecords(htmlSource, records)
    else if (offline) htmlSource = refreshHtmlAuthoringConsumer(htmlSource)
  }
  // Detect CSP policies that block inline scripts (e.g. script-src 'none') so
  // script-based media deduplication never strips real inline data URLs.
  const blocksInlineScript = (() => {
    if (!/content-security-policy/i.test(htmlSource)) return false
    for (const token of scanHtmlSource(htmlSource).tokens) {
      if (token.kind !== 'start-tag' || token.name !== 'meta') continue
      const equiv = token.attributes?.find(a => a.name === 'http-equiv')?.decodedValue?.trim().toLowerCase()
      if (equiv !== 'content-security-policy') continue
      const content = token.attributes?.find(a => a.name === 'content')?.decodedValue ?? ''
      const directives = new Map<string, string>()
      for (const part of content.split(';')) {
        const trimmed = part.trim()
        if (!trimmed) continue
        const [name, ...rest] = trimmed.split(/\s+/)
        if (name) directives.set(name.toLowerCase(), rest.join(' ').toLowerCase())
      }
      const policy = directives.get('script-src-elem') ?? directives.get('script-src') ?? directives.get('default-src')
      if (policy !== undefined && !policy.includes("'unsafe-inline'")) return true
    }
    return false
  })()
  // Keep the author copy untouched. A reader stores shared URLs in static
  // CSS so styles work before scripting. Parser-blocking setters run at the
  // element's own position, before even a following classic script or film().
  const shared = new Map<string, string>()
  if (portable && !blocksInlineScript) for (const resource of resources) {
    if ((resource.origins?.length ?? 0) < 2 || !/^(image|audio|video)\//.test(resource.mediaType)) continue
    shared.set(resource.key, 'media-' + resource.key.slice(0, 16))
  }
  const used = new Set<string>()
  const expression = (key: string) => {
    used.add(key)
    return `document.getElementById("${shared.get(key)}").textContent.match(/data:[^"')\\s]+/)[0]`
  }
  const css = (value: string) => embed(value.replace(/url\(\s*(["']?)cw-resource:([a-f0-9]{64})\1\s*\)/gi,
    (raw, _quote, key) => {
      if (!shared.has(key)) return raw
      used.add(key)
      return 'var(--' + shared.get(key) + ')'
    }))
  // Resource tokens are string contents. A matching regular expression or comment
  // is author code and must survive even when that resource is present.
  const embedScript = (code: string) => {
    if (!media.size || !code.includes('cw-resource')) return code
    let result = '', cursor = 0
    try {
      for (const token of tokenizer(code, { ecmaVersion: 'latest', sourceType: 'module' })) {
        if (!['string', 'template', 'invalidTemplate'].includes(token.type.label)) continue
        const raw = code.slice(token.start, token.end)
        if (!raw.includes('cw-resource')) continue
        const key = token.type.label === 'string' && /^cw-resource:([a-f0-9]{64})$/.exec(raw.slice(1, -1))?.[1]
        result += code.slice(cursor, token.start) + (key && shared.has(key) ? expression(key) : embed(raw))
        cursor = token.end
      }
    } catch { return code } // Compilation owns syntax diagnostics.
    return result + code.slice(cursor)
  }
  let page = htmlSource
  if (media.size && htmlSource.includes('cw-resource')) {
    let templates = 0
    page = ''
    for (const token of scanHtmlSource(htmlSource).tokens) {
      let raw = htmlSource.slice(token.span.start, token.span.end)
      if (token.name === 'template') templates += token.kind === 'start-tag' ? 1 : -1
      if (token.rawKind === 'script') { page += embedScript(raw); continue }
      if (token.rawKind === 'style') { page += css(raw); continue }
      let setters = ''
      if (!templates && token.kind === 'start-tag' && raw.includes('cw-resource')) {
        for (const attr of [...token.attributes ?? []].reverse()) {
          if (!attr.valueSpan) continue
          const start = attr.valueSpan.start - token.span.start, end = attr.valueSpan.end - token.span.start
          if (attr.name === 'style') {
            raw = raw.slice(0, start) + css(raw.slice(start, end)) + raw.slice(end)
            continue
          }
          const key = /^cw-resource:([a-f0-9]{64})$/.exec(attr.decodedValue ?? '')?.[1]
          if (!key || !shared.has(key) || !['src', 'poster'].includes(attr.name)
              || !['audio', 'video', 'img', 'source'].includes(token.name!)) continue
          raw = raw.slice(0, attr.span.start - token.span.start) + raw.slice(end + attr.quote.length)
          setters += `if(!e.hasAttribute("${attr.name}"))e.${attr.name}=${expression(key)};`
        }
      }
      page += embed(raw)
      if (setters) {
        const target = token.name === 'audio' || token.name === 'video' ? 'parentElement' : 'previousElementSibling'
        page += `<script>(s=>{const e=s.${target};${setters}s.remove()})(document.currentScript)</script>`
      }
    }
  }
  function withStorage() {
    if (!used.size) return page
    const styles = [...used].map(key => {
      const id = shared.get(key)
      return `<style id="${id}">:root{--${id}:url("${media.get(key)}")}</style>`
    }).join('')
    const at = scanHtmlSource(page).tokens.find(t => !(t.kind === 'doctype' || t.kind === 'comment' || t.kind === 'text' && !page.slice(t.span.start, t.span.end).trim()
      || t.kind === 'start-tag' && ['html', 'head', 'meta', 'base'].includes(t.name!)))?.span.start ?? 0
    return page.slice(0, at) + styles + page.slice(at)
  }
  return { get page() { return withStorage() }, embed: css, embedScript }
}
