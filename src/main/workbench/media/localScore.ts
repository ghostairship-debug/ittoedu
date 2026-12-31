import type { localSoundCues } from '../../../shared/workbench/localSoundCues'
import { SoundSynth, tau } from './localSoundSynth'

type Style = typeof localSoundCues.music[number]
export const instruments = ['bass', 'mallet', 'keys', 'strings', 'horn', 'reed', 'harp'] as const
export type Instrument = typeof instruments[number]
type Score = {
  bpm: number
  lead: Instrument
  // Semitones from the tonic. The final voicing leads back to the first.
  chords: number[][]
  // Two answering phrases, in beats, chord-tone index and length.
  phrases: [number, number, number][][]
}

const scores: Record<Style, Score> = {
  playful: {
    bpm: 126, lead: 'mallet',
    chords: [[0,4,7,9], [2,5,9,12], [-3,0,4,7], [5,9,12,14], [-5,-1,2,5]],
    phrases: [[[0,1,.6], [.75,2,.4], [1.5,3,.7], [2.5,1,.3], [3,2,.7]],
      [[.5,3,.5], [1,2,.5], [1.5,0,.6], [2.75,1,.35], [3.25,2,.5]]],
  },
  suspense: {
    bpm: 96, lead: 'reed',
    chords: [[0,3,7,14], [0,1,5,8], [-4,0,3,7], [-7,-4,0,3], [-5,-1,2,8]],
    phrases: [[[.75,2,1.55], [2.75,1,.32], [3.5,0,.32]], [[.25,1,.42], [1,2,.6], [2.5,3,1.3]]],
  },
  march: {
    bpm: 115, lead: 'horn',
    chords: [[0,4,7,12], [-5,-1,2,7], [0,4,7,12], [-3,0,4,9], [5,9,12,17], [-5,-1,2,5]],
    phrases: [[[0,2,.8], [1,1,.4], [1.5,2,.4], [2,3,1.35], [3.5,2,.35]],
      [[0,1,.7], [1,0,.72], [2,2,.82], [3,1,.35], [3.5,2,.36]]],
  },
  calm: {
    bpm: 72, lead: 'keys',
    chords: [[0,4,7,14], [-3,0,4,7], [-7,-3,0,4], [2,5,9,12], [-5,0,2,5]],
    phrases: [[[.5,1,1.7], [2,3,1.4], [3.5,2,1.5]], [[0,2,2.1], [1.5,1,1.2], [2.5,0,1.8]]],
  },
  wonder: {
    bpm: 88, lead: 'harp',
    chords: [[0,4,7,11], [4,7,11,14], [-4,0,3,7], [-2,2,5,9], [-5,0,2,7]],
    phrases: [[[0,0,1.6], [.5,1,1.4], [1,2,1.3], [1.5,3,1.4], [2,2,1.1]],
      [[.5,3,1.6], [1,1,1.7], [2,2,1.2], [2.5,0,1.25]]],
  },
  jazz: {
    bpm: 108, lead: 'reed',
    chords: [[0,4,7,11], [-3,1,4,7], [2,5,9,12], [-5,-1,2,5], [-8,-5,-1,2], [-3,0,4,7], [2,5,9,12], [-5,-1,2,5]],
    phrases: [[[2/3,1,.28], [1,2,.52], [1+2/3,3,.98], [3,1,.52]],
      [[0,2,.55], [2/3,1,.35], [1,0,.85], [2+2/3,2,.3], [3,3,.75]]],
  },
}

export function note(s: SoundSynth, voice: Instrument, at: number, midi: number, length: number, gain: number) {
  const hz = 440 * 2 ** ((midi - 69) / 12)
  const speed = tau * hz * (1 + (s.random() - .5) * .003)
  const level = gain * (.9 + .16 * s.random())
  const attack = voice === 'strings' ? .25 : voice === 'reed' ? .045 : voice === 'horn' ? .022 : .004
  const release = Math.min(length / 2, voice === 'strings' ? .42 : .08)
  s.add(at, length, t => {
    const amp = level * Math.min(1, t / attack, (length - t) / release)
    const p = t * speed
    const { sin, exp } = Math
    switch (voice) {
      case 'bass': return amp * exp(-3 * t) * (sin(p) + .52 * sin(2 * p) + .22 * sin(3 * p) + .24 * exp(-24 * t) * sin(5 * p))
      case 'mallet': return amp * (sin(p) * exp(-8 * t) + .65 * sin(4.02 * p) * exp(-24 * t) + .25 * sin(8.7 * p) * exp(-65 * t))
      case 'keys': return amp * exp(-1.7 * t) * (sin(p + .67 * exp(-8 * t) * sin(2 * p)) + .35 * sin(1.003 * p) + .13 * sin(5.06 * p) * exp(-9 * t))
      case 'harp': return amp * exp(-2.8 * t) * (sin(p) + .58 * sin(2.002 * p) + .26 * exp(-7 * t) * sin(3 * p) + .12 * sin(5 * p))
      case 'strings': return amp * (.42 * sin(p) + .32 * sin(.993 * p) + .36 * sin(1.005 * p) + .22 * sin(2.001 * p) + .18 * sin(2.991 * p))
      case 'reed': {
        const phase = p + .19 * sin(tau * 5.4 * t) - .36 * exp(-36 * t)
        return amp * (sin(phase) + .31 * sin(3 * phase) + .1 * sin(5 * phase) + .035 * (s.random() - .5))
      }
      case 'horn': {
        const phase = p + .18 * sin(tau * 5 * t) + 1.4 * exp(-39 * t)
        const edge = .56 + .44 * exp(-6 * t)
        return amp * (.63 * sin(phase) + .36 * sin(p * .995) + edge * (.64 * sin(phase * 2)
          + .49 * sin(phase * 3) + .31 * sin(phase * 4) + .19 * sin(phase * 5) + .12 * sin(phase * 7)))
      }
    }
  })
}

