import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ComponentCompilationInput } from '../../../core/components/compilation/types'
import { buildPublishedCourseV3 } from '../../../core/publish/componentPlatform'
import { buildCompiledSingleHtml } from '../../../core/publish/componentPlatform/buildSingleHtml'
import { base64ToBytes, bytesToBase64 } from '../../../shared/base64'
import { createResourceContentIndex, type ResourceContent } from '../../../shared/resourceContent'
import { applyPageDraftStyle } from '../../../shared/html/pageDraftStyle'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import type { CompiledCoursePlayback } from '../../../core/publish/componentPlatform/compiledContract'
import { loadCompiledPlayerBundle } from '../loadCompiledPlayerBundle'
import {compileCoursePlayback} from '../../../core/publish/componentPlatform/compileCoursePlayback'
import {renderCompiledBuiltin} from './renderCompiledBuiltin'
import {beginDeliveryImageEncoding} from './encodeDeliveryImage'
import {beginDeliveryVideoEncoding} from './encodeDeliveryVideo'
import { shouldStoreMedia } from '../../../shared/zipMedia'
import { zipSync, strToU8, type Zippable } from 'fflate'
import type { SingleHtmlExportMode } from '../course/coursePackagePreflight'
import { prepareBundledFontEmbedding, resolveEmbeddedBundledFonts, bundledFontDataUrlCss, bundledFontRelativeUrlCss,
  bundledFontPackageFiles, bundledFontNoticeHtmlComment, bundledFontNoticeMarkdown, unavailableEmbeddedBundledFontFamilies } from '../bundledFontEmbedding'

export type ComponentCompilePort = (input: ComponentCompilationInput, signal?: AbortSignal, onProgress?: () => void) => ReturnType<import('../../../core/components/compilation/InMemoryComponentCompilation').InMemoryComponentCompilation['compile']>
type DeliveryImageDemands = import('../../../core/publish/componentPlatform').ComponentPublishOptions['imageDemands']

const fontDiagnostics = (payload: unknown, fonts: ReturnType<typeof resolveEmbeddedBundledFonts>) => unavailableEmbeddedBundledFontFamilies(payload, fonts)
  .map(family => ({ code: 'bundled-font-unavailable', severity: 'warning' as const, path: ['fonts', family],
    message: `内置字体 ${family} 的实际字节未能读取；内容继续交付，该字体将使用本机后备，离线排版可能不同。` }))

/** Export from the captured Session snapshot; rendering never reads the live author store. */
export async function buildComponentPublished(snapshot: DocumentSnapshot, compile: ComponentCompilePort, assetUrl?: import('../../../core/publish/componentPlatform').ComponentPublishOptions['assetUrl'], singleHtmlMode: SingleHtmlExportMode = 'offline-portable', signal?: AbortSignal, onProgress?: () => void,imageDelivery=false,imageDemands?: DeliveryImageDemands) {
  signal?.throwIfAborted()
  if (snapshot.model.kind !== 'course-v10') throw new Error('此导出入口只支持果铃作品工程')
  const model = snapshot.model
  const images = imageDelivery ? beginDeliveryImageEncoding(document, snapshot) : undefined
  const videos = imageDelivery ? beginDeliveryVideoEncoding(signal) : undefined
  let success = false
  try {
    const result = await buildPublishedCourseV3({ project: model.project, assetBytes: model.resources.assets, componentFiles: model.resources.components }, {
      compilation: { compile }, assetUrl, singleHtmlMode, signal, onProgress, imageDemands,
      ...(images ? { deliveryAsset: async (asset, bytes, demand) =>
        await images.encode(asset, bytes, signal, demand) ?? await videos!.encode(asset, bytes) } : {}),
    })
    success = true
    return result
  } finally { images?.finish(success) }
}

