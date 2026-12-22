/** The sandbox is mounted during editing too. Autoplay is armed only on
 * the first visible preview grant, never on initial navigation or edits. */
export function glxMediaControlScript() {
  return `;(() => {
    const player = document.querySelector('audio,video')
    if (!player) return
    let held = player.hasAttribute('data-auto-start')
    const report = () => parent.postMessage({type:'glx.media.metadata', duration:player.duration,
      playing:!player.paused && !player.ended, failed:!!player.error}, '*')
    for (const name of ['loadedmetadata','durationchange','play','pause','ended','error']) player.addEventListener(name, report)
    const play = () => player.play().catch(error => {
      if (error.name === 'AbortError') return
      player.controls = true
      parent.postMessage({type:'glx.edit.mediaBlocked'}, '*')
    })
    addEventListener('message', event => {
      if (event.source !== parent) return
      if (event.data?.type === 'glx.media.audition') {
        player.controls = true
        const settings = event.data.settings
        if (settings) {
          player.muted = !!settings.muted
          player.loop = !!settings.loop
          player.volume = settings.volume ?? 1
          player.defaultPlaybackRate = player.playbackRate = settings.playbackRate ?? 1
          player.style.objectFit = settings.fit ?? 'contain'
        }
        if (event.data.playing === true && player.isConnected) play()
        if (event.data.playing === false) player.pause()
        if (Number.isFinite(event.data.volume)) player.volume = Math.max(0, Math.min(1, event.data.volume))
        report()
        return
      }
      if (event.data?.type !== 'glx.media.control' || !player.isConnected) return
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
