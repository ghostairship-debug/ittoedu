import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { InputVideoTrack } from 'mediabunny'
import type { VideoExportRequest } from '../../../shared/workbench/videoExport'
import { encode } from './videoEncoder'

async function readPicture(fileName: string, signal: AbortSignal, use: (track: InputVideoTrack) => Promise<number>) {
  signal.throwIfAborted()
  const { FilePathSource, Input, MP4 } = await import('mediabunny')
  const file = new Input({ source: new FilePathSource(fileName), formats: [MP4] })
  try {
    const [track] = await file.getVideoTracks() // Same stream as FFmpeg's 0:v:0.
    signal.throwIfAborted()
    if (!track) throw new Error('原片没有视频画面。')
    return await use(track)
  } finally { file.dispose() }
}

/** B frames may reference a later picture already in decode order. Cut only
 * where the first n packets also cover the first n presentation frames. */
export async function splicePrefixFrames(prefix: string, frames: number, input: VideoExportRequest,
  signal: AbortSignal, boundaries?: Set<number>) {
  signal.throwIfAborted()
  if (frames <= 0) return 0
  const { width, height, fps } = input
  try {
    return await readPicture(prefix, signal, async track => {
      if (await track.getCodec() !== 'avc' || await track.getCodedWidth() !== width || await track.getCodedHeight() !== height
        || await track.getRotation() || await track.getFlip() || await track.getDisplayWidth() !== width
        || await track.getDisplayHeight() !== height) return 0
      const { EncodedPacketSink } = await import('mediabunny')
      const sink = new EncodedPacketSink(track)
      // An average rate alone cannot distinguish CFR from duplicated or missing instants.
      const seen = new Set<number>()
      let end = 0, safe = 0
      for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
        signal.throwIfAborted()
        const time = packet.timestamp * fps, index = Math.round(time)
        if (index < 0 || seen.has(index) || Math.abs(time - index) > 1e-6 || Math.abs(packet.duration * fps - 1) > 1e-6) return 0
        seen.add(index)
        end = Math.max(end, index + 1)
        if (seen.size === end && end <= frames) {
          safe = end
          boundaries?.add(end)
        }
      }
      return seen.size === end && (boundaries ? end === frames : end >= frames) ? safe : 0
    })
  } catch {
    signal.throwIfAborted()
    return 0
  }
}

/** Segments are encoder outputs in the same private directory. */
export async function concatSegments(files: { file: string; frames: number }[], fps: number,
  destination: string, signal: AbortSignal) {
  const list = path.join(path.dirname(destination), 'segments.ffconcat')
  const lines = files.map(({ file, frames }) => 'file ' + path.basename(file) + '\nduration ' + frames / fps)
  try {
    await writeFile(list, ['ffconcat version 1.0', ...lines, ''].join('\n'), { signal })
    await encode(['-f', 'concat', '-i', list, '-map', '0:v:0', '-c:v', 'copy', '-movflags', '+faststart', destination], signal)
  } finally {
    await Promise.all([list, ...files.map(f => f.file)].map(file => rm(file, { force: true })))
  }
}

/** Count packets instead of seeking by time: MP4 decode timestamps can start below zero. */
export async function splicePicture(input: VideoExportRequest, prefix: string, frames: number,
  tail: string | undefined, destination: string, signal: AbortSignal) {
  const take = ['-i', prefix, '-map', '0:v:0', '-c:v', 'copy', '-frames:v', String(frames)]
  const finish = ['-movflags', '+faststart', destination]
  if (!tail) return encode([...take, ...finish], signal)
  const directory = path.dirname(destination)
  const cut = path.join(directory, 'prefix-cut.mp4'), list = path.join(directory, 'splice.ffconcat')
  try {
    // The concat demuxer expects a shared time base even for identical frame rates.
    const scale = await readPicture(tail, signal, track => track.getTimeResolution())
    await encode([...take, '-video_track_timescale', String(scale), cut], signal)
    // The exact span avoids MP4's rounded movie duration moving the join.
    await writeFile(list, `ffconcat version 1.0\nfile prefix-cut.mp4\nduration ${frames / input.fps}\nfile ${path.basename(tail)}\n`, { signal })
    await encode(['-f', 'concat', '-i', list, '-map', '0:v:0', '-c:v', 'copy', ...finish], signal)
  } finally {
    await Promise.all([rm(list, { force: true }), rm(cut, { force: true })])
  }
}
