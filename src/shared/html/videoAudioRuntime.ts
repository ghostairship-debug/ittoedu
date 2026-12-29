import type { VideoAudio } from './videoAudio'

/** Same graph for live playback and offline rendering. Caller owns the output. */
export function connectVideoAudio(input: AudioNode, audio?: VideoAudio): AudioNode {
  const ctx = input.context
  let signal = input
  if (audio?.denoise) {
    // Roll off low rumble and high hiss outside the speech band.
    const high = ctx.createBiquadFilter(), low = ctx.createBiquadFilter()
    high.type = 'highpass'
    high.frequency.value = 110
    low.type = 'lowpass'
    low.frequency.value = Math.min(7600, ctx.sampleRate * .45)
    signal = signal.connect(high).connect(low)

    // Form a slow envelope from the rectified input. Attenuate the noise
    // between words smoothly, without clipping individual quiet samples.
    const rectifier = ctx.createWaveShaper(), envelope = ctx.createBiquadFilter()
    rectifier.curve = new Float32Array([1, 0, 1])
    envelope.type = 'lowpass'
    envelope.frequency.value = 12
    envelope.Q.value = -6
    const reduction = ctx.createWaveShaper(), gate = ctx.createGain()
    const curve = new Float32Array(4097)
    for (let i = 0; i < curve.length; i++) {
      const t = Math.max(0, Math.min(1, (i / 2048 - 1 - .001) / .006))
      curve[i] = .16 + .84 * t * t * (3 - 2 * t)
    }
    reduction.curve = curve
    gate.gain.value = 0
    signal.connect(rectifier).connect(envelope).connect(reduction).connect(gate.gain)
    signal = signal.connect(gate)
  }
  if (audio?.normalize) {
    // DynamicsCompressor includes makeup gain. Keep transients and reduce
    // differences in level before applying the user's final mix.
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -24
    comp.knee.value = 14
    comp.ratio.value = 4
    comp.attack.value = .006
    comp.release.value = .24
    signal = signal.connect(comp)
  }
  if (audio?.original !== undefined && audio.original !== 1) {
    const level = ctx.createGain()
    level.gain.value = audio.original
    signal = signal.connect(level)
  }
  return signal
}

type AudioDocument = Document & { __glVideoAudioContext?: AudioContext }
type AudioMedia = HTMLMediaElement & { __glVideoAudioSource?: MediaElementAudioSourceNode }

/** The original audio follows the native element. The narration follows the
 * edited clock, even when the cut changes source or original playback rate. */
export function installVideoAudio(
  video: AudioMedia,
  audio: VideoAudio,
  current: () => { time: number; rate: number },
): () => void {
  return attachVideoAudio(video, audio, current, connectVideoAudio)
}

