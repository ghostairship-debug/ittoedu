// Installed in the export document before its own scripts. This function is
// serialized into the page, so all runtime dependencies must remain local.
export function captureContexts(now: () => number, clock: { readonly offset: number } | undefined,
  duration: number, target = window, routed = new WeakMap<HTMLMediaElement, number>()) {
  type Clip = { time: number, buffer: AudioBuffer }
  const warnings = new Set<string>()
  const clips: Clip[] = []
  const tracks = new Set<{ step(time: number): Promise<void>, finish(time: number): Promise<void> }>()
  const steppedContexts = new WeakSet<OfflineAudioContext>()
  const NativeContext = target.AudioContext
  // A one-hour stereo render alone needs 1.38 GB at 48 kHz. Bound the
  // additional PCM held by this frame and keep the visual export usable.
  let remaining = 256 * 1024 * 1024 / (2 * Float32Array.BYTES_PER_ELEMENT)
  function reserve(frames: number) {
    if (frames > remaining) {
      warnings.add('作品的 Web Audio 超过 256 MiB 缓存，部分声音未导出。请缩短导出时长。')
      return false
    }
    remaining -= frames
    return true
  }

  function mediaSource(context: BaseAudioContext, mediaElement: HTMLMediaElement) {
    // The separate HTML media track already contains the original sound.
    warnings.add('逐帧导出保留了媒体原声，未应用媒体上的 Web Audio 音效。')
    return Object.assign(context.createGain(), { mediaElement })
  }

  // Let Chromium render the actual graph, including parameter automation,
  // effects, loops and audio buffers. Suspend at the next visual clock tick
  // so that code creating or changing nodes sees the matching audio time.
  function offline(options?: AudioContextOptions) {
    const time = now()
    const rate = options?.sampleRate || 48000
    // The frame runs on local time. Reserve only its part of the movie,
    // including when a scene creates the graph before its first step.
    const length = Math.max(1, Math.ceil((duration - clock!.offset - time) * rate))
    if (!reserve(length)) return new NativeContext(options)
    // In a same-origin scene this factory belongs to the surviving document.
    // Its offline renderer can complete after the scene's window is gone.
    const context = new OfflineAudioContext(2, length, rate)
    steppedContexts.add(context)
    const output = context.destination
    let used = false
    const suspend = context.suspend.bind(context)
    const resume = context.resume.bind(context)
    let result: Promise<AudioBuffer> | undefined
    let frame = 0
    let state: AudioContextState = 'running'
    let start = time
    let offset = 0
    const spans: { time: number, from: number, to: number }[] = []

    function stop() {
      if (state === 'running') {
        if (frame > offset) spans.push({ time: start, from: offset, to: frame })
        offset = frame
      }
    }
    Object.defineProperties(context, {
      destination: { get() { used = true; return output } },
      state: { get: () => state },
      baseLatency: { value: 0 },
      outputLatency: { value: 0 },
      suspend: { value: async () => {
        if (state === 'running') { stop(); state = 'suspended' }
      } },
      resume: { value: async () => {
        if (state === 'suspended') { state = 'running'; start = now() }
      } },
      close: { value: async () => { stop(); state = 'closed' } },
      createMediaElementSource: { value: (element: HTMLMediaElement) => mediaSource(context, element) }
    })

    tracks.add({
      async step(target) {
        if (state !== 'running') return
        // Native offline suspension is quantized to 128 sample render blocks.
        const next = offset + Math.floor((target - start) * rate / 128) * 128
        if (next <= frame || next >= length) return
        const paused = suspend((next + 0.5) / rate)
        if (result) await resume()
        else result = context.startRendering()
        await paused
        frame = next
      },
      async finish(endTime) {
        if (state === 'running') {
          frame = Math.min(length, offset + Math.round((endTime - start) * rate))
          stop()
        }
        if (result) await resume()
        else if (used && spans.length) result = context.startRendering()
        if (!result) return
        const rendered = await result
        if (!used) return
        for (const span of spans) {
          let buffer = rendered
          if (span.from !== 0 || span.to !== length) {
            buffer = context.createBuffer(2, span.to - span.from, rate)
            for (let channel = 0; channel < 2; channel++) {
              buffer.getChannelData(channel).set(rendered.getChannelData(channel).subarray(span.from, span.to))
            }
          }
          clips.push({ time: span.time, buffer })
        }
      }
    })
    return context
  }

  // A parent mixer may take over media playing in a child frame. Store
  // the switch in absolute milliseconds, independent of either time origin.
  function route(media: HTMLMediaElement) {
    routed.set(media, target.performance.timeOrigin + now() * 1000)
  }

  // Only tap audio connected to this document's own AudioContext. The
  // destination still plays normally and no device or system input is opened.
  function live(context: AudioContext) {
    const output = context.destination
    let input: GainNode | undefined
    function destination() {
      if (input) return input
      input = context.createGain()
      input.connect(output)
      const tap = context.createScriptProcessor(512, 2, 2)
      input.connect(tap)
      tap.connect(output)
      let clip: Clip | undefined
      let index = 0
      tap.onaudioprocess = ({ inputBuffer }) => {
        const time = now() - inputBuffer.duration
        const { length, sampleRate } = inputBuffer
        const next = clip ? clip.time + index / sampleRate : time
        const gap = Math.abs(time - next) > 0.05
        if (!clip || gap || index >= clip.buffer.length) {
          const size = Math.ceil(sampleRate / length) * length
          if (!reserve(size)) { tap.onaudioprocess = null; return }
          clip = { time: gap ? time : next, buffer: context.createBuffer(2, size, sampleRate) }
          clips.push(clip)
          index = 0
        }
        for (let channel = 0; channel < 2; channel++) {
          clip.buffer.getChannelData(channel).set(inputBuffer.getChannelData(channel), index)
        }
        index += length
      }
      tracks.add({
        async step() {},
        async finish() { tap.onaudioprocess = null; tap.disconnect() }
      })
      return input
    }
    const createSource = context.createMediaElementSource.bind(context)
    context.createMediaElementSource = media => {
      const source = createSource(media)
      route(media)
      return source
    }
    Object.defineProperty(context, 'destination', { get: destination })
    return context
  }

  if (NativeContext) {
    target.AudioContext = new Proxy(NativeContext, {
      get(target, key, receiver) {
        if (clock && key === Symbol.hasInstance)
          return (value: OfflineAudioContext) => steppedContexts.has(value) || value instanceof target
        return Reflect.get(target, key, receiver)
      },
      construct(target, args, type) {
        return clock ? offline(args[0]) : live(Reflect.construct(target, args, type))
      }
    })
    if (target.MediaElementAudioSourceNode) {
      target.MediaElementAudioSourceNode = new Proxy(target.MediaElementAudioSourceNode, {
        construct(target, args, type) {
          if (clock) return mediaSource(args[0], args[1].mediaElement)
          const node = Reflect.construct(target, args, type)
          route(node.mediaElement)
          return node
        }
      })
    }
    if (Reflect.get(target, 'webkitAudioContext')) Reflect.set(target, 'webkitAudioContext', target.AudioContext)
  }
  async function run(command: 'step' | 'finish', time: number) {
    await Promise.all(Array.from(tracks, async track => {
      try {
        await track[command](time)
      } catch {
        tracks.delete(track)
        warnings.add('部分 Web Audio 声音无法渲染。')
      }
    }))
  }
  return {
    warnings, routed,
    get hasTracks() { return tracks.size > 0 || clips.length > 0 },
    step: (target: number) => run('step', target),
    async finish(endTime: number) {
      await run('finish', endTime)
      return clips
    }
  }
}
