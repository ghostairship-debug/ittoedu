// Serialized into the original film module and the standalone player. The
// originals use a shadow tree so page styles and element IDs remain local.
export const controlStyle = `#controls{position:fixed;bottom:calc(10px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);
  color:white;font:14px system-ui,sans-serif;width:min(640px,94vw);padding:4px 6px;gap:8px;align-items:center;opacity:0;pointer-events:none;
  border:1px solid #ffffff26;border-radius:24px;background:#15171ed9;box-shadow:0 3px 20px #0004;
  backdrop-filter:blur(12px);transition:opacity .16s;touch-action:manipulation}
#controls:not([hidden]){display:flex}
#controls.show,#controls:has(:focus-visible){opacity:1;pointer-events:auto}
button,input{cursor:pointer}
button{width:38px;height:38px;flex:none;background:none;border:none;color:inherit;border-radius:50%;padding:9px}
button:hover{background:#ffffff21}
button:focus-visible,input:focus-visible{outline:2px solid #93e6ff;outline-offset:1px}
svg{display:block;width:100%;height:100%;fill:currentColor}
button:not(.pause,.exit) path+path,.pause path:first-child,.exit path:first-child{display:none}
#time{font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
#seek{appearance:none;flex:1;min-width:0;margin:0;height:36px;border:0;touch-action:none;
  background:linear-gradient(to right,#fff var(--progress),#fff4 var(--progress)) center / 100% 4px no-repeat}
#seek::-webkit-slider-thumb{appearance:none;width:12px;height:12px;background:#fff;border-radius:50%}
#seek::-moz-range-thumb{width:12px;height:12px;background:#fff;border:none;border-radius:50%}`

export const controlMarkup = `<div id="controls" role="group" aria-label="播放控制">
  <button id="play" aria-label="播放"><svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 3 21 12 6 21Z"/><path d="M5 4h5v16H5zM14 4h5v16h-5z"/>
  </svg></button>
  <input id="seek" aria-label="播放进度" type="range" min="0" step="any" value="0">
  <span id="time"></span>
  <button id="fullscreen" aria-label="全屏"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path fill="none" d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/><path fill="none" d="M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6"/>
  </svg></button>
</div>`