export async function buildComponentHtml(snapshot: DocumentSnapshot, compile: ComponentCompilePort, mode: SingleHtmlExportMode = 'offline-portable', signal?: AbortSignal, onProgress?: () => void,imageDemands?: DeliveryImageDemands) {
  const result = await buildComponentPublished(snapshot, compile, undefined, mode, signal, onProgress,true,imageDemands)
  signal?.throwIfAborted()
  await prepareBundledFontEmbedding(result.payload)
  signal?.throwIfAborted()
  const fonts = resolveEmbeddedBundledFonts(result.payload)
  const compiled=await compileCoursePlayback(result.payload,{document,signal,renderBuiltin:(instance,key,project)=>renderCompiledBuiltin(instance,key,project,document)})
  const plainHtml = buildCompiledSingleHtml(compiled, loadCompiledPlayerBundle(), { fontFaceCssElementId: fonts.length ? 'course-fonts' : undefined })
  const html = fonts.length ? plainHtml
    .replace('</head>', `<style id="course-fonts">${bundledFontDataUrlCss(fonts)}</style>${bundledFontNoticeHtmlComment(fonts)}</head>`) : plainHtml
  const diagnostics = [...result.diagnostics,...compiled.diagnostics.map(issue=>({...issue,severity:'warning' as const,path:issue.instanceId?['instances',issue.instanceId]:['compilation']})), ...fontDiagnostics(result.payload, fonts)]
  return { html, payload: result.payload,compiled,
    diagnostics, warnings: diagnostics.map(value => value.message), offlinePrepared: result.offlineComplete && !diagnostics.some(value => value.code === 'bundled-font-unavailable')&&!compiled.diagnostics.length }
}

/** Save the same P0 into a package; actual resource bytes are separate ZIP entries. */
function packageAssetWriter(files: Zippable) {
  const addresses = new Map<string, string>()
  return (stored: ResourceContent, mimeType = 'application/octet-stream', sourceName = '') => {
    const mime = mimeType.toLowerCase().split(';', 1)[0]!, key = `${stored.sha256}:${mime}`
    let filename = addresses.get(key)
    if (!filename) {
      const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/webm': 'webm', 'text/css': 'css', 'text/javascript': 'js', 'application/javascript': 'js' } as Record<string, string>)[mime]
        ?? /\.([a-zA-Z0-9]+)$/.exec(sourceName)?.[1]?.toLowerCase() ?? 'bin'
      // MIME participates only in the transport address. Logical IDs still
      // share the same content bytes, without serving CSS/JS as the wrong type.
      filename = `assets/${stored.sha256}.${mime.replace(/[^a-z0-9]/g, '_')}.${extension}`
      const store = mime === 'font/woff2' || /^(image|audio|video)\//.test(mime) && shouldStoreMedia(stored.bytes)
      files[filename] = store ? [stored.bytes, { level: 0 }] : stored.bytes
      addresses.set(key, filename)
    }
    return filename
  }
}

type DeliveryFonts = ReturnType<typeof resolveEmbeddedBundledFonts>

function addPackageFonts(files: Zippable, fonts: DeliveryFonts) {
  // WOFF2 data already uses Brotli compression. Keep text and fallback scripts compressed.
  for (const [name, bytes] of Object.entries(bundledFontPackageFiles(fonts, 'fonts'))) {
    files[name] = name.endsWith('.woff2') ? [bytes, { level: 0 }] : bytes
  }
  if (fonts.length) files['THIRD_PARTY_NOTICES.md'] = strToU8(bundledFontNoticeMarkdown(fonts, 'fonts'))
}

/** The standalone document owns its fonts. Keep metadata ahead of the
 * embedded faces and let the author's own CSS follow them as in playback. */
export async function nativeWebFonts(html: string, packaged: boolean) {
  const payload = { html }
  await prepareBundledFontEmbedding(payload)
  const fonts = resolveEmbeddedBundledFonts(payload)
  const css = packaged ? bundledFontRelativeUrlCss(fonts, 'fonts') : bundledFontDataUrlCss(fonts)
  const notice = packaged ? '' : bundledFontNoticeHtmlComment(fonts)
  return { html: applyPageDraftStyle(html, css) + notice, fonts, diagnostics: fontDiagnostics(payload, fonts) }
}

/** Use relative URLs only for bound media in passive markup. JS and data
 * retain the portable form, including fetch() on file:// and module URLs. */
export function buildNativeWebPackage(source: string, urls: ReadonlyMap<string, string>, fonts: DeliveryFonts) {
  const files: Zippable = {}
  addPackageFonts(files, fonts)
  if (urls.size) {
    const bound = new Set(urls.values()), content = createResourceContentIndex(), store = packageAssetWriter(files)
    const media = mediaProjection((url, mime, bytes) => store(content.add(bytes), mime), bound)
    source = media.html(source)
  }
  files['index.html'] = strToU8(source)
  return zipSync(files)
}

