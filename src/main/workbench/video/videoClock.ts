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
// Keep it self-contained. Both the frame exporter and the inner playback document install it.
function installVideoClock(observeAudio: typeof observeNewAudio, awaitScenes: boolean, player: boolean) {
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
  const running = new WeakMap<Animation, { at: number, position: number, followCSS: boolean }>()
  const pauseAnimation = Animation.prototype.pause
  Animation.prototype.pause = function () {
    running.delete(this)
    pauseAnimation.call(this)
  }
  // Our native pause() overrides animation-play-state. Read CSS before
  // moving any clocks so each write doesn't force a fresh style calculation.
  function cssPauses(animations: Animation[]) {
    let target: Element | null = null
    let pseudo: string | null = null
    let names: string[] = [], states: string[] = [], slot = -1
    return animations.map(animation => {
      if (!(animation instanceof CSSAnimation && animation.effect instanceof KeyframeEffect && animation.effect.target)) return false
      if (target !== animation.effect.target || pseudo !== animation.effect.pseudoElement) {
        target = animation.effect.target
        pseudo = animation.effect.pseudoElement
        const style = getComputedStyle(target, pseudo)
        const playState = style.animationPlayState
        states = playState.includes('paused') ? playState.split(', ') : []
        if (states.length > 1) names = style.animationName.split(', ')
        slot = -1
      }
      if (states.length < 2) return states[0] === 'paused'
      // Composite order preserves repeated names. Inactive entries such as
      // "none" still occupy a position in the author's play-state list.
      slot = names.indexOf(CSS.escape(animation.animationName), slot + 1)
      return states[slot % states.length] === 'paused'
    })
  }
  function prepareSample(animation: Animation, cssPaused = false) {
    const state = running.get(animation)
    if (animation.playState === 'running') {
      // An explicit play() can resume from a paused or authored seek point.
      const resume = animation.pending ? Number(animation.currentTime) : 0
      pauseAnimation.call(animation)
      animation.currentTime = state?.position ?? resume
      // play() can explicitly start an animation declared paused in CSS.
      running.set(animation, { at: now, position: Number(animation.currentTime), followCSS: !cssPaused })
      return
    }
    if (!state || animation.playState !== 'paused') return
    const current = Number(animation.currentTime)
    if (now === state.at && current === state.position) return
    const advance = current === state.position && !(state.followCSS && cssPaused)
    const rate = animation.playbackRate
    const next = advance ? current + (now - state.at) * rate : current
    const end = Number(animation.effect?.getComputedTiming().endTime)
    return () => {
      animation.currentTime = next
      state.position = Number(animation.currentTime)
      state.at = now
      if (rate > 0 && next >= end || rate < 0 && next <= 0) {
        running.delete(animation)
        animation.finish()
      }
    }
  }
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    const animation = animate.apply(this, args)
    prepareSample(animation)?.()
    return animation
  }

  // SMIL is absent from getAnimations(). Each SVG viewport has its own
  // timeline, starting at mount or at an explicit author seek/resume.
  const svg = SVGSVGElement.prototype
  const { pauseAnimations, unpauseAnimations, setCurrentTime } = svg
  const svgStarts = new WeakMap<SVGSVGElement, number>()
  svg.pauseAnimations = function () {
    pauseAnimations.call(this)
    svgStarts.delete(this)
  }
  svg.unpauseAnimations = function () {
    if (this.animationsPaused()) svgStarts.set(this, now - this.getCurrentTime() * 1000)
    unpauseAnimations.call(this)
  }
  svg.setCurrentTime = function (seconds) {
    setCurrentTime.call(this, seconds)
    if (svgStarts.has(this) || !this.animationsPaused()) svgStarts.set(this, now - this.getCurrentTime() * 1000)
  }
  function sampleAnimations() {
    const animations = document.getAnimations()
    // Repeated samples at the same time only need CSS for newly playing clips.
    const readCSS = animations.some(a => a instanceof CSSAnimation &&
      ((running.get(a)?.at ?? now) !== now || a.playState === 'running'))
    const pauses = readCSS ? cssPauses(animations) : []
    // Reading effect timing after each seek forces Chromium to recalculate
    // styles per layer. Read the whole frame before advancing the clocks.
    const writes = animations.map((animation, index) => prepareSample(animation, pauses[index]))
    for (const write of writes) write?.()
    const roots = new Set<SVGSVGElement>()
    for (const animation of document.querySelectorAll<SVGAnimationElement>('animate, animateTransform, animateMotion, set')) {
      const root = animation.ownerSVGElement
      if (!root || roots.has(root)) continue
      roots.add(root)
      if (!root.animationsPaused()) {
        pauseAnimations.call(root)
        if (!svgStarts.has(root)) svgStarts.set(root, now)
      }
      const start = svgStarts.get(root)
      if (start === undefined) continue // Paused by the author.
      const seconds = (now - start) / 1000
      if (root.getCurrentTime() !== Math.fround(seconds)) setCurrentTime.call(root, seconds)
    }
  }
  // The first start event already sees all animations in this compositor
  // frame. A burst of N events must not sample the whole scene N times.
  let sampledStart = false
  function sampleOnStart() {
    if (sampledStart) return
    sampledStart = true
    realFrame(() => { sampledStart = false })
    sampleAnimations()
  }
  document.addEventListener('animationstart', sampleOnStart, true)
  document.addEventListener('transitionstart', sampleOnStart, true)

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
    const elapsed = state.playing ? (now - state.at) * element.playbackRate / 1000 : 0
    const value = Math.max(0, state.position + elapsed)
    if (!(element.duration > 0)) return value
    return element.loop ? value % element.duration : Math.min(value, element.duration)
  }
  function atEnd(element: HTMLMediaElement) {
    return !element.loop && position(element) >= element.duration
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
      return state ? !state.playing || atEnd(this) : paused.get!.call(this)
    } },
    ended: { ...ended, get(this: HTMLMediaElement) {
      const state = tracked(this)
      return state ? state.ended || state.playing && atEnd(this) : ended.get!.call(this)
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
    // Assigning a new src also enters NETWORK_NO_SOURCE until Chromium
    // selects a resource on its next task. Only then is exhaustion meaningful.
    if (video.networkState === video.NETWORK_NO_SOURCE && !video.error) {
      await new Promise(resolve => realTimeout(resolve, 0))
      if (video.networkState === video.NETWORK_NO_SOURCE) return false
    }
    if (!video.readyState && !video.error) {
      // An authored currentTime can select a still without ever calling play().
      // Chromium remembers that position but defers decoding for preload=none.
      if (video.preload === 'none') video.preload = 'auto'
      await waitFor(video, 'loadedmetadata')
    }
    if (!Number.isFinite(video.duration) || video.error) return false
    const target = position(video)
    if (Math.abs(time.get!.call(video) - target) > 0.00001) time.set!.call(video, target)
    if (video.seeking) await waitFor(video, 'seeked')
    else if (video.readyState < 2) await waitFor(video, 'loadeddata')
    return !video.seeking && video.readyState >= 2
  }
  function hasVideoSource(video: HTMLVideoElement) {
    return video.currentSrc || video.src || video.querySelector('source[src]')
  }
  function startAutoplay(selector: string) {
    document.querySelectorAll<HTMLMediaElement>(selector).forEach(element => {
      if (media.get(element)?.autoplay) return
      // An empty video placeholder starts when its source is attached.
      if (element instanceof HTMLVideoElement && !element.srcObject && !hasVideoSource(element)) return
      void element.play()
    })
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
  async function sampleMedia(drawOnly = false) {
    if (!drawOnly) startAutoplay('video[autoplay],audio[autoplay]')
    const seeks: Promise<boolean>[] = []
    for (const [element, state] of media) {
      // Metadata or an explicit seek may have reached the end during this frame.
      if (!drawOnly && state.playing && atEnd(element)) endMedia(element)
      if (element instanceof HTMLVideoElement && hasVideoSource(element)) {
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
    // In a standalone player the outer shell uses native time.
    if (window === window.top || player && window.parent === window.top) collect(window)
    return clocks
  }
  // Inert templates are not counted by window.frames until first mounted.
  function hasScenes(root: ParentNode = document): boolean {
    if (root === document ? window.frames.length : root.querySelector('iframe[srcdoc]')) return true
    return [...root.querySelectorAll('template')].some(template => template.content && hasScenes(template.content))
  }
  // A fast seek can advance many virtual frames in one task. Give a newly
  // mounted scene its first tick now, not when a later paint loads it.
  async function mountedScenes(prepare?: (child: HTMLIFrameElement) => void, wait = paint) {
    const children = [...document.querySelectorAll<HTMLIFrameElement>('iframe[srcdoc]')]
    if (prepare) children.forEach(prepare)
    while (children.some(child => {
      const doc = child.contentDocument
      return doc && (doc.URL === 'about:blank' || doc.readyState === 'loading') &&
        child.loading !== 'lazy' && child.hasAttribute('srcdoc')
    })) await wait()
    return children
  }
  // The first native callback runs before Chromium paints. Wait through
  // that composite (including iframe canvases) before copying the surface.
  function paint() { return new Promise(resolve => realFrame(() => realFrame(resolve))) }
  async function runTimeline(target: number, exclusive = false) {
    sampleAnimations()
    for (;;) {
      // Author callbacks can mount or remove frames. A new document gets
      // its zero tick from the host before joining the shared timeline.
      const clocks = timelines()
      let first: EventTime | undefined
      for (const clock of clocks) first = clock.next(target, first)
      if (exclusive && (!first || first.due >= target)) return
      const at = first ? Math.min(first.due, target) : target
      if (clocks.length === 1) await advance(at)
      else await Promise.all(clocks.map(clock => clock.advance(at)))
      if (!first) break
      first.run()
      await Promise.resolve()
      startAutoplay('video[autoplay]')
      sampleAnimations()
    }
  }
  async function step(seconds: number, startSeconds: number = seconds) {
    origin ??= startSeconds
    await runTimeline(seconds * 1000)
    if (lastFrame < now) {
      lastFrame = now
      // Canvas/WebGL can use the decoded video as a texture during rAF.
      // Scripts can also replace or scrub that video inside the callback.
      const filmFrame = Reflect.get(window, key).filmFrame
      if (frames.size || filmFrame) await sampleMedia()
      // A callback requested inside draw belongs to the next animation frame.
      const callbacks = [...frames]
      if (filmFrame) await filmFrame(now / 1000)
      for (const [id, callback] of callbacks) {
        if (!frames.delete(id)) continue
        callback.call(window, now)
        await Promise.resolve()
      }
    }
    const pendingMedia = await sampleMedia()
    sampleAnimations()
    if (awaitScenes && window.frames.length) await mountedScenes()
    return { time: now / 1000, pendingMedia }
  }
  Reflect.set(window, key, {
    timeline, realTimeout, realClear,
    get offset() { return origin ?? mountedAt },
    get time() { return now / 1000 },
    now: () => now,
    // Timestamp a film cue without advancing its parked timers or drawing again.
    atTime(seconds: number, run: () => void) {
      const previous = now
      now = seconds * 1000
      try { run() } finally { now = previous }
    },
    // The last picture precedes the end of the audio. Run remaining cues
    // strictly before that local end without requesting another picture.
    finishAudio(end: number) {
      origin ??= mountedAt
      return runTimeline(Math.round((origin + end) * 1e9) / 1e6, true)
    },
    // Optional playback and review contract. The callback draws the entire
    // scene at absolute seconds, including after a rewind. Its normal rAF
    // and timers stay parked. Movie capture still advances through step().
    playbackRenderer() {
      const draw = Reflect.get(window, Symbol.for('guoling.playback.render'))
      if (typeof draw !== 'function') return
      return async (seconds: number) => {
        // A GIF can start partway through the scene. Decode video textures
        // before drawing, without replaying timers, audio or end events.
        startAutoplay('video[autoplay]')
        now = seconds * 1000
        if (media.size) await sampleMedia(true)
        const result = await draw.call(window, seconds)
        // The drawing may also have mounted or scrubbed a visible video.
        startAutoplay('video[autoplay]')
        if (media.size) await sampleMedia(true)
        if (awaitScenes && window.frames.length) await mountedScenes()
        return result
      }
    },
    hasScenes,
    mountedScenes,
    paint,
    step
  })
}

export function videoClockSource(awaitScenes = false, player = false): string {
  return `((__name) => (${installVideoClock.toString()})(${observeNewAudio}, ${awaitScenes}, ${player}))(fn => fn)`
}

export function videoClockFrame(seconds: number, startSeconds?: number): string {
  return `window[Symbol.for('guoling.export.clock')]?.step(${seconds}, ${startSeconds}) ?? null`
}

// Destroying a WebFrameMain can leave its pending script promise unsettled.
// Stop waiting only for that frame, so the encoder and PCM writer still close
// their files before cleanup.
export async function runFrameScript(frame: Pick<Electron.WebFrameMain, 'executeJavaScript'>, code: string, signal?: AbortSignal) {
  if (!signal) return frame.executeJavaScript(code)
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([frame.executeJavaScript(code), cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// Include every frame whose start is strictly before the endpoint. Discount
// floating-point roundoff (e.g. 2.2 * 25 = 55.00000000000001), not partial frames.
export function videoFrameCount(seconds: number, fps: number) {
  const frames = seconds * fps
  return Math.ceil(frames - frames * Number.EPSILON)
}

// Only a complete, absolute renderer can skip ticks. Stateful pages must
// receive exactly the same rAF sequence as a single uninterrupted playback.
export function* reviewClockSteps(seconds: readonly number[], timing?: { duration: number; fps?: number }, direct = false) {
  const fps = timing ? timing.fps ?? 30 : 25
  const last = timing ? videoFrameCount(timing.duration, fps) - 1 : Infinity
  const targets = new Set(seconds.map(time => Math.min(last, Math.round(time * fps))))
  let tick = 0
  for (const target of [...targets].sort((a, b) => a - b)) {
    if (!direct) while (tick < target) yield { seconds: tick++ / fps, capture: false }
    yield { seconds: target / fps, capture: true }
    tick = target + 1
  }
}
