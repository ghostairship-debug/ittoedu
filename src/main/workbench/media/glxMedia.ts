import { randomUUID } from 'node:crypto'
import { promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { DocumentSnapshot, MediaBlobRef } from '../../../shared/workbench/document'
import { workbenchExportWriter } from '../workbenchDeliveryAdapters'
import { desktopGlxMedia } from './GlxMediaRangeProtocol'

export function glxMediaUrl(session: DocumentSession, mediaId: string): string {
  return desktopGlxMedia.previewUrl(session, mediaId)
}

export { importGlxMedia } from '../glx/GlxInsert'

/** A save may replace the open reader between chunks. Follow the immutable original. */
export async function* streamGlxMedia(session: DocumentSession, ref: MediaBlobRef) {
  for (let index = 0; index * ref.chunkSize < ref.size; index++) {
    const reader = session.glx?.mediaSource(ref)
    if (!reader) throw new Error('当前工程的媒体已不可用')
    yield await reader.readChunk(ref.storageRef, index)
  }
}

const mediaExtensions = new Map([
  ['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/ogg', 'ogg'], ['audio/mp4', 'm4a'],
  ['video/mp4', 'mp4'], ['video/webm', 'webm'],
])

/** Resolve only reachable assets during compilation. Publish alongside the reader
 * with fresh relative names, without exposing an author path or a live URL. */
export function createGlxMediaExport(session: DocumentSession, snapshot: DocumentSnapshot) {
  const handles = snapshot.model.resources.glx?.media
  if (!handles || session.documentId !== snapshot.documentId || session.readIdentity().epoch !== snapshot.epoch)
    throw new Error('当前工程与导出目标不一致')
  const folder = 'media-' + randomUUID()
  const selected = new Map<string, { url: string; ref: MediaBlobRef }>()
  const created: { filename: string; stat: BigIntStats }[] = []
  const media = (id: string) => {
    const ref = Object.hasOwn(handles, id) && handles[id]
    const ext = ref && mediaExtensions.get(ref.mime)
    if (!ref || !ext) throw new Error('找不到可交付的媒体 ' + id)
    const url = selected.get(id)?.url ?? folder + '/' + (selected.size + 1) + '.' + ext
    selected.set(id, { url, ref })
    return { url, mime: ref.mime }
  }
  async function remember(filename: string) {
    created.push({ filename, stat: await fs.lstat(filename, { bigint: true }) })
  }
  async function rollback(primary?: unknown) {
    const errors: unknown[] = []
    // Leave replacements and additional files alone. Remove only the empty
    // directory after trying every file, even when a player still holds one.
    for (const { filename, stat } of created.splice(0).reverse()) {
      try {
        const current = await fs.lstat(filename, { bigint: true })
        if (current.dev !== stat.dev || current.ino !== stat.ino || current.birthtimeNs !== stat.birthtimeNs) continue
        if (stat.isDirectory() && current.isDirectory()) await fs.rmdir(filename)
        else if (stat.isFile() && current.isFile() && current.size === stat.size && current.mtimeNs === stat.mtimeNs)
          await fs.rm(filename, { force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(error)
      }
    }
    if (!errors.length) return
    const cleanup = new AggregateError(errors, '配套媒体未能全部清理')
    if (primary === undefined) throw cleanup
    if (primary instanceof Error && Object.isExtensible(primary) && !('mediaCleanupError' in primary))
      Object.defineProperty(primary, 'mediaCleanupError', { value: cleanup })
  }
  async function write(directory: string, signal?: AbortSignal) {
    if (!selected.size) return []
    signal?.throwIfAborted()
    const target = path.resolve(directory, folder)
    await fs.mkdir(target)
    const paths: string[] = []
    try {
      await remember(target)
      for (const { url, ref } of selected.values()) {
        const filename = path.join(target, path.basename(url))
        await workbenchExportWriter.writeStream(filename, streamGlxMedia(session, ref), undefined, signal)
        await remember(filename)
        paths.push(filename)
      }
      return paths
    } catch (error) {
      // A publication with an unknown outcome can leave a candidate in this
      // directory. Preserve that evidence and propagate the original failure.
      await rollback(error)
      throw error
    }
  }
  return { media, write, rollback }
}
