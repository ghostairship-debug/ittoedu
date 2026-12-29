import { maxSources, minSeconds, sourceAt, storyboardTypes, storyTimeline, type StoryProject, type StoryShot } from './storyboard'
import { captionAt } from './storyboardCaptions'
import { canvasTextLines } from './canvasText'
import type { InputVideoTrack } from 'mediabunny'

type Source = HTMLImageElement | HTMLVideoElement
type Picture = Source | HTMLCanvasElement | OffscreenCanvas
type Decoded = { element: Source; release(): void }
function eventReady(node: Source | MediaRecorder, event: string, signal: AbortSignal, change?: () => void) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const fail = () => done(new Error(event === 'start' ? '无法启动 WebM 录制。' : '素材解码失败，请使用本机可播放的图片或视频。'))
    const cancel = () => done(signal.reason)
    const loaded = () => done()
    const timer = window.setTimeout(fail, 15000)
    function done(error?: unknown) {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      node.removeEventListener(event, loaded)
      node.removeEventListener('error', fail)
      if (error) reject(error)
      else resolve()
    }
    node.addEventListener(event, loaded)
    node.addEventListener('error', fail)
    signal.addEventListener('abort', cancel)
    try { change?.() } catch (error) { done(error) }
  })
}

async function decode(blob: Blob, signal: AbortSignal, start = 0): Promise<Decoded> {
  const element = blob.type.startsWith('video/') ? document.createElement('video') : new Image()
  const url = URL.createObjectURL(blob)
  const release = () => {
    if (element instanceof HTMLVideoElement) element.pause()
    element.removeAttribute('src')
    if (element instanceof HTMLVideoElement) element.load()
    URL.revokeObjectURL(url)
  }
  try {
    if (element instanceof HTMLVideoElement) {
      element.preload = 'auto'
      element.playsInline = true
      element.muted = true
      await eventReady(element, 'loadeddata', signal, () => { element.src = url })
      // MediaRecorder WebM often has no duration in the segment header.
      if (element.duration === Infinity) await eventReady(element, 'seeked', signal, () => { element.currentTime = 1e7 })
      if (!Number.isFinite(element.duration) || !element.videoWidth || element.duration < minSeconds)
        throw new Error('视频无可用画面或时长不足 0.1 秒。')
      if (element.currentTime !== start) await eventReady(element, 'seeked', signal, () => { element.currentTime = start })
    } else {
      await eventReady(element, 'load', signal, () => { element.src = url })
      if (!element.naturalWidth || !element.naturalHeight) throw new Error('图片无法读取。')
    }
    return { element, release }
  } catch (error) { release(); throw error }
}

function paintImage(canvas: HTMLCanvasElement, source: Picture, fit: StoryShot['fit']) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#11151b'
  ctx.fillRect(0, 0, width, height)
  const w = 'videoWidth' in source ? source.videoWidth : 'naturalWidth' in source ? source.naturalWidth : source.width
  const h = 'videoHeight' in source ? source.videoHeight : 'naturalHeight' in source ? source.naturalHeight : source.height
  const scale = (fit === 'cover' ? Math.max : Math.min)(width / w, height / h)
  ctx.drawImage(source, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale)
  return ctx
}

export async function inspectShot(file: Blob, name: string, signal: AbortSignal) {
  const mime = storyboardTypes.find(t => t === file.type)
  if (!mime || !file.size || file.size > maxSources) throw new Error(name + ' 的格式或大小不支持。')
  const { element, release } = await decode(file, signal)
  try {
    const thumb = document.createElement('canvas')
    thumb.width = 192
    thumb.height = 108
    paintImage(thumb, element, 'cover')
    const duration = element instanceof HTMLVideoElement ? Math.floor(element.duration * 1000) / 1000 : null
    const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name, mime, start: 0,
      duration, end: duration ?? 3, caption: '', fit: 'contain', muted: false }
    return { shot, poster: thumb.toDataURL('image/jpeg', 0.78) }
  } finally { release() }
}

