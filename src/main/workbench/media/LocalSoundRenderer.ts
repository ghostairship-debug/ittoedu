import { localSoundCues, parseLocalSoundCue } from '../../../shared/workbench/localSoundCues'
import { parseMusicNotation } from './localMusicNotation'
import { parseSoundDesign } from './localSoundDesign'
import { arrangeMusic } from './localScore'
import { SoundSynth, rate, tau } from './localSoundSynth'

type Effect = typeof localSoundCues.sfx[number]
type Music = typeof localSoundCues.music[number]
const naturalSeconds: Record<Effect, number> = {
  boots: 2.1, step: .39, coin: 1.2, bell: 1.6, sword: 1.35, thunder: 4.8, drumroll: 2.4,
  whoosh: .68, impact: .78, pop: .22, click: .12, paper: .91, water: 1.45, wind: 4, applause: 3.6,
}

function foley(s: SoundSynth, cue: Effect) {
  const d = s.duration
  const pitch = .91 + .18 * s.random()
  const rand = () => s.random()
  const thump = (at: number, hz: number, gain: number) => {
    s.add(at, .45, t => gain * Math.sin(tau * hz * (t + .017 * (1 - Math.exp(-46 * t)))) * Math.exp(-14 * t))
  }
  switch (cue) {
    case 'boots':
    case 'step': {
      const count = cue === 'step' ? 1 : Math.max(1, Math.round(d / .41))
      for (let i = 0; i < count; i++) {
        const at = i * d / count + .012 * rand()
        const weight = (i % 2 ? .84 : 1) * (.87 + .21 * rand())
        thump(at, (84 + rand() * 24) * pitch, .46 * weight)
        s.noise(at, .18, 1.65 * weight, 320)
        s.strike(at, .11, .18 * weight, (181 + rand() * 22) * pitch, [1, 1.8, 3.15, 4.55])
        s.noise(at + .052, .14, .56 * weight, 1180, .004)
        for (let j = 0; j < 11; j++) s.noise(at + .12 * rand(), .04, .16 * rand(), 3400)
      }
      break
    }
    case 'coin': {
      const span = Math.min(2.2, d)
      let at = 0
      for (let i = 0; i < 8; i++) {
        const gain = .39 * .77 ** i
        s.strike(at, .5, gain, pitch * (2520 + 40 * rand()), [1, 1.08, 1.72, 2.65])
        s.noise(at, .042, gain, 5200)
        s.strike(at, .12, gain * .7, 664, [1, 2.24])
        at += span * .26 * .68 ** i
      }
      break
    }
    case 'bell':
      s.strike(0, Math.min(5, d), .39, 1260 * pitch, [1, 1.006, 1.51, 2.09, 2.75, 4.23])
      s.noise(0, .042, .29, 3600)
      break
    case 'sword': {
      const draw = Math.min(.54, d * .29)
      s.noise(0, draw * 1.7, .33, 3400, draw * .9, true)
      for (let i = 0; i < 27; i++) s.noise(draw * rand(), .032, .18, 6300)
      s.add(0, draw, t => .046 * Math.sin(tau * pitch * (1220 + 570 * t / draw) * t) * Math.sin(Math.PI * t / draw))
      s.strike(draw, 1.1, .32, 1740 * pitch, [1, 1.33, 1.98, 2.47, 3.67, 4.39])
      break
    }
    case 'thunder':
      s.noise(0, d, 1.8, 148, .025)
      s.noise(0, .7, .58, 1400, .013)
      for (let i = 0; i < 33; i++) {
        const at = rand() ** 2 * d * .88
        const gain = 1 - at / d
        s.noise(at, .23 + rand() * 1.5, gain * 1.95, 70 + rand() * 185, .006 + .085 * rand())
        if (i % 4 === 0) thump(at, 33 + rand() * 28, gain * .23)
      }
      break
    case 'drumroll': {
      const end = Math.max(0, d - Math.min(d * .2, .45))
      s.noise(0, d, .24, 2900, end)
      for (let at = 0; at < end; at += .03 + .013 * rand()) {
        const gain = (.1 + .28 * (at / end) ** 1.5) * (.55 + .62 * rand())
        s.noise(at, .26, gain, 3900)
        s.noise(at + .013, .1, gain * .7, 3300)
        s.strike(at, .21, gain * .34, 182 + rand() * 13, [1, 1.63, 2.1])
      }
      thump(end, 69, .68)
      s.noise(end, .5, .46, 3000)
      break
    }
    case 'whoosh':
    case 'wind': {
      const wind = cue === 'wind'
      let filter = 0, velocity = 0
      s.add(0, d, t => {
        const swell = Math.sin(Math.PI * t / d)
        const contour = wind ? .56 + .22 * Math.sin(4 * t) + .21 * Math.sin(1.94 * t) : swell ** 3
        const frequency = (wind ? 205 : 1180) * pitch * (.24 + contour * (1 - .51 * t / d))
        const a = tau * frequency / rate
        velocity += a * (rand() * 2 - 1 - filter - .55 * velocity)
        filter += a * velocity
        return filter * contour * (wind ? 1.45 * swell : .99)
      })
      break
    }
    case 'impact':
      thump(0, 63 * pitch, .85)
      s.strike(0, .33, .31, 114 * pitch, [1, 1.47, 2.85, 4.36])
      s.noise(0, .45, 1.12, 790)
      s.noise(.005, .1, .45, 4700)
      break
    case 'pop':
      s.add(0, .19, t => .81 * Math.sin(tau * pitch * (240 + 2860 * t) * t) * Math.exp(-34 * t))
      s.noise(.006, .033, .19, 3400)
      break
    case 'click':
      s.strike(0, .038, .45, 1130 * pitch, [1, 1.32, 2.62, 4.95])
      s.noise(.024, .045, .59, 4700)
      s.strike(.026, .053, .29, 690 * pitch, [1, 2.57, 3.39])
      break
    case 'paper':
      for (let i = 0; i < Math.ceil(100 * d); i++) {
        const at = rand() * d
        const crinkle = .42 + .25 * Math.sin(7 * Math.PI * at / d) + .21 * rand()
        s.noise(at, .015 + rand() * .067, crinkle * .56, 1800 + 3900 * rand(), .002)
      }
      break
    case 'water':
      s.noise(0, d, .55, 1350, .041)
      for (let i = 0; i < Math.ceil(29 * d); i++) {
        const at = rand() ** 2 * d
        const hz = 430 + rand() ** 2 * 1480
        s.add(at, .115, t => .155 * Math.sin(tau * hz * t * (1 + 1.56 * t)) * Math.exp(-54 * t))
        s.noise(at, .164, .14, 3900)
      }
      break
    case 'applause': {
      // Give each pair of hands its own pace and cupped resonance.
      for (let pair = 0; pair < 12; pair++) {
        const pace = .185 + .2 * rand()
        const hz = 715 + 800 * rand()
        for (let at = rand() * Math.min(pace, d / 2); at < d; at += pace * (.82 + .36 * rand())) {
          const gain = (.16 + .45 * rand()) * Math.sin(Math.PI * at / d) ** .42
          const a = tau * hz * (.94 + .12 * rand()) / rate
          let band = 0, low = 0
          s.add(at, .11, t => {
            const pressure = (rand() * 2 - 1) * gain
            low += a * band
            band += a * (pressure - low - .49 * band)
            const slap = t < .008 ? (1 - t / .008) : .57 * Math.exp(-83 * (t - .008))
            return (band + .28 * pressure) * slap
          })
        }
      }
      break
    }
  }
}

