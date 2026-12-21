import type { ProjectData } from '../v2/guolingProject'
import { escapeHtml } from './html'

type Block = ProjectData['canvas']['blocks'][number]

/** The native player and WebVTT track both use the original media clock. */
export function renderMedia(tag: 'audio' | 'video', url: string, block: Block | undefined, asset: (path: string) => string) {
  const { clip, captions } = block ?? {}
  const range = clip ? ' preload="metadata" data-clip-start="' + clip.start + '"' +
    (clip.end === undefined ? '' : ' data-clip-end="' + clip.end + '"') : ''
  const track = captions ? '<track kind="captions" default src="' + escapeHtml(asset(captions)) + '">' : ''
  return '<' + tag + ' controls src="' + escapeHtml(url) + '"' + range + '>' + track + '</' + tag + '>'
}

// Use the same player in the sandboxed preview and the offline reader. A timer
// between timeupdate events keeps short cuts responsive at any playback rate.
export const clipPlayback = `
  for (const media of document.querySelectorAll('audio[data-clip-start],video[data-clip-start]')) {
    const start = Number(media.dataset.clipStart)
    const end = Number(media.dataset.clipEnd ?? Infinity)
    let timer
    function sync(event) {
      clearTimeout(timer)
      if (!media.readyState) return
      const stop = Math.min(end, media.duration)
      if (stop <= start) {
        media.pause()
        media.replaceWith('入点超出原片时长（' + media.duration.toFixed(2) + ' 秒），请调整裁剪。')
        return
      }
      const now = media.currentTime
      if (now < start - 0.000001 || (event?.type === 'play' && now >= stop - 0.000001)) {
        media.currentTime = start
        return
      }
      if (now >= stop) {
        media.pause()
        if (now > stop + 0.000001) media.currentTime = stop
        return
      }
      if (!media.paused && !media.seeking && media.readyState >= 3 && media.playbackRate > 0 && end < media.duration) {
        timer = setTimeout(sync, Math.max(5, (stop - now) * 1000 / media.playbackRate))
      }
    }
    for (const name of ['loadedmetadata','durationchange','play','playing','pause','timeupdate','seeking','seeked','ratechange'])
      media.addEventListener(name, sync)
    sync()
  }
`