export function arrangeMusic(s: SoundSynth, style: Style, variation: number) {
  const { bpm, lead, chords, phrases } = scores[style]
  const tonic = 60 + [0, -3, 2, -5, 4, -2][variation % 6]
  const meter = style === 'wonder' ? 3 : 4
  const pace = bpm * (.96 + .08 * s.random())
  // Fit a whole number of bars plus a final held chord. Short requests are stingers.
  const bars = Math.max(0, Math.round((s.duration * pace / 60 - 2.5) / meter))
  const beat = s.duration / (bars * meter + 2.5)
  const swing = style === 'jazz'
  const soft = style === 'calm' || style === 'wonder'
  const accent = style === 'march'
  const dark = style === 'suspense'
  for (let bar = 0; bar <= bars; bar++) {
    const final = bar === bars
    const approach = bar === bars - 1 && bar > 0
    const chord = final ? chords[0] : approach ? chords.at(-1)! : chords[bar % chords.length]
    const time = bar * meter * beat
    const pulse = final ? 1.07 : .93 + .12 * Math.sin(Math.PI * bar / bars)
    function play(voice: Instrument, offset: number, pitch: number, beats: number, volume: number) {
      note(s, voice, time + offset * beat + .009 * s.random(), tonic + pitch, beats * beat, volume * pulse)
    }
    play('bass', 0, chord[0] - 24, final ? 2.3 : 1.3, soft ? .17 : .24)
    if (final) {
      chord.slice(0, 3).forEach((pitch, i) => play(soft ? 'strings' : 'keys', i * .045, pitch - 12, 2.4, .13))
      play(lead, bars ? .04 : .3, dark || swing ? 0 : 12, accent ? 1.32 : 2.1, .21)
      if (!bars) play(lead, .01, chord[2], .8, .17)
      if (accent || dark) s.strike(time, .75, .22, 86, [1, 1.59, 2.1])
      break
    }
    const phrase = phrases[(bar + Math.floor(bar / 4) + variation) % phrases.length]
    phrase.forEach(([offset, degree, length], i) => {
      const embellish = i === 1 && ((bar + variation) % 3 === 2 || approach)
      const pitch = chord[degree] + (dark || accent || swing ? 0 : 12)
      play(lead, offset, pitch, length, i === 0 ? .21 : .17)
      if (accent && approach) play('horn', offset, pitch + 7, length * .94, .09)
      if (embellish) play(lead, offset - .14, pitch - (dark ? 1 : 2), .13, .1)
    })
    if (soft || dark) {
      chord.slice(0, 3).forEach(pitch => play('strings', 0, pitch - 12, meter + .55, dark ? .075 : .096))
      if (dark) {
        for (let i = 1; i < 8; i++) play('bass', i / 2, chord[i % 3 === 2 ? 2 : 0] - 24, .31, i % 2 ? .095 : .15)
        s.noise(time + beat * 2.5, beat * 1.5, .29, 430, beat * 1.2)
      } else {
        play('harp', 1, chord[2] - 12, 1.9, .093)
        play('harp', 2, chord[1], 1.6, .088)
        if (style === 'wonder') s.strike(time + beat * 2, 1.45, .058, 440 * 2 ** ((tonic + chord[2] + 24 - 69) / 12), [1, 2.7, 4.15])
      }
    } else {
      play('bass', 2, chord[2] - 24, 1.2, .19)
      if (swing) {
        play('bass', 1, chord[1] - 24, 1, .18)
        play('bass', 3, chord[3] - 24, 1, .17)
      }
      for (const offset of (swing ? [2/3, 2+2/3] : [1, 3])) {
        for (const pitch of chord.slice(1)) play(accent ? 'horn' : 'keys', offset, pitch - 12, swing ? .91 : .48, .072)
        s.noise(time + beat * offset, accent ? .21 : .09, accent ? .18 : .075, 2800, .001, !accent)
        if (accent) s.strike(time + beat * offset, .12, .13, 191, [1, 1.52])
      }
      for (const offset of [0, 2]) s.strike(time + beat * offset, .28, .16, accent ? 78 : 63, [1, 1.6])
      if (swing) for (const offset of [0, 1, 1+2/3, 2, 3, 3+2/3]) s.noise(time + beat * offset, .26, .068, 3900, .002, true)
      if (accent && bar % 2) {
        for (let i = 1; i <= 5; i++) s.noise(time + beat * (3 + i / 6), .155, .09 + .016 * i, 3400)
      }
    }
  }
}
