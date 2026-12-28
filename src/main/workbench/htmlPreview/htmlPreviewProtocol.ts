import path from 'node:path'

// HTML keeps a storage key across revisions and rotates the lease suffix.
// GLX uses the bare key and puts its nonce in the entry filename.
const previewToken = /^([a-f0-9]{64})(?:\.[a-f0-9]{64})?$/

export function htmlPreviewOrigin(token: string): string {
  const key = previewToken.exec(token)?.[1]
  if (!key) throw new Error('Invalid HTML preview token')
  return `courseware-preview://${key.slice(0, 32)}.${key.slice(32)}.app`
}
export const HTML_PREVIEW_AGENT_PATH = 'html-preview-agent.iife.js'

const previewUrl = /^courseware-preview:\/\/([a-f0-9]{32})\.([a-f0-9]{32})\.app(\/[^?#]*)(\?[^#]*)?(?:#.*)?$/i

/** The development server needs the original request path. Local previews
 * and child navigation use the same decoded file under the private origin. */
export function siteRootTarget(url: string) {
  const match = previewUrl.exec(url)
  if (!match || /^\/[a-f0-9]{64}(?:\.[a-f0-9]{64})?\//i.test(match[3])) return null
  const token = match[1] + match[2]
  return { kind: 'site' as const, token, path: match[3] + (match[4] ?? ''),
    file: fileTarget(token, match[3].split('/').slice(1), Boolean(match[4])) }
}

export type HtmlPreviewProtocolTarget =
  | { kind: 'file'; token: string; relativePath: string; hasQuery: boolean }
  | { kind: 'agent'; token: string }
  | { kind: 'asset'; token: string; assetId: string }

function decodeSegment(raw: string): string | null {
  let value: string
  try { value = decodeURIComponent(raw) } catch { return null }
  if (!value || value === '.' || value === '..' || /[\0\\/:?]/u.test(value) || /%[0-9a-f]{2}/iu.test(value)) return null
  if (value.includes('\uFFFD')) return null
  return value
}

function fileTarget(token: string, parts: string[], hasQuery: boolean) {
  if (!parts.length) return null
  const decoded = parts.map(decodeSegment)
  if (decoded.some(part => part === null)) return null
  return { kind: 'file' as const, token, relativePath: (decoded as string[]).join('/'), hasQuery }
}

/** Parse the raw URL path before using URL, which normalizes dot segments. */
export function parseHtmlPreviewProtocolUrl(rawUrl: string): HtmlPreviewProtocolTarget | null {
  const match = previewUrl.exec(rawUrl)
  if (!match) return null
  const parts = match[3].split('/').slice(1)
  const token = parts.shift()
  if (!token || previewToken.exec(token)?.[1] !== match[1] + match[2]) return null
  const kind = parts.shift()
  if (kind === '_agent' && parts.length === 1 && parts[0] === HTML_PREVIEW_AGENT_PATH && !match[4]) return { kind: 'agent', token }
  if (kind === '_embedded' && parts.length === 1 && parts[0]?.startsWith('asset-') && !match[4]) {
    try { const assetId = decodeURIComponent(parts[0].slice(6)); return assetId ? { kind: 'asset', token, assetId } : null }
    catch { return null }
  }
  return kind === 'file' ? fileTarget(token, parts, Boolean(match[4])) : null
}

export function htmlPreviewFileUrl(token: string, relativePath: string): string {
  const segments = relativePath.split(/[\\/]/u)
  if (!segments.length || segments.some(segment => !segment || segment === '.' || segment === '..' || /[\0\\/:?]/u.test(segment) || /%[0-9a-f]{2}/iu.test(segment))) {
    throw new Error('Invalid HTML preview file path')
  }
  return `${htmlPreviewOrigin(token)}/${token}/file/${segments.map(encodeURIComponent).join('/')}`
}

export function isContainedPath(root: string, target: string): boolean {
  const difference = path.relative(root, target)
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${path.sep}`) && !path.isAbsolute(difference))
}
