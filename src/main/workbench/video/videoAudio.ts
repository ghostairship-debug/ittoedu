import { open } from 'node:fs/promises'
import type { WebFrameMain } from 'electron'
import { captureContexts } from './audioContextCapture'

const sampleRate = 48_000
const exporter = "window[Symbol.for('guoling.export.audio')]"

type Playback = { playing: boolean; position: number; rate: number }
type Clip = {
  start: number; end: number; position: number; rate: number; loop: boolean; volume: number
  buffer: AudioBuffer
}
type MediaClip = Omit<Clip, 'buffer'> & { element: HTMLMediaElement; src: string }
type AudioPlan = { audio: boolean; warnings: string[] }

// Installed before the authored scripts, only in the isolated export window.
// All times are relative to this frame until the recording's origin is known.
function installAudio(capture: typeof captureContexts, duration: number, sampleRate: number) {
  const globals = window as unknown as Record<symbol, unknown>
  const clock = globals[Symbol.for('guoling.export.clock')] as { time: number; offset: number } | undefined
  const now = () => clock ? clock.time : performance.now() / 1000
  const contexts = capture(now, !!clock, duration)
  const { warnings } = contexts
  const clips: Clip[] = []
  const events: MediaClip[] = []
  const active = new Map<HTMLMediaElement, MediaClip>()
  const playing = new Set<HTMLMediaElement>()
  const sources = new Map<string, Promise<AudioBuffer | undefined>>()
  const unreadable = '部分媒体无法读取或解码，请检查素材格式和页面的资源访问限制。'
  let decoder: OfflineAudioContext | undefined
  let finished = false

  async function decode(src: string) {
    let bytes: ArrayBuffer
    try {
      if (src.startsWith('data:') && src.slice(0, src.indexOf(',')).endsWith(';base64')) {
        const binary = atob(src.slice(src.indexOf(',') + 1))
        const data = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i)
        bytes = data.buffer
      } else {
        const response = await fetch(src)
        if (!response.ok) throw new Error()
        bytes = await response.arrayBuffer()
      }
    } catch {
      warnings.add(unreadable)
      return undefined
    }
    decoder ??= new OfflineAudioContext(2, 1, sampleRate)
    return decoder.decodeAudioData(bytes).catch(() => undefined)
  }

  // The stepped clock reports authored seeks, never the seeks it performs to
  // sample the video image. Muting splits a clip but does not pause playback.
  function media(element: HTMLMediaElement, state: Playback) {
    if (finished) return
    const start = now()
    const previous = active.get(element)
    if (previous) {
      previous.end = start
      active.delete(element)
    }
    if (!state.playing) {
      playing.delete(element)
      return
    }
    playing.add(element)
    if (element.muted || !element.volume || state.rate <= 0 || contexts.routed.has(element)) return
    const src = element.src || element.currentSrc || element.querySelector('source')?.src
    if (!src) {
      if (element.srcObject) warnings.add('作品中的实时媒体流未写入音轨。')
      return
    }
    // Read the source while its object URL still exists. No paths or URLs
    // are forwarded to the main process or to FFmpeg.
    if (!sources.has(src)) sources.set(src, decode(src))
    const clip = { start, end: Infinity, position: state.position, rate: state.rate, loop: element.loop,
      volume: element.volume, element, src }
    events.push(clip)
    active.set(element, clip)
  }

  function observe(element: HTMLMediaElement, on: boolean) {
    media(element, { playing: on, position: element.currentTime, rate: element.playbackRate })
  }

  if (clock) {
    // volumechange is asynchronous; several scripted changes may happen
    // during one tick. Read the clock at the actual change.
    for (const key of ['volume', 'muted', 'loop']) {
      const property = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, key)
      if (!property?.set) continue
      Object.defineProperty(HTMLMediaElement.prototype, key, { ...property, set(value) {
        property.set!.call(this, value)
        if (playing.has(this)) observe(this, true)
      } })
    }
  } else {
    // Listen to autoplay in the document and also to detached new Audio().
    const watched = new WeakSet<HTMLMediaElement>()
    function watch(element: HTMLMediaElement) {
      if (watched.has(element)) return
      watched.add(element)
      for (const event of ['pause', 'ended', 'emptied', 'waiting', 'seeking'])
        element.addEventListener(event, () => observe(element, false))
      for (const event of ['playing', 'seeked', 'volumechange', 'ratechange'])
        element.addEventListener(event, () => {
          if (event === 'playing' || event === 'seeked' || playing.has(element))
            observe(element, !element.paused && !element.ended && !element.seeking)
        })
    }
    document.addEventListener('playing', e => {
      if (e.target instanceof HTMLMediaElement) watch(e.target)
    }, true)
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      watch(this)
      return play.call(this)
    }
  }

  async function finish(startedAt?: number): Promise<AudioPlan> {
    finished = true
    const origin = clock ? -(clock.offset || 0) : (startedAt! - performance.timeOrigin) / 1000
    const end = origin + duration
    const buffers = await contexts.finish(end)
    for (const { time, buffer } of buffers) {
      if (time >= end || time + buffer.duration <= origin) continue
      clips.push({ start: time - origin, end: time - origin + buffer.duration,
        rate: 1, volume: 1, position: 0, loop: false, buffer })
    }
    for (const { src, element, ...clip } of events) {
      if (clip.start >= end || clip.end <= Math.max(clip.start, origin) || contexts.routed.has(element)) continue
      const buffer = await sources.get(src)
      if (!buffer) {
        // A silent video has no audio stream and decodeAudioData rejects it.
        if (element instanceof HTMLAudioElement || Reflect.get(element, 'webkitAudioDecodedByteCount'))
          warnings.add(unreadable)
        continue
      }
      if (!clip.loop && clip.position + Math.max(0, origin - clip.start) * clip.rate >= buffer.duration) continue
      clips.push({ ...clip, buffer, start: clip.start - origin, end: clip.end - origin })
    }
    sources.clear()
    return { audio: !!clips.length, warnings: [...warnings] }
  }

  // Render just the requested interval, so a long recording or a short
  // looping soundtrack does not require an export-length copy per frame.
  async function read(offset: number, count: number) {
    const start = offset / sampleRate, end = (offset + count) / sampleRate
    let mix: OfflineAudioContext | undefined
    for (const clip of clips) {
      if (clip.start >= end || clip.end <= start) continue
      const from = Math.max(start, clip.start)
      const pos = clip.position + (from - clip.start) * clip.rate
      if (!clip.loop && pos >= clip.buffer.duration) continue
      mix ??= new OfflineAudioContext(2, count, sampleRate)
      const source = mix.createBufferSource()
      source.buffer = clip.buffer
      source.playbackRate.value = clip.rate
      source.loop = clip.loop
      const gain = mix.createGain()
      gain.gain.value = clip.volume
      source.connect(gain).connect(mix.destination)
      source.start(from - start, Math.max(0, pos) % clip.buffer.duration)
      source.stop(Math.min(end, clip.end) - start)
    }
    if (!mix) return ''
    const chunk = await mix.startRendering()
    const left = chunk.getChannelData(0), right = chunk.getChannelData(1)
    const pcm = new Float32Array(count * 2)
    for (let i = 0; i < count; i++) {
      pcm[2 * i] = left[i]
      pcm[2 * i + 1] = right[i]
    }
    const bytes = new Uint8Array(pcm.buffer)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(binary)
  }

  globals[Symbol.for('guoling.export.audio')] = { media, step: contexts.step, finish, read }
}