/** Recompute layout only when the caption or shot changes. Playback and exported frames use the same draw calls. */
function renderer(canvas: HTMLCanvasElement, shot: StoryShot, text: string) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')!
  const caption = text.trim()
  if (!caption) return (source: Picture) => { paintImage(canvas, source, shot.fit); return false }
  const wrap = (size: number) => {
    ctx.font = '600 ' + size + 'px system-ui, sans-serif'
    return [...canvasTextLines(ctx, caption, width * .85)]
  }
  let size = Math.round(Math.min(width, height) * .05), lines = wrap(size)
  if (lines.length * size * 1.45 > height * .34) {
    let low = 14, high = size - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (wrap(mid).length * mid * 1.45 <= height * .34) low = mid
      else high = mid - 1
    }
    size = low
    lines = wrap(size)
  }
  // Explicit line breaks may need more than the usual subtitle band. Keep both
  // ends in the frame with matching 6% margins, including in recorded video.
  const crowded = lines.length * size * 1.45 > height * .34
  const row = Math.min(size * 1.45, height * .88 / lines.length)
  size = row / 1.45
  ctx.font = '600 ' + size + 'px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const layout = lines.map((line, i) => ({
    line, y: height * .94 - row * (lines.length - i - .5), w: ctx.measureText(line).width + size,
  }))
  return (source: Picture) => {
    paintImage(canvas, source, shot.fit)
    for (const { line, y, w } of layout) {
      ctx.fillStyle = 'rgba(8,12,18,.74)'
      ctx.fillRect((width - w) / 2, y - row / 2, w, row)
      ctx.fillStyle = '#fff'
      ctx.fillText(line, width / 2, y)
    }
    return crowded
  }
}

/** Keep the current decoded frame while editing captions or fill mode. */
export async function preparePreview(file: Blob, start: number, signal: AbortSignal) {
  const media = await decode(file, signal, start)
  if (signal.aborted) { media.release(); signal.throwIfAborted() }
  signal.addEventListener('abort', media.release, { once: true })
  return (canvas: HTMLCanvasElement, shot: StoryShot, at = start) => {
    signal.throwIfAborted()
    const crowded = renderer(canvas, shot, captionAt(shot, at))(media.element)
    canvas.dataset.rendered = shot.id
    return crowded
  }
}

function animate(media: Source, seconds: number, present: (elapsed: number) => Promise<void>, progress: (t: number) => void, signal: AbortSignal, recorded: number | undefined) {
  signal.throwIfAborted()
  const movie = media instanceof HTMLVideoElement ? media : null
  const origin = movie?.currentTime ?? 0
  const start = performance.now()
  return new Promise<void>((resolve, reject) => {
    let frame = 0, last = -1, lastTick = performance.now()
    const cancel = () => stop(signal.reason)
    const stop = (error?: unknown) => {
      cancelAnimationFrame(frame)
      signal.removeEventListener('abort', cancel)
      movie?.pause()
      if (error) reject(error)
      else resolve()
    }
    const tick = async () => {
      try {
        const elapsed = movie && recorded === undefined ? (movie.currentTime - origin) / movie.playbackRate
          : (performance.now() - start) / 1000 + (recorded ?? 0)
        if (movie?.error || performance.now() - lastTick > 15000) throw new Error('视频播放中断，请检查素材并保持窗口可见。')
        await present(movie?.ended && recorded === undefined ? seconds : Math.min(elapsed, seconds))
        signal.throwIfAborted()
        if ((movie?.ended && recorded === undefined) || elapsed >= seconds) return stop()
        if (elapsed - last >= .05) { progress(elapsed); last = elapsed; lastTick = performance.now() }
        frame = requestAnimationFrame(tick)
      } catch (error) { stop(error) }
    }
    signal.addEventListener('abort', cancel)
    tick()
  })
}

export const webmSupported = () => typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function'
  && MediaRecorder.isTypeSupported('video/webm')

const sampleRate = 48000
const sampleAt = (time: number) => Math.round(time * sampleRate)
const overlap = sampleAt(.01)

// Waveform-similarity overlap-add. Read grains at the original pitch and
// advance their source positions at the chosen rate. Align both channels
// together over a 10 ms overlap, including across successive output buffers.
function stretch(input: AudioBuffer, rate: number, length: number, tail: Float32Array[], first: boolean) {
  const output = new AudioBuffer({ sampleRate, length, numberOfChannels: 2 })
  const hop = overlap
  const source = [input.getChannelData(0), input.getChannelData(1)]
  for (let start = 0; start < length; start += hop) {
    const initial = first && start === 0
    // Align grain centers. At either trim edge only read inside the cut.
    const center = Math.round((start + hop) * rate) - hop
    const limit = Math.max(0, input.length - Math.min(2 * hop, length - start))
    let best = 0, error = Infinity
    const low = Math.min(limit, Math.max(0, center - hop / 2))
    const high = Math.min(limit, Math.max(0, center + hop / 2))
    for (let pos = low; !initial && pos <= high; pos += 2) {
      let diff = 0
      for (let j = 0; j < hop && j < length - start && diff < error; j += 6) {
        diff += (tail[0][j] - source[0][pos + j]) ** 2 + (tail[1][j] - source[1][pos + j]) ** 2
      }
      if (diff < error) { error = diff; best = pos }
    }
    for (let ch = 0; ch < 2; ch++) {
      const dst = output.getChannelData(ch)
      for (let j = 0; j < hop && start + j < length; j++) {
        const t = initial ? 1 : j / hop
        dst[start + j] = tail[ch][j] * (1 - t) + (source[ch][best + j] ?? tail[ch][j]) * t
      }
      tail[ch].set(source[ch].subarray(best + hop, best + 2 * hop))
    }
  }
  return output
}

