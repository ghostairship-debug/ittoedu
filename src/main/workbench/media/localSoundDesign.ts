import { type SoundSynth, rate, tau } from './localSoundSynth'

// Both Hz and amplitude use equally spaced, linearly interpolated points.
function curve(text: string, label: string, valid: (value: number) => boolean) {
  const points = text.split('>').map(s => s ? Number(s) : NaN)
  if (!points.every(v => Number.isFinite(v) && valid(v))) throw new Error(label)
  if (points.length === 1) return () => points[0]
  return (u: number) => {
    const position = u * (points.length - 1)
    const i = Math.min(Math.floor(position), points.length - 2)
    return points[i] + (points[i + 1] - points[i]) * (position - i)
  }
}

// PolyBLEP smooths the discontinuities of saw and square waves at the
// current pitch, including during a sweep.
function edge(phase: number, step: number) {
  if (phase < step) return -((1 - phase / step) ** 2)
  if (phase > 1 - step) return (1 + (phase - 1) / step) ** 2
  return 0
}

function layer(line: string, index: number) {
  const label = `自定义音效第 ${index + 1} 层`
  const fields = line.toLowerCase().replace(/\s*>\s*/g, '>').split(/\s+/)
  const [wave, hz, seconds, gain = '.5', start = '0', rise, fall] = fields
  if (fields.length < 3 || fields.length > 7 || !['sine', 'triangle', 'saw', 'square', 'noise'].includes(wave))
    throw new Error(label + '请写 sine/triangle/saw/square/noise 频率Hz 时长秒 [增益 起点秒 起音秒 收尾秒]')
  const frequency = curve(hz, label + `频率须大于 0 且小于 ${rate / 2} Hz`, v => v > 0 && v < rate / 2)
  const amplitude = curve(gain, label + '增益须为非负数', v => v >= 0)
  const at = Number(start), length = Number(seconds)
  const attack = Number(rise ?? Math.min(.002, length * .1))
  const release = Number(fall ?? Math.min(.05, length * .25))
  if (!Number.isFinite(length) || length < 1 / rate) throw new Error(label + '时长须至少为一个采样点')
  if (![at, attack, release].every(v => Number.isFinite(v) && v >= 0))
    throw new Error(label + '起点、起音和收尾须为非负秒数')
  return {
    end: at + length,
    addTo(synth: SoundSynth) {
      let phase = 0, low = 0
      synth.add(at, length, t => {
        const u = t / length
        const step = frequency(u) / rate
        let sample: number
        if (wave === 'noise') {
          // The pitch curve controls a moving low-pass cutoff for noise.
          low += (1 - Math.exp(-tau * step)) * (synth.random() * 2 - 1 - low)
          sample = low
        } else {
          if (wave === 'sine') sample = Math.sin(tau * phase)
          else if (wave === 'triangle') sample = 1 - 4 * Math.abs(phase - .5)
          else if (wave === 'saw') sample = 2 * phase - 1 - edge(phase, step)
          else sample = (phase < .5 ? 1 : -1) + edge(phase, step) - edge((phase + .5) % 1, step)
          // Integrate instantaneous frequency so changes never reset phase.
          phase = (phase + step) % 1
        }
        const envelope = Math.min(1, attack ? t / attack : 1, release ? (length - t) / release : 1)
        return sample * amplitude(u) * envelope
      })
    }
  }
}

/** Each line or semicolon adds one voice. Times stay absolute when the
 * requested file duration trims the mix or leaves space after the last cue. */
export function parseSoundDesign(content: string) {
  const layers = content.split(/[;；\r\n]+/).map(s => s.trim()).filter(Boolean).map(layer)
  if (!layers.length) throw new Error('自定义音效需要至少一层，例如 sine 880>120 .38')
  return {
    duration: Math.max(...layers.map(voice => voice.end)),
    addTo(synth: SoundSynth) {
      for (const voice of layers) voice.addTo(synth)
    }
  }
}
