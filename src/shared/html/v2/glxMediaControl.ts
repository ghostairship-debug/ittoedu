/** Included only in the sandboxed desktop preview of a standalone media
 * placement. An initial play grant enables the controls, never autoplay. */
export function glxMediaControlScript() {
  return `;(() => {
    const player = document.querySelector('audio,video')
    let held = false
    addEventListener('message', event => {
      if (event.source !== parent || event.data?.type !== 'glx.media.control' || !player?.isConnected) return
      if (!event.data.playing) {
        if (!player.paused && !player.ended) {
          held = true
          player.pause()
        }
      } else if (held) {
        held = false
        if (player.paused && !player.ended) player.play().catch(() => {
          parent.postMessage({type:'glx.edit.mediaBlocked'}, '*')
        })
      }
    })
  })();`
}
