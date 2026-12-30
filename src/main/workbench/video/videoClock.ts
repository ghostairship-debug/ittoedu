// Autoplay of a detached new Audio(url) bypasses both the document's event
// listeners and the play() method. The recorder installs one observer per mode.
export function observeNewAudio(watch: (element: HTMLAudioElement) => void) {
  window.Audio = new Proxy(window.Audio, {
    construct(target, args, type) {
      const element = Reflect.construct(target, args, type)
      watch(element)
      return element
    }
  })
}

// This function runs in the page's main world before the first author script.
// Keep it self-contained. Only the isolated, frame-by-frame exporter installs it.
function installVideoClock(observeAudio: typeof observeNewAudio) {
  const key = Symbol.for('guoling.export.clock')
  if (Reflect.get(window, key)) return
  const realFrame = window.requestAnimationFrame.bind(window)
  const realTimeout = window.setTimeout.bind(window)
  const realClear = window.clearTimeout.bind(window)
  const epoch = Date.now()
  // A short-lived scene can leave before its first step. Its audio still
  // starts at the mount time on the surviving document's timeline.
  let mountedAt = 0
  if (window.top && window.top !== window) {
    try { mountedAt = Reflect.get(window.top, key)?.time ?? 0 }
    catch { /* Cross-origin frames have no shared clock. */ }
  }
  let origin: number | undefined
  let now = 0
  let lastFrame = -1
  let audioTime = -1
  let serial = 0
  const frames = new Map<number, FrameRequestCallback>()
  const timers = new Map<number, { due: number, period: number, callback: () => void }>()

  Object.defineProperty(performance, 'now', { value: () => now })
  Object.defineProperty(document.timeline, 'currentTime', { get: () => now })
  window.Date = new Proxy(Date, {
    apply: target => new target(epoch + now).toString(),
    construct: (target, args, type) => Reflect.construct(target, args.length ? args : [epoch + now], type)
  })
  Date.now = () => epoch + Math.floor(now)

  function schedule(repeat: boolean, handler: TimerHandler, delay = 0, ...args: unknown[]) {
    // Avoid starving a frame on a recursive setTimeout(fn, 0).
    const wait = Math.max(1, Number(delay) || 0)
    const callback = typeof handler === 'string' ? () => window.eval(handler) : () => handler.apply(window, args)
    timers.set(++serial, { due: now + wait, period: repeat ? wait : 0, callback })
    return serial
  }

  Object.assign(window, {
    requestAnimationFrame(callback: FrameRequestCallback) {
      frames.set(++serial, callback)
      return serial
    },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
    setTimeout: schedule.bind(null, false),
    setInterval: schedule.bind(null, true),
    clearTimeout: (id: number) => { timers.delete(id) },
    clearInterval: (id: number) => { timers.delete(id) }
  })

  // Pause browser-driven animations while encoding. Author-paused animations
  // are left alone, including animations scrubbed explicitly by the page.
  const running = new WeakMap<Animation, { at: number, position: number }>()
  const pauseAnimation = Animation.prototype.pause
  Animation.prototype.pause = function () {
    running.delete(this)
    pauseAnimation.call(this)
  }
  function sample(animation: Animation) {
    let state = running.get(animation)
    if (animation.playState === 'running') {
      // An explicit play() can resume from a paused or authored seek point.
      const resume = animation.pending ? Number(animation.currentTime) : 0
      pauseAnimation.call(animation)
      animation.currentTime = state?.position ?? resume
      state = { at: now, position: Number(animation.currentTime) }
      running.set(animation, state)
    }
    if (!state || animation.playState !== 'paused') return
    const current = Number(animation.currentTime)
    if (now === state.at && current === state.position) return
    const next = current === state.position ? current + (now - state.at) * animation.playbackRate : current
    animation.currentTime = next
    state.position = Number(animation.currentTime)
    state.at = now
    const end = Number(animation.effect?.getComputedTiming().endTime)
    if (animation.playbackRate > 0 && next >= end || animation.playbackRate < 0 && next <= 0) {
      running.delete(animation)
      animation.finish()
    }
  }
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    const animation = animate.apply(this, args)
    sample(animation)
    return animation
  }
  function sampleAnimations() {
    document.getAnimations().forEach(sample)
  }
  document.addEventListener('animationstart', sampleAnimations, true)
  document.addEventListener('transitionstart', sampleAnimations, true)

  // The video decoder stays paused. Only an author's actions update the audio
  // mix, never a seek performed by the exporter to decode an output frame.
  const proto = HTMLMediaElement.prototype
  const nativePause = proto.pause
  const time = Object.getOwnPropertyDescriptor(proto, 'currentTime')!
  const rate = Object.getOwnPropertyDescriptor(proto, 'playbackRate')!
  const paused = Object.getOwnPropertyDescriptor(proto, 'paused')!
  const ended = Object.getOwnPropertyDescriptor(proto, 'ended')!
  const media = new Map<HTMLMediaElement, {
    playing: boolean, position: number, at: number, ended: boolean, autoplay: boolean, finishing?: boolean
  }>()
  // Changing src or explicitly reloading ends the old clip, even for a
  // detached Audio. A queued native 'emptied' event can arrive after play()
  // on the new source, so consume authored changes before the next action.
  function resetSource(element: HTMLMediaElement) {
    const state = media.get(element)
    if (!state) return
    const wasPlaying = state.playing
    state.playing = state.ended = state.autoplay = state.finishing = false
    state.position = 0
    if (wasPlaying) notify(element)
  }
  function sourceChanges(records: MutationRecord[]) {
    for (const record of records) resetSource(record.target as HTMLMediaElement)
  }
  const sources = new MutationObserver(sourceChanges)
  const nativeLoad = proto.load
  proto.load = function () {
    nativeLoad.call(this)
    resetSource(this)
  }
  function tracked(element: HTMLMediaElement) {
    sourceChanges(sources.takeRecords())
    return media.get(element)
  }
  function track(element: HTMLMediaElement) {
    let state = tracked(element)
    if (!state) {
      state = { playing: false, position: time.get!.call(element), at: now, ended: false, autoplay: false }
      media.set(element, state)
      sources.observe(element, { attributeFilter: ['src'] })
    }
    return state
  }
  function position(element: HTMLMediaElement) {
    const state = track(element)
    const value = state.position + (state.playing ? (now - state.at) * element.playbackRate / 1000 : 0)
    if (!(element.duration > 0)) return value
    return element.loop ? value % element.duration : Math.min(value, element.duration)
  }
  function notify(element: HTMLMediaElement) {
    const state = track(element)
    state.at = now
    Reflect.get(window, Symbol.for('guoling.export.audio'))?.media?.(element, {
      playing: state.playing, position: state.position, rate: element.playbackRate
    })
  }
  function notifyPlaying(element: HTMLMediaElement) {
    element.dispatchEvent(new Event('play'))
    element.dispatchEvent(new Event('playing'))
  }
  proto.play = async function () {
    const state = track(this)
    nativePause.call(this)
    state.autoplay = true
    if (state.playing) return
    if (state.ended) state.position = 0
    state.playing = true
    state.ended = false
    if (this.readyState === 0 && this.preload === 'none') this.preload = 'auto'
    notify(this)
    if (!state.finishing) notifyPlaying(this)
  }
  proto.pause = function () {
    const state = track(this)
    nativePause.call(this)
    state.autoplay = true
    if (!state.playing) return
    state.position = position(this)
    state.playing = false
    notify(this)
    this.dispatchEvent(new Event('pause'))
  }
  Object.defineProperties(proto, {
    paused: { ...paused, get(this: HTMLMediaElement) {
      const state = tracked(this)
      return state ? !state.playing : paused.get!.call(this)
    } },
    ended: { ...ended, get(this: HTMLMediaElement) {
      return tracked(this)?.ended ?? ended.get!.call(this)
    } },
    currentTime: { ...time, get(this: HTMLMediaElement) {
      return media.has(this) ? position(this) : time.get!.call(this)
    }, set(this: HTMLMediaElement, value: number) {
      const state = track(this)
      time.set!.call(this, value)
      state.position = time.get!.call(this)
      state.ended = false
      notify(this)
    } },
    playbackRate: { ...rate, set(this: HTMLMediaElement, value: number) {
      const current = position(this)
      rate.set!.call(this, value)
      track(this).position = current
      notify(this)
    } }
  })
  function playbackEvent(event: Event) {
    const element = event.target
    if (!event.isTrusted || !(element instanceof HTMLMediaElement)) return
    if (event.type === 'play') {
      event.stopImmediatePropagation()
      nativePause.call(element)
      if (!track(element).autoplay) void element.play()
      return
    }
    // Decoder pauses and the final seek must not repeat the clock's events.
    // Keep ordinary time updates while playing or scrubbing.
    const state = tracked(element)
    if (state && (event.type !== 'timeupdate' || state.ended)) event.stopImmediatePropagation()
  }
  function observePlayback(source: EventTarget) {
    for (const name of ['play', 'playing', 'timeupdate', 'pause', 'ended'])
      source.addEventListener(name, playbackEvent, true)
  }
  observePlayback(document)
  observeAudio(observePlayback)

  function waitFor(video: HTMLVideoElement, event: string) {
    return new Promise<void>(resolve => {
      function done() {
        realClear(timeout)
        video.removeEventListener(event, done)
        video.removeEventListener('error', done)
        resolve()
      }
      const timeout = realTimeout(done, 2000)
      video.addEventListener(event, done)
      video.addEventListener('error', done)
    })
  }
  async function seek(video: HTMLVideoElement) {
    if (!video.readyState && !video.error) await waitFor(video, 'loadedmetadata')
    if (!Number.isFinite(video.duration) || video.error) return false
    const target = position(video)
    if (Math.abs(time.get!.call(video) - target) > 0.00001) time.set!.call(video, target)
    if (video.seeking) await waitFor(video, 'seeked')
    else if (video.readyState < 2) await waitFor(video, 'loadeddata')
    return !video.seeking && video.readyState >= 2
  }
  // A natural end can fall between picture frames. Recompute it from the
  // current play/seek/rate anchor after each author callback.
  function naturalEnd(element: HTMLMediaElement) {
    const state = track(element)
    if (!state.playing || element.loop || !(element.playbackRate > 0) || !(element.duration > state.position)) return Infinity
    return state.at + (element.duration - state.position) * 1000 / element.playbackRate
  }
  function endMedia(element: HTMLMediaElement) {
    const state = track(element)
    state.position = element.duration
    state.playing = false
    state.ended = true
    notify(element)
    // Seeking or replaying in onpause doesn't cancel the pending ended.
    // Replacing or reloading the source, however, cancels the old events.
    state.finishing = true
    for (const event of ['timeupdate', 'pause', 'ended']) {
      if (!track(element).finishing) return
      element.dispatchEvent(new Event(event))
    }
    if (!track(element).finishing) return
    state.finishing = false
    if (state.playing) notifyPlaying(element)
  }
  async function sampleMedia() {
    document.querySelectorAll<HTMLMediaElement>('video[autoplay],audio[autoplay]').forEach(element => {
      if (!track(element).autoplay) void element.play()
    })
    const seeks: Promise<boolean>[] = []
    for (const [element, state] of media) {
      // Metadata or an explicit seek may have reached the end during this frame.
      if (state.playing && !element.loop && position(element) >= element.duration) endMedia(element)
      if (element instanceof HTMLVideoElement && (element.currentSrc || element.src || element.querySelector('source'))) {
        seeks.push(seek(element))
      }
    }
    return (await Promise.all(seeks)).filter(ready => !ready).length
  }

  async function advance(movieTime: number) {
    now = Math.max(now, Math.round((movieTime - origin! * 1000) * 1e6) / 1e6)
    if (now > audioTime) {
      audioTime = now
      await Reflect.get(window, Symbol.for('guoling.export.audio'))?.step?.(now / 1000)
    }
    sampleAnimations()
  }
  // Compare events in movie milliseconds. Within each document timers,
  // media and Web Audio still use the time since that frame was mounted.
  type EventTime = { due: number; media: boolean; run(): void }
  function next(target: number, first?: EventTime) {
    const offset = origin! * 1000
    for (const [id, timer] of timers) {
      const due = offset + timer.due
      if (due > target + 1e-6 || first && due >= first.due - 1e-6) continue
      first = { due, media: false, run() {
        if (!timers.has(id)) return
        if (timer.period) timer.due += timer.period
        else timers.delete(id)
        timer.callback()
      } }
    }
    for (const [element, state] of media) {
      if (!state.playing) continue
      const due = offset + naturalEnd(element)
      // A natural end wins over a timer at the same instant, even if the
      // timer belongs to the parent and can pause this child.
      if (due > target + 1e-6 || first && (first.media ? due >= first.due - 1e-6 : due > first.due + 1e-6)) continue
      first = { due, media: true, run() {
        if (naturalEnd(element) <= now + 1e-6) endMedia(element)
      } }
    }
    return first
  }
  const timeline = { get started() { return origin !== undefined }, advance, next }
  function timelines() {
    const clocks = [timeline]
    function collect(frame: Window) {
      for (let i = 0; i < frame.length; i++) {
        const child = frame[i]
        try {
          const clock = Reflect.get(child, key)?.timeline
          if (clock?.started) clocks.push(clock)
          collect(child)
        } catch { /* Inaccessible frames are still stepped by the host. */ }
      }
    }
    if (window === window.top) collect(window)
    return clocks
  }
  async function step(seconds: number, startSeconds: number = seconds) {
    origin ??= startSeconds
    const target = seconds * 1000
    sampleAnimations()
    for (;;) {
      // Author callbacks can mount or remove frames. A new document gets
      // its zero tick from the host before joining the shared timeline.
      const clocks = timelines()
      let first: EventTime | undefined
      for (const clock of clocks) first = clock.next(target, first)
      const at = first ? Math.min(first.due, target) : target
      if (clocks.length === 1) await advance(at)
      else await Promise.all(clocks.map(clock => clock.advance(at)))
      if (!first) break
      first.run()
      await Promise.resolve()
      sampleAnimations()
    }
    if (lastFrame < now) {
      lastFrame = now
      // Canvas/WebGL can use the decoded video as a texture during rAF.
      // Scripts can also replace or scrub that video inside the callback.
      if (frames.size) await sampleMedia()
      for (const [id, callback] of [...frames]) {
        if (!frames.delete(id)) continue
        callback.call(window, now)
        await Promise.resolve()
      }
    }
    const pendingMedia = await sampleMedia()
    sampleAnimations()
    return { time: now / 1000, pendingMedia }
  }
  Reflect.set(window, key, {
    timeline,
    get offset() { return origin ?? mountedAt },
    get time() { return now / 1000 },
    now: () => now,
    // The first native callback runs before Chromium paints. Wait through
    // that composite (including iframe canvases) before copying the surface.
    paint: () => new Promise(resolve => realFrame(() => realFrame(resolve))),
    step
  })
}

export function videoClockSource(): string {
  return `((__name) => (${installVideoClock})(${observeNewAudio}))(fn => fn)`
}

export function videoClockFrame(seconds: number, startSeconds?: number): string {
  return `window[Symbol.for('guoling.export.clock')]?.step(${seconds}, ${startSeconds}) ?? null`
}
