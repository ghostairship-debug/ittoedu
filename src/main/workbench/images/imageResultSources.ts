import { tokenizer } from 'acorn'
import { cssUrlReferences } from '../../../shared/composition/projectReferences'
import { decodeHtmlEntities, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { parseGeneratedImageReference } from '../../../shared/workbench/images'

export type ResultImageReader = (resource: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>

export function imageResultReference(value: string) {
  const ref = value.trim()
  if (ref.startsWith('cw-result:')) {
    try { return decodeURIComponent(ref.slice('cw-result:'.length)) }
    catch { return null }
  }
  return ref.startsWith('workspace-image:') || parseGeneratedImageReference(ref) ? ref : null
}

/** Keep the original source outside image URL spans. In particular, do not
 * serialize a fragment as a new page or touch labels and script comments. */
export function imageResultRewriter(resolve: (resource: string) => Promise<string | undefined>) {
  const urls = new Map<string, Promise<string | undefined>>()
  return async (source: string, kind: 'html' | 'css' | 'module') => {
    if (!/(?:cw-result:|workspace-image:|@image_)/.test(source)) return source
    const spans: { start: number; end: number; resource: string; css?: boolean }[] = []
    const add = (value: string, start: number, end: number, css = false) => {
      const resource = imageResultReference(value)
      if (resource) spans.push({ start, end, resource, css })
    }
    const style = (text: string, offset: number, attribute = false) => {
      for (const item of cssUrlReferences(text)) {
        const value = attribute ? decodeHtmlEntities(item.reference).replace(/^(["'])(.*)\1$/, '$2') : item.reference
        add(value, offset + item.start, offset + item.end, true)
      }
    }
    const script = (text: string, offset: number) => {
      if (!/(?:cw-result:|workspace-image:|@image_)/.test(text)) return
      try {
        for (const token of tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module' })) {
          if (!('value' in token) || typeof token.value !== 'string') continue
          if (token.type.label === 'string') add(token.value, offset + token.start + 1, offset + token.end - 1)
          else if (token.type.label === 'template' && text[token.start - 1] === '`' && text[token.end] === '`')
            add(token.value, offset + token.start, offset + token.end)
        }
      } catch { /* Leave syntax diagnostics to the ordinary source importer. */ }
    }
    if (kind === 'module') script(source, 0)
    else if (kind === 'css') style(source, 0)
    else for (const token of scanHtmlSource(source).tokens) {
      if (token.kind === 'raw-text') {
        const { start, end } = token.span
        if (token.rawKind === 'style') style(source.slice(start, end), start)
        if (token.rawKind === 'script') script(source.slice(start, end), start)
      }
      if (token.kind !== 'start-tag') continue
      for (const attr of token.attributes ?? []) {
        if (!attr.valueSpan) continue
        const { start, end } = attr.valueSpan
        if (attr.name === 'style') style(source.slice(start, end), start, true)
        else if (attr.name === 'srcset' && (token.name === 'img' || token.name === 'source')) {
          mapSrcsetUrls(source.slice(start, end), (url, from, to) => { add(decodeHtmlEntities(url), start + from, start + to); return undefined })
        }
        else if (token.name === 'img' && attr.name === 'src' || token.name === 'video' && attr.name === 'poster'
          || token.name === 'image' && ['href', 'xlink:href'].includes(attr.name)) add(attr.decodedValue ?? source.slice(start, end), start, end)
      }
    }
    const parts: string[] = []
    let cursor = 0
    for (const { start, end, resource, css } of spans) {
      let pending = urls.get(resource)
      if (!pending) { pending = resolve(resource); urls.set(resource, pending) }
      const url = await pending
      if (!url) continue
      parts.push(source.slice(cursor, start), css ? `url(${url})` : url)
      cursor = end
    }
    return parts.length ? parts.join('') + source.slice(cursor) : source
  }
}
