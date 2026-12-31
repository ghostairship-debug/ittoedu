import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import path from 'node:path'
import type { VideoExportRequest } from '../../../shared/workbench/videoExport'
import { videoFrameCount } from './videoClock'
import { splicePrefixFrames } from './videoSplice'

export type PicturePrefix = { file: string; frames: number }

/** Explicit replacement of a user-selected soundtrack or ending. */
export async function picturePrefix(original: string, keepUntil: number, input: VideoExportRequest,
  directory: string, signal: AbortSignal): Promise<PicturePrefix | undefined> {
  if (!(keepUntil > 0 && keepUntil <= input.duration)) throw new Error('保留原片的截止秒数应在片长以内。')
  signal.throwIfAborted()
  // Inspect and splice the same bytes even if the user replaces the original
  // while the current page is playing through the preceding sound cues.
  const file = path.join(directory, 'previous.mp4')
  await copyFile(original, file)
  const requested = videoFrameCount(keepUntil, input.fps)
  const frames = await splicePrefixFrames(file, requested, input, signal)
  return frames ? { file, frames } : undefined
}

export type PublishedPicture = { file: string; sha256: string; pictureFrames: string }
const frameSize = 32

/** The first different composited frame ends automatic reuse, even for
 * a nominally sound-only edit. Never infer independence from HTML or JS. */
export async function submittedPictures(input: VideoExportRequest, directory: string, signal: AbortSignal,
  previous?: PublishedPicture) {
  const ids = Buffer.alloc(videoFrameCount(input.duration, input.fps) * frameSize)
  const boundaries = new Set<number>()
  const file = path.join(directory, 'previous.mp4')
  async function originalFrames() {
    if (!previous) return
    try {
      await copyFile(previous.file, file)
      // Inspect and splice the same private copy. A replaced file can never
      // supply the video stream for a past delivery's raw frame identities.
      const hash = createHash('sha256')
      for await (const part of createReadStream(file, { signal })) hash.update(part)
      if (hash.digest('hex') !== previous.sha256) return
      const data = Buffer.from(previous.pictureFrames, 'base64')
      if (data.length % frameSize || !await splicePrefixFrames(file, data.length / frameSize, input, signal, boundaries)) return
      return data
    } catch { signal.throwIfAborted() } // Removed, unavailable or incompatible. Stream the current movie.
  }
  const before = await originalFrames()
  return {
    file, boundaries, comparing: !!before,
    record(index: number, image: Buffer) {
      const start = index * frameSize
      const id = createHash('sha256').update(image).digest()
      id.copy(ids, start)
      return before && id.equals(before.subarray(start, start + frameSize))
    },
    packed: () => ids.toString('base64'),
  }
}
