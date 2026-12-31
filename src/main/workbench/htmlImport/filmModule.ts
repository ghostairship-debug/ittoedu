/**
 * Optional, self-contained ES module for absolute-time drawings. Ordinary HTML
 * audio elements remain the source of truth for packaging and sound editing.
 * A scrub/review draws only. The movie clock and the original page run RAF.
 */
function film(duration: number, draw: (seconds: number) => void) {
  const clips = Array.from(document.querySelectorAll<HTMLAudioElement>('audio[data-at]'), audio => {
    const gain = Number(audio.dataset.volume)
    if (Number.isFinite(gain)) audio.volume = Math.max(0, Math.min(1, gain))
    return { audio, at: Number(audio.dataset.at), started: false, blocked: false }
  })
  const review = Reflect.get(window, Symbol.for('guoling.export.audio'))?.reviewFilm
  Reflect.set(window, Symbol.for('guoling.playback.render'), review ? async (seconds: number) => {
    await draw(seconds)
    // Only an isolated review collects the gains observed at these sparse draws.
    // Its audio recorder starts the selected cues after picture capture.
    for (const clip of clips) review(clip.audio, clip.at, () => sync(clip, Math.max(0, clip.at)))
  } : draw)
  let origin: number | undefined
  let position = 0
  function sync(clip: typeof clips[number], seconds: number) {
    const { audio, at } = clip
    const elapsed = seconds - at
    const end = audio.duration
    if (seconds >= duration) {
      if (clip.started) audio.pause()
      clip.started = false
      return
    }
    if (elapsed < 0 || !Number.isFinite(elapsed)) return
    // Let one-shots run to completion. Correcting a decoder's startup
    // latency with a seek can drop an impact or the first syllable.
    if (!audio.loop && (clip.started || elapsed >= end || audio.ended)) return
    const time = audio.loop && end > 0 ? elapsed % end : elapsed
    if (Math.abs(audio.currentTime - time) > .1 || !clip.started && at < 0) audio.currentTime = time
    if (!clip.started) {
      clip.started = true
      audio.play().catch(() => { clip.blocked = true; clip.started = false })
    }
  }
  // Browsers may reject autoplay on a directly opened original until a gesture.
  function unlock() {
    for (const clip of clips) if (clip.blocked) {
      clip.blocked = false
      sync(clip, position)
    }
  }
  function tick(now: number) {
    const first = origin === undefined
    origin ??= now
    position = Math.min(duration, (now - origin) / 1000)
    draw(position)
    for (const clip of clips) {
      // The movie clock runs timers between picture frames. Starting on the
      // next rAF and seeking to its time would discard the clip's attack.
      if (first && clip.at > 0 && clip.at < duration)
        setTimeout(() => sync(clip, Math.max(clip.at, position)), origin + clip.at * 1000 - performance.now())
      else if (first || clip.started) sync(clip, position)
    }
    if (position < duration) requestAnimationFrame(tick)
    else window.removeEventListener('pointerdown', unlock)
  }
  if (clips.length) window.addEventListener('pointerdown', unlock)
  requestAnimationFrame(tick)
}

export function filmModule() {
  return `export const film = ((__name) => (${film.toString()}))(fn => fn)`
}