export function bindPlaybackControls(controls: HTMLElement, screen: HTMLElement | Document, duration: number, actions: {
  playing(): boolean
  position(): number
  toggle(): void
  hold(): void
  jump(seconds: number): void
  preview(seconds: number): void
  visible(show: boolean): void
}) {
  const play = controls.querySelector<HTMLElement>('#play')!
  const seek = controls.querySelector<HTMLInputElement>('#seek')!
  const time = controls.querySelector<HTMLElement>('#time')!
  const fullscreen = controls.querySelector<HTMLElement>('#fullscreen')!
  seek.max = String(duration)
  let dragPointer: number | undefined
  let hideTimer = 0
  function reveal() {
    if (!controls.classList.contains('show')) {
      controls.classList.add('show')
      actions.visible(true)
    }
    clearTimeout(hideTimer)
    hideTimer = window.setTimeout(() => {
      if (!actions.playing() || dragPointer !== undefined || controls.querySelector(':focus-visible')) return
      controls.classList.remove('show')
      actions.visible(false)
    }, 1800)
  }
  function stamp(value: number) {
    return Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0')
  }
  function progress(seconds: number) {
    const label = stamp(seconds) + ' / ' + stamp(duration)
    time.textContent = label
    seek.setAttribute('aria-valuetext', label)
    seek.style.setProperty('--progress', seconds / duration * 100 + '%')
  }
  function update() {
    const playing = actions.playing(), position = actions.position()
    play.setAttribute('aria-label', playing ? '暂停' : position >= duration ? '重播' : '播放')
    play.classList.toggle('pause', playing)
    if (dragPointer === undefined) {
      seek.value = String(position)
      progress(position)
    }
  }

  function toggle() {
    if (dragPointer !== undefined) return
    actions.toggle()
    reveal()
  }
  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen()
  }
  fullscreen.hidden = !document.fullscreenEnabled
  document.addEventListener('fullscreenchange', () => {
    fullscreen.setAttribute('aria-label', document.fullscreenElement ? '退出全屏' : '全屏')
    fullscreen.classList.toggle('exit', !!document.fullscreenElement)
    reveal()
  })
  controls.addEventListener('click', event => event.stopPropagation())
  screen.addEventListener('click', toggle)
  play.addEventListener('click', toggle)
  fullscreen.addEventListener('click', toggleFullscreen)
  window.addEventListener('pointermove', reveal)
  window.addEventListener('pointerdown', reveal)
  controls.addEventListener('focusin', reveal)
  controls.addEventListener('focusout', reveal)
  seek.addEventListener('pointerdown', event => {
    if (dragPointer !== undefined) return
    dragPointer = event.pointerId
    if (event.isTrusted) seek.setPointerCapture(event.pointerId)
    actions.hold()
  })
  seek.addEventListener('input', () => {
    if (dragPointer === undefined) return actions.jump(seek.valueAsNumber)
    progress(seek.valueAsNumber)
    actions.preview(seek.valueAsNumber)
  })
  function release(event: PointerEvent | FocusEvent) {
    if (dragPointer === undefined || 'pointerId' in event && event.pointerId !== dragPointer) return
    dragPointer = undefined
    actions.jump(seek.valueAsNumber)
    reveal()
  }
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  window.addEventListener('blur', release)
  window.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || dragPointer !== undefined) return
    switch (event.key) {
      case 'Enter':
        if (event.target !== screen && event.target !== document.body) return
        if (!event.repeat) toggle()
        break
      case ' ':
        if (event.composedPath()[0] === fullscreen) return
        if (!event.repeat) toggle()
        break
      case 'ArrowLeft': actions.jump(actions.position() - 1); break
      case 'ArrowRight': actions.jump(actions.position() + 1); break
      case 'Home': actions.jump(0); break
      case 'End': actions.jump(duration); break
      case 'f': case 'F': if (!fullscreen.hidden && !event.repeat) toggleFullscreen(); break
      default: return
    }
    event.preventDefault()
    reveal()
  })
  return { update, reveal, get dragging() { return dragPointer !== undefined }, seek }
}

