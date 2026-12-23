import type { HtmlSourceToken } from '../htmlSourceScanner'

/** Project paths use forward slashes on every host. Keep encoded local file
 * names out of browser URL resolution (same semantics as ReaderSources.path). */
export function localReference(owner: string, value: string) {
  const ref = value.trim().split(/[?#]/)[0]
  if (!ref || /^(?:[a-z][\w+.-]*:|\/)/i.test(ref)) return
  let decoded: string
  try { decoded = decodeURIComponent(ref) } catch { return }
  if (decoded.startsWith('/')) return
  const parts = owner.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '..') { if (!parts.pop()) return }
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

export function htmlOwner(owner: string, tokens: readonly HtmlSourceToken[]) {
  const base = tokens.find(t => t.kind === 'start-tag' && t.name === 'base' && t.attributes?.some(a => a.name === 'href'))
  const href = base?.attributes?.find(a => a.name === 'href')?.decodedValue?.trim().split(/[?#]/)[0]
  if (!href) return owner
  const ref = /(?:^|\/)(?:\.{1,2})?$/.test(href) ? href + '/index.html' : href
  return localReference(owner, ref) ?? owner
}
