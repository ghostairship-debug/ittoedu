import type { VideoTimeline } from './videoTimeline'
import { installVideoAudio, videoAudioRuntimeSource } from './videoAudioRuntime'

type TimelineVideo = HTMLVideoElement & {
  __glVideoEdit?: { raw: string; src: string | null; currentSrc: string; stop(): void }
  __glVideoTrack?: TextTrack
  __glSetTrackLevel?: (volume: number, muted: boolean) => void
}

/** A playing cut may have temporarily selected a different source. Editors
 * must always address the original, including videos with child sources. */
export function videoOriginalSource(video: TimelineVideo) {
  const state = video.__glVideoEdit
  return state ? { src: state.src ?? '', currentSrc: state.currentSrc }
    : { src: video.getAttribute('src') ?? '', currentSrc: video.currentSrc || video.src || video.querySelector('source')?.src || '' }
}

export function stopVideoTimeline(video: TimelineVideo) {
  video.__glVideoEdit?.stop()
}

/** Serialized into offline pages. All state belongs to this video so new
 * template instances, live patching and undo never share playheads. */
export function syncVideoTimeline(video: TimelineVideo, installAudio = installVideoAudio) {
  const raw = video.getAttribute('data-gl-video-timeline')
  if (raw && video.__glVideoEdit?.raw === raw) return
  video.__glVideoEdit?.stop()
  if (!raw) return
  let plan: VideoTimeline
  try { plan = JSON.parse(raw) } catch { return }
  if (!Array.isArray(plan?.segments) || !plan.segments.length) return
  const doc = video.ownerDocument, view = doc.defaultView
  if (!view) return
  const src = video.getAttribute('src')
  const currentSrc = video.currentSrc || video.src || video.querySelector('source')?.src || ''
  const volume = video.volume, rate = video.playbackRate, muted = video.muted
  const listeners = new view.AbortController()
  const on = (name: string, run: (e: Event) => void) =>
    video.addEventListener(name, run, { signal: listeners.signal, capture: true })
  let cursor = 0
  const parts = plan.segments.map(segment => {
    const offset = cursor
    cursor += (segment.end - segment.start) / segment.rate
    return { ...segment, offset, until: cursor }
  })
  const style = doc.createElement('style')
  const track = (plan.captions?.length || plan.annotations?.length) && view.VTTCue
    ? video.__glVideoTrack ??= video.addTextTrack('captions', '剪辑字幕') : undefined
  const clearCues = () => {
    if (track?.cues) for (const cue of Array.from(track.cues)) track.removeCue(cue)
  }
  let part = parts[0]!
  const audio = plan.audio && installAudio(video, plan.audio, () => ({
    time: part.offset + (video.currentTime - part.start) / part.rate,
    rate: video.playbackRate / part.rate,
  }))
  // Use native cues so labels remain attached during fullscreen, clipping,
  // scaling and picture movement, without adding a clickable overlay.
  const cues = () => {
    if (!track) return
    track.mode = 'showing'
    clearCues()
    const rules = new Set<string>()
    const labels: Array<VideoTimeline['captions'][number] | VideoTimeline['annotations'][number]> = [...plan.captions, ...plan.annotations]
    for (const item of labels) {
      const from = Math.max(item.start, part.offset), to = Math.min(item.end, part.until)
      if (to <= from || !item.text) continue
      const at = (seconds: number) => part.start + (seconds - part.offset) * part.rate
      const text = item.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const cue = new view.VTTCue(at(from), at(to), text)
      if ('x' in item && /^#[0-9a-f]{6}$/i.test(item.color) && Number.isFinite(item.size)) {
        const key = 'glv-' + item.color.slice(1) + '-' + Math.round(item.size)
        cue.text = '<c.' + key + '>' + text + '</c>'
        cue.snapToLines = false
        if ('lineAlign' in view.VTTCue.prototype) {
          cue.lineAlign = 'center'
          cue.line = item.y
        } else {
          const height = video.clientHeight || video.videoHeight
          cue.line = Math.max(0, item.y - (height ? item.size * 65 / height : 0))
        }
        cue.position = item.x
        cue.positionAlign = 'center'
        rules.add('video::cue(.' + key + '){font-weight:600;color:' + item.color + ';font-size:' + item.size + 'px}')
      }
      track.addCue(cue)
    }
    style.textContent = [...rules].join('')
    if (rules.size && !style.isConnected) doc.head?.append(style)
  }
  let index = -1, timer = 0, loading = false, finished = false, previous = 0
  let poster = !!video.poster && video.paused && !video.played.length && !video.currentTime
  const restoreSource = () => {
    if (src !== null) video.setAttribute('src', src)
    else { video.removeAttribute('src'); video.load() }
  }
  const sound = () => {
    video.playbackRate = part.rate
    const silent = video.defaultMuted || part.muted
    if (video.__glSetTrackLevel) video.__glSetTrackLevel(part.volume, silent)
    else {
      video.volume = part.volume
      video.muted = silent
    }
  }
  const locate = () => {
    loading = false
    sound()
    if (!part.source && video.currentSrc && video.__glVideoEdit) video.__glVideoEdit.currentSrc = video.currentSrc
    if (poster) return
    if (video.currentTime !== part.start) video.currentTime = part.start
    cues()
  }
  const select = (next: number, resume: boolean) => {
    const prior = index < 0 ? '' : part.source
    index = next
    part = parts[next]!
    previous = 0
    finished = false
    const switchSource = (prior || '') !== (part.source || '')
    if (switchSource) {
      loading = true
      if (part.source) video.src = plan.sources![part.source]!.src
      else restoreSource()
    }
    // A new URL resets playbackRate. Reapply it once metadata is available.
    sound()
    if (!switchSource && video.readyState >= 1) locate()
    else loading = true
    if (resume && (switchSource || video.paused)) void video.play().catch(() => {})
    else tick()
  }
  const advance = (native?: Event) => {
    clearTimeout(timer)
    if (index + 1 < parts.length || video.loop) {
      native?.stopImmediatePropagation()
      select((index + 1) % parts.length, true)
    } else {
      finished = true
      if (!native) {
        video.pause()
        video.dispatchEvent(new view.Event('ended'))
      }
    }
  }
  // timeupdate can arrive hundreds of milliseconds apart. An alarm follows
  // media time, rechecking after buffering, rate changes and seeks.
  const tick = () => {
    clearTimeout(timer)
    if (loading || finished || video.paused || video.seeking || video.ended || !video.playbackRate) return
    previous = video.currentTime
    const left = (Math.min(part.end, video.duration || part.end) - previous) / video.playbackRate
    if (left <= 0) advance()
    else if (left < 1) timer = view.setTimeout(tick, Math.max(5, left * 1000))
  }
  on('loadedmetadata', () => { locate(); tick() })
  on('ended', event => { if (!finished && !loading) advance(event) })
  on('play', () => {
    if (poster) {
      poster = false
      if (video.readyState >= 1) locate()
    } else if (finished) select(0, true)
    tick()
  })
  on('pause', () => clearTimeout(timer))
  on('seeking', () => {
    if (loading) return
    const time = video.currentTime
    // Native looping can seek straight to zero before the boundary timer
    // fires, skipping ended. Continue the cut, not the untrimmed source.
    if (video.loop && !video.paused && time === 0 && previous > 0 &&
        video.duration - previous < video.playbackRate * 0.4 && part.end >= video.duration) {
      advance()
      return
    }
    if (time >= part.start && time < part.end) { finished = false; return }
    const same = (p: typeof part) => (p.source || '') === (part.source || '')
    const found = parts.findIndex(p => same(p) && time >= p.start && time < p.end)
    if (found >= 0) {
      index = found
      part = parts[found]!
      finished = false
      sound()
      cues()
    } else if (!video.paused && time >= part.end) advance()
    else if (time < part.start || time > part.end) video.currentTime = part.start
  })
  for (const event of ['timeupdate', 'playing', 'seeked', 'ratechange']) on(event, tick)
  video.__glVideoEdit = { raw, src, currentSrc, stop() {
    listeners.abort()
    audio?.()
    clearTimeout(timer)
    clearCues()
    if (track) track.mode = 'disabled'
    style.remove()
    if (part.source) restoreSource()
    video.volume = volume
    video.playbackRate = rate
    video.muted = muted
    delete video.__glVideoEdit
  } }
  select(0, !video.paused)
}

/** A template may be mounted after initial page load or remounted on return. */
export function mountVideoTimelines(sync: typeof syncVideoTimeline) {
  const selector = 'video[data-gl-video-timeline]'
  for (const video of document.querySelectorAll<HTMLVideoElement>(selector)) sync(video)
  new MutationObserver(changes => {
    for (const change of changes) for (const node of [...change.removedNodes, ...change.addedNodes]) {
      if (!(node instanceof Element)) continue
      const media = node.matches(selector) ? [node as TimelineVideo] : node.querySelectorAll<TimelineVideo>(selector)
      for (const video of media) {
        if (video.isConnected) sync(video)
        else { video.pause(); video.__glVideoEdit?.stop() }
      }
    }
  }).observe(document, { childList: true, subtree: true })
}

export function videoTimelineRuntimeSource() {
  return '(()=>{const __name=f=>f;' + videoAudioRuntimeSource() + 'const sync=' + syncVideoTimeline.toString() +
    ';(' + mountVideoTimelines.toString() + ')(video=>sync(video,installVideoAudio))})()'
}
