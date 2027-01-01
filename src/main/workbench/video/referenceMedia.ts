import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { InputVideoTrack } from 'mediabunny'
import { wavDuration } from '../admittedMediaResource'
import { encode } from './videoEncoder'

export type ReferenceMedia = { bytes: Uint8Array; mimeType: string }
export type ReferenceMetadata = { duration: number; width: number; height: number; fps: number; hasAudio: boolean }
export type ReferenceRead = {
  start: number; end: number
  frames?: boolean; audio?: boolean
  times?: number[]; fps?: number
  width?: number; height?: number
  crop?: { x: number; y: number; width: number; height: number }
}
type MediaSegment = {
  frames: { time: number; dataUrl: string }[]
  audio?: { start: number; end: number; dataUrl: string; active?: number[][] }
}

const temporaryDirectory = () => mkdtemp(path.join(tmpdir(), 'guoling-reference-'))
const release = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

/** A run owns this immutable attachment snapshot and calls dispose in its
 * finally. Concurrent reads share one source file but never their outputs. */
export class ReusableReferenceMedia implements ReferenceMedia {
  private staged?: Promise<string>
  metadata?: ReferenceMetadata

  constructor(readonly bytes: Uint8Array, readonly mimeType: string) {}

  stage(signal: AbortSignal) {
    signal.throwIfAborted()
    return this.staged ??= temporaryDirectory().then(async dir => {
      const file = path.join(dir, 'source')
      try {
        await writeFile(file, this.bytes, { signal })
        return file
      } catch (error) {
        await release(dir)
        throw error
      }
    }).catch(error => { this.staged = undefined; throw error })
  }

  async dispose() {
    const file = await this.staged?.catch(() => undefined)
    this.staged = undefined
    if (file) await release(path.dirname(file))
  }
}

// FFmpeg emits mono PCM16 at 16 kHz. Give the model timing anchors for isolated
// sounds without turning the level envelope into a transcript or event count.
function audibleRanges(wav: Buffer, start: number) {
  const offset = wav.indexOf('data')
  if (offset < 0) return
  const ranges: number[][] = []
  const block = 640 // 20 ms
  for (let pos = offset + 8, i = 0; pos < wav.length; pos += block, i++) {
    let power = 0
    const end = Math.min(pos + block, wav.length)
    for (let p = pos; p + 1 < end; p += 2) power += wav.readInt16LE(p) ** 2
    if (power < 160 ** 2 * (end - pos) / 2) continue
    const last = ranges.at(-1)
    if (last && i - last[1]! < 4) last[1] = i + 1
    else ranges.push([i, i + 1])
    if (ranges.length > 12) return
  }
  if (ranges.length > 1) return ranges.map(pair => pair.map(i => start + i * .02))
}

// The caller owns the authorized snapshot. Never reopen the user's path.
async function inspect<T>(source: ReferenceMedia, signal: AbortSignal,
  use: (metadata: ReferenceMetadata, video?: InputVideoTrack) => Promise<T>, needVideo = true) {
  signal.throwIfAborted()
  const cached = source instanceof ReusableReferenceMedia ? source.metadata : undefined
  if (cached && (!needVideo || !cached.width)) return use(cached)
  const { Input, BufferSource, MP4, WEBM, MP3, WAVE, OGG } = await import('mediabunny')
  signal.throwIfAborted()
  const input = new Input({ source: new BufferSource(source.bytes), formats: [MP4, WEBM, MP3, WAVE, OGG] })
  const dispose = () => input.dispose()
  signal.addEventListener('abort', dispose, { once: true })
  try {
    const [video] = source.mimeType.startsWith('video/') ? await input.getVideoTracks() : []
    if (cached) return await use(cached, video)
    const [audio] = await input.getAudioTracks()
    const duration = await input.computeDuration()
    if (!(duration > 0 && Number.isFinite(duration)) || !video && !audio) throw new Error('未能读取媒体的时长或音视频轨道。')
    const width = video ? await video.getDisplayWidth() : 0
    const height = video ? await video.getDisplayHeight() : 0
    const fps = video ? (await video.computePacketStats(120)).averagePacketRate : 0
    const metadata = { duration, width, height, fps: Number.isFinite(fps) ? fps : 0, hasAudio: !!audio }
    if (source instanceof ReusableReferenceMedia) source.metadata = metadata
    return await use(metadata, video)
  } finally {
    signal.removeEventListener('abort', dispose)
    dispose()
    signal.throwIfAborted()
  }
}

