import type { HtmlSourceToken } from '../htmlSourceScanner'
import { resolveHtmlBase } from '../resourcePath'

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

export function baseAttribute(tokens: readonly HtmlSourceToken[]) {
  let templates = 0
  for (const tag of tokens) {
    if (tag.name === 'template') {
      if (tag.kind === 'start-tag') templates++
      if (tag.kind === 'end-tag' && templates) templates--
    }
    if (templates || tag.kind !== 'start-tag' || tag.name !== 'base') continue
    const href = tag.attributes?.find(a => a.name === 'href')
    if (href) return href
  }
}

/** Scope selection and delivery must resolve the same site directory. */
export function htmlSourceLocation(owner: string, tokens: readonly HtmlSourceToken[]) {
  const base = baseAttribute(tokens)
  const href = base?.decodedValue?.trim().split(/[?#]/)[0]
  if (!href) return { owner }
  try { decodeURIComponent(href) } catch { return { owner } }
  const slash = owner.lastIndexOf('/') + 1
  const directory = resolveHtmlBase(owner.slice(0, slash), href)
  if (directory === null) return { owner }
  const site = href.startsWith('/') ? /^web\/[^/]+\//.exec(owner)?.[0] ?? '' : ''
  return { owner: site + (directory ? directory + '/' : '') + owner.slice(slash), base }
}

export function htmlOwner(owner: string, tokens: readonly HtmlSourceToken[]) {
  return htmlSourceLocation(owner, tokens).owner
}
