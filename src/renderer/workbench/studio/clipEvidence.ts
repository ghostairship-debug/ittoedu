import type { CustomSourceOptions, Input } from 'mediabunny'

export interface ClipEvidenceInput {
  source: Uint8Array | Blob | Pick<CustomSourceOptions, 'getSize' | 'read'>
  mimeType: string
  /** Seconds on the original recording, independent of playback speed. */
  start: number
  end: number
  currentTime?: number
  frames?: 'sample' | 'current' | 'none'
  audio?: boolean
  signal?: AbortSignal
}

export interface ClipEvidence {
  frames: { time: number; dataUrl: string }[]
  audio?: { mimeType: 'audio/wav'; bytes: Uint8Array; start: number; end: number; complete?: boolean }
  issues: string[]
}

const rate = 16_000

function monoWav(samples: Float32Array) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string) => bytes.set(new TextEncoder().encode(value), at)
  text(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, bytes.length - 44, true)
  for (let i = 0; i < samples.length; ++i)
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true)
  return bytes
}

type ClipFile = Exclude<ClipEvidenceInput['source'], Uint8Array>

async function decode<T>(file: ClipFile, signal: AbortSignal, read: (input: Input) => Promise<T>) {
  const { ALL_FORMATS, BlobSource, CustomSource, Input } = await import('mediabunny')
  signal.throwIfAborted()
  const source = file instanceof Blob ? new BlobSource(file) : new CustomSource(file)
  const input = new Input({ source, formats: ALL_FORMATS })
  const dispose = () => input.dispose()
  signal.addEventListener('abort', dispose, { once: true })
  try { return await read(input) }
  finally {
    signal.removeEventListener('abort', dispose)
    dispose()
  }
}

/** Use original packet times and trim both edge buffers. No live speakers,
 * microphone or playback capture are involved. */
function sound(file: ClipFile, start: number, end: number, signal: AbortSignal) {
  return decode(file, signal, async input => {
    const { AudioBufferSink } = await import('mediabunny')
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new Error('原片没有可读取的音轨。')
    const mix = new OfflineAudioContext(1, Math.max(1, Math.round((end - start) * rate)), rate)
    let found = false, gap = false, covered = start
    const add = (buffer: AudioBuffer, at: number) => {
      const from = Math.max(at, start), to = Math.min(at + buffer.duration, end)
      if (to <= from) return
      // OfflineAudioContext fills undecoded spans with zeroes. That padding
      // is not evidence of silence. Allow for container timestamp rounding.
      if (from > covered + .005) gap = true
      covered = Math.max(covered, to)
      const node = mix.createBufferSource()
      node.buffer = buffer
      node.connect(mix.destination)
      node.start(from - start, from - at, to - from)
      found = true
    }
    if (await track.canDecode()) {
      for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(start, end)) {
        signal.throwIfAborted()
        add(buffer, timestamp)
      }
    } else if (file instanceof Blob) {
      // Some desktop builds can decode a container through Web Audio only.
      const bytes = await file.arrayBuffer()
      signal.throwIfAborted()
      add(await mix.decodeAudioData(bytes), 0)
    } else throw new Error('当前格式的音轨无法解码。')
    if (!found) throw new Error('所选时间内没有可读取的音频。')
    signal.throwIfAborted()
    const pcm = await mix.startRendering()
    signal.throwIfAborted()
    return { bytes: monoWav(pcm.getChannelData(0)), complete: !gap && covered >= end - .005 }
  })
}

function frameSampler({ start, end, currentTime, frames }: ClipEvidenceInput, width: number, height: number) {
  if (!(end > start) || !width || !height) throw new Error('所选时间内没有可读取的画面。')
  const at = (fraction: number) => start + (end - start) * fraction
  const current = currentTime !== undefined && currentTime >= start && currentTime <= end
    ? Math.min(currentTime, end - Math.min(.001, (end - start) / 2)) : at(.5)
  const points = frames === 'current' ? [current] : [at(.1), at(.5), at(.9)]
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, (frames === 'current' ? 1280 : 640) / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d')!
  function capture(time: number, source: CanvasImageSource) {
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    return { time, dataUrl: canvas.toDataURL('image/jpeg', frames === 'current' ? .9 : .8) }
  }
  return { points, capture }
}

