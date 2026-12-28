import path from 'node:path'
import { parseHtmlPreviewProtocolUrl, siteRootTarget } from './workbench/htmlPreview/htmlPreviewProtocol'
import { fileURLToPath } from 'node:url'
import type {
  IpcMainInvokeEvent,
  Session,
  WebContents,
  WebFrameMain,
} from 'electron'
import type { BrowserWindow } from 'electron'
import { DesktopOperationError } from './errors'

const configuredSessions = new WeakSet<Session>()

function canonicalFilePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

function networkOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    return url.origin
  } catch {
    return null
  }
}

export function isAllowedDocumentUrl(candidate: string, entryUrl: string): boolean {
  try {
    const candidateUrl = new URL(candidate)
    const entry = new URL(entryUrl)

    if (entry.protocol === 'file:') {
      if (candidateUrl.protocol !== 'file:') return false
      return (
        canonicalFilePath(fileURLToPath(candidateUrl)) ===
        canonicalFilePath(fileURLToPath(entry))
      )
    }

    return (
      candidateUrl.protocol === entry.protocol &&
      candidateUrl.origin === entry.origin &&
      candidateUrl.pathname === entry.pathname
    )
  } catch {
    return false
  }
}

/**
 * Allows only Blob documents created by the editor's own origin. This is used
 * for the sandboxed in-canvas Player and deliberately excludes normal URLs,
 * file URLs, opaque Blob origins and Blobs created by another origin.
 */
export function isAllowedEditorPreviewFrameUrl(
  candidate: string,
  entryUrl: string,
): boolean {
  try {
    const candidateUrl = new URL(candidate)
    const entry = new URL(entryUrl)
    if (candidateUrl.protocol !== 'blob:') return false
    if (!['http:', 'https:', 'courseware-editor:'].includes(entry.protocol)) {
      return false
    }

    const blobOrigin = new URL(candidateUrl.pathname)
    if (entry.origin !== 'null' && blobOrigin.origin !== 'null') {
      return blobOrigin.origin === entry.origin
    }
    return blobOrigin.protocol === entry.protocol &&
      blobOrigin.hostname === entry.hostname &&
      blobOrigin.port === entry.port
  } catch {
    return false
  }
}

/** Only the currently leased HTML entry may navigate a preview subframe. */
const htmlPreviewFrameEntries = new Map<string, number>()

function htmlPreviewEntryKey(value: string): string | null {
  try {
    const url = new URL(value)
    if (!parseHtmlPreviewProtocolUrl(value) || url.search) return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

export function registerHtmlPreviewFrameEntry(entryUrl: string, ownerWebContentsId: number): () => void {
  const key = htmlPreviewEntryKey(entryUrl)
  if (!key || !Number.isSafeInteger(ownerWebContentsId)) throw new Error('Invalid HTML preview entry')
  htmlPreviewFrameEntries.set(key, ownerWebContentsId)
  return () => { if (htmlPreviewFrameEntries.get(key) === ownerWebContentsId) htmlPreviewFrameEntries.delete(key) }
}

export function clearHtmlPreviewFrameEntries(ownerWebContentsId: number): void {
  for (const [key, owner] of htmlPreviewFrameEntries) {
    if (owner === ownerWebContentsId) htmlPreviewFrameEntries.delete(key)
  }
}

export function isAllowedHtmlPreviewFrameUrl(candidate: string, ownerWebContentsId: number): boolean {
  const key = htmlPreviewEntryKey(candidate)
  return key !== null && htmlPreviewFrameEntries.get(key) === ownerWebContentsId
}

/** Descendants reuse their active lease's confined HTML resources and local documents. */
export function isAllowedHtmlPreviewChildFrameUrl(candidate: string, ownerWebContentsId: number, frame?: WebFrameMain | null): boolean {
  const local = candidate === 'about:srcdoc' || candidate === 'about:blank'
  const scoped = parseHtmlPreviewProtocolUrl(candidate)
  const resource = scoped ?? siteRootTarget(candidate)?.file
  let blob: URL | null = null
  let opaqueBlob = false
  if (!local && !resource) {
    try {
      const url = new URL(candidate)
      if (url.protocol !== 'blob:') return false
      opaqueBlob = url.pathname.startsWith('null/') && url.pathname.length > 'null/'.length
      if (!opaqueBlob) blob = new URL(url.pathname)
    }
    catch { return false }
  }
  if (resource && (resource.kind !== 'file' || !/\.html?$/i.test(resource.relativePath))) return false
  for (let parent = frame?.parent; parent; parent = parent.parent) {
    if (!isAllowedHtmlPreviewFrameUrl(parent.url, ownerWebContentsId)) continue
    if (local) return true
    if (scoped) return scoped.token === parseHtmlPreviewProtocolUrl(parent.url)?.token
    // Root-relative children have no lease path. Only the active site's
    // origin can serve them, including after a source reload.
    if (resource) return new URL(candidate).host === new URL(parent.url).host
    // Opaque sandbox documents create blob:null URLs. The active ancestor lease
    // authorizes this confined child consumption, not the Blob's creator.
    if (opaqueBlob) return true
    const owner = new URL(parent.url)
    return blob?.protocol === owner.protocol && blob.host === owner.host
  }
  return false
}

export function hardenWebContents(
  contents: WebContents,
  isAllowedNavigation: (url: string) => boolean,
  isAllowedSubframeNavigation: (url: string, frame?: WebFrameMain | null) => boolean = () => false,
): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))

  contents.on('will-navigate', (event) => {
    if (!isAllowedNavigation(event.url)) event.preventDefault()
  })

  contents.on('will-frame-navigate', (event) => {
    const allowed = event.isMainFrame
      ? isAllowedNavigation(event.url)
      : isAllowedSubframeNavigation(event.url, event.frame)
    if (!allowed) {
      event.preventDefault()
    }
  })

  contents.on('will-redirect', (event) => {
    if (!isAllowedNavigation(event.url)) event.preventDefault()
  })

  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}