export function referenceMetadata(source: ReferenceMedia, signal = new AbortController().signal) {
  return inspect(source, signal, async metadata => metadata, false)
}

async function withSource<T>(source: ReferenceMedia, signal: AbortSignal, run: (input: string, dir: string) => Promise<T>) {
  const dir = await temporaryDirectory()
  try {
    if (source instanceof ReusableReferenceMedia) return await run(await source.stage(signal), dir)
    const input = path.join(dir, 'source')
    await writeFile(input, source.bytes, { signal })
    return await run(input, dir)
  } finally {
    await release(dir)
  }
}

async function decode(args: string[], signal: AbortSignal) {
  await encode(args, signal).catch(() => {
    signal.throwIfAborted()
    throw new Error('无法解码所选音视频片段。')
  })
}

/** A client that accepts video URLs must receive only the cited interval.
 * Re-encode after trimming so key-frame preroll and muted tracks stay local. */
export async function referenceMp4(source: ReferenceMedia, options: { start: number; end: number; audio: boolean },
  signal = new AbortController().signal): Promise<Uint8Array> {
  const { start, audio } = options
  const { width, height, hasAudio, end, first } = await inspect(source, signal, async (metadata, video) => {
    if (!video) throw new Error('所选媒体没有视频画面。')
    const end = Math.min(options.end, metadata.duration)
    if (!(start >= 0 && end > start && end - start <= 60)) throw new Error('请指定原片内最多 60 秒的视频选段。')
    // The first visible frame may span the entire selection, even when its PTS precedes the cut.
    const { EncodedPacketSink } = await import('mediabunny')
    const frame = await new EncodedPacketSink(video).getPacket(start, { metadataOnly: true })
    return { ...metadata, end, first: frame?.timestamp ?? start }
  })
  const scale = Math.min(1, 960 / Math.max(width, height))
  const even = (v: number) => Math.max(2, Math.round(v * scale / 2) * 2)
  const seek = Math.max(0, first - .25)
  return withSource(source, signal, async (input, dir) => {
    const output = path.join(dir, 'selection.mp4')
    const video = `trim=start=${first}:end=${end},setpts='max(0,PTS-${start}/TB)',scale=${even(width)}:${even(height)},setsar=1`
    await decode(['-copyts', '-ss', String(seek), '-t', String(end - seek + .1), '-i', input,
      '-map', '0:v:0', '-vf', video, '-fps_mode', 'passthrough', '-enc_time_base:v', 'filter',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '22',
      ...(audio && hasAudio ? ['-map', '0:a:0', '-af', `atrim=start=${start}:end=${end},asetpts=PTS-${start}/TB`, '-c:a', 'aac'] : ['-an']),
      '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', '-t', String(end - start), output], signal)
    return readFile(output, { signal })
  })
}

function sampleTimes({ start, times, fps = 1 }: ReferenceRead, end: number) {
  if (times) {
    if (times.length > 24 || times.some(t => !Number.isFinite(t) || t < start || t >= end))
      throw new Error('只可指定选段内最多 24 个画面时刻，终点不含。')
    return [...new Set(times)].sort((a, b) => a - b)
  }
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('视频采样帧率必须为正数。')
  if (start + 24 / fps < end) throw new Error('单次最多读取 24 帧，请缩短选段或降低采样帧率。')
  return Array.from({ length: 24 }, (_, i) => start + i / fps).filter(time => time < end)
}

function frameFilter(metadata: ReferenceMetadata, options: ReferenceRead, timestamps: number[]) {
  const { x, y, width: w, height: h } = options.crop ?? { x: 0, y: 0, width: metadata.width, height: metadata.height }
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w > metadata.width || y + h > metadata.height) throw new Error('裁剪范围超出视频画面。')
  const ratio = options.width ? options.width / w : options.height ? options.height / h : Math.min(1, 640 / Math.max(w, h))
  const width = options.width ?? Math.max(1, Math.round(w * ratio))
  const height = options.height ?? Math.max(1, Math.round(h * ratio))
  if (![width, height].every(v => Number.isInteger(v) && v > 0) || width * height > 2048 ** 2)
    throw new Error('请指定有效的画面尺寸，单帧不超过 4194304 像素。')
  const select = timestamps.map(t => `lte(abs(t-${t}),0.00001)`).join('+')
  return [`select='${select}'`, ...(options.crop ? [`crop=${w}:${h}:${x}:${y}:exact=1`] : []),
    `scale=${width}:${height}`, 'setsar=1'].join(',')
}