export async function buildComponentWebPackage(snapshot: DocumentSnapshot, compile: ComponentCompilePort, signal?: AbortSignal, onProgress?: () => void,imageDemands?: DeliveryImageDemands) {
  const files: Zippable = {}
  const content = createResourceContentIndex(), preparedAssets: Record<string, string> = {}, preparedContent: Record<string, string> = {}
  const store = packageAssetWriter(files)
  const writeAsset = (id: string, stored: ResourceContent, mimeType?: string, sourceName?: string) => {
    const filename = store(stored, mimeType, sourceName)
    preparedAssets[id] = stored.sha256
    preparedContent[stored.sha256] ??= bytesToBase64(stored.bytes)
    return filename
  }
  const result = await buildComponentPublished(snapshot, compile, (asset, bytes) => {
    signal?.throwIfAborted()
    return writeAsset(asset.id, content.add(bytes), asset.mimeType, asset.filename ?? asset.path)
  }, undefined, signal, onProgress,true,imageDemands)
  signal?.throwIfAborted()
  await prepareBundledFontEmbedding(result.payload)
  signal?.throwIfAborted()
  const fonts = resolveEmbeddedBundledFonts(result.payload)
  addPackageFonts(files, fonts)
  const compiled=await compileCoursePlayback(result.payload,{document,signal,renderBuiltin:(instance,key,project)=>renderCompiledBuiltin(instance,key,project,document)})
  externalizeCompiledMedia(compiled, (_url, mimeType, bytes) => {
    signal?.throwIfAborted()
    const stored = content.add(bytes)
    let id = `delivery-${stored.sha256}`
    let suffix = 0
    while (compiled.course.assets[id]) id = `delivery-${stored.sha256}-${++suffix}`
    compiled.course.assets[id] = { id, mimeType, url: writeAsset(id, stored, mimeType) }
    return `cw-delivery:${encodeURIComponent(id)}`
  })
  // Classic scripts work beside file:// documents, where fetch cannot read
  // package files. HTTP never loads this fallback. Each binary is encoded and
  // decoded once even when several logical IDs refer to it.
  const preparedAssetScriptUrl = Object.keys(preparedAssets).length ? './course-assets.js' : undefined
  if (preparedAssetScriptUrl) files['course-assets.js'] = strToU8(`(function(){var content=${JSON.stringify(preparedContent)},ids=${JSON.stringify(preparedAssets).replace(/</g, '\\u003c')},cache={},assets={};function decode(hash){if(cache[hash])return cache[hash];if(typeof Uint8Array.fromBase64==='function')return cache[hash]=Uint8Array.fromBase64(content[hash]);var binary=atob(content[hash]),bytes=new Uint8Array(binary.length);for(var index=0;index<binary.length;index++)bytes[index]=binary.charCodeAt(index);return cache[hash]=bytes;}Object.keys(ids).forEach(function(id){Object.defineProperty(assets,id,{enumerable:true,get:function(){return decode(ids[id]);}});});window.CoursewarePreparedAssetBytes=assets;})();`)
  // Opaque content documents cannot fetch host fonts on an ordinary static
  // server without CORS. Keep their existing portable face CSS in one cacheable
  // classic script, separate from the file:// asset fallback and main HTML.
  const preparedFontScriptUrl = fonts.length ? './course-fonts.js' : undefined
  if (preparedFontScriptUrl) files['course-fonts.js'] = strToU8(`window.CoursewarePreparedFontFaceCss=${JSON.stringify(bundledFontDataUrlCss(fonts)).replace(/</g, '\\u003c')};`)
  const html = buildCompiledSingleHtml(compiled, loadCompiledPlayerBundle(), { preparedAssetScriptUrl, preparedFontScriptUrl, fontFaceCssElementId: fonts.length ? 'course-fonts' : undefined })
  files['index.html'] = strToU8(fonts.length ? html
    .replace('</head>', `<style id="course-fonts">${bundledFontRelativeUrlCss(fonts, 'fonts')}</style></head>`) : html)
  const diagnostics = [...result.diagnostics,...compiled.diagnostics.map(issue=>({...issue,severity:'warning' as const,path:issue.instanceId?['instances',issue.instanceId]:['compilation']})), ...fontDiagnostics(result.payload, fonts)]
  return { bytes: zipSync(files), diagnostics, warnings: diagnostics.map(value => value.message), offlinePrepared: result.offlineComplete && !diagnostics.some(value => value.code === 'bundled-font-unavailable')&&!compiled.diagnostics.length }
}