export async function renderLocalSound(input: {
  kind: 'music' | 'sfx'
  prompt: string
  durationSeconds?: number
  signal: AbortSignal
}): Promise<Uint8Array> {
  const { kind, prompt, durationSeconds, signal } = input
  signal.throwIfAborted()
  const match = parseLocalSoundCue(prompt)
  const score = kind === 'music' && /:|^\s*bpm\b/i.test(prompt) ? parseMusicNotation(prompt)
    : kind === 'sfx' && /\s/.test(prompt.trim()) ? parseSoundDesign(prompt) : undefined
  const variation = Number(match?.[2] ?? 0)
  const cue = match?.[1] ?? ''
  const choices: readonly string[] = localSoundCues[kind]
  if (!score && (!choices.includes(cue) || !Number.isSafeInteger(variation))) {
    throw new Error(`本地 ${kind} 的 prompt 请填写以下名称之一，可加 #正整数 选择变体：${choices.join(', ')}`)
  }
  const duration = durationSeconds ?? score?.duration ?? (kind === 'music' ? 12 : naturalSeconds[cue as Effect])
  if (!Number.isFinite(duration) || duration > 600 || duration < 1 / rate) throw new Error('媒体时长不在支持范围内')
  const synth = new SoundSynth(duration, Math.imul(variation + 1, 2654435761))
  if (score) score.addTo(synth)
  else if (kind === 'music') arrangeMusic(synth, cue as Music, variation)
  else foley(synth, cue as Effect)
  const room = kind === 'music' ? .09 : score ? 0 : cue === 'applause' || cue === 'thunder' ? .14 : .038
  return synth.render(signal, room)
}