/**
 * Main renderer may write the system clipboard and enter fullscreen (the teacher controller's 全屏 in preview and
 * try-run), both only from a user gesture. All other permissions stay denied.
 */
export function isAllowedRendererPermission(permission: string): boolean {
  return permission === 'clipboard-sanitized-write' || permission === 'fullscreen'
}

export type MediaCaptureKind = 'audio' | 'video'
export interface MediaCaptureRequest { contents: WebContents; mediaTypes: MediaCaptureKind[]; requestingUrl: string }

/**
 * A camera/microphone request from course content (getUserMedia). Screen capture has its own
 * handler and stays denied; unknown or empty media types are never treated as a device request.
 */
export function mediaCaptureTypes(permission: string, details: unknown): MediaCaptureKind[] | null {
  if (permission !== 'media' || !details || typeof details !== 'object') return null
  const requested = (details as { mediaTypes?: unknown }).mediaTypes
  if (!Array.isArray(requested) || requested.length === 0) return null
  if (!requested.every(kind => kind === 'audio' || kind === 'video')) return null
  return [...new Set(requested as MediaCaptureKind[])]
}

export interface RestrictedSessionOptions {
  /** Ask the teacher for this one request. Sessions without it (headless admission) deny devices. */
  requestMediaCapture?: (request: MediaCaptureRequest) => Promise<boolean>
}

export function configureRestrictedSession(
  electronSession: Session,
  allowedNetworkOrigins: ReadonlySet<string> | ((url: string) => boolean),
  options: RestrictedSessionOptions = {},
): void {
  if (configuredSessions.has(electronSession)) return
  configuredSessions.add(electronSession)

  // Checks stay denied for media: no persistent grant, each getUserMedia call is asked again.
  electronSession.setPermissionCheckHandler((_webContents, permission) => isAllowedRendererPermission(permission))
  electronSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mediaTypes = options.requestMediaCapture ? mediaCaptureTypes(permission, details) : null
    if (!mediaTypes || !options.requestMediaCapture) { callback(isAllowedRendererPermission(permission)); return }
    options.requestMediaCapture({ contents, mediaTypes, requestingUrl: String((details as { requestingUrl?: unknown }).requestingUrl ?? '') })
      .then(allowed => callback(allowed === true), () => callback(false))
  })
  electronSession.setDevicePermissionHandler(() => false)
  electronSession.setDisplayMediaRequestHandler((_request, callback) => {
    callback({})
  })

  electronSession.on('will-download', (event) => {
    event.preventDefault()
  })

  electronSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      const allowed = typeof allowedNetworkOrigins === 'function'
        ? allowedNetworkOrigins(details.url)
        : (() => {
            const origin = networkOrigin(details.url)
            return origin !== null && allowedNetworkOrigins.has(origin)
          })()
      callback({ cancel: !allowed })
    },
  )
}

export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent,
  mainWindow: BrowserWindow | null,
  rendererEntryUrl: string | null,
): void {
  const senderFrame = event.senderFrame
  const mainFrame = event.sender.mainFrame
  // This confirms the current top-level frame only. Preview-network document
  // freshness is enforced separately by its per-commit capability token.
  const isMainFrame =
    senderFrame !== null &&
    !senderFrame.detached &&
    senderFrame.processId === mainFrame.processId &&
    senderFrame.frameToken === mainFrame.frameToken

  if (
    mainWindow === null ||
    mainWindow.isDestroyed() ||
    rendererEntryUrl === null ||
    event.sender !== mainWindow.webContents ||
    senderFrame === null ||
    !isMainFrame ||
    !isAllowedDocumentUrl(senderFrame.url, rendererEntryUrl)
  ) {
    throw new DesktopOperationError(
      'UNTRUSTED_IPC_SOURCE',
      '操作被阻止',
      '桌面请求不是由编辑器主页面发起的。',
      '请关闭异常窗口并重新启动编辑器。',
    )
  }
}
