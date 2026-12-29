export interface MediaMix {
  volume?: number
  muted?: boolean
  /** Fraction of background level while a voice is audible. */
  duck?: number
}

export function trackGain(mix: MediaMix, background: boolean, speaking: boolean) {
  return (mix.volume ?? 1) * (background && speaking ? mix.duck ?? .25 : 1)
}

// Native controls remain available. Remember the listener's per-track level
// across successive changes of master gain and overlapping narration.
export function installTrackGain(media: HTMLMediaElement & { __glSetTrackLevel?: (volume: number, muted: boolean) => void }) {
  let base = media.volume, mute = media.muted
  let factor = 1, silent = false, applied = base, muted = mute
  function apply() {
    applied = base * factor
    muted = mute || silent
    if (media.volume !== applied) media.volume = applied
    if (media.muted !== muted) media.muted = muted
  }
  function set(gain: number, off: boolean) {
    if (media.volume !== applied) base = Math.min(1, media.volume / (factor || 1))
    if (media.muted !== muted) mute = media.muted
    factor = gain
    silent = off
    apply()
  }
  // A cut supplies its unmixed level. Native controls change the audible
  // level instead, even if a voice or the master has reduced the gain.
  media.__glSetTrackLevel = (volume, muted) => {
    base = volume
    mute = muted
    apply()
  }
  media.addEventListener('volumechange', () => {
    if (media.volume !== applied || media.muted !== muted) set(factor, silent)
  })
  return set
}

export function audible(media: HTMLMediaElement) {
  return !media.paused && !media.ended && !media.muted && media.volume > 0 && media.readyState >= 3 && !media.seeking
}
