import type { ProjectData } from '../v2/guolingProject'
import { mediaClock } from '../../shared/html/v2/glxMediaClock'
import { escapeHtml } from './html'

type Block = ProjectData['canvas']['blocks'][number]

/** The native player and WebVTT track both use the original media clock. */
export function renderMedia(tag: 'audio' | 'video', url: string, block: Block | undefined, asset: (path: string) => string) {
  const { clip, captions, media } = block ?? {}
  const range = clip ? ' data-clip-start="' + clip.start + '"' +
    (clip.end === undefined ? '' : ' data-clip-end="' + clip.end + '"') : ''
  const track = captions ? '<track kind="captions" default src="' + escapeHtml(asset(captions)) + '">' : ''
  // Native autoplay would start hidden pages while the author is editing.
  const options = (media?.controls === false ? '' : ' controls') + (media?.muted ? ' muted' : '') +
    (media?.loop ? ' loop' : '') + (media?.autoplay ? ' data-auto-start' : '') +
    (media?.volume != null ? ' data-volume="' + media.volume + '"' : '') +
    (media?.playbackRate != null ? ' data-rate="' + media.playbackRate + '"' : '') +
    (tag === 'video' ? ' playsinline' + (media?.fit ? ' style="object-fit:' + media.fit + '"' : '') : '')
  return '<' + tag + options + ' preload="metadata" src="' + escapeHtml(url) + '"' + range + '>' + track + '</' + tag + '>'
}

// Use the same player in the sandboxed preview and the offline reader. A timer
// between timeupdate events keeps short cuts responsive at any playback rate.
export const clipPlayback = `
  {
  ${mediaClock}
  for (const media of document.querySelectorAll('audio,video')) {
    if (media.dataset.volume !== undefined) media.volume = Number(media.dataset.volume)
    if (media.dataset.rate !== undefined)
      media.defaultPlaybackRate = media.playbackRate = Number(media.dataset.rate)
    if (media.dataset.clipStart == null) continue
    watchClip(media)
  }
  }
  // Standalone reader only. The desktop preview receives an explicit play
  // grant from its host. Observe final visibility after cross-page moves.
  {
    const players = document.querySelectorAll('[data-page] audio,[data-page] video')
    const pending = new Set([...players].filter(media => media.hasAttribute('data-auto-start')))
    function visibility() {
      for (const media of players) {
        if (!media.isConnected) continue
        if (media.closest('[hidden]')) {
          if (!media.paused && !media.ended) {
            pending.add(media)
            media.pause()
          }
        } else if (pending.delete(media) && media.paused) {
          media.play().catch(error => {
            if (error.name === 'NotAllowedError') media.controls = true
          })
        }
      }
    }
    if (players.length) {
      new MutationObserver(visibility).observe(document.body, {subtree:true,attributes:true,attributeFilter:['hidden']})
      visibility()
    }
  }
`
