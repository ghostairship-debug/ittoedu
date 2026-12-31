export const listenRadius = .1

// Serialized in the observed document. Report the live tags separately
// from measured PCM. A start label alone does not establish audibility.
export function filmTracks() {
  return Array.from(document.querySelectorAll<HTMLAudioElement>('audio[data-at]'), audio => ({
    id: audio.id, track: audio.dataset.videoTrack ?? 'other', at: Number(audio.dataset.at),
    duration: Number.isFinite(audio.duration) ? audio.duration : undefined,
    loop: audio.loop, playbackRate: audio.playbackRate
  })).filter(track => Number.isFinite(track.at))
}

// Serialized alongside the export recorder. Absolute film reviews keep the
// normal rAF and timers parked, so ask the film's own scheduler to start just
// the nearby cues after all pictures have been taken.
export function captureFilmCues(clock: { time: number; atTime(t: number, run: () => void): void }, radius: number) {
  type Gain = { time: number; volume: number; muted: boolean }
  const cues = new Map<HTMLAudioElement, { play: () => void; gains: Gain[] }>()
  function reviewFilm(audio: HTMLAudioElement, at: number, play: () => void) {
    // A nearby line can hold a previous duck through a short speech gap.
    const margin = radius + (audio.dataset.videoTrack === 'speech' ? .42 : 0)
    if (at > clock.time + margin || !audio.loop && at + audio.duration / audio.playbackRate < clock.time - margin) return
    const { volume, muted } = audio
    const cue = cues.get(audio)
    if (!cue) cues.set(audio, { play, gains: [{ time: Math.max(0, at), volume, muted }] })
    else {
      const last = cue.gains.at(-1)!
      if (last.volume !== volume || last.muted !== muted)
        cue.gains.push({ time: Math.max(at, clock.time), volume, muted })
    }
  }
  function finish() {
    for (const [audio, { play, gains }] of cues) {
      for (const [index, { time, volume, muted }] of gains.entries()) clock.atTime(time, () => {
        if (audio.volume !== volume) audio.volume = volume
        if (audio.muted !== muted) audio.muted = muted
        if (index === 0) play()
      })
    }
  }
  return { reviewFilm, finish }
}

export const trackNames = { speech: '对白', music: '配乐', sfx: '音效', other: '其他' }

// RMS is a signal measurement. It cannot confirm words or intelligibility.
export function measureSound(tracks: Float32Array[], partial: boolean) {
  const levels: string[] = []
  const mix = new Float32Array(tracks[0].length)
  for (const [channel, title] of Object.values(trackNames).entries()) {
    const pcm = tracks[channel]
    let energy = 0
    for (let i = 0; i < pcm.length; i++) {
      energy += pcm[i] ** 2
      mix[i] += pcm[i]
    }
    if (energy > 0) levels.push(title + Math.round(10 * Math.log10(energy / pcm.length)))
  }
  let peak = 0, energy = 0
  for (const sample of mix) {
    peak = Math.max(peak, Math.abs(sample))
    energy += sample ** 2
  }
  const detail = peak > 1 ? '，混音峰值超限' : peak < .001 ? '，混音近静音' : ''
  const sound = !peak ? partial ? '无法取样' : '混音静音'
    : levels.join('、') + ' dBFS' + detail + (partial ? '，采音不完整' : '')
  return { sound, peak, rms: Math.sqrt(energy / mix.length), partial }
}

export function describeSound(tracks: Float32Array[], partial: boolean) {
  return measureSound(tracks, partial).sound
}