export function videoAudioSource(duration: number) {
  return `((__name) => (${installAudio})(${captureContexts}, ${duration}, ${sampleRate}))(fn => fn)`
}

/** Interleaved stereo f32le for FFmpeg. Only the export's own frames contribute. */
export async function writeVideoAudio(frames: readonly WebFrameMain[], path: string, duration: number,
  signal?: AbortSignal, startedAt?: number): Promise<AudioPlan> {
  const warnings = new Set<string>()
  const contributors: WebFrameMain[] = []
  for (const frame of frames) {
    signal?.throwIfAborted()
    try {
      const plan = await frame.executeJavaScript(`${exporter}?.finish(${startedAt})`) as AudioPlan | undefined
      if (plan?.audio) contributors.push(frame)
      for (const warning of plan?.warnings ?? []) warnings.add(warning)
    } catch {
      signal?.throwIfAborted()
      warnings.add('部分页面的声音未能导出。')
    }
  }
  if (!contributors.length) return { audio: false, warnings: [...warnings] }
  const file = await open(path, 'w')
  try {
    const length = Math.round(duration * sampleRate)
    for (let offset = 0; offset < length; offset += sampleRate) {
      const count = Math.min(length - offset, sampleRate)
      const pcm = new Float32Array(2 * count)
      for (const frame of contributors) {
        signal?.throwIfAborted()
        const chunk = await frame.executeJavaScript(`${exporter}.read(${offset},${count})`) as string
        if (!chunk) continue
        const bytes = Buffer.from(chunk, 'base64')
        if (bytes.length !== pcm.byteLength) throw new Error('音轨数据长度不正确。')
        const samples = new Float32Array(bytes.buffer, bytes.byteOffset, pcm.length)
        for (let i = 0; i < pcm.length; i++) pcm[i] += samples[i]
      }
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, pcm[i]))
      await file.writeFile(pcm)
    }
  } finally {
    await file.close()
  }
  return { audio: true, warnings: [...warnings] }
}
