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

type OfflineDocument = { filename: string; text: string; closure: ExtractHtmlResourcesResult & { siblingFiles?: ReadonlyMap<string, Uint8Array> } }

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

/** Consume a sealed worker group or Main's already resolved document. Never read disk or network here. */
export async function preparePortableHtml(group: ArtifactGroupInput | OfflineDocument, warnings: string[] = [],
  options: Pick<HtmlDocumentExportRequest, 'readerProfile'> & { signal?: AbortSignal; video?: boolean } = {}): Promise<Uint8Array> {
  const offline = 'closure' in group
  const error = (reason: string) => unavailable(reason, offline)
  if (group.text === undefined) throw error('HTML 入口无法解码。')
  const siblings = offline ? group.closure.siblingFiles : group.siblingFiles
  // Sealed groups can bypass DocumentHostService. Resolve only the built-in
  // film module here, using the same captured dependencies and no disk reads.
  const text = group.text.includes('guoling/film') ? await packageHtmlModules(group.text, undefined, undefined, true) : group.text
  const closure = offline && text === group.text ? group.closure
    : extractHtmlResources({ html: text, siblingFiles: siblings, portableData: true })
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
  if (!closure.localReferences.length && !resources.some((resource, i) => resource.bytes !== closure.resources[i].bytes))
    return offline || text !== group.text ? finish(refreshHtmlAuthoringConsumer(text)) : group.bytes
  const { page, embed, embedScript } = embedHtmlMedia(text, closure, warnings, offline, resources)
  const embedModules = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([key, code]) =>
    [key, /\.css$/i.test(key) ? embed(code) : /\.(?:csv|json)$/i.test(key) ? code : embedScript(code)]))
  const overrides = closure.moduleOverrides && Object.fromEntries(Object.entries(closure.moduleOverrides)
    .map(([documentPath, files]) => [documentPath, embedModules(files)]))
  return finish(await portablePrograms(page, closure.modules && embedModules(closure.modules),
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
  resources = closure.resources) {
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
        result += code.slice(cursor, token.start) + embed(raw)
        cursor = token.end
      }
    } catch { return code } // Compilation owns syntax diagnostics.
    return result + code.slice(cursor)
  }
  let page = htmlSource
  if (media.size && htmlSource.includes('cw-resource')) {
    let cursor = 0
    page = ''
    for (const token of scanHtmlSource(htmlSource).tokens) {
      if (token.rawKind !== 'script') continue
      page += embed(htmlSource.slice(cursor, token.span.start)) + embedScript(htmlSource.slice(token.span.start, token.span.end))
      cursor = token.span.end
    }
    page += embed(htmlSource.slice(cursor))
  }
  return { page, embed, embedScript }
}
