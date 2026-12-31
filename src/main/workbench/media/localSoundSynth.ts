import { setImmediate } from 'node:timers/promises'

export const tau = Math.PI * 2
export const rate = 24_000
type Voice = { at: number; length: number; sample: (t: number) => number }

/** One render owns all oscillator, noise and room state. Times are in seconds. */
export class SoundSynth {
  private readonly voices: Voice[] = []
  private state: number

  constructor(readonly duration: number, seed: number) {
    this.state = seed
  }

  random() {
    this.state = (Math.imul(1664525, this.state) + 1013904223) >>> 0
    return this.state / 4294967296
  }

  add(at: number, length: number, sample: Voice['sample']) {
    if (at < this.duration && length > 0) this.voices.push({ at, length, sample })
  }

  // Two-pole low-pass, with a differentiator for dry, bright transients.
  noise(at: number, length: number, gain: number, cutoff: number, attack = 0.001, bright = false) {
    attack = Math.min(attack, length * .95)
    const a = 1 - Math.exp(-tau * cutoff / rate)
    let first = 0, second = 0
    this.add(at, length, t => {
      const white = this.random() * 2 - 1
      first += a * (white - first)
      second += a * (first - second)
      const band = bright ? white - first : second
      return gain * band * (t < attack ? t / attack : Math.exp(-6 * (t - attack) / (length - attack)))
    })
  }

  // Inharmonic modes describe a struck body. The higher modes die out first.
  strike(at: number, length: number, gain: number, hz: number, modes: number[]) {
    modes.forEach((ratio, i) => {
      const frequency = hz * ratio
      if (frequency >= rate / 2) return
      this.add(at, length, t => gain / (1 + i * 0.8) * Math.min(1, t * 1700)
        * Math.sin(tau * frequency * t) * Math.exp(-(5 + i * 1.8) * t / length))
    })
  }

  async render(signal: AbortSignal, room: number) {
    // Render in short blocks so long clips can be stopped by the desktop host.
    const frames = Math.round(this.duration * rate)
    const wav = Buffer.alloc(44 + frames * 2)
    wav.write('RIFF')
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(rate, 24)
    wav.writeUInt32LE(rate * 2, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(frames * 2, 40)

    const block = new Float32Array(4096)
    const delays = [743, 911, 1049, 1301].map(n => new Float32Array(n))
    const fade = Math.min(frames * 0.16, rate * 0.09)
    this.voices.sort((a, b) => a.at - b.at)
    let cursor = 0, dc = 0, lastYield = performance.now()
    const active: Voice[] = []
    for (let base = 0; base < frames; base += block.length) {
      const end = Math.min(frames, base + block.length)
      block.fill(0)
      while (cursor < this.voices.length && this.voices[cursor].at * rate < end) active.push(this.voices[cursor++])
      for (let i = active.length - 1; i >= 0; i--) {
        const { at, length, sample } = active[i]
        const start = Math.round(at * rate)
        const stop = start + Math.round(length * rate)
        for (let f = Math.max(start, base); f < Math.min(stop, end); f++) block[f - base] += sample((f - start) / rate)
        if (stop <= end) active.splice(i, 1)
      }
      for (let f = base; f < end; f++) {
        const dry = block[f - base]
        let wet = 0
        for (const delay of delays) {
          const i = f % delay.length
          wet += delay[i]
          delay[i] = dry + 0.66 * delay[i]
        }
        const mix = dry + wet * room
        dc += 0.004 * (mix - dc)
        const envelope = Math.min(1, f / 18, (frames - 1 - f) / fade)
        wav.writeInt16LE(Math.round(Math.tanh(mix - dc) * envelope * 30000), 44 + f * 2)
      }
      if (base === 0 || performance.now() - lastYield >= 10) {
        await setImmediate()
        signal.throwIfAborted()
        lastYield = performance.now()
      }
    }
    return wav
  }
}
