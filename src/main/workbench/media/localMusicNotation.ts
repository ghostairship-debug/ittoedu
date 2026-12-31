import { instruments, note } from './localScore'
import { SoundSynth, rate, tau } from './localSoundSynth'

const semitones: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const drums = ['kick', 'snare', 'hat'] as const

function pitch(text: string) {
  const match = /^([a-g])([#b]?)(-?\d+)$/i.exec(text)
  if (!match) return
  const accidental = match[2] === '#' ? 1 : match[2] ? -1 : 0
  const midi = (Number(match[3]) + 1) * 12 + semitones[match[1].toUpperCase()] + accidental
  if (midi >= 0 && midi <= 126) return midi
}

function drum(s: SoundSynth, type: typeof drums[number], at: number, length: number, volume: number) {
  switch (type) {
    case 'kick':
      s.add(at, Math.min(length, .4), t => .48 * volume * Math.exp(-14 * t)
        * Math.sin(tau * (53 * t + 1.75 * (1 - Math.exp(-52 * t)))))
      s.noise(at, Math.min(length, .041), .22 * volume, 1700)
      break
    case 'snare':
      s.noise(at, Math.min(length, .22), .34 * volume, 3900)
      s.strike(at, Math.min(length, .16), .16 * volume, 181, [1, 1.61, 2.26])
      break
    case 'hat':
      s.noise(at, Math.min(length, .13), .2 * volume, 3600, .001, true)
      break
  }
}

/** Parse all tracks in beats first. A target duration changes one shared clock,
 * preserving note pitches, rests and each part's placement against the others. */
export function parseMusicNotation(content: string) {
  const events: ((s: SoundSynth, secondsPerBeat: number, offset: number) => void)[] = []
  let bpm = 120, totalBeats = 0
  for (const [index, source] of content.split(/[\n;]/).entries()) {
    const line = source.trim().toLowerCase()
    if (!line) continue
    const problem = (detail: string) => new Error(`配乐第 ${index + 1} 行：${detail}`)
    const tempo = /^bpm[\s:=]+([\d.]+)$/.exec(line)
    if (tempo) {
      bpm = Number(tempo[1])
      if (!Number.isFinite(bpm) || bpm <= 0) throw problem('bpm 须为正数')
      continue
    }
    const track = /^([a-z]+)(?:\s*@\s*([\d.]+))?\s*:\s*(.+)$/.exec(line)
    if (!track) throw problem('请用“乐器: 音符”写一轨，如 keys: F#4:1/2 A4:0.5 R D5')
    const instrument = instruments.find(name => name === track[1])
    if (!instrument && track[1] !== 'drums') throw problem(`可选乐器有 ${instruments.join(', ')}, drums`)
    const volume = Number(track[2] ?? 1)
    if (!Number.isFinite(volume) || volume > 1) throw problem('乐器音量应在 0 到 1 之间')
    let beat = 0, defaultBeats = 1
    const tokens = track[3].replace(/\(/g, '( ').replace(/\)/g, ' )').split(/[\s|]+/).filter(Boolean)
    const pulse = /^:?([\d.]+)(?:\/([\d.]+))?$/.exec(tokens[0])
    if (pulse) {
      defaultBeats = Number(pulse[1]) / Number(pulse[2] ?? 1)
      if (!Number.isFinite(defaultBeats) || defaultBeats <= 0) throw problem('轨道开头的默认拍数须为正数')
      tokens.shift()
    }
    let group: { beat: number; first: number } | undefined
    for (const token of tokens) {
      if (token === '(') {
        if (group) throw problem('请把重复段分开写，如 (D4 R)*2 (F4 R)*3')
        group = { beat, first: events.length }
        continue
      }
      if (token.startsWith(')')) {
        const count = Number(/^\)\*(\d+)$/.exec(token)?.[1])
        if (!group || beat === group.beat || !Number.isSafeInteger(count) || count < 1)
          throw problem('重复段需写音符和正整数次数，如 (D4 R)*2')
        // Keep a phrase once, including any leading or trailing rests. Expand
        // only on the final clock, after the requested duration is known.
        const span = beat - group.beat
        const phrase = events.splice(group.first)
        if (phrase.length) events.push((s, unit) => {
          if (span * unit * rate < 1) throw problem('重复段不足一个采样点，请减少重复次数')
          for (let i = 0; i < count; i++) for (const play of phrase) play(s, unit, i * span)
        })
        beat += span * (count - 1)
        group = undefined
        continue
      }
      const parts = /^([^:]+)(?::([\d.]+)(?:\/([\d.]+))?)?$/.exec(token)
      const length = parts?.[2] === undefined ? defaultBeats : Number(parts[2]) / Number(parts[3] ?? 1)
      if (!parts || !Number.isFinite(length) || length <= 0) throw problem(`“${token}”需要正的拍数，如 A4:1/2`)
      const start = beat
      beat += length
      if (parts[1] === 'r') continue
      const chord = parts[1].split('+')
      const gain = volume / Math.sqrt(chord.length)
      for (const part of chord) {
        if (instrument) {
          const midi = pitch(part)
          if (midi === undefined) throw problem(`无法识别“${token}”中的音高，请写 C4、F#4、Bb3 或休止 R`)
          events.push((s, unit, offset) => note(s, instrument, (start + offset) * unit, midi, length * unit, gain * .235))
        } else {
          const hit = drums.find(name => name === part)
          if (!hit) throw problem(`鼓轨无法识别“${token}”，可用 kick、snare、hat 或休止 R`)
          events.push((s, unit, offset) => drum(s, hit, (start + offset) * unit, length * unit, gain))
        }
      }
    }
    if (group) throw problem('重复段缺少结尾，如 (D4 R)*2')
    totalBeats = Math.max(totalBeats, beat)
  }
  if (!events.length) throw new Error('请在乐谱中写入要演奏的音符或鼓点')
  return {
    duration: totalBeats * 60 / bpm,
    addTo(s: SoundSynth) {
      const unit = s.duration / totalBeats
      for (const play of events) play(s, unit, 0)
    },
  }
}