function attachVideoAudio(
  video: AudioMedia, audio: VideoAudio, current: () => { time: number; rate: number },
  connect: typeof connectVideoAudio,
): () => void {
  const doc: AudioDocument = video.ownerDocument
  const view = doc.defaultView
  if (!view) return () => {}
  // Stepped export has no live media decoder. Let its PCM mixer use the
  // exact edit clock instead of sampling the detached narration element.
  const renderer = Reflect.get(view, Symbol.for('guoling.export.audio'))
  if (renderer?.bindVideoMix) return renderer.bindVideoMix(video, () => ({ ...current(), audio }))
  const events = new view.AbortController()
  const { signal } = events
  let output: AudioNode | undefined
  // Creating a MediaElementSource for a non-CORS response permanently
  // silences that element. Keep native playback for the entire cut, even
  // while it temporarily switches to a local inserted source.
  const src = video.src || video.currentSrc || video.querySelector('source')?.src
  const native = !view.AudioContext || (!!src && !video.crossOrigin && !/^(data|blob):/i.test(src)
    && (/^(file|glx-media):/i.test(src) || new URL(src, doc.baseURI).origin !== view.location.origin))
  let nativeLevel = video.volume, applied = nativeLevel
  if (native && (audio.original ?? 1) !== 1) {
    const setLevel = () => {
      if (video.volume !== applied) nativeLevel = video.volume
      applied = nativeLevel * (audio.original ?? 1)
      if (video.volume !== applied) video.volume = applied
    }
    video.addEventListener('volumechange', setLevel, { signal })
    setLevel()
  }

  // The browser allows a single media source per element, including after
  // undo or changing a cut. Bypass the effect chain when releasing it.
  const route = () => {
    if (output || signal.aborted || !view.AudioContext) return
    try {
      const ctx = doc.__glVideoAudioContext ??= new view.AudioContext()
      if (ctx.state !== 'running') {
        // Keep the native sound until the browser actually grants playback.
        void ctx.resume().then(() => { if (ctx.state === 'running') route() }).catch(() => {})
        return
      }
      const source = video.__glVideoAudioSource ??= ctx.createMediaElementSource(video)
      source.disconnect()
      try {
        output = connect(source, audio)
        output.connect(ctx.destination)
      } catch {
        source.disconnect()
        source.connect(ctx.destination)
        output = undefined
      }
    } catch { /* Another player may already own this element's audio source. */ }
  }
  if (!native && (audio.denoise || audio.normalize || (audio.original ?? 1) !== 1)) {
    video.addEventListener('play', route, { signal })
    video.addEventListener('playing', route, { signal })
    if (!video.paused) route()
  }

  const dub = audio.dub
  const voice = dub && /^data:audio\/(?:mpeg|ogg|wav|mp4);base64,/i.test(dub.src)
    ? doc.createElement('audio') : undefined
  let timer = 0
  if (voice && dub) {
    let waiting = false, pending = false
    const update = () => {
      view.clearTimeout(timer)
      voice.muted = video.muted
      const level = native && (audio.original ?? 1) !== 1 ? nativeLevel : video.volume
      voice.volume = Math.min(1, Math.max(0, level * dub.volume))
      const { time, rate } = current()
      const at = time - dub.start
      const running = !video.paused && !video.ended && !video.seeking && !waiting && rate > 0
      if (!running || at < 0 || at >= voice.duration) {
        voice.pause()
        if (running && at < 0 && at > -1) timer = view.setTimeout(update, Math.max(10, -at * 1000 / rate))
        return
      }
      const speed = Math.min(16, Math.max(.0625, rate))
      if (voice.playbackRate !== speed) voice.playbackRate = speed
      if (Math.abs(voice.currentTime - at) > .08) voice.currentTime = at
      if (voice.paused && !pending) {
        pending = true
        void voice.play().catch(() => {}).finally(() => { pending = false })
      }
    }
    voice.preload = 'auto'
    voice.src = dub.src
    voice.addEventListener('loadedmetadata', update, { signal })
    for (const event of ['playing', 'waiting', 'emptied', 'timeupdate', 'pause', 'ended',
      'seeking', 'seeked', 'ratechange', 'volumechange']) {
      video.addEventListener(event, () => {
        if (event === 'waiting' || event === 'emptied') waiting = true
        if (event === 'playing') waiting = false
        update()
      }, { signal })
    }
    update()
  }
  return () => {
    events.abort()
    view.clearTimeout(timer)
    if (native && video.volume === applied && applied !== nativeLevel) video.volume = nativeLevel
    if (voice) {
      voice.pause()
      voice.removeAttribute('src')
      voice.load()
    }
    const source = video.__glVideoAudioSource
    if (output && source) {
      output.disconnect()
      source.disconnect()
      source.connect(source.context.destination)
      output = undefined
    }
  }
}

export function videoAudioRuntimeSource() {
  return 'const installVideoAudio=(video,audio,current)=>(' + attachVideoAudio.toString()
    + ')(video,audio,current,' + connectVideoAudio.toString() + ');'
}
