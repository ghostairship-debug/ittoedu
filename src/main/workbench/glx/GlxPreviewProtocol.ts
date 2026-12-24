import { createHash, randomBytes } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { glxPreviewSandbox, glxPreviewStorageOrigin } from '../../../shared/html/v2/glxPreviewSandbox'
import { isAllowedHtmlPreviewFrameUrl, registerHtmlPreviewFrameEntry } from '../../security'
import { htmlPreviewFileUrl } from '../htmlPreview/htmlPreviewProtocol'

// Keep network, navigation and form restrictions independent of native storage.
const policy = [
  "default-src 'none'", "script-src 'unsafe-inline' data: blob:", "style-src 'unsafe-inline' data:",
  'img-src data: blob: glx-media://stream', 'media-src data: blob: glx-media://stream',
  'font-src data: blob:', "frame-src 'self' blob:", 'connect-src data: blob:',
  "base-uri 'none'", "form-action 'none'",
].join('; ')

export interface GlxPreviewInputs {
  settings: string
  files: Map<string, string | Uint8Array>
  media: Map<string, string>
}
interface Placement {
  webContentsId: number; pageId?: string; path: string; blockId?: string; editing?: boolean
}
interface Preview {
  owner: number
  html: string
  inputs?: GlxPreviewInputs
  url: string
  revalidate?: number
  revoke(): void
}
const previews = new Map<string, Preview>()
const active = new WeakMap<DocumentSession, Map<string, Preview>>()
const temporary = new WeakSet<DocumentSession>()

// A Chromium origin is the storage partition. The random lease is still
// required for every response, including after a revision at the same origin.
function storageOrigin(session: DocumentSession, view: Placement) {
  const { binding, documentId, epoch } = session.readIdentity()
  // A first save must not strand a running draft's records midway through
  // the trial. Open the saved file afresh to start a file-bound trial.
  if (binding.kind !== 'file') temporary.add(session)
  const owner = binding.kind === 'file' && !temporary.has(session)
    ? [process.platform === 'win32' ? binding.path.toLowerCase() : binding.path,session.glx?.key.header.fileId]
    : [documentId,epoch]
  return createHash('sha256').update(JSON.stringify(['glx-preview',owner,view.path,view.pageId,view.blockId])).digest('hex')
}

function previewUrl(origin?: string, draft?: boolean) {
  const lease = randomBytes(32).toString('hex')
  if (!origin) return htmlPreviewFileUrl(lease,'glx.html')
  return htmlPreviewFileUrl(origin, (draft ? 'temporary-' : 'local-') + lease + '.html')
}

function placementKey({ webContentsId, pageId, path, blockId, editing }: Placement) {
  return JSON.stringify([webContentsId, pageId, pageId === undefined ? path : blockId, !!editing])
}

/** Only the owner can reuse the compiled content. The previous URL remains
 * revoked until the normal registration and revision checks succeed. */
export function previousGlxPreview(session: DocumentSession, view: Placement): Pick<Preview, 'html' | 'inputs'> | undefined {
  return active.get(session)?.get(placementKey(view))
}

/** Only keep the current preview of a placement or original in each window. Access-state
 * notifications and saves can leave the revision (and a playing video) intact. */
export function registerGlxPreview(session: DocumentSession, placement: Placement, html: string, inputs?: GlxPreviewInputs) {
  const owner = placement.webContentsId
  const views = active.get(session) ?? new Map<string, Preview>()
  active.set(session, views)
  const key = placementKey(placement)
  const { epoch, revision } = session.readIdentity()
  const previous = views.get(key)
  const priorOrigin = previous && glxPreviewStorageOrigin(previous.url)
  const storage = previous?.html === html ? !!priorOrigin :
    /\.html?$/i.test(placement.path) && /(?:localStorage|sessionStorage|indexedDB)/.test(html)
  const origin = storage ? storageOrigin(session,placement) : undefined
  // A geometry edit can leave the compiled frame (including its resources,
  // navigation and media grants) identical. Keep that running frame alive.
  const unchanged = previous?.html === html && priorOrigin === origin
  if (unchanged && isAllowedHtmlPreviewFrameUrl(previous.url, owner)) {
    previous.inputs = inputs
    return previous.url
  }
  const url = unchanged && previous.revalidate === revision
    ? previous.url : previewUrl(origin, temporary.has(session))
  previous?.revoke()
  const view: Preview = { owner, html, url, inputs, revoke }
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
  return glxPreviewHtmlResponse(view.html, request.method, view.url)
}

/** Private observation frames have no author lease or access to saved records. */
export function glxPreviewHtmlResponse(html: string, method: string, url?: string) {
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 })
  return new Response(method === 'HEAD' ? null : html, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy + '; sandbox ' + glxPreviewSandbox(url),
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  } })
}
