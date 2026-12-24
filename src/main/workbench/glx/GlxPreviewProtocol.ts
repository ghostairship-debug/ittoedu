import { createHash, randomBytes } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { glxPreviewSandbox, glxPreviewStorageOrigin } from '../../../shared/html/v2/glxPreviewSandbox'
import { isAllowedHtmlPreviewFrameUrl, registerHtmlPreviewFrameEntry } from '../../security'
import { htmlPreviewFileUrl } from '../htmlPreview/htmlPreviewProtocol'

// Keep network, navigation and form restrictions independent of native storage.
const policy = (images = '') => [
  "default-src 'none'", "script-src 'unsafe-inline' data: blob:", "style-src 'unsafe-inline' data:",
  'img-src data: blob: glx-media://stream' + images, 'media-src data: blob: glx-media://stream',
  'font-src data: blob:', "frame-src 'self' blob:", 'connect-src data: blob:' + images,
  "base-uri 'none'", "form-action 'none'",
].join('; ')

// The preview already retains these inputs for revision checks. Serve the
// same bytes by opaque URL instead of inlining a second, larger base64 copy.
export class GlxPreviewImages {
  private readonly urls = new Map<string, string>()
  readonly files = new Map<string, { mime: string; bytes: Uint8Array }>()
  constructor(public base?: string) {}

  readonly resolve = (path: string, mime: string, bytes: Uint8Array) => {
    if (bytes.length < 64 * 1024 || !/^image\/(?:jpeg|png|gif|webp|avif)$/.test(mime)) return
    const previous = this.urls.get(path)
    if (previous) return previous
    this.base ??= htmlPreviewFileUrl(randomBytes(32).toString('hex'), 'images') + '/'
    // Hot edits keep the running frame. A pixel source still in use keeps
    // its URL across recompiles, while a replacement gets a new identity.
    const url = this.base + mime.slice(6) + '-' + createHash('sha256').update(bytes).digest('hex')
    this.urls.set(path, url)
    this.files.set(url, { mime, bytes })
    return url
  }
}

export interface GlxPreviewInputs {
  settings: string
  files: Map<string, string | Uint8Array>
  media: Map<string, string>
  images: GlxPreviewImages
}
interface Placement {
  webContentsId: number; pageId?: string; group?: string; path: string; blockId?: string; editing?: boolean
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
  // An imported group keeps its original page id even if the first view
  // is moved or removed. Trial records belong to that program as a whole.
  return createHash('sha256').update(JSON.stringify(['glx-preview',owner,view.path,view.group ?? view.pageId,view.blockId])).digest('hex')
}

function previewUrl(origin?: string, draft?: boolean) {
  const lease = randomBytes(32).toString('hex')
  if (!origin) return htmlPreviewFileUrl(lease,'glx.html')
  return htmlPreviewFileUrl(origin, (draft ? 'temporary-' : 'local-') + lease + '.html')
}

function placementKey({ webContentsId, pageId, path, blockId, editing, group }: Placement) {
  return JSON.stringify([webContentsId, group ? [group, path] : pageId, pageId === undefined ? path : blockId, !!editing])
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
    if (imageBase && view.revalidate !== undefined) {
      view.revalidate = event.revision
      return
    }
    if (view.revalidate !== undefined || !isAllowedHtmlPreviewFrameUrl(url, owner)) return revoke()
    // Stop serving the superseded HTML immediately. A hot-patched frame
    // still needs its immutable images until recompile, replacement or close.
    view.revalidate = event.revision
    previews.delete(url)
    unregister()
  })
  const unregister = registerHtmlPreviewFrameEntry(url, owner)
  const imageBase = inputs?.images.base
  function revoke() {
    views.delete(key)
    previews.delete(url)
    if (imageBase) previews.delete(imageBase)
    unregister()
    unsubscribe()
  }
  views.set(key, view)
  previews.set(url, view)
  if (imageBase) previews.set(imageBase, view)
  return url
}

export function glxPreviewResponse(request: Request): Response | undefined {
  const view = previews.get(request.url) ?? previews.get(request.url.slice(0, request.url.lastIndexOf('/') + 1))
  if (!view) return
  if (view.revalidate === undefined && !isAllowedHtmlPreviewFrameUrl(view.url, view.owner)) {
    view.revoke()
    return
  }
  if (request.url !== view.url) {
    const image = view.inputs?.images.files.get(request.url)
    if (!image) return
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
    const { bytes, mime } = image
    const body = bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Uint8Array.from(bytes)
    return new Response(request.method === 'HEAD' ? null : body, { headers: {
      'Content-Type': mime, 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox",
    } })
  }
  return glxPreviewHtmlResponse(view.html, request.method, view.url, view.inputs?.images.base)
}

/** Private observation frames have no author lease or access to saved records. */
export function glxPreviewHtmlResponse(html: string, method: string, url?: string, imageBase?: string) {
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 })
  return new Response(method === 'HEAD' ? null : html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': policy(imageBase && ' ' + imageBase) + '; sandbox ' + glxPreviewSandbox(url),
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  } })
}
