import { maxSources, minSeconds, sourceAt, storyboardTypes, storyTimeline, type StoryProject, type StoryShot } from './storyboard'
import { canvasTextLines } from './canvasText'

type Source = HTMLImageElement | HTMLVideoElement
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

function paintImage(canvas: HTMLCanvasElement, source: Source, fit: StoryShot['fit']) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#11151b'
  ctx.fillRect(0, 0, width, height)
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight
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

/** Compute caption layout once per shot. Playback and exported frames use the same draw calls. */
function renderer(canvas: HTMLCanvasElement, source: Source, shot: StoryShot) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')!
  const caption = shot.caption.trim()
  if (!caption) return () => { paintImage(canvas, source, shot.fit); return false }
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
  return () => {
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
  return (canvas: HTMLCanvasElement, shot: StoryShot) => {
    signal.throwIfAborted()
    const crowded = renderer(canvas, media.element, shot)()
    canvas.dataset.rendered = shot.id
    return crowded
  }
}

function animate(media: Source, seconds: number, present: () => void, progress: (t: number) => void, signal: AbortSignal, recording: boolean) {
  signal.throwIfAborted()
  const movie = media instanceof HTMLVideoElement ? media : null
  const origin = movie?.currentTime ?? performance.now() / 1000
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
    const tick = () => {
      try {
        const elapsed = movie ? (movie.currentTime - origin) / movie.playbackRate : performance.now() / 1000 - origin
        if (movie?.error || performance.now() - lastTick > 15000) throw new Error('视频播放中断，请检查素材并保持窗口可见。')
        // Canvas capture only emits changed frames. Refresh stills as well, or
        // the final still (including a one-image project) has no duration.
        if (movie || recording && elapsed - last >= .05) present()
        if (movie?.ended || elapsed >= seconds) return stop()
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

/** One decoder at a time. Pause the recorder between shots, mix local video audio
 * into a dedicated track, and dispose tracks/URLs even on cancellation or failure. */
export async function playStory(canvas: HTMLCanvasElement, project: StoryProject, from: number,
  record: boolean, progress: (seconds: number) => void, signal: AbortSignal) {
  const rows = storyTimeline(project.story.shots)
  const fps = 30, duration = (rows.at(-1)?.end ?? 0) - from
  const stream = record ? canvas.captureStream(fps) : undefined
  const audio = record && rows.some(({ shot }) => shot.duration && !shot.muted) ? new AudioContext() : undefined
  const audioTrack = audio?.createMediaStreamDestination()
  let recorder: MediaRecorder | undefined, recording: Promise<void> | undefined, fault: Error | undefined
  let bytes = 0, startedAt: number | undefined
  const chunks: Blob[] = []
  try {
    if (audioTrack) {
      stream!.addTrack(audioTrack.stream.getAudioTracks()[0])
      await audio!.resume()
    }
    if (stream) {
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
    for (const { shot, start, end } of rows) {
      if (end <= from) continue
      const offset = Math.max(start, from)
      signal.throwIfAborted()
      const decoded = await decode(project.media.get(shot.asset)!, signal, sourceAt(shot, offset - start))
      const video = decoded.element instanceof HTMLVideoElement ? decoded.element : undefined
      let connected: MediaElementAudioSourceNode | undefined
      try {
        const draw = renderer(canvas, decoded.element, shot)
        if (video) {
          video.playbackRate = shot.rate ?? 1
          video.muted = shot.muted
          if (!shot.muted && audio && audioTrack) {
            connected = audio.createMediaElementSource(video)
            connected.connect(audioTrack)
          }
        }
        signal.throwIfAborted()
        if (recorder?.state === 'inactive') recorder.start(1000)
        else if (recorder?.state === 'paused') recorder.resume()
        draw()
        await video?.play()
        await animate(decoded.element, end - offset, draw, time => {
          if (fault) throw fault
          progress(offset + time)
        }, signal, record)
        if (recorder?.state === 'recording') {
          if (end < rows.at(-1)!.end) recorder.pause()
          else if (duration < minSeconds + 1 / fps) {
            // Timestamp rounding can put the last frame of a 0.1 s story below
            // the import minimum. Hold its final image for one capture interval.
            await new Promise(resolve => window.setTimeout(resolve, 1000 / fps))
            signal.throwIfAborted()
            draw()
          }
        }
      } finally { connected?.disconnect(); decoded.release() }
    }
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
    if (audio) void audio.close()
  }
}
