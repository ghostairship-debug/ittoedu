import { posix } from 'node:path'
import { scanHtmlSource, type HtmlSourceToken } from '../../shared/html/htmlSourceScanner'

function baseAttribute(tokens: readonly HtmlSourceToken[]) {
  for (const tag of tokens) {
    if (tag.kind !== 'start-tag' || tag.name !== 'base') continue
    const href = tag.attributes?.find(a => a.name === 'href')
    if (href) return href
  }
}

// Keep relative resource resolution in the HTML itself. A copy in another
// folder must not silently pick up a different script with the same filename.
export function copyHtmlSource(value: string | Uint8Array, from: string, to: string) {
  const folder = posix.dirname(from)
  if (folder === posix.dirname(to) || !/\.html?$/i.test(from)) return value
  const html = typeof value === 'string' ? value : new TextDecoder('utf-8', { fatal: true }).decode(value)
  const { tokens } = scanHtmlSource(html)
  const base = baseAttribute(tokens)
  const ref = base?.decodedValue
  if (ref && /^(?:[a-z][\w+.-]*:|\/)/i.test(ref)) return value
  const prefix = posix.relative(posix.dirname(to), folder).split('/').map(encodeURIComponent).join('/').replaceAll("'", '%27') + '/'
  if (base?.valueSpan) {
    return html.slice(0, base.valueSpan.start) + prefix + html.slice(base.valueSpan.start)
  }
  const head = tokens.find(t => t.kind === 'start-tag' && t.name === 'head')
  const at = head?.span.end ?? tokens.find(t => t.kind !== 'doctype' && t.kind !== 'comment'
    && !(t.kind === 'start-tag' && t.name === 'html')
    && !(t.kind === 'text' && !html.slice(t.span.start, t.span.end).trim()))?.span.start ?? html.length
  return html.slice(0, at) + '<base href="' + prefix + '">' + html.slice(at)
}

/** An extracted fragment inherits the page's base even when the selected
 * range excludes <head>. Keep plain text/markup free of unnecessary setup. */
export function extractHtmlSource(html: string, from: string, to: string, start: number, end: number) {
  let fragment = html.slice(start, end)
  const { tokens } = scanHtmlSource(fragment)
  if (!tokens.some(t => t.kind === 'start-tag' && (t.name === 'script' || t.name === 'style' ||
    t.attributes?.some(a => /^(?:src|srcset|srcdoc|href|xlink:href|poster|action|data|on\w+)$/.test(a.name) ||
      a.name === 'style' && /url\s*\(/i.test(a.decodedValue ?? ''))))) return fragment
  if (!baseAttribute(tokens)) {
    const inherited = baseAttribute(scanHtmlSource(html).tokens)?.decodedValue
    if (inherited) fragment = '<base href="' + inherited.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '">' + fragment
  }
  return copyHtmlSource(fragment, from, to)
}

/** Supply the effective directory to the existing path resolver and bundler. */
export function htmlSourceLocation(owner: string, tokens: readonly HtmlSourceToken[]) {
  const base = baseAttribute(tokens)
  const ref = base?.decodedValue?.trim().split(/[?#]/)[0]
  if (!ref || /^(?:[a-z][\w+.-]*:|\/)/i.test(ref)) return { owner }
  let relative: string
  try { relative = decodeURIComponent(ref) }
  catch { return { owner } }
  const name = /(?:^|\/)(?:\.{1,2})?$/.test(relative) ? posix.basename(owner) : ''
  return { owner: posix.join(posix.dirname(owner), relative, name), base }
}
