// Share the same PCM analysis between a live draft and a mixed player
// that only needs the original recording's duration and mouth movements.
export function voiceEnvelope(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (bytes.length < 12 || data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57415645) return
  let channels = 0, rate = 0
  for (let pos = 12; pos + 8 <= data.byteLength;) {
    const tag = data.getUint32(pos), size = data.getUint32(pos + 4, true), offset = pos + 8
    if (offset + size > data.byteLength) return
    pos = offset + size + (size & 1)
    if (tag === 0x666d7420 && size >= 16) { // fmt
      if (data.getUint16(offset, true) !== 1 || data.getUint16(offset + 14, true) !== 16) return
      channels = data.getUint16(offset + 2, true)
      rate = data.getUint32(offset + 4, true)
    }
    if (tag !== 0x64617461 || !channels || !rate) continue // data
    const pcm = new DataView(data.buffer, data.byteOffset + offset, size)
    const count = Math.floor(size / (channels * 2))
    const step = Math.max(1, Math.round(rate / 4000)), hop = Math.max(1, Math.round(rate * .04))
    const power: number[] = []
    let last = 0
    for (let i = 0; i < count; i += hop) {
      let energy = 0
      for (let j = i; j < Math.min(count, i + hop); j += step) {
        let sum = 0
        const end = Math.min(count, i + hop, j + step) * channels
        for (let k = j * channels; k < end; k++) sum += pcm.getInt16(2 * k, true)
        const sample = sum / (step * channels * 32768)
        energy += (sample - .8 * last) ** 2
        last = sample
      }
      power.push(10 * Math.log10(energy * step / hop + 1e-12))
    }
    // Normalize per line, independent of mix gain. Smooth the 40 ms bins
    // to leave the character's expression and lip shape to the drawing.
    const floor = Math.max(-52, power.slice().sort((a, b) => a - b)[Math.floor(.95 * power.length)] - 20)
    const a = power.map(v => Math.min(1, Math.max(0, (v - floor) / 20)))
    const levels = a.map((x, i) => ((a[i - 1] || 0) + 2 * x + (a[i + 1] || 0)) / 4)
    return { duration: count / rate, levels }
  }
}

// This function and the analyzer are serialized into the page together.
function prepareVoice(analyze: typeof voiceEnvelope) {
  const clips: { start: number; duration: number; loop: boolean; levels: number[] }[] = []
  function add(audio: HTMLAudioElement, envelope: ReturnType<typeof voiceEnvelope>) {
    if (envelope) clips.push({ start: Number(audio.dataset.at), loop: audio.loop, ...envelope })
  }
  const pending: Promise<void>[] = []
  const local = Reflect.get(window, Symbol.for('guoling.preview.voice')) as undefined | ((src: string) => Promise<ArrayBuffer>)
  for (const audio of document.querySelectorAll<HTMLAudioElement>('audio[data-video-track="speech"][data-at]')) {
    const src = audio.src
    if (!src && audio.dataset.guolingVoice) {
      try {
        const duration = Number(audio.dataset.guolingDuration)
        const levels = JSON.parse(audio.dataset.guolingVoice)
        if (duration > 0 && Array.isArray(levels) && levels.every(Number.isFinite)) add(audio, { duration, levels })
      } catch { /* Ignore a damaged envelope just like an unreadable recording. */ }
    } else if (/^data:audio\/[^,]*;base64,/i.test(src)) {
      try { add(audio, analyze(Uint8Array.from(atob(src.slice(src.indexOf(',') + 1)), c => c.charCodeAt(0)))) }
      catch { /* A broken recording should not prevent other lines from animating. */ }
    } else if (local && src.startsWith(location.protocol + '//' + location.host + '/')) {
      pending.push(local(src).then(b => add(audio, analyze(new Uint8Array(b)))).catch(() => {}))
    }
  }
  function voice(seconds: number) {
    let value = 0
    for (const { start, duration, loop, levels } of clips) {
      const elapsed = seconds - start
      if (elapsed < 0 || !duration || (!loop && elapsed >= duration)) continue
      const position = (elapsed % duration) / .04 - .5
      const k = Math.floor(position), w = position - k
      value = Math.max(value, (levels[k] || 0) * (1 - w) + (levels[k + 1] || 0) * w)
    }
    return value
  }
  return { pending, voice }
}

export function voiceModule() {
  return `const { pending, voice } = ((__name) => (${prepareVoice.toString()})(${voiceEnvelope.toString()}))(fn => fn);
if (pending.length) await Promise.all(pending);
export { voice }`
}