// Only a call to film opts this document into playback. The serialized
// module has no load-time side effects, including when it is only imported.
function film(duration: number, render: (seconds: number, progress: number) => void, bind: typeof bindPlaybackControls,
  markup: string, style: string, options: { fps?: number; width?: number; height?: number; renderMode?: string; parallelAudio?: boolean } = {}) {
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('film 片长必须为正数。')
  function draw(seconds: number) {
    const t = Math.min(duration, Math.max(0, seconds))
    return render(t, t / duration)
  }
  const cues = document.querySelectorAll<HTMLAudioElement>('audio[data-at]')
  const clips = Array.from(cues, audio => {
    const gain = Number(audio.dataset.volume)
    if (Number.isFinite(gain)) audio.volume = Math.max(0, Math.min(1, gain))
    if (audio.hasAttribute('muted') || audio.hasAttribute('data-muted') && !/^(false|0)$/i.test(audio.dataset.muted!))
      audio.muted = true
    return { audio, at: Number(audio.dataset.at), started: false, attempt: 0 }
  }).filter(c => Number.isFinite(c.at) && c.at < duration)
  const clock = Reflect.get(window, Symbol.for('guoling.export.clock'))
  const recorder = Reflect.get(window, Symbol.for('guoling.export.audio'))
  Reflect.set(window, Symbol.for('guoling.playback.duration'), duration)
  Reflect.set(window, Symbol.for('guoling.playback.render'), recorder?.reviewFilm ? async (seconds: number) => {
    await draw(seconds)
    // A sparse review measures the same cues after picture capture.
    for (const clip of clips) recorder.reviewFilm(clip.audio, clip.at, () => start(clip, Math.max(0, clip.at)))
  } : draw)

  const hosted = Reflect.get(window, Symbol.for('guoling.preview.hostClock'))
  let playing = !hosted && !clock, position = 0, animation = 0
  let origin: number | undefined
  let ui: ReturnType<typeof bind> | undefined

  const listeners = new Set<() => void>()
  function publish() {
    ui?.update()
    for (const fn of listeners) fn()
  }

  function stop() {
    cancelAnimationFrame(animation)
    origin = undefined
    for (const clip of clips) {
      clip.attempt++
      if (clip.started) clip.audio.pause()
      clip.started = false
    }
  }
  function start(clip: typeof clips[number], seconds: number) {
    const { audio, at } = clip
    const elapsed = (seconds - at) * audio.playbackRate
    if (elapsed < 0 || !audio.loop && elapsed >= audio.duration) return
    const offset = audio.loop && audio.duration > 0 ? elapsed % audio.duration : elapsed
    if (clip.started) {
      if (audio.loop && Math.abs(audio.currentTime - offset) > .1) audio.currentTime = offset
      return
    }
    if (audio.currentTime !== offset || audio.ended) audio.currentTime = offset
    clip.started = true
    const attempt = ++clip.attempt
    audio.play().catch(error => {
      if (attempt !== clip.attempt) return
      clip.started = false
      // Pause on autoplay rejection. The next play gesture retries all
      // currently active cues synchronously at the displayed position.
      if ((ui || hosted) && error.name === 'NotAllowedError' && playing) toggle()
      else if (error.name !== 'AbortError') console.error(error)
    })
  }

  // Export parks page timers. Its deadline must use the native timer too.
  const pending: Promise<unknown>[] = []
  const cleanup = new AbortController()
  function wait(element: Element, event: string) {
    pending.push(new Promise<void>((resolve, reject) => {
      element.addEventListener(event, () => resolve(), { once: true, signal: cleanup.signal })
      element.addEventListener('error', () => reject(), { once: true, signal: cleanup.signal })
    }))
  }
  for (const image of document.images) {
    if (image.decode) pending.push(image.decode())
    else if (!image.complete) wait(image, 'load')
  }
  if (document.fonts) pending.push(document.fonts.ready)
  for (const audio of cues) {
    if (audio.error) { pending.push(Promise.reject(audio.error)); continue }
    if (audio.readyState || !audio.currentSrc && !audio.src && !audio.querySelector('source')) continue
    if (audio.preload === 'none') audio.preload = 'metadata'
    wait(audio, 'loadedmetadata')
  }
  const stage = {
    duration, fps: options.fps && Number.isFinite(options.fps) && options.fps > 0 ? options.fps : 30,
    width: options.width && Number.isInteger(options.width) && options.width > 0 ? options.width : innerWidth,
    height: options.height && Number.isInteger(options.height) && options.height > 0 ? options.height : innerHeight,
    fixedSize: !!(options.width && options.height),
    parallelAudio: options.parallelAudio === true,
    renderMode: options.renderMode ?? 'absolute', clockReady: true, assetsReady: false,
    waitAssetsReady: () => ready,
  }
  const ready = new Promise<void>(resolve => {
    const cancel = clock?.realClear ?? window.clearTimeout
    const timeout = (clock?.realTimeout ?? window.setTimeout)(resolve, 5000)
    void Promise.allSettled(pending).then(results => {
      if (cleanup.signal.aborted) return
      cancel(timeout)
      stage.assetsReady = results.every(r => r.status === 'fulfilled')
      resolve()
    })
  }).then(() => {
    cleanup.abort()
    if (hosted && !clock && !playing && pending.length) draw(position)
    publish()
  })
  const controller = {
    seek: jump, position: () => position, playing: () => playing,
    play() { if (!playing && !clock) toggle() },
    pause() { if (playing) toggle() },
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  Reflect.set(window, Symbol.for('guoling.playback.stage'), stage)
  Reflect.set(window, Symbol.for('guoling.playback.controller'), controller)
  window.dispatchEvent(new Event('guoling.playback.ready'))

  if (clock) {
    // step() is the sole driver during encoding. Direct seeks (player,
    // GIF and observation) only use the draw contract above.
    let cuesScheduled = false
    clock.filmFrame = async (seconds: number) => {
      position = seconds
      await draw(seconds)
      if (seconds >= duration) clock.filmFrame = undefined
      if (!recorder) return
      if (recorder.reviewFilm) {
        for (const clip of clips) recorder.reviewFilm(clip.audio, clip.at, () => start(clip, Math.max(0, clip.at)))
        return
      }
      if (cuesScheduled) return
      cuesScheduled = true
      for (const clip of clips) {
        const delay = clip.at - seconds
        if (delay <= 0) start(clip, Math.max(0, seconds))
        else setTimeout(() => start(clip, clip.at), delay * 1000)
      }
      if (clips.length) setTimeout(stop, Math.max(0, duration - seconds) * 1000)
    }
    return
  }

  function tick(now: number) {
    origin ??= now - position * 1000
    position = Math.min(duration, Math.max(0, (now - origin) / 1000))
    draw(position)
    if (position >= duration) {
      playing = false
      stop()
      ui?.reveal()
    } else if (playing) {
      for (const clip of clips) start(clip, position)
      animation = requestAnimationFrame(tick)
    }
    publish()
  }
  function jump(seconds: number) {
    if (!Number.isFinite(seconds) || clock) return
    stop()
    position = Math.max(0, Math.min(seconds, duration))
    if (playing) tick(performance.now())
    else {
      draw(position)
      publish()
    }
  }
  function toggle() {
    playing = !playing
    if (playing) jump(position >= duration ? 0 : position)
    else {
      stop()
      publish()
      ui?.reveal()
    }
  }

  if (hosted) {
    draw(0)
    return
  }
  if (!Reflect.get(window, Symbol.for('guoling.export.recording'))) {
    const host = document.createElement('div')
    host.setAttribute('data-guoling-player', '')
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<style>:host{all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647}' +
      '*{box-sizing:border-box}' + style + '</style>' + markup
    // Keep the controls outside the scaled picture, without wrapping or
    // moving authored elements. The whole viewport, including bottom-fixed
    // captions, fits above the bar whenever it is visible.
    const fit = document.createElement('style')
    document.documentElement.append(host)
    const controls = root.getElementById('controls')!
    function resize() {
      const top = Math.max(0, document.body.getBoundingClientRect().top)
      const scale = Math.max(1, controls.getBoundingClientRect().top - top - 4) / Math.max(innerHeight, document.body.offsetHeight)
      fit.textContent = 'body{transform-origin:50% 0!important;scale:' + scale +
        '!important;min-height:100vh;box-sizing:border-box}'
    }
    window.addEventListener('resize', resize)
    ui = bind(controls, document, duration, {
      playing: () => playing, position: () => position, toggle, hold: stop, jump,
      preview: seconds => draw(seconds),
      visible(show) {
        if (!show) return fit.remove()
        resize()
        document.head.append(fit)
      }
    })
    ui.update()
  }
  animation = requestAnimationFrame(tick)
}

export function filmModule() {
  return `export const film = ((__name, bind, markup, style) => {
    const run = ${film.toString()}
    return (duration, draw, options) => run(duration, draw, bind, markup, style, options)
  })(fn => fn, ((__name) => (${bindPlaybackControls.toString()}))(fn => fn), ${JSON.stringify(controlMarkup)}, ${JSON.stringify(controlStyle)})`
}
