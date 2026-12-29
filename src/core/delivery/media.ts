import { isMediaPath, type ProjectData } from '../v2/guolingProject'
import { mediaClock } from '../../shared/html/v2/glxMediaClock'
import { videoTimelineRuntimeSource } from '../../shared/html/videoTimelineRuntime'
import { audible, installTrackGain, trackGain } from '../../shared/html/v2/glxMediaMix'
import { escapeHtml } from './html'

type Block = ProjectData['canvas']['blocks'][number]

/** The native player and WebVTT track both use the original media clock. */
export function renderMedia(tag: 'audio' | 'video', url: string, block: Block | undefined, asset: (path: string) => string) {
  const { clip, captions, media } = block ?? {}
  const timeline = tag === 'video' ? media?.timeline : undefined
  // Office extraction must still recognise a cut. Embedding the uncut
  // source as a playable video would expose the removed footage.
  const cut = timeline?.segments[0] ?? clip
  const range = (cut ? ' data-clip-start="' + cut.start + '"' +
    (cut.end === undefined ? '' : ' data-clip-end="' + cut.end + '"') : '') +
    (timeline ? ' data-gl-video-timeline="' + escapeHtml(JSON.stringify(timeline)) + '"' : '')
  const track = captions ? '<track kind="captions" default src="' + escapeHtml(asset(captions)) + '">' : ''
  // Native autoplay would start hidden pages while the author is editing.
  const options = (media?.controls === false ? '' : ' controls') + (!timeline && media?.muted ? ' muted' : '') +
    (media?.loop ? ' loop' : '') + (media?.autoplay ? ' data-auto-start' : '') +
    (media?.togglePlayback ? ' data-toggle-play' : '') +
    (media?.track ? ' data-track="' + media.track + '"' : '') +
    (!timeline && media?.volume != null ? ' data-volume="' + media.volume + '"' : '') +
    (!timeline && media?.playbackRate != null ? ' data-rate="' + media.playbackRate + '"' : '') +
    (timeline?.audio && url.startsWith('glx-media://stream/') ? ' crossorigin="anonymous"' : '') +
    (tag === 'video' && media?.poster ? ' poster="' + escapeHtml(media.poster) + '"' : '') +
    (tag === 'audio' && media?.togglePlayback ? ' style="min-width:0"' : '') +
    (tag === 'video' ? ' playsinline' + (media?.fit ? ' style="object-fit:' + media.fit + '"' : '') : '')
  const element = '<' + tag + options + ' preload="metadata" src="' + escapeHtml(url) + '"' + range + '>' + track + '</' + tag + '>'
  if (tag !== 'audio' || !media?.togglePlayback) return element
  const layout = media.controls === false ? 'position:absolute;inset:0;width:100%' : 'flex:none'
  return '<div style="height:100%;position:relative;display:flex">' + element +
    '<button type="button" style="cursor:pointer;' + layout + '" data-audio-toggle>播放</button></div>'
}

export function mixControl(project: ProjectData) {
  const { mix } = project.deck
  const tracks = project.canvas.blocks.filter(b => isMediaPath(b.path))
  if (!tracks.length || !mix && tracks.length < 2 && !tracks.some(track => track.media?.track)) return ''
  return '<details id="glx-mix" data-duck="' + (mix?.duck ?? .25) + '"><summary>音量</summary><div>' +
    '<label>主音量 <input type="range" min="0" max="100" value="' + Math.round((mix?.volume ?? 1) * 100) + '"></label>' +
    '<label><input type="checkbox"' + (mix?.muted ? ' checked' : '') + '>全部静音</label></div></details>'
}

const readerMix = `
  {
    const __name = value => value
    const audible = (${audible.toString()})
    const level = (${trackGain.toString()})
    const install = (${installTrackGain.toString()})
    const controls = document.getElementById('glx-mix')
    const [volume,mute] = controls.querySelectorAll('input')
    const tracks = [...document.querySelectorAll('[data-page] audio,[data-page] video')].map(media => ({
      media, set:install(media), background:media.dataset.track === 'background'
    }))
    const voices = tracks.filter(t => t.media.dataset.track === 'voice')
    function update() {
      const mix = {volume:volume.valueAsNumber/100, duck:Number(controls.dataset.duck)}
      const speaking = voices.some(t => !t.media.closest('[hidden],[data-band-hidden]') && audible(t.media))
      for (const t of tracks) t.set(level(mix,t.background,speaking),mute.checked)
    }
    controls.addEventListener('input', update)
    for (const t of voices)
      for (const name of ['playing','waiting','seeking','seeked','pause','ended','volumechange','error'])
        t.media.addEventListener(name,update)
    update()
  }`

// Use the same player in the sandboxed preview and the offline reader. A timer
// between timeupdate events keeps short cuts responsive at any playback rate.
export function clipPlayback(hasTimeline: boolean) {
  return `
  {
  ${hasTimeline ? videoTimelineRuntimeSource() + ';' : ''}
  ${mediaClock}
  for (const media of document.querySelectorAll('audio,video')) {
    if (media.dataset.volume !== undefined) media.volume = Number(media.dataset.volume)
    if (media.dataset.rate !== undefined)
      media.defaultPlaybackRate = media.playbackRate = Number(media.dataset.rate)
    if (media.hasAttribute('data-toggle-play')) {
      const button = media.nextElementSibling?.matches('[data-audio-toggle]') ? media.nextElementSibling : null
      const toggle = event => {
        if (event.defaultPrevented || !button && media.controls || event.button) return
        event.preventDefault()
        if (media.paused) media.play().catch(() => { media.controls = true; if (button) button.hidden = true })
        else media.pause()
      }
      if (button) {
        button.onclick = toggle
        media.addEventListener('play', () => button.textContent = '暂停')
        media.addEventListener('pause', () => button.textContent = '播放')
      } else if (!media.controls) {
        media.tabIndex = 0
        media.style.cursor = 'pointer'
        media.addEventListener('click', toggle)
        media.addEventListener('keydown', e => { if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) toggle(e) })
      }
    }
    if (media.dataset.clipStart == null || media.hasAttribute('data-gl-video-timeline')) continue
    watchClip(media)
  }
  }
`
}
export function readerMediaPlayback(project: ProjectData) {
  const timeline = project.canvas.blocks.some(block => !!block.media?.timeline)
  return clipPlayback(timeline) + (mixControl(project) ? readerMix : '') + `
  // Standalone reader only. The desktop preview receives an explicit play
  // grant from its host. Observe final visibility after cross-page moves.
  {
    const players = document.querySelectorAll('[data-page] audio,[data-page] video')
    const pending = new Set([...players].filter(media => media.hasAttribute('data-auto-start')))
    function visibility() {
      for (const media of players) {
        if (!media.isConnected) continue
        if (media.closest('[hidden],[data-band-hidden]')) {
          if (!media.paused && !media.ended) {
            pending.add(media)
            media.pause()
          }
        } else if (pending.delete(media) && media.paused) {
          media.play().catch(error => {
            if (error.name === 'NotAllowedError' && !media.hasAttribute('data-toggle-play')) media.controls = true
          })
        }
      }
    }
    if (players.length) {
      new MutationObserver(visibility).observe(document.body, {subtree:true,attributes:true,attributeFilter:['hidden','data-band-hidden']})
      visibility()
    }
  }
`
}
