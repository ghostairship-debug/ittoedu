import { open } from 'node:fs/promises'
import type { WebFrameMain } from 'electron'
import type { VideoAudio } from '../../../shared/html/videoAudio'
import { connectVideoAudio } from '../../../shared/html/videoAudioRuntime'
import { captureContexts } from './audioContextCapture'
import { captureFilmCues, measureSound, listenRadius, trackNames } from './filmListen'
import { observeNewAudio, runFrameScript } from './videoClock'

const sampleRate = 48_000
const exporter = "window[Symbol.for('guoling.export.audio')]"

type Playback = { playing: boolean; position: number; rate: number }
type Clip = {
  start: number; end: number; position: number; rate: number; loop: boolean; volume: number
  buffer: AudioBuffer; mix?: VideoAudio; track?: string
}
type MediaClip = Omit<Clip, 'buffer'> & { element?: HTMLMediaElement; src: string; expectAudio?: boolean; keepMix?: boolean }
type VideoMix = () => { audio: VideoAudio; time: number; rate: number }
type AudioPlan = { audio: boolean; timedOnly?: boolean; speechEnd?: number; warnings: string[] }
type SpeechSpan = [start: number, end: number, keepMix?: boolean]
type Duck = [fadeOut: number, start: number, end: number, fadeIn: number]
type FramePlan = AudioPlan & { speech?: SpeechSpan[]; played?: boolean }

