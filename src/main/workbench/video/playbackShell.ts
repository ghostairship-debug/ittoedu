import type { WebContents } from 'electron'
import { escapeHtmlAttribute } from '../../../shared/html/htmlSourceEscaping'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { PlayerCheck } from '../../../shared/workbench/videoExport'
import { bindPlaybackControls, controlMarkup, controlStyle } from '../htmlImport/filmModule'
import { playbackAssetEdits } from './playbackAssets'
import { videoClockSource, videoFrameCount } from './videoClock'

type PlaybackInput = {
  title: string
  width: number
  height: number
  duration: number
  fps: number
  source: string
  stage: string
  audioTrack?: string
}

// videoClock keeps native media paused. Web Audio has a separate output,
// which must also stay silent when the source is replayed or fast-forwarded.
function prepareSource() {
  // Make the original cue durations available to film() and the virtual
  // clock before the document's deferred module scripts run.
  document.addEventListener('readystatechange', () => {
    for (const cue of document.querySelectorAll<HTMLAudioElement>('audio[data-video-mix-only][data-guoling-duration]:not([src])')) {
      Object.defineProperty(cue, 'duration', { value: Number(cue.dataset.guolingDuration), configurable: true })
    }
  }, { once: true })
  if (window.AudioContext) Object.defineProperty(AudioContext.prototype, 'destination', {
    get(this: AudioContext) {
      const sink = this.createGain()
      Object.defineProperty(this, 'destination', { value: sink })
      return sink
    }
  })
  // A scene can also assign srcdoc from script. Decorate only the initial
  // blank document, before navigation runs any author code. Never reload it.
  const preload = document.currentScript!.outerHTML
  const clock = Reflect.get(window, Symbol.for('guoling.export.clock'))
  clock.prepareFrame = (child: HTMLIFrameElement) => {
    if (child.contentDocument?.URL !== 'about:blank' || !child.srcdoc ||
      child.hasAttribute('sandbox') && !child.sandbox.contains('allow-same-origin')) return
    if (!child.srcdoc.includes(preload))
      child.srcdoc = child.srcdoc.replace(/^(\s*<!doctype[^>]*>)?/i, prefix => prefix + preload)
  }
  document.addEventListener('DOMContentLoaded', () => {
    for (const child of document.querySelectorAll('iframe[srcdoc]')) clock.prepareFrame(child)
  }, { once: true })
}