/** Timestamp both tracks from the edit. Live capture can drop cold video
 * frames and discard the start of the audio each time a clip seeks. */
async function timedWebm(canvas: HTMLCanvasElement, project: StoryProject, withAudio: boolean, signal: AbortSignal) {
  if (typeof VideoEncoder !== 'function' || (withAudio && typeof AudioEncoder !== 'function')) return
  const { AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, CanvasSink, CanvasSource, Input,
    MP4, OGG, WEBM, Output, WebMOutputFormat, canEncodeVideo, canEncodeAudio } = await import('mediabunny')
  const settings = { bitrate: 4_000_000, hardwareAcceleration: 'prefer-software' as const }
  if (!await canEncodeVideo('vp8', { ...settings, width: canvas.width, height: canvas.height })
    || (withAudio && !await canEncodeAudio('opus'))) return
  const inputs = new Map<string, InstanceType<typeof Input>>()
  const videos = new Map<string, InputVideoTrack>()
  const tracks = new Map<string, InstanceType<typeof AudioBufferSink>>()
  const audible = new Set(project.story.shots.filter(shot => !shot.muted && shot.volume !== 0).map(shot => shot.asset))
  const dispose = () => { for (const input of inputs.values()) input.dispose() }
  try {
    for (const shot of project.story.shots) {
      if (shot.duration === null || inputs.has(shot.asset)) continue
      signal.throwIfAborted()
      const input = new Input({ source: new BlobSource(project.media.get(shot.asset)!), formats: [WEBM, MP4, OGG] })
      inputs.set(shot.asset, input)
      if (!await input.canRead()) { dispose(); return }
      const video = await input.getPrimaryVideoTrack()
      if (!video || !await video.canDecode()) { dispose(); return }
      videos.set(shot.asset, video)
      if (!audible.has(shot.asset)) continue
      const track = await input.getPrimaryAudioTrack()
      if (track && !await track.canDecode()) { dispose(); return }
      if (track) tracks.set(shot.asset, new AudioBufferSink(track))
    }
  } catch (error) { dispose(); throw error }
  const target = new BufferTarget()
  const output = new Output({ format: new WebMOutputFormat(), target })
  const frames = new CanvasSource(canvas, { codec: 'vp8', ...settings })
  output.addVideoTrack(frames)
  const sound = tracks.size ? new AudioBufferSource({ codec: 'opus', bitrate: 128000 }) : undefined
  if (sound) output.addAudioTrack(sound)
  let fault: Error | undefined
  target.onwrite = (_, end) => {
    if (end > maxSources) fault = new Error('合成结果超过 128 MB，请缩短分镜后再试。')
  }
  try { await output.start() } catch (error) { dispose(); throw error }
  return {
    videoFor(shot: StoryShot, elapsed: number, end: number) {
      const track = videos.get(shot.asset)
      // Hold the displayed frame and look ahead by one source timestamp.
      return track && new CanvasSink(track, { poolSize: 2, alpha: true }).canvases(sourceAt(shot, elapsed), end)
    },
    // Bound decoded PCM to one second of the timeline plus overlap. The
    // packet's timestamp, not the first returned sample, determines placement.
    audioFor(shot: StoryShot, elapsed: number, start: number, end: number) {
      const track = !shot.muted && shot.volume !== 0 && tracks.get(shot.asset)
      const rate = shot.rate ?? 1
      const tail = [new Float32Array(overlap), new Float32Array(overlap)]
      const first = sampleAt(start), last = sampleAt(end)
      let cursor = first
      return async (until: number) => {
        if (!sound) return
        while (cursor < last && cursor < sampleAt(until)) {
          const remaining = last - cursor
          const length = remaining <= sampleRate + 2 * overlap ? remaining : sampleRate
          const sourceStart = sourceAt(shot, elapsed + (cursor - first) / sampleRate)
          if (!track) {
            await sound.add(new AudioBuffer({ length, numberOfChannels: 2, sampleRate }))
            cursor += length
            continue
          }
          const count = rate === 1 ? length : Math.min(
            Math.ceil(length * rate) + 3 * overlap, Math.ceil(remaining * rate))
          const ctx = new OfflineAudioContext(2, count, sampleRate)
          const gain = ctx.createGain()
          gain.gain.value = shot.volume ?? 1
          gain.connect(ctx.destination)
          const stop = Math.min(sourceStart + count / sampleRate, sourceAt(shot, elapsed + end - start))
          for await (const { buffer, timestamp } of track.buffers(sourceStart, stop)) {
            signal.throwIfAborted()
            const node = ctx.createBufferSource()
            node.buffer = buffer
            node.connect(gain)
            node.start(Math.max(0, timestamp - sourceStart), Math.max(0, sourceStart - timestamp),
              stop - Math.max(timestamp, sourceStart))
          }
          const pcm = await ctx.startRendering()
          signal.throwIfAborted()
          await sound.add(rate === 1 ? pcm : stretch(pcm, rate, length, tail, cursor === first))
          cursor += length
        }
      }
    },
    async add(time: number, duration: number) {
      if (fault) throw fault
      await frames.add(time, duration)
    },
    async finish() {
      await output.finalize()
      if (fault) throw fault
      return new Uint8Array(target.buffer!)
    },
    async release() {
      dispose()
      if (output.state !== 'finalized') await output.cancel()
    },
  }
}

