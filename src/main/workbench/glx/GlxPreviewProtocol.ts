import { randomBytes } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isAllowedHtmlPreviewFrameUrl, registerHtmlPreviewFrameEntry } from '../../security'
import { htmlPreviewFileUrl } from '../htmlPreview/htmlPreviewProtocol'

// The document has an opaque origin. Compiled dependencies are in the HTML,
// except for media handles that are independently scoped to the live session.
const policy = [
  "default-src 'none'", "script-src 'unsafe-inline' data: blob:", "style-src 'unsafe-inline' data:",
  'img-src data: blob: glx-media://stream', 'media-src data: blob: glx-media://stream',
  'font-src data: blob:', "frame-src 'self' blob:", 'connect-src data: blob:',
  "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts',
].join('; ')

interface Preview {
  owner: number
  html: string
  url: string
  revalidate?: number
  revoke(): void
}
const previews = new Map<string, Preview>()
const active = new WeakMap<DocumentSession, Map<string, Preview>>()

/** Only keep the current preview of a placement or original in each window. Access-state
 * notifications and saves can leave the revision (and a playing video) intact. */
export function registerGlxPreview(session: DocumentSession,
  { webContentsId: owner, pageId, path, blockId, editing }: {
    webContentsId: number; pageId?: string; path: string; blockId?: string; editing?: boolean
  },
  html: string) {
  const views = active.get(session) ?? new Map<string, Preview>()
  active.set(session, views)
  const key = JSON.stringify([owner, pageId, pageId === undefined ? path : blockId, !!editing])
  const { epoch, revision } = session.readIdentity()
  const previous = views.get(key)
  // A geometry edit can leave the compiled frame (including its resources,
  // navigation and media grants) identical. Keep that running frame alive.
  const unchanged = previous?.html === html
  if (unchanged && isAllowedHtmlPreviewFrameUrl(previous.url, owner)) return previous.url
  const url = unchanged && previous.revalidate === revision
    ? previous.url : htmlPreviewFileUrl(randomBytes(32).toString('hex'), 'glx.html')
  previous?.revoke()
  const view: Preview = { owner, html, url, revoke }
  const unsubscribe = session.subscribeVersion(event => {
    if (event.type !== 'changed' || event.epoch !== epoch) return revoke()
    if (event.revision === (view.revalidate ?? revision)) return
    if (view.revalidate !== undefined || !isAllowedHtmlPreviewFrameUrl(url, owner)) return revoke()
    // Immediately stop serving the old address. Retain only the previous
    // version for comparison until this frame recompiles or changes again.
    view.revalidate = event.revision
    previews.delete(url)
    unregister()
  })
  const unregister = registerHtmlPreviewFrameEntry(url, owner)
  function revoke() {
    views.delete(key)
    previews.delete(url)
    unregister()
    unsubscribe()
  }
  views.set(key, view)
  previews.set(url, view)
  return url
}

export function glxPreviewResponse(request: Request): Response | undefined {
  const view = previews.get(request.url)
  if (!view) return
  if (!isAllowedHtmlPreviewFrameUrl(request.url, view.owner)) {
    view.revoke()
    return
  }
  return glxPreviewHtmlResponse(view.html, request.method)
}

/** Both the authoring frame and a private observation frame use the same sandbox policy. */
export function glxPreviewHtmlResponse(html: string, method: string) {
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 })
  return new Response(method === 'HEAD' ? null : html, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy,
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  } })
}
