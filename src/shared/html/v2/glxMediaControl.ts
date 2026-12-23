import { mediaClock } from './glxMediaClock'

/** The sandbox is mounted during editing too. Autoplay is armed only on
 * the first visible preview grant, never on initial navigation or edits. */
export function glxMediaControlScript() {
  return `;(() => {
    const player = document.querySelector('audio,video')
    if (!player) return
    let held = player.hasAttribute('data-auto-start'), editing = false, pendingSeek
    const report = () => parent.postMessage({type:'glx.media.metadata', duration:player.duration,
      currentTime:player.currentTime, playing:!player.paused && !player.ended, failed:!!player.error}, '*')
    const seek = time => {
      if (!Number.isFinite(time)) return
      if (!player.readyState) pendingSeek = time
      else {
        pendingSeek = undefined
        player.currentTime = Math.min(player.duration, Math.max(0, time))
      }
    }
    player.addEventListener('loadedmetadata', () => seek(pendingSeek))
    for (const name of ['loadedmetadata','durationchange','play','pause','ended','seeked','error']) player.addEventListener(name, report)
    const play = () => player.play().catch(error => {
      if (error.name === 'AbortError') return
      player.controls = true
      parent.postMessage({type:'glx.edit.mediaBlocked'}, '*')
    })
    addEventListener('message', event => {
      if (event.source !== parent) return
      if (event.data?.type === 'glx.media.audition') {
        if (event.data.clip) {
          if (!editing) {
            ${mediaClock}
            editing = true
            player.addEventListener('timeupdate', report)
            watchClip(player, true)
          }
          player.dataset.clipStart = String(event.data.clip.start)
          if (event.data.clip.end == null) delete player.dataset.clipEnd
          else player.dataset.clipEnd = String(event.data.clip.end)
          player.dispatchEvent(new Event('glx.clip'))
        }
        player.controls = !editing
        const settings = event.data.settings
        if (settings) {
          player.muted = !!settings.muted
          player.loop = !!settings.loop
          player.volume = settings.volume ?? 1
          player.defaultPlaybackRate = player.playbackRate = settings.playbackRate ?? 1
          player.style.objectFit = settings.fit ?? 'contain'
        }
        if (event.data.playing === false) player.pause()
        seek(event.data.seek)
        if (event.data.playing === true && player.isConnected) play()
        if (Number.isFinite(event.data.volume)) player.volume = Math.max(0, Math.min(1, event.data.volume))
        report()
        return
      }
      if (event.data?.type !== 'glx.media.control' || !player.isConnected) return
      seek(event.data.seek)
      if (!event.data.playing) {
        if (!player.paused && !player.ended) {
          held = true
          player.pause()
        }
      } else if (held) {
        held = false
        if (player.paused && !player.ended) play()
      }
    })
    report()
  })();`
}
