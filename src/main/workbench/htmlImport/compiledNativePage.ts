import { cssUrlReferences } from '../../../shared/composition/projectReferences'
import { fileResourceMime, originalImageExtensions } from '../../../shared/document/fileResourceMime'
import { escapeHtmlAttribute } from '../../../shared/html/htmlSourceEscaping'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { compiledPassiveAsset } from '../htmlPreview/compiledHtmlPreviewAssets'
import { captureHtmlClosure } from './readHtmlClosure'
import { singleNativeSource } from './singleNativeSource'

// Map authored URL positions only. An alias used as script data, an unknown
// binding, or a missing sibling leaves the entire original intact.
function originalUrls(source: string, paths: Map<string, string>) {
  const edits: { start: number; end: number; text: string }[] = []
  function css(value: string) {
    for (const { reference, start, end } of cssUrlReferences(value).reverse()) {
      const path = paths.get(reference)
      if (path) value = value.slice(0, start) + 'url("' + path + '")' + value.slice(end)
    }
    return value
  }
  const { tokens } = scanHtmlSource(source)
  for (const token of tokens) {
    if (token.rawKind === 'style') {
      const value = source.slice(token.span.start, token.span.end)
      if (value.includes('cw-resource:')) edits.push({ ...token.span, text: css(value) })
    }
    for (const a of token.attributes ?? []) {
      const value = a.decodedValue
      if (!a.valueSpan || !value?.includes('cw-resource:')) continue
      const next = a.name === 'style' ? css(value) : a.name === 'srcset' ? mapSrcsetUrls(value, url => paths.get(url))
        : /^(src|poster|href|xlink:href)$/.test(a.name) ? paths.get(value) : undefined
      if (next) edits.push({ ...a.valueSpan, text: escapeHtmlAttribute(next, a.quote) })
    }
  }
  for (const { start, end, text } of edits.reverse()) source = source.slice(0, start) + text + source.slice(end)
  if (!source.includes('cw-resource:')) return source
}

const extensions = [...originalImageExtensions, 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'woff', 'woff2', 'ttf', 'otf']

export async function compiledNativePage(source: string) {
  const entry = singleNativeSource(source)
  if (!entry) return
  const { native, course, references, designSize } = entry
  const paths = new Map<string, string>(), siblings = new Map<string, Uint8Array>(), byId = new Map<string, string>()
  for (const [alias, id] of Object.entries(references)) {
    const asset = course.assets[id]
    if (!alias.startsWith('cw-resource:') || !asset?.url) return
    let path = byId.get(id)
    if (!path) {
      const value = compiledPassiveAsset(asset.url)
      const mime = value?.contentType.split(';')[0]?.toLowerCase()
      const extension = extensions.find(ext => fileResourceMime('file.' + ext) === mime)
      if (!value || !extension || (asset.mimeType && asset.mimeType.toLowerCase() !== mime) || !value.bytes.length
        || (asset.byteLength !== undefined && asset.byteLength !== value.bytes.length)) return
      path = 'assets/resource-' + (siblings.size + 1) + '.' + extension
      byId.set(id, path)
      siblings.set(path, value.bytes)
    }
    paths.set(alias, path)
  }
  if (byId.size !== Object.keys(course.assets).length) return
  const html = originalUrls(native.html, paths)
  if (!html) return
  // Use only the in-memory table. Never resolve a container entry against the
  // user's filesystem or download a missing dependency.
  const closure = await captureHtmlClosure({ html, siblingFiles: siblings, portableData: true }).catch(() => undefined)
  if (!closure || closure.remoteReferences.length || closure.siblingFiles.size !== siblings.size
    || closure.diagnostics.some(d => d.level === 'error' || d.code === 'missing-relative-resource')) return
  return { html, siblings, designSize, diagnostics: closure.diagnostics }
}