/** Use one video element per continuous source interval. On devices without
 * WebCodecs, retain the existing real-time MediaRecorder path. */
export async function playStory(canvas: HTMLCanvasElement, project: StoryProject, from: number,
  record: boolean, progress: (seconds: number) => void, signal: AbortSignal) {
  const rows = storyTimeline(project.story.shots)
  const fps = 30, duration = (rows.at(-1)?.end ?? 0) - from
  let stream: MediaStream | undefined
  let timed: Awaited<ReturnType<typeof timedWebm>>
  const withAudio = rows.some(({ shot }) => shot.duration && !shot.muted && shot.volume !== 0)
  let audio: AudioContext | undefined
  let audioTrack: MediaStreamAudioDestinationNode | undefined
  let recorder: MediaRecorder | undefined, recording: Promise<void> | undefined, fault: Error | undefined
  let bytes = 0, startedAt: number | undefined
  const chunks: Blob[] = []
  try {
    if (record) timed = await timedWebm(canvas, project, withAudio, signal)
    if (record && !timed) {
      stream = canvas.captureStream(fps)
      if (withAudio) {
        audio = new AudioContext()
        audioTrack = audio.createMediaStreamDestination()
        stream.addTrack(audioTrack.stream.getAudioTracks()[0])
        await audio.resume()
      }
      recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4_000_000 })
      recorder.onstart = () => { startedAt = performance.now() }
      recorder.ondataavailable = event => {
        bytes += event.data.size
        if (bytes > maxSources) fault = new Error('合成结果超过 128 MB，请缩短分镜后再试。')
        else if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = () => { fault = new Error('当前设备无法继续编码 WebM。') }
      recording = new Promise(resolve => { recorder!.onstop = () => resolve() })
    }
    let recorded = 0
    for (let i = 0; i < rows.length; i++) {
      const { shot, start } = rows[i]
      if (rows[i].end <= from) continue
      // Continuous source cuts change captions and fit, not the playback clock.
      // Restarting the decoder for each one adds a startup delay to every cut.
      let active = i
      while (shot.duration !== null && i + 1 < rows.length) {
        const next = rows[i + 1].shot
        if (next.asset !== shot.asset || next.start !== rows[i].shot.end || next.muted !== shot.muted
          || (next.rate ?? 1) !== (shot.rate ?? 1) || (next.volume ?? 1) !== (shot.volume ?? 1)) break
        i++
      }
      const end = rows[i].end
      const offset = Math.max(start, from)
      signal.throwIfAborted()
      const frames = timed?.videoFor(shot, offset - start, rows[i].shot.end)
      const decoded = frames ? undefined : await decode(project.media.get(shot.asset)!, signal, sourceAt(shot, offset - start))
      let connected: MediaElementAudioSourceNode | undefined, gain: GainNode | undefined
      try {
        let text = captionAt(shot, sourceAt(shot, offset - start))
        let draw = renderer(canvas, shot, text)
        const drawAt = (time: number, picture: Picture) => {
          const before = active
          while (active < i && time >= rows[active].end) active++
          const row = rows[active]
          const caption = captionAt(row.shot, sourceAt(row.shot, time - row.start))
          if (before !== active || text !== caption) {
            text = caption
            draw = renderer(canvas, row.shot, text)
          }
          draw(picture)
        }
        if (timed) {
          // Encode on the edit clock. During audio rendering and encoder backpressure
          // a playing video can advance far beyond the requested frame or trim.
          const writeSound = timed.audioFor(shot, offset - start, offset - from, end - from)
          let upcoming = await frames?.next()
          let picture = upcoming?.value?.canvas ?? decoded?.element
          if (!picture) throw new Error('所选片段没有可用的视频帧。')
          let lastProgress = -1
          for (let time = offset; time < end;) {
            signal.throwIfAborted()
            const at = sourceAt(shot, time - start)
            while (frames && upcoming?.value && upcoming.value.timestamp <= at + 1e-8) {
              picture = upcoming.value.canvas
              upcoming = await frames.next()
              signal.throwIfAborted()
            }
            drawAt(time, picture)
            const boundary = rows[active].end
            const next = boundary - time <= 1 / fps + 1e-7 ? boundary : time + 1 / fps
            await writeSound(next - from)
            signal.throwIfAborted()
            await timed.add(time - from, next - time)
            if (time - lastProgress >= .05) { progress(time); lastProgress = time }
            time = next
          }
          signal.throwIfAborted()
          continue
        }
        const media = decoded!.element
        const video = media instanceof HTMLVideoElement ? media : undefined
        const present = async (elapsed: number) => {
          if (video || recorder || shot.cues?.length) drawAt(offset + elapsed, media)
        }
        if (video) {
          video.playbackRate = shot.rate ?? 1
          video.muted = shot.muted || shot.volume === 0
          if (!video.muted && audio && audioTrack) {
            connected = audio.createMediaElementSource(video)
            gain = audio.createGain()
            gain.gain.value = shot.volume ?? 1
            connected.connect(gain).connect(audioTrack)
          } else video.volume = shot.volume ?? 1
        }
        signal.throwIfAborted()
        draw(media)
        await video?.play()
        signal.throwIfAborted()
        // MediaRecorder timestamps real recording time. Carry frame rounding
        // across shots and exclude the paused decoder setup from that clock.
        const began = performance.now()
        if (recorder?.state === 'inactive') recorder.start(1000)
        else if (recorder?.state === 'paused') recorder.resume()
        await animate(media, end - offset, present, time => {
          if (fault) throw fault
          progress(offset + time)
        }, signal, recorder ? recorded - (offset - from) : undefined)
        if (recorder?.state === 'recording') {
          recorded += (performance.now() - began) / 1000
          if (end < rows.at(-1)!.end) recorder.pause()
          else if (duration < minSeconds + 1 / fps) {
            // Timestamp rounding can put the last frame of a 0.1 s story below
            // the import minimum. Hold its final image for one capture interval.
            await new Promise(resolve => window.setTimeout(resolve, 1000 / fps))
            signal.throwIfAborted()
            draw(media)
          }
        }
      } finally { connected?.disconnect(); gain?.disconnect(); decoded?.release(); await frames?.return() }
    }
    if (timed) return await timed.finish()
    if (recorder && recorder.state !== 'inactive') {
      // Chromium can queue an entire short clip before its cold encoder starts.
      // Pausing then blocks startup, and stopping on the start event itself
      // produces a single frame. Let pending frames drain without drawing more.
      await audio?.suspend()
      if (startedAt === undefined) await eventReady(recorder, 'start', signal)
      const remaining = 250 - (performance.now() - startedAt!)
      if (remaining > 0) await new Promise(resolve => window.setTimeout(resolve, remaining))
      signal.throwIfAborted()
      recorder.stop()
      await recording
      if (fault) throw fault
      if (!chunks.length) throw new Error('本机未能录制有效画面。')
      return new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer())
    }
    if (fault) throw fault
  } finally {
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    stream?.getTracks().forEach(track => track.stop())
    audioTrack?.stream.getTracks().forEach(track => track.stop())
    if (audio) void audio.close()
    await timed?.release()
  }
}
