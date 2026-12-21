import path from 'node:path'
import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { app, net, protocol, type Session } from 'electron'
import { GLX_MEDIA_SCHEME } from './workbench/media/GlxMediaRangeProtocol'
import { glxPreviewResponse } from './workbench/glx/GlxPreviewProtocol'

export const EDITOR_SCHEME = 'courseware-editor'
export const HTML_PREVIEW_SCHEME = 'courseware-preview'

const configuredEditorSessions = new WeakSet<Session>()
const configuredHtmlPreviewSessions = new WeakSet<Session>()
let htmlPreviewHandler: ((request: Request) => Promise<Response>) | null = null

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: GLX_MEDIA_SCHEME,
      privileges: { standard: true, secure: true, stream: true },
    },
    {
      scheme: EDITOR_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
    {
      scheme: HTML_PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ])
}

function rendererRoot(): string {
  return path.resolve(app.getAppPath(), 'dist-renderer')
}

function safeRendererPath(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const root = rendererRoot()
  const target = path.resolve(root, relative)
  const difference = path.relative(root, target)
  if (!difference || difference === 'index.html') return target
  if (difference.startsWith('..') || path.isAbsolute(difference)) return null
  return target
}

export function installEditorProtocol(electronSession: Session,
  resource?: (url: URL, request: Request) => Response | undefined | Promise<Response | undefined>): void {
  if (configuredEditorSessions.has(electronSession)) return
  configuredEditorSessions.add(electronSession)
  electronSession.protocol.handle(EDITOR_SCHEME, async (request) => {
    const url = new URL(request.url)
    if (url.hostname !== 'app') return new Response('Not found', { status: 404 })
    const supplied = await resource?.(url, request)
    if (supplied !== undefined) return supplied
    const target = safeRendererPath(url.pathname)
    if (!target) return new Response('Forbidden', { status: 403 })
    try {
      const stats = await fs.stat(target)
      if (!stats.isFile()) return new Response('Not found', { status: 404 })
      return net.fetch(pathToFileURL(target).toString())
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

export function editorEntryUrl(): string {
  return `${EDITOR_SCHEME}://app/index.html`
}

/** Installed before any preview frame is created; no lease means no response. */
export function installHtmlPreviewProtocol(electronSession: Session): void {
  if (configuredHtmlPreviewSessions.has(electronSession)) return
  configuredHtmlPreviewSessions.add(electronSession)
  electronSession.protocol.handle(HTML_PREVIEW_SCHEME, request =>
    glxPreviewResponse(request) ?? htmlPreviewHandler?.(request) ?? new Response('Not found', { status: 404 }),
  )
}

export function setHtmlPreviewProtocolHandler(handler: ((request: Request) => Promise<Response>) | null): void {
  htmlPreviewHandler = handler
}
