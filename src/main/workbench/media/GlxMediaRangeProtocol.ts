import { randomUUID } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { GlxContainer } from '../../../core/glx/container'
import type { MediaBlobRef } from '../../../shared/workbench/document'
import { attachmentMediaType } from '../../../shared/workbench/attachments'

export const GLX_MEDIA_SCHEME = 'glx-media'

interface MediaGrant {
  ref: MediaBlobRef
  resolve(): GlxContainer | undefined
  revoke(): void
}

function parseRange(header: string | null, size: number) {
  if (header === null) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match || !size) return
  if (!match[1]) {
    const suffix = Number(match[2])
    if (Number.isSafeInteger(suffix) && suffix > 0) return { start: Math.max(0, size - suffix), end: size - 1 }
    return
  }
  const start = Number(match[1]), end = match[2] ? Number(match[2]) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return
  return { start, end: Math.min(end, size - 1) }
}

/** Register handle on the owning Electron session. Only main may issue URLs for
 * authorized handles. A URL is a revocable capability, never a filesystem path. */
export class GlxMediaRangeProtocol {
  private readonly grants = new Map<string, MediaGrant>()
  private readonly previews = new WeakMap<DocumentSession, Map<string, string>>()

  /** A layout edit or save must not reset a playing element to time zero. */
  previewUrl(session: DocumentSession, mediaId: string) {
    let urls = this.previews.get(session)
    if (!urls) this.previews.set(session, urls = new Map())
    const active = urls.get(mediaId)
    if (active) return active
    const { url } = this.authorize(session, mediaId)
    urls.set(mediaId, url)
    return url
  }

  /** Resolve the current document's own handle, never client-supplied metadata.
   * Follow atomic saves, revoke on media replacement, removal or Session close. */
  authorize(session: DocumentSession, mediaId: string) {
    const ref = session.readMediaRef(mediaId)
    if (!ref || !session.glx?.mediaSource(ref) || !attachmentMediaType(ref.mime))
      throw new Error('无效或未授权的媒体句柄')
    const url = `${GLX_MEDIA_SCHEME}://stream/${randomUUID()}`
    const revoke = () => {
      const urls = this.previews.get(session)
      if (urls?.get(mediaId) === url) urls.delete(mediaId)
      this.grants.delete(url)
      unsubscribe()
    }
    const unsubscribe = session.subscribeVersion(event => {
      const next = event.type === 'changed' && session.readMediaRef(mediaId)
      if (!next || next.digest !== ref.digest || next.storageRef !== ref.storageRef || next.size !== ref.size || next.mime !== ref.mime)
        revoke()
    })
    this.grants.set(url, { ref, resolve: () => session.glx?.mediaSource(ref), revoke })
    return { url, revoke }
  }

  close() { for (const grant of this.grants.values()) grant.revoke() }

  readonly handle = async (request: Request): Promise<Response> => {
    const { url, method, signal } = request
    const grant = this.grants.get(url)
    if (!grant || (method !== 'GET' && method !== 'HEAD')) return new Response(null, { status: 403 })
    const active = () => this.grants.get(url) === grant && !signal.aborted ? grant.resolve() : undefined
    if (!active()) return new Response(null, { status: 403 })
    const { ref } = grant
    const range = request.headers.get('Range')
    const span = parseRange(range, ref.size)
    const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      'Content-Type': ref.mime, 'X-Content-Type-Options': 'nosniff' })
    if (!span) {
      headers.set('Content-Range', `bytes */${ref.size}`)
      return new Response(null, { status: 416, headers })
    }
    const { start, end } = span
    const status = range === null ? 200 : 206
    headers.set('Content-Length', String(end - start + 1))
    if (range !== null) headers.set('Content-Range', `bytes ${start}-${end}/${ref.size}`)
    if (method === 'HEAD' || !ref.size) return new Response(null, { status, headers })

    let index = Math.floor(start / ref.chunkSize)
    const last = Math.floor(end / ref.chunkSize)
    async function next() {
      const source = active()
      if (!source) throw new Error('媒体授权已结束')
      const offset = index * ref.chunkSize
      const chunk = await source.readChunk(ref.storageRef, index++)
      if (!active()) throw new Error('媒体授权已结束')
      return chunk.subarray(Math.max(0, start - offset), end - offset + 1)
    }

    // Authenticate the first hit before committing HTTP status. Failures after
    // headers abort the response body; never emit unauthenticated bytes or EOF.
    try {
      const first = await next()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(first)
          if (index > last) controller.close()
        },
        async pull(controller) {
          controller.enqueue(await next())
          if (index > last) controller.close()
        },
      })
      return new Response(body, { status, headers })
    } catch {
      return new Response(null, { status: active() ? 500 : 403 })
    }
  }
}

export const desktopGlxMedia = new GlxMediaRangeProtocol()