/** Absolute source times, [start, end). Sample what was on screen at each
 * instant, including variable-rate clips and several instants in one frame. */
export async function readReferenceMedia(source: ReferenceMedia, options: ReferenceRead,
  signal = new AbortController().signal): Promise<MediaSegment> {
  const { start } = options
  if (!(start >= 0 && options.end > start && Number.isFinite(options.end))) throw new Error('无效的音视频时段。')
  const { metadata, samples, windows } = await inspect(source, signal, async (metadata, video) => {
    const end = Math.min(options.end, metadata.duration)
    if (end <= start) throw new Error('所选时段超出原片。')
    if (options.audio && metadata.hasAudio && end - start > 60) throw new Error('单次只可读取 60 秒原声，请缩短选段。')
    const samples: { time: number; frame: number }[] = []
    const windows: number[][] = []
    if (video && options.frames !== false) {
      const { EncodedPacketSink } = await import('mediabunny')
      const sink = new EncodedPacketSink(video)
      let frame = -1
      for (const time of sampleTimes(options, end)) {
        signal.throwIfAborted()
        const packet = await sink.getPacket(time, { metadataOnly: true }) ?? await sink.getFirstPacket({ metadataOnly: true })
        if (!packet || packet.timestamp >= end) continue
        const at = packet.timestamp
        const previous = windows.at(-1)?.at(-1)
        // Seek across long gaps. Pictures in one GOP share the same decode.
        if (previous === undefined || at - previous > 2 &&
          ((await sink.getKeyPacket(at, { metadataOnly: true }))?.timestamp ?? previous) > previous)
          windows.push([])
        if (previous !== at) { windows.at(-1)!.push(at); ++frame }
        samples.push({ time, frame })
      }
    }
    return { metadata, samples, windows }
  }, options.frames !== false)
  const end = Math.min(options.end, metadata.duration)
  const audio = options.audio && metadata.hasAudio
  const result: MediaSegment = { frames: [] }
  if (!windows.length && !audio) return result
  return withSource(source, signal, async (input, dir) => {
    const wav = path.join(dir, 'clip.wav')
    const args = ['-copyts', '-filter_threads', '1']
    const addWindow = (first: number, last: number, omit: '-an' | '-vn') => {
      const seek = Math.max(0, first - .25)
      args.push('-ss', String(seek), '-t', String(last - seek + .1), '-threads', '1', omit, '-i', input)
    }
    for (const points of windows) addWindow(points[0]!, points.at(-1)!, '-an')
    if (audio) addWindow(start, end, '-vn')
    const pictures = windows.flatMap((points, index) => {
      args.push('-map', `${index}:v:0`, '-vf', frameFilter(metadata, options, points),
        '-fps_mode', 'passthrough', '-threads', '1', '-q:v', '3', '-map_metadata', '-1', path.join(dir, `${index}-%d.jpg`))
      return points.map((_, n) => path.join(dir, `${index}-${n + 1}.jpg`))
    })
    if (audio) args.push('-map', `${windows.length}:a:0`, '-af', `atrim=start=${start}:end=${end},asetpts=PTS-${start}/TB,aresample=16000:first_pts=0`,
      '-ac', '1', '-c:a', 'pcm_s16le', '-map_metadata', '-1', wav)
    await decode(args, signal)
    const images = await Promise.all(pictures.map(async filename => {
      const bytes = await readFile(filename, { signal }).catch(() => {
        signal.throwIfAborted()
        throw new Error('未取得指定时刻的画面。')
      })
      return 'data:image/jpeg;base64,' + bytes.toString('base64')
    }))
    result.frames = samples.map(({ time, frame }) => ({ time, dataUrl: images[frame]! }))
    if (audio) {
      const bytes = await readFile(wav, { signal })
      const duration = wavDuration(bytes)
      if (duration) result.audio = { start, end: Math.min(end, start + duration), active: audibleRanges(bytes, start),
        dataUrl: 'data:audio/wav;base64,' + bytes.toString('base64') }
    }
    return result
  })
}
