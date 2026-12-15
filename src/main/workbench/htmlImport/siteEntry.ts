import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'

/** A local site's entry directory is its web root. Map stylesheet and script
 * requests onto the same relative paths for preview, capture and delivery.
 * Do not change authored source, navigation, API calls or external origins. */
export function projectSiteEntry(source: string): string {
  if (!/\b(?:src|href)\s*=\s*["']?\s*\/(?!\/)/i.test(source)) return source
  const { tokens } = scanHtmlSource(source)
  const insertions: number[] = []
  for (const tag of tokens) {
    if (tag.kind !== 'start-tag') continue
    const attr = (name: string) => tag.attributes?.find(item => item.name === name)
    if (tag.name === 'base' && attr('href')) return source
    if (tag.name !== 'script' && tag.name !== 'link') continue
    if (tag.name === 'link' && !attr('rel')?.decodedValue?.toLowerCase().split(/\s+/).some(rel =>
      rel === 'stylesheet' || rel === 'modulepreload')) continue
    const url = attr(tag.name === 'script' ? 'src' : 'href')
    if (!url?.valueSpan) continue
    const path = url.decodedValue?.trim().split(/[?#]/, 1)[0]
    if (!path || !/^\/[^/\\].*\.(?:m?js|css)$/i.test(path) || path.includes('\\')) continue
    const raw = source.slice(url.valueSpan.start, url.valueSpan.end)
    const offset = raw.search(/\S/)
    if (raw[offset] === '/') insertions.push(url.valueSpan.start + offset)
  }
  for (const at of insertions.reverse()) source = source.slice(0, at) + '.' + source.slice(at)
  return source
}