// Serialized into the standalone page. Only the inner document runs on the
// export clock. The player, including its controls, keeps native time.
function runPlayer(bind: typeof bindPlaybackControls, { title, width, height, duration, fps, source, stage, audioTrack, last }: PlaybackInput & { last: number }) {
  document.title = title
  const screen = document.getElementById('screen')!
  const controls = document.getElementById('controls')!
  const error = document.getElementById('error')!
  const audio = audioTrack === undefined ? undefined : document.body.appendChild(new Audio())

  async function loadTrack() {
    if (!audio || audioTrack === undefined) return
    audio.hidden = true
    audio.preload = 'auto'
    await new Promise<void>((resolve, reject) => {
      audio.addEventListener('canplay', () => resolve(), { once: true })
      audio.onerror = () => reject(new Error('无法读取播放音轨。'))
      audio.src = audioTrack
    })
    audio.onerror = () => fail(new Error('播放音轨时出错。'))
  }

  function resize() {
    const scale = Math.min(innerWidth / width, innerHeight / height)
    // Keep the full frame readable when either edge carries subtitles. On a
    // tall display the bar fits in the existing letterbox without moving it.
    const inset = innerHeight - Math.floor(controls.getBoundingClientRect().top) + 4
    const fit = Math.min(scale, Math.max(1, innerHeight - inset) / height)
    screen.style.setProperty('--scale', String(scale))
    screen.style.setProperty('--fit', String(fit))
    screen.style.setProperty('--center', Math.min(innerHeight / 2, innerHeight - inset - height * fit / 2) + 'px')
  }
  resize()
  window.addEventListener('resize', resize)

  let hasFrames = false
  async function startFrame() {
    const frame = document.createElement('iframe')
    frame.width = String(width)
    frame.height = String(height)
    frame.inert = true
    frame.title = title
    await new Promise<void>(resolve => {
      frame.onload = () => resolve()
      frame.srcdoc = source
      screen.append(frame)
    })
    const win = frame.contentWindow as Window & typeof globalThis
    if (win.document.title.trim()) document.title = frame.title = win.document.title
    const key = Symbol.for('guoling.export.clock')
    const clock = Reflect.get(win, key)
    if (!clock) throw new Error('未能启动动画时钟。')
    await Reflect.get(win, Symbol.for('guoling.playback.stage'))?.waitAssetsReady()
    const result = await win.eval(stage) ?? {}
    // ResizeObserver must see the final stage before the first canvas draw.
    await clock.paint()
    const draw = clock.playbackRenderer()
    // Like movie capture, advance the parent before its mounted scenes.
    // An absolute parent renderer cannot skip a child's intervening ticks.
    async function step(seconds: number, view: Window = win) {
      const local = Reflect.get(view, key)
      if (!local) return
      await (view === win && draw ? draw(seconds) : local.step(seconds))
      if (!view.frames.length) return
      const children = await local.mountedScenes(local.prepareFrame, clock.paint)
      for (const child of children) {
        if (child.contentDocument && child.contentWindow) await step(seconds, child.contentWindow)
      }
    }
    await step(0)
    return { frame, step, draw: draw && !hasFrames && !clock.hasScenes() ? draw : undefined, tick: 0, result }
  }

  let current: Awaited<ReturnType<typeof startFrame>> | undefined
  let visible: HTMLIFrameElement | undefined
  let position = 0
  let playing = false
  let busy = false
  let origin: number | undefined
  let animation = 0
  const ui = bind(controls, screen, duration, {
    playing: () => playing, position: () => position, toggle, hold, jump,
    visible: show => document.body.classList.toggle('show', show),
    preview() {
      if (!current?.draw) return
      cancelAnimationFrame(animation)
      animation = requestAnimationFrame(render)
    }
  })

  function advance() {
    // The media clock includes real startup and buffering delays after a seek.
    const now = audio ? audio.currentTime : (performance.now() - origin!) / 1000
    position = audio?.ended ? duration : Math.min(duration, now)
    if (position >= duration) {
      playing = false
      audio?.pause()
      ui.reveal()
    }
    void render()
  }

  function hold() {
    cancelAnimationFrame(animation)
    origin = undefined
    if (audio && !audio.paused) {
      audio.pause()
      position = Math.min(duration, audio.currentTime)
    }
  }

  function fail(cause: unknown) {
    hold()
    screen.replaceChildren()
    screen.hidden = true
    controls.hidden = true
    error.hidden = false
    error.textContent = '无法播放动画。' + (cause instanceof Error ? cause.message : String(cause))
    return { error: error.textContent }
  }

  // Re-read the latest target after each draw. Stateful scenes still need
  // every intervening tick and a fresh document when rewinding.
  async function render() {
    if (busy || !error.hidden) return
    cancelAnimationFrame(animation)
    busy = true
    try {
      if (!current) {
        const [first] = await Promise.all([startFrame(), loadTrack()])
        current = first
      }
      let started = performance.now()
      for (;;) {
        const seconds = ui.dragging && current.draw ? ui.seek.valueAsNumber : position
        const target = Math.min(last, Math.floor(seconds * fps + 1e-7))
        if (current.draw && current.tick !== target) {
          await current.draw(target / fps)
          if (current.frame.contentWindow?.frames.length) {
            // A direct seek just mounted a scene absent at time zero. Return
            // the absolute renderer to zero to recover its actual mount tick.
            hasFrames = true
            current.draw = undefined
            await current.step(0)
            current.tick = 0
          } else current.tick = target
        } else if (current.tick > target) {
          if (current.frame !== visible) current.frame.remove()
          current = await startFrame()
        } else if (current.tick < target) {
          await current.step(++current.tick / fps)
          if (current.tick < target && performance.now() - started > 16) {
            await new Promise(resolve => setTimeout(resolve, 0))
            started = performance.now()
          }
        } else {
          if (current.frame !== visible) {
            visible?.remove()
            visible = current.frame
            visible.style.opacity = '1'
          }
          break
        }
      }
      ui.update()
      if (!error.hidden) return { error: error.textContent }
      if (playing && !ui.dragging && !document.hidden) {
        // Start only once the requested picture is ready, including after
        // rebuilding all earlier ticks on a rewind.
        if (!audio) origin ??= performance.now() - position * 1000
        else if (audio.paused && !audio.ended) void audio.play().catch(cause => {
          if (cause.name !== 'AbortError') fail(cause)
        })
        animation = requestAnimationFrame(advance)
      }
      return audio ? { ...current.result, audio: true } : current.result
    } catch (cause) {
      return fail(cause)
    } finally {
      busy = false
    }
  }

  function jump(seconds: number) {
    hold()
    position = Math.min(duration, Math.max(0, seconds))
    if (position >= duration) playing = false
    if (audio) audio.currentTime = position
    ui.update()
    void render()
  }
  function toggle() {
    playing = !playing
    if (playing && position >= duration) jump(0)
    else {
      if (!playing) hold()
      ui.update()
      void render()
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hold()
    else void render()
  })
  ui.update()
  Reflect.set(window, Symbol.for('guoling.playback.ready'), render())
}