async function pictures(file: ClipFile, options: ClipEvidenceInput, signal: AbortSignal) {
  if (!(file instanceof Blob)) return decode(file, signal, async input => {
    const { CanvasSink } = await import('mediabunny')
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('原片没有可读取的画面。')
    const { points, capture } = frameSampler(options, await track.getDisplayWidth(), await track.getDisplayHeight())
    const first = await track.getFirstTimestamp()
    const sink = new CanvasSink(track, { poolSize: 1 })
    const result: ClipEvidence['frames'] = []
    for (const time of points) {
      signal.throwIfAborted()
      const frame = await sink.getCanvas(Math.max(time, first))
      if (!frame) throw new Error('无法读取所选时间的视频画面。')
      result.push(capture(time, frame.canvas))
    }
    return result
  })
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  video.muted = true
  video.preload = 'auto'
  video.playsInline = true
  function wait(event: 'loadeddata' | 'seeked', request: () => void) {
    signal.throwIfAborted()
    return new Promise<void>((resolve, reject) => {
      const ready = () => finish()
      const fail = () => finish(new Error('无法读取所选时间的视频画面。'))
      const cancel = () => finish(signal.reason)
      const timer = window.setTimeout(fail, 15000)
      function finish(error?: unknown) {
        clearTimeout(timer)
        video.removeEventListener(event, ready)
        video.removeEventListener('error', fail)
        signal.removeEventListener('abort', cancel)
        if (error) reject(error)
        else resolve()
      }
      video.addEventListener(event, ready)
      video.addEventListener('error', fail)
      signal.addEventListener('abort', cancel, { once: true })
      try { request() } catch (error) { finish(error) }
    })
  }
  try {
    await wait('loadeddata', () => { video.src = url })
    const { points, capture } = frameSampler({ ...options, end: Math.min(options.end, video.duration) },
      video.videoWidth, video.videoHeight)
    const result: ClipEvidence['frames'] = []
    for (const time of points) {
      signal.throwIfAborted()
      if (video.currentTime !== time) await wait('seeked', () => { video.currentTime = time })
      result.push(capture(video.currentTime, video))
    }
    return result
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

/** Read only when the user requests a still or selected media. A failed
 * audio extraction must never discard good frames or fabricate silence. */
export async function clipEvidence(input: ClipEvidenceInput): Promise<ClipEvidence> {
  const { source, start, end, mimeType, signal = new AbortController().signal } = input
  signal.throwIfAborted()
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    throw new Error('请先选择有效的片段范围。')
  const file = source instanceof Uint8Array ? new Blob([Uint8Array.from(source)], { type: mimeType }) : source
  const result: ClipEvidence = { frames: [], issues: [] }
  if (input.frames !== 'none' && mimeType.startsWith('video/')) {
    try { result.frames = await pictures(file, input, signal) }
    catch { signal.throwIfAborted(); result.issues.push('未能读取选段画面，请检查视频或调整时间范围。') }
  }
  if (input.audio) {
    const until = Math.min(end, start + 60)
    try {
      const { bytes, complete } = await sound(file, start, until, signal)
      result.audio = { mimeType: 'audio/wav', bytes, start, end: until, complete: complete && until === end }
      if (until < end) result.issues.push('选段较长，仅附前 60 秒原声。')
    }
    catch (error) {
      signal.throwIfAborted()
      result.issues.push(error instanceof Error && /^(原片没有|所选时间内没有)/.test(error.message)
        ? error.message : '当前格式的音轨无法解码，未附加音频。')
    }
  }
  signal.throwIfAborted()
  return result
}
