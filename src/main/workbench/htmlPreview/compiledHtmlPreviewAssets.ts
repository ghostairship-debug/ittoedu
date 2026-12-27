import { readCompiledCourse } from '../../../shared/html/nativeFrameSource'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'

export { readCompiledCourse }

export interface CompiledHtmlPreviewAsset {
  readonly contentType: string
  /** Large passive assets are decoded only when the lease serves them. */
  readonly bytes: Uint8Array
}

export interface CompiledHtmlPreviewProjection {
  source: string
  assets: ReadonlyMap<string, CompiledHtmlPreviewAsset>
}

export function compiledPassiveAsset(original: string): CompiledHtmlPreviewAsset | undefined {
  const comma = original.indexOf(',')
  if (!original.startsWith('data:') || comma < 0 || !/;base64$/i.test(original.slice(0, comma))) return
  const contentType = original.slice(5, comma).replace(/;base64$/i, '')
  const mediaType = contentType.split(';', 1)[0]!.toLowerCase()
  if (!/^(?:image|audio|video|font)\//.test(mediaType) && !['application/font-woff', 'application/vnd.ms-fontobject'].includes(mediaType)) return
  const payload = original.slice(comma + 1)
  if (!/^[a-zA-Z0-9+/=\s]*$/.test(payload)) return
  let bytes: Uint8Array | undefined
  return { contentType, get bytes() { return bytes ??= new Uint8Array(Buffer.from(payload, 'base64')) } }
}

/** Offline pages can carry parser-ordered scripts in data URLs. Serve those
 * bodies through the entry's own preview lease, keeping defer/async and the
 * authored source intact. The sandbox still disallows arbitrary data: loads. */
export function projectCompiledHtmlPreviewAssets(source: string,
  assetUrl: (canonicalAssetId: string) => string): CompiledHtmlPreviewProjection {
  const projection = projectCourseAssets(source, assetUrl)
  const scriptUrl = /data:(?:text|application)\/(?:java|ecma)script[;,]/i
  if (!scriptUrl.test(projection.source)) return projection
  const assets = new Map(projection.assets)
  const urls = new Map<string, string>()
  const edits: { start: number; end: number; url: string }[] = []
  function projectScript(ref: string) {
    if (ref.search(scriptUrl) !== 0) return
    let url = urls.get(ref)
    if (!url) {
      const comma = ref.indexOf(',')
      if (comma < 0) return
      let bytes: Uint8Array
      try {
        const payload = decodeURIComponent(ref.slice(comma + 1).split('#', 1)[0]!)
        bytes = /;base64$/i.test(ref.slice(0, comma)) ? Buffer.from(atob(payload), 'binary') : Buffer.from(payload)
      } catch { return }
      let id = 'script-' + urls.size
      while (assets.has(id)) id += '-'
      assets.set(id, { contentType: 'text/javascript; charset=utf-8', bytes })
      url = assetUrl(id)
      urls.set(ref, url)
    }
    return url
  }
  const { tokens } = scanHtmlSource(projection.source)
  for (const [index, tag] of tokens.entries()) {
    if (tag.kind !== 'start-tag' || tag.name !== 'script') continue
    const type = tag.attributes?.find(a => a.name === 'type')?.decodedValue?.trim().toLowerCase()
    const src = tag.attributes?.find(a => a.name === 'src')
    // Offline ES modules retain their import names, including cycles and
    // shared modules. Project the map's script addresses just like src.
    if (type === 'importmap' && !src) {
      const body = tokens[index + 1]
      if (body?.kind !== 'raw-text' || body.rawKind !== 'script') continue
      let map
      try { map = JSON.parse(projection.source.slice(body.span.start, body.span.end)) } catch { continue }
      if (!map?.imports || typeof map.imports !== 'object' || Array.isArray(map.imports)) continue
      let changed = false
      for (const [name, ref] of Object.entries(map.imports)) {
        const url = typeof ref === 'string' && projectScript(ref)
        if (url) { map.imports[name] = url; changed = true }
      }
      if (changed) edits.push({ ...body.span, url: JSON.stringify(map).replaceAll('<', '\\u003c') })
      continue
    }
    if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) continue
    const ref = src?.decodedValue?.trim()
    const url = ref && projectScript(ref)
    if (src?.valueSpan && url) edits.push({ ...src.valueSpan, url })
  }
  let body = projection.source
  for (const { start, end, url } of edits.reverse()) body = body.slice(0, start) + url + body.slice(end)
  return { source: body, assets }
}

/** Project the existing compiled export's passive asset addresses into its
 * preview lease. The source document and its embedded runtime stay authoritative. */
function projectCourseAssets(source: string,
  assetUrl: (canonicalAssetId: string) => string): CompiledHtmlPreviewProjection {
  const unchanged = (): CompiledHtmlPreviewProjection => ({ source, assets: new Map() })
  const decoded = readCompiledCourse(source)
  if (!decoded) return unchanged()
  const { tokens, data, body, poolSpan, entriesById } = decoded
  const recordEntries = tokens.flatMap((token, index) => token.kind === 'start-tag' && token.name === 'script'
    && token.attributes?.some(attribute => attribute.name === 'id' && attribute.decodedValue === 'cw-html-authoring-records') ? [index] : [])
  const retainedImageUrls = new Set<string>()
  if (recordEntries.length > 1) return unchanged()
  if (recordEntries.length) {
    const region = tokens[recordEntries[0]! + 1]
    if (region?.kind !== 'raw-text' || region.rawKind !== 'script') return unchanged()
    try {
      const value = JSON.parse(source.slice(region.span.start, region.span.end))
      if (value?.version !== 1 || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)) return unchanged()
      for (const record of Object.values(value.records) as Array<{ kind?: unknown; binding?: { baseline?: unknown } } | null>) {
        if (record?.kind === 'image' && typeof record.binding?.baseline === 'string') retainedImageUrls.add(record.binding.baseline)
      }
    } catch { return unchanged() }
  }
  const urls = new Map<string, string>(), assets = new Map<string, CompiledHtmlPreviewAsset>()
  for (const id of Object.keys(entriesById).sort()) {
    const asset = entriesById[id]
    if (!asset || typeof asset !== 'object' || Array.isArray(asset) || !('url' in asset) || typeof asset.url !== 'string') continue
    const original = asset.url
    // Existing saved image records may use their original data URI as the DOM
    // baseline. Keep that carrier so their authored overrides still rebind.
    if (retainedImageUrls.has(original)) continue
    // Compiled exports encode their binary assets this way. Other user-authored
    // URL forms keep their original carrier instead of being rejected or guessed.
    let projected = urls.get(original)
    if (!projected) {
      const decoded = compiledPassiveAsset(original)
      if (!decoded) continue
      projected = assetUrl(id)
      urls.set(original, projected)
      assets.set(id, decoded)
    }
    asset.url = projected
  }
  if (!assets.size) return unchanged()
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  // This projection now contains ordinary decoded course JSON. Remove the
  // transport pool so bootstrap cannot replay its original string offsets.
  const edits = [{ start: body.span.start, end: body.span.end, text: json }, ...(poolSpan ? [{ ...poolSpan, text: '' }] : [])]
  let projected = source
  for (const edit of edits.sort((a, b) => b.start - a.start)) projected = projected.slice(0, edit.start) + edit.text + projected.slice(edit.end)
  return { source: projected, assets }
}