// Exercise only the host controls in the disposable, muted top document.
// Stay inside frame zero so the probe never runs or rewinds another author tick.
function exerciseControls(fps: number): PlayerCheck | undefined {
  const screen = document.querySelector('body > #screen')
  const controls = document.querySelector('body > #controls')
  const play = controls?.querySelector('#play')
  const bar = controls?.querySelector('#seek')
  const audio = document.querySelector<HTMLAudioElement>('body > audio')
  if (!(screen instanceof HTMLDivElement) || !controls || !play || !(bar instanceof HTMLInputElement)) return
  const style = getComputedStyle(controls)
  const hidden = style.opacity === '0' && style.pointerEvents === 'none'
  window.dispatchEvent(new PointerEvent('pointermove'))
  // A hidden renderer can defer the CSS fade until the next composite.
  for (const fade of controls.getAnimations())
    if (fade instanceof CSSTransition && fade.transitionProperty === 'opacity') fade.finish()
  const bounds = controls.getBoundingClientRect()
  const controlsVisibility = hidden && bounds.width > 0 && bounds.bottom <= innerHeight &&
    bounds.top >= innerHeight / 2 && style.opacity === '1' && style.pointerEvents === 'auto'

  const target = 0.5 / fps
  bar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  bar.valueAsNumber = target
  bar.dispatchEvent(new Event('input', { bubbles: true }))
  const preview = parseFloat(bar.style.getPropertyValue('--progress')) > 0
  bar.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  // An independent control update must restore the committed playback position.
  bar.value = '0'
  const paused = !play.classList.contains('pause') && (!audio || audio.paused)
  screen.click()
  const seek = preview && Math.abs(bar.valueAsNumber - target) < 1e-6
  const started = play.classList.contains('pause') && (!audio || !audio.paused)
  screen.click()
  const screenToggle = paused && started && !play.classList.contains('pause') && (!audio || audio.paused)
  return { screenToggle, seek, controlsVisibility }
}

export async function checkPlaybackControls(contents: Pick<WebContents, 'executeJavaScriptInIsolatedWorld'>,
  fps: number): Promise<PlayerCheck | undefined> {
  // Keep the probe out of the published file and the source document's world.
  return contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `(${exerciseControls.toString()})(${fps})` }])
}

function playbackSource(html: string, preload: string, mixed: boolean): string {
  // srcdoc has no DevTools preload. Start the clock before author code,
  // including when the first script in the source is in an inert template.
  const { tokens } = scanHtmlSource(html)
  const edits = mixed ? playbackAssetEdits(html, tokens) : undefined
  const index = tokens.find(t => t.kind === 'start-tag' && t.name === 'head')?.span.end
    ?? tokens.find(t => t.kind === 'start-tag' && t.name === 'html')?.span.end
    ?? tokens.find(t => t.kind === 'doctype')?.span.end ?? 0
  let source = html.slice(0, index) + '<script>' + preload + '</script>'
  let cursor = index
  for (const token of tokens) {
    if (token.span.start < cursor) continue
    const edit = edits?.get(token.span.start)
    if (edit) {
      source += html.slice(cursor, edit.start) + edit.text
      cursor = edit.end
      continue
    }
    if (token.kind !== 'start-tag') continue
    if (token.name === 'iframe') {
      // Local iframe documents have already been inlined as srcdoc. Never
      // freeze an opaque sandbox whose clock the player cannot advance.
      const sandbox = token.attributes?.find(attr => attr.name === 'sandbox')
      if (sandbox && !sandbox.decodedValue?.toLowerCase().split(/\s+/).includes('allow-same-origin')) continue
      const doc = token.attributes?.find(attr => attr.name === 'srcdoc')
      if (!doc?.decodedValue || !doc.valueSpan) continue
      const child = playbackSource(doc.decodedValue, preload, mixed)
      source += html.slice(cursor, doc.span.start) + 'srcdoc="' + escapeHtmlAttribute(child, '"') + '"'
      cursor = doc.valueSpan.end + doc.quote.length
      continue
    }
  }
  return source + html.slice(cursor)
}

export function playbackShell(input: PlaybackInput): string {
  const preload = videoClockSource(false, true) + ';((__name) => (' + prepareSource.toString() + ')())(fn => fn)'
  const source = playbackSource(input.source, preload, !!input.audioTrack)
  const last = videoFrameCount(input.duration, input.fps) - 1
  // The offline source and stage can contain literal script end tags.
  const payload = JSON.stringify({ ...input, source, last }).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>动画</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#000;color:#fff;font:14px system-ui,sans-serif;overflow:hidden;user-select:none;cursor:none;-webkit-tap-highlight-color:transparent}
#screen{position:fixed;inset:0;overflow:hidden;touch-action:manipulation}
iframe{position:absolute;left:50%;top:50%;border:0;opacity:0;pointer-events:none;transform:translate(-50%,-50%) scale(var(--scale));transition:top .16s,transform .16s}
.show iframe,body:has(#controls :focus-visible) iframe{top:var(--center);transform:translate(-50%,-50%) scale(var(--fit))}
.show #screen{cursor:pointer}
${controlStyle}
#error{position:fixed;inset:40% 10% auto;text-align:center;overflow-wrap:anywhere}
@media(prefers-reduced-motion:reduce){#controls,iframe{transition:none}}
</style>
</head>
<body>
<div id="screen" role="button" tabindex="0" aria-label="点击画面播放或暂停"></div>
${controlMarkup}
<div id="error" role="alert" hidden></div>
<script>((__name) => (${runPlayer.toString()})(${bindPlaybackControls.toString()}, ${payload}))(fn => fn)</script>
</body>
</html>`
}
