import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import type { ClipEvidenceInput } from '../workbench/studio/clipEvidence'

/** Use the session's playback grant for preview. Only decode requested
 * source ranges for evidence, keeping at most the current container chunk. */
export async function glxClipSource(scope: GlxDocumentScope, project: ProjectData, path: string): Promise<{
  source: ClipEvidenceInput['source']; mimeType: string; url: string; release(): void
}> {
  const bytes = project.files[path]
  if (bytes instanceof Uint8Array && !project.manifest.media?.includes(path)) {
    const mimeType = fileResourceMime(path)
    const source = new Blob([Uint8Array.from(bytes)], { type: mimeType })
    const url = URL.createObjectURL(source)
    return { source, mimeType, url, release: () => URL.revokeObjectURL(url) }
  }
  const glx = window.desktopAPI.glx!
  const { url, size, chunkSize, mimeType } = await glx({ type: 'media-source', ...scope, path })
  let last: { index: number; data: Promise<Uint8Array> } | undefined
  let closed = false
  return {
    url, mimeType,
    release() { closed = true; last = undefined },
    source: {
      getSize() { last = undefined; return size },
      async read(start, end) {
        const result = new Uint8Array(end - start)
        for (let index = Math.floor(start / chunkSize); index * chunkSize < end; index++) {
          if (closed) throw new Error('已关闭当前片段。')
          if (last?.index !== index)
            last = { index, data: glx({ type: 'media-chunk', ...scope, path, index }) }
          const chunk = await last.data
          const base = index * chunkSize
          result.set(chunk.subarray(Math.max(0, start - base), end - base), Math.max(0, base - start))
        }
        return result
      },
    },
  }
}