/** Compiled passive markup has real URL consumers. Externalize those carriers,
 * while keeping authored script/data literals intact (they may inspect a data URI).
 * Runtime's existing delivery tokens resolve in the consuming iframe's realm. */
type RegisterMedia = (url: string, mimeType: string, bytes: Uint8Array) => string
function mediaProjection(register: RegisterMedia, bound?: ReadonlySet<string>) {
  const urls = new Map<string, string>()
  const resource = (reference: string): string | undefined => {
    // A fragment selects a view in the media. Split before decoding so %23
    // inside the resource (for example an SVG fill color) stays in its bytes.
    const hash = reference.indexOf('#')
    const url = hash < 0 ? reference : reference.slice(0, hash)
    const fragment = hash < 0 ? '' : reference.slice(hash)
    if (bound && !bound.has(url)) return
    const cached = urls.get(url)
    if (cached) return cached + fragment
    const match = /^data:((?:image|audio|video|font)\/[^;,]+|application\/(?:font-woff|vnd\.ms-fontobject))(;[^,]*)?,([\s\S]*)$/i.exec(url)
    if (!match) return
    let bytes: Uint8Array
    try {
      bytes = /;base64(?:;|$)/i.test(match[2] ?? '') ? base64ToBytes(match[3]!) : new TextEncoder().encode(decodeURIComponent(match[3]!))
    } catch { return undefined }
    const projected = register(url, match[1]!.toLowerCase(), bytes)
    urls.set(url, projected); return projected + fragment
  }
  const css = (source: string) => source.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi, (all, double, single, bare) => {
    const projected = resource(double ?? single ?? bare)
    return projected ? `url("${projected}")` : all
  })
  const escape = (value: string, quote: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(quote === "'" ? /'/g : /"/g, quote === "'" ? '&#39;' : '&quot;')
  const html = (source: string): string => {
    const edits: Array<{ start: number; end: number; text: string }> = []
    const { tokens } = scanHtmlSource(source)
    // A document base can redirect relative paths outside the package.
    if (bound && tokens.some(token => token.name === 'base' && token.attributes?.some(a => a.name === 'href'))) return source
    for (const token of tokens) {
      if (token.kind === 'raw-text' && token.rawKind === 'style') {
        const original = source.slice(token.span.start, token.span.end), next = css(original)
        if (next !== original) edits.push({ ...token.span, text: next })
      }
      for (const attribute of token.attributes ?? []) {
        if (!attribute.valueSpan || attribute.decodedValue === undefined) continue
        const original = attribute.decodedValue
        const next = attribute.name === 'style' ? css(original) : attribute.name === 'srcdoc' ? html(original)
          : attribute.name === 'srcset' ? mapSrcsetUrls(original, resource)
          : ['src', 'poster', 'href', 'xlink:href', 'data'].includes(attribute.name) ? resource(original) ?? original : original
        if (next !== original) edits.push({ ...attribute.valueSpan, text: attribute.quote ? escape(next, attribute.quote) : `"${escape(next, '"')}"` })
      }
    }
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end)
    return source
  }
  return { html, css }
}

function externalizeCompiledMedia(artifact: CompiledCoursePlayback, register: RegisterMedia) {
  const { html, css } = mediaProjection(register)
  artifact.html = html(artifact.html)
  for (const views of Object.values(artifact.staticViews)) for (const view of views) view.html = html(view.html)
  for (const [key, source] of Object.entries(artifact.sourceStyles)) artifact.sourceStyles[key] = css(source)
  for (const programs of Object.values(artifact.webPrograms)) for (const { program } of programs) {
    program.html = html(program.html); program.css = css(program.css)
    if (program.declarations) program.declarations = program.declarations.map(css)
    for (const data of [program.semanticData?.data, program.nativeData]) if (data) { data.html = html(data.html); if (data.css) data.css = css(data.css) }
    if (program.semanticData?.declarations) program.semanticData.declarations = program.semanticData.declarations.map(css)
  }
  for (const [key, source] of Object.entries(artifact.nativeSources ?? {})) artifact.nativeSources![key] = { ...source, css: css(source.css) }
}