// Installed before the authored scripts, only in the isolated export window.
// All times are relative to this frame until the recording's origin is known.
function installAudio(capture: typeof captureContexts, duration: number, sampleRate: number,
  connect: typeof connectVideoAudio, observeAudio: typeof observeNewAudio, review?: typeof captureFilmCues, radius = 0) {
  const globals = window as unknown as Record<symbol, unknown>
  const clock = globals[Symbol.for('guoling.export.clock')] as {
    time: number; offset: number; finishAudio(end: number): Promise<void>
    atTime(seconds: number, run: () => void): void
  } | undefined
  const now = () => clock ? clock.time : performance.now() / 1000
  const host = topAudio()
  const contexts = (host?.capture ?? capture)(now, clock, duration, window, host?.routed)
  const departed: ReturnType<typeof contexts.finish>[] = []
  const cues = clock && review?.(clock, radius)
  let played = false
  const { warnings } = contexts
  const clips: Clip[] = []
  const events: MediaClip[] = []
  const active = new Map<HTMLMediaElement, MediaClip[]>()
  const videoMixes = new WeakMap<HTMLMediaElement, VideoMix>()
  const playing = new Set<HTMLMediaElement>()
  const sources = new Map<string, Promise<AudioBuffer | undefined>>()
  const unreadable = '部分媒体无法读取或解码，请检查素材格式和页面的资源访问限制。'
  let decoder: OfflineAudioContext | undefined
  let finished = false

  async function decode(src: string) {
    let bytes: ArrayBuffer
    try {
      const comma = src.indexOf(',')
      if (src.startsWith('data:') && comma > 0 && src.slice(0, comma).endsWith(';base64')) {
        const binary = atob(src.slice(comma + 1))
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

  // A scene may disappear before mixdown. Decode in the surviving
  // document while the scene's object URLs are still valid.
  function topAudio() {
    if (!window.top || window === window.top) return
    try {
      return Reflect.get(window.top, Symbol.for('guoling.export.audio')) as
        { source: typeof source; keep: typeof keep; capture: typeof capture; timeOrigin: number
          routed: WeakMap<HTMLMediaElement, number> } | undefined
    } catch { return } // Sandboxed scenes keep their own recorder.
  }
  function source(src: string): Promise<AudioBuffer | undefined> {
    let buffer = sources.get(src)
    if (!buffer) {
      buffer = host ? host.source(src) : decode(src)
      sources.set(src, buffer)
    }
    return buffer
  }
  function* recordedMedia() {
    for (const { element, ...clip } of events) {
      // Web Audio takes over only from the instant the element is routed.
      const routedAt = element && contexts.routed.get(element)
      if (routedAt !== undefined) clip.end = Math.min(clip.end, (routedAt - performance.timeOrigin) / 1000)
      // A silent video has no audio stream and decodeAudioData rejects it.
      if (element instanceof HTMLAudioElement || element && Reflect.get(element, 'webkitAudioDecodedByteCount'))
        clip.expectAudio = true
      yield clip
    }
  }
  function keep(removed: Omit<MediaClip, 'element'>[], tracks: ReturnType<typeof capture>, offset: number) {
    // The surviving page's clock marks the actual cut. Clone
    // plain data here to avoid retaining the detached frame or its elements.
    const cut = now()
    for (const clip of structuredClone(removed)) {
      clip.start += offset
      clip.end = Math.min(cut, clip.end + offset)
      if (clip.start < clip.end) events.push(clip)
    }
    // pagehide cannot wait for the graph to finish. Start the render now
    // and join it on the parent's clock just before mixing the final track.
    departed.push(tracks.finish(cut - offset).then(buffers => {
      for (const warning of tracks.warnings) warnings.add(warning)
      return buffers.map(({ time, buffer }) => ({ time: time + offset, buffer }))
    }))
  }
  if (host) window.addEventListener('pagehide', () => {
    // A cloned iframe may already have hidden its initial blank document.
    if (finished || !events.length && !contexts.hasTracks && !warnings.size) return
    host.keep([...recordedMedia()], contexts, clock?.offset ?? (performance.timeOrigin - host.timeOrigin) / 1000)
    finished = true
  })

  // The stepped clock reports authored seeks, never the seeks it performs to
  // sample the video image. Muting splits a clip but does not pause playback.
  function media(element: HTMLMediaElement, state: Playback) {
    if (finished) return
    const start = now()
    const previous = active.get(element)
    if (previous) {
      for (const clip of previous) clip.end = start
      active.delete(element)
    }
    if (!state.playing) {
      playing.delete(element)
      return
    }
    playing.add(element)
    if (state.rate <= 0 || contexts.routed.has(element)) return
    const src = element.src || element.currentSrc || element.querySelector('source')?.src
    if (!src) {
      if (element.srcObject && !element.muted && element.volume) warnings.add('作品中的实时媒体流未写入音轨。')
      return
    }
    played = true
    if (element.muted || !element.volume) return
    // Read the source while its object URL still exists. No paths or URLs
    // are forwarded to the main process or to FFmpeg.
    const group: MediaClip[] = []
    const add = (clip: MediaClip) => {
      void source(clip.src)
      events.push(clip)
      group.push(clip)
    }
    const edit = videoMixes.get(element)?.()
    if (edit?.audio.original !== 0) add({ start, end: Infinity, position: state.position, rate: state.rate,
      loop: element.loop, volume: element.volume, element, src, mix: edit?.audio,
      track: element instanceof HTMLAudioElement ? element.dataset.videoTrack : undefined,
      keepMix: element.hasAttribute('data-keep-music') })
    const dub = edit?.audio.dub
    if (edit && dub?.volume && edit.rate > 0 && /^data:audio\//i.test(dub.src)) {
      // Anchor narration to the edited timeline across cuts, seeks and
      // source-rate changes, including silent original videos.
      add({ start: start + Math.max(0, dub.start - edit.time) / edit.rate, end: Infinity,
        position: Math.max(0, edit.time - dub.start), rate: edit.rate, loop: false,
        volume: element.volume * dub.volume, element, src: dub.src, expectAudio: true })
    }
    active.set(element, group)
  }

  function observe(element: HTMLMediaElement, on: boolean) {
    media(element, { playing: on, position: element.currentTime, rate: element.playbackRate })
  }

  function bindVideoMix(element: HTMLMediaElement, mix: VideoMix) {
    videoMixes.set(element, mix)
    if (playing.has(element)) observe(element, true)
    return () => {
      videoMixes.delete(element)
      if (playing.has(element)) observe(element, true)
    }
  }

  if (clock) {
    // volumechange is asynchronous; several scripted changes may happen
    // during one tick. Read the clock at the actual change.
    for (const key of ['volume', 'muted', 'loop']) {
      const property = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, key)
      if (!property?.set) continue
      Object.defineProperty(HTMLMediaElement.prototype, key, { ...property, set(value) {
        property.set!.call(this, value)
        if (playing.has(this)) observe(this, !this.paused)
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
    observeAudio(watch)
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      watch(this)
      return play.call(this)
    }
  }

  async function finish(startedAt?: number, overrideDuration?: number): Promise<FramePlan> {
    const effectiveDuration = typeof overrideDuration === 'number' && Number.isFinite(overrideDuration) && overrideDuration > 0
      ? overrideDuration : duration
    const origin = clock ? -(clock.offset || 0) : (startedAt! - performance.timeOrigin) / 1000
    const end = origin + effectiveDuration
    if (cues) cues.finish()
    else await clock?.finishAudio(end)
    finished = true
    const speech: SpeechSpan[] = []
    const buffers = await Promise.all([contexts.finish(end), ...departed])
    for (const { time, buffer } of buffers.flat()) {
      if (time >= end || time + buffer.duration <= origin) continue
      clips.push({ start: time - origin, end: time - origin + buffer.duration,
        rate: 1, volume: 1, position: 0, loop: false, buffer })
    }
    for (const { src, expectAudio, ...clip } of recordedMedia()) {
      if (clip.start >= end || clip.end <= Math.max(clip.start, origin)) continue
      const buffer = await sources.get(src)
      if (!buffer) {
        if (expectAudio) warnings.add(unreadable)
        continue
      }
      if (!clip.loop && clip.position + Math.max(0, origin - clip.start) * clip.rate >= buffer.duration) continue
      if (clip.track === 'speech') {
        const naturalEnd = clip.loop ? end : clip.start + (buffer.duration - clip.position) / clip.rate
        if (Math.min(clip.end, naturalEnd) > end + 1 / sampleRate)
          warnings.add('标为对白的录音超过片尾，末段未全部写入。')
        speech.push([clip.start - origin, Math.min(clip.end, naturalEnd, end) - origin, clip.keepMix])
      }
      clips.push({ ...clip, buffer, start: clip.start - origin, end: clip.end - origin })
    }
    sources.clear()
    const timedOnly = !buffers.flat().length && !departed.length && events.every(({ element, start }) =>
      element instanceof HTMLAudioElement && element.hasAttribute('data-at') && start === Math.max(0, Number(element.dataset.at)))
    return { audio: !!clips.length, timedOnly, warnings: [...warnings], ...(speech.length && { speech }), ...(cues && { played }) }
  }

  // Render just the requested interval, so a long recording or a short
  // looping soundtrack does not require an export-length copy per frame.
  async function read(offset: number, count: number, ducks: Duck[] = [], track?: string) {
    // Warm up the speech envelope and compressor across one-second chunks.
    const lead = clips.some(c => c.mix?.denoise || c.mix?.normalize) ? Math.min(offset, sampleRate / 4) : 0
    const start = (offset - lead) / sampleRate, end = (offset + count) / sampleRate
    let mix: OfflineAudioContext | undefined
    for (const clip of clips) {
      if (clip.start >= end || clip.end <= start) continue
      if (track) {
        const kind = clip.track === 'speech' || clip.track === 'music' || clip.track === 'sfx' ? clip.track : 'other'
        if (kind !== track) continue
      }
      const from = Math.max(start, clip.start)
      const pos = clip.position + (from - clip.start) * clip.rate
      if (!clip.loop && pos >= clip.buffer.duration) continue
      mix ??= new OfflineAudioContext(2, count + lead, sampleRate)
      const source = mix.createBufferSource()
      source.buffer = clip.buffer
      source.playbackRate.value = clip.rate
      source.loop = clip.loop
      const gain = mix.createGain()
      gain.gain.value = clip.volume
      if (clip.track === 'music' || clip.track === 'sfx') {
        // Several marked impacts can coincide with a single word. Keep the
        // effect audible below speech, with its original level between lines.
        const low = clip.volume * 10 ** ((clip.track === 'sfx' ? -18 : -8) / 20)
        // A chunk can begin halfway through either ramp. Interpolate at its
        // first sample, then let Web Audio automate the rest at sample rate.
        for (const [fadeOut, on, off, fadeIn] of ducks) {
          if (on > start) {
            const at = Math.max(fadeOut, start)
            gain.gain.setValueAtTime(low + (clip.volume - low) * (on - at) / (on - fadeOut), at - start)
            gain.gain.linearRampToValueAtTime(low, on - start)
          } else if (off > start) gain.gain.setValueAtTime(low, 0)
          const at = Math.max(off, start)
          gain.gain.setValueAtTime(low + (clip.volume - low) * (at - off) / (fadeIn - off), at - start)
          gain.gain.linearRampToValueAtTime(clip.volume, fadeIn - start)
        }
      }
      connect(source, clip.mix).connect(gain).connect(mix.destination)
      source.start(from - start, Math.max(0, pos) % clip.buffer.duration)
      source.stop(Math.min(end, clip.end) - start)
    }
    if (!mix) return ''
    const chunk = await mix.startRendering()
    const left = chunk.getChannelData(0), right = chunk.getChannelData(1)
    const pcm = new Float32Array(count * 2)
    for (let i = 0; i < count; i++) {
      pcm[2 * i] = left[lead + i]
      pcm[2 * i + 1] = right[lead + i]
    }
    const bytes = new Uint8Array(pcm.buffer)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(binary)
  }

  globals[Symbol.for('guoling.export.audio')] = { media, step: contexts.step, finish, read, source, keep,
    capture, routed: contexts.routed, timeOrigin: performance.timeOrigin,
    reviewFilm: cues?.reviewFilm,
    bindVideoMix: clock ? bindVideoMix : undefined }
}

export function videoAudioSource(duration: number, listen = false) {
  const review = listen ? `, ${captureFilmCues}, ${listenRadius}` : ''
  return `((__name) => (${installAudio})(${captureContexts}, ${duration}, ${sampleRate}, ${connectVideoAudio}, ${observeNewAudio}${review}))(fn => fn)`
}

// Merge overlapping fades across all frames so short pauses stay quiet.
function speechFades(sorted: SpeechSpan[]) {
  const ducks: Duck[] = []
  for (const [on, off] of sorted) {
    const previous = ducks.at(-1)
    if (previous && on - .12 <= previous[3]) {
      previous[2] = Math.max(previous[2], off)
      previous[3] = previous[2] + .3
    } else ducks.push([on - .12, on, off, off + .3])
  }
  return ducks
}

async function prepareAudio(frames: readonly WebFrameMain[], signal?: AbortSignal, startedAt?: number, duration?: number) {
  let played = false
  const warnings = new Set<string>()
  const contributors: WebFrameMain[] = []
  const speech: SpeechSpan[] = []
  let timedOnly = frames.length === 1
  let speechEnd: number | undefined
  for (const frame of frames) {
    signal?.throwIfAborted()
    try {
      const plan = await runFrameScript(frame, `${exporter}?.finish(${startedAt}, ${duration})`, signal) as FramePlan | undefined
      timedOnly &&= !!plan?.timedOnly
      if (plan?.played) played = true
      if (plan?.audio) {
        contributors.push(frame)
        for (const [start, end, keepMix] of plan.speech ?? []) {
          speechEnd = Math.max(speechEnd ?? 0, end)
          // A line layered over the original mix still counts as speech. Exclude
          // it before merging so it cannot extend any neighbouring fades.
          if (!keepMix) speech.push([start, end])
        }
      }
      for (const warning of plan?.warnings ?? []) warnings.add(warning)
    } catch {
      signal?.throwIfAborted()
      timedOnly = false
      warnings.add('部分页面的声音未能导出。')
    }
  }
  speech.sort((a, b) => a[0] - b[0])
  const ducks = speechFades(speech)
  async function read(offset: number, count: number, track?: string) {
    const pcm = new Float32Array(2 * count)
    const overlaps = (d: Duck) => d[0] < (offset + count) / sampleRate && d[3] > offset / sampleRate
    const fades = JSON.stringify(ducks.filter(overlaps))
    for (const frame of contributors) {
      signal?.throwIfAborted()
      const chunk = await runFrameScript(frame, `${exporter}.read(${offset},${count},${fades},${JSON.stringify(track)})`, signal) as string
      if (!chunk) continue
      const bytes = Buffer.from(chunk, 'base64')
      if (bytes.length !== pcm.byteLength) throw new Error('音轨数据长度不正确。')
      const samples = bytes.byteOffset % 4 === 0
        ? new Float32Array(bytes.buffer, bytes.byteOffset, pcm.length)
        : new Float32Array(Uint8Array.from(bytes).buffer, 0, pcm.length)
      for (let i = 0; i < pcm.length; i++) pcm[i] += samples[i]
    }
    return pcm
  }
  return { read, played, plan: { audio: !!contributors.length, timedOnly, warnings: [...warnings], speechEnd } }
}

async function sampleLevels({ read, played, plan }: Awaited<ReturnType<typeof prepareAudio>>,
  seconds: number[], duration: number, signal?: AbortSignal) {
  const results: { seconds: number; sound: string; from: number; to: number; measurement?: ReturnType<typeof measureSound> }[] = []
  for (const time of seconds) {
    signal?.throwIfAborted()
    const offset = Math.round(Math.max(0, time - listenRadius) * sampleRate)
    const count = Math.round(Math.min(duration, time + listenRadius) * sampleRate) - offset
    let measurement: ReturnType<typeof measureSound> | undefined
    if (count > 0 && (played || plan.audio)) {
      try {
        const tracks = await Promise.all(Object.keys(trackNames).map(track => read(offset, count, track)))
        measurement = measureSound(tracks, !!plan.warnings.length)
      } catch { signal?.throwIfAborted() }
    }
    results.push({ seconds: time, from: offset / sampleRate, to: (offset + count) / sampleRate,
      sound: measurement?.sound ?? '无法取样', measurement })
  }
  return results
}

/** Sample the same post-gain graph as the movie, only at the chosen instants. */
export async function listenVideoAudio(frames: readonly WebFrameMain[], seconds: number[], duration: number,
  signal: AbortSignal) {
  const windowEnd = seconds.length ? Math.min(duration, Math.max(...seconds) + listenRadius) : duration
  return sampleLevels(await prepareAudio(frames, signal, undefined, windowEnd), seconds, duration, signal)
}

/** Interleaved stereo f32le for FFmpeg. Only the export's own frames contribute. */
export async function writeVideoAudio(frames: readonly WebFrameMain[], path: string, duration: number,
  signal?: AbortSignal, startedAt?: number, samples?: { seconds: number; sound?: string }[]): Promise<AudioPlan> {
  const graph = await prepareAudio(frames, signal, startedAt)
  const { read, plan } = graph
  // finish() consumes the recorder. Measure the selected windows from this
  // same timeline, including actual automation and cross-track ducking.
  if (samples?.length) {
    const levels = await sampleLevels(graph, samples.map(sample => sample.seconds), duration, signal)
    for (const [i, sample] of samples.entries()) sample.sound = levels[i]?.sound
  }
  if (!plan.audio) return plan
  const file = await open(path, 'w')
  try {
    const length = Math.round(duration * sampleRate)
    const windows = (samples ?? []).map(sample => ({ sample, energy: 0,
      start: Math.round(Math.max(0, sample.seconds - listenRadius) * sampleRate),
      end: Math.min(length, Math.round((sample.seconds + listenRadius) * sampleRate)) }))
    for (let offset = 0; offset < length; offset += sampleRate) {
      const count = Math.min(length - offset, sampleRate)
      const pcm = await read(offset, count)
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, pcm[i]))
      // Use the actual post-clamp stereo samples sent to both encoders.
      for (const window of windows) {
        const end = 2 * Math.min(count, window.end - offset)
        for (let i = 2 * Math.max(0, window.start - offset); i < end; i++) window.energy += pcm[i] ** 2
      }
      await file.writeFile(pcm)
    }
    for (const { sample, energy, start, end } of windows)
      if (energy > 0) sample.sound += '，混音' + Math.round(10 * Math.log10(energy / (2 * (end - start)))) + ' dBFS'
  } finally {
    await file.close()
  }
  return plan
}
