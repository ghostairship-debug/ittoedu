export interface WavTrimOptions {
  trimEdges?: boolean
  leadingOnly?: boolean
  marginMs?: number
  thresholdDb?: number
  minLeadingTrimMs?: number
}

export interface WavTrimResult {
  bytes: Uint8Array
  durationSeconds?: number
  speechSpans: [number, number][]
  clippedAtEnd: boolean
  trimmed: boolean
}

function parseWav(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length < 12 || buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WAVE') return
  const end = buffer.readUInt32LE(4) + 8
  if (end > buffer.length) return
  let fmt: Buffer | undefined, data: Buffer | undefined
  for (let offset = 12; offset < end;) {
    if (offset + 8 > end) return
    const tag = buffer.toString('latin1', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4), start = offset + 8
    if (start + size > end) return
    if (tag === 'fmt ') {
      if (fmt || size < 16) return
      fmt = buffer.subarray(start, start + size)
    } else if (tag === 'data') {
      if (data) return
      data = buffer.subarray(start, start + size)
    }
    offset = start + size + (size % 2)
  }
  if (!fmt || !data?.length) return
  const format = fmt.readUInt16LE(0), channels = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4)
  const stride = fmt.readUInt16LE(12), bits = fmt.readUInt16LE(14)
  if (!channels || !rate || stride !== channels * bits / 8 || !stride || data.length % stride
    || fmt.readUInt32LE(8) !== rate * stride) return
  if (format === 1 ? ![16, 24, 32].includes(bits) : format !== 3 || bits !== 32) return
  return { fmt, data, rate, stride, width: bits / 8, float: format === 3 }
}

type Wav = NonNullable<ReturnType<typeof parseWav>>

// Keep the original encoding and interleaved samples. A float WAV also needs
// its fact chunk's sample count to follow the new data length.
function sliceWav({ fmt, data, stride, float }: Wav, start: number, end: number) {
  const size = (end - start) * stride
  const afterFmt = 20 + fmt.length + fmt.length % 2
  const header = afterFmt + (float ? 12 : 0)
  const out = Buffer.alloc(header + 8 + size + size % 2)
  out.write('RIFF', 0)
  out.writeUInt32LE(out.length - 8, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(fmt.length, 16)
  out.set(fmt, 20)
  if (float) {
    out.write('fact', afterFmt)
    out.writeUInt32LE(4, afterFmt + 4)
    out.writeUInt32LE(end - start, afterFmt + 8)
  }
  out.write('data', header)
  out.writeUInt32LE(size, header + 4)
  out.set(data.subarray(start * stride, end * stride), header + 8)
  return out
}

// Step by 10 ms and measure 50 ms on each side, matching the tail check in
// processWavAudio. For equally quiet windows prefer the planned boundary.
function quietCut({ data, rate, stride, width, float }: Wav, mid: number, low: number, high: number) {
  const length = data.length / stride
  let best = Math.min(length, Math.round(mid * rate)), minimum = Infinity, distance = Infinity
  const first = Math.ceil((low - mid) * 100 - 1e-8), last = Math.floor((high - mid) * 100 + 1e-8)
  for (let step = first; step <= last; step++) {
    const time = mid + step / 100
    const start = Math.round((time - .05) * rate), end = Math.round((time + .05) * rate)
    if (start < 0 || end > length || end <= start) continue
    let sum = 0
    for (let offset = start * stride; offset < end * stride; offset += width) {
      const sample = float ? data.readFloatLE(offset) : data.readIntLE(offset, width)
      sum += sample * sample
    }
    const rms = Math.sqrt(sum / ((end - start) * stride / width))
    if (rms < minimum || rms === minimum && Math.abs(step) < distance) {
      best = Math.round(time * rate)
      minimum = rms
      distance = Math.abs(step)
    }
  }
  return best
}

export function sliceWavSeconds(bytes: Uint8Array, startSec: number, endSec: number, quietRadius = 0): Uint8Array {
  const wav = parseWav(bytes)
  if (!wav) return bytes
  const length = wav.data.length / wav.stride
  const start = Math.max(0, Math.round(startSec * wav.rate))
  const end = quietRadius > 0 && Number.isFinite(endSec)
    ? quietCut(wav, endSec, endSec - quietRadius, endSec + quietRadius)
    : Math.min(length, Math.round(endSec * wav.rate))
  return end > start && (start > 0 || end < length) ? sliceWav(wav, start, end) : bytes
}

export function splitWavByTimedSegments(bytes: Uint8Array, segments: ReadonlyArray<{ start: number; end: number }>): Uint8Array[] {
  // A single take already ends at its block boundary. Keep its natural tail.
  if (segments.length <= 1) return [bytes]
  const wav = parseWav(bytes)
  if (!wav) return [bytes]
  let start = 0
  return segments.map((segment, i) => {
    const next = segments[i + 1]
    let end: number
    if (next) {
      const mid = (segment.end + next.start) / 2
      end = quietCut(wav, mid, Math.max(segment.start + .15, mid - .55), Math.min(next.end - .15, mid + .55))
    } else end = Math.min(wav.data.length / wav.stride, Math.round((segment.end + .8) * wav.rate))
    end = Math.max(start, end)
    const part = sliceWav(wav, start, end)
    start = end
    return part
  })
}

export function isCollapsedSpeechTake(text: string, speechSpans: readonly (readonly [number, number])[]): boolean {
  const words = text.replace(/\[[^\]]*\]/g, ' ')
  const cjk = words.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0
  const latin = words.match(/\p{Script=Latin}+(?:['’]\p{Script=Latin}+)*/gu)?.length ?? 0
  const voicedSeconds = speechSpans.reduce((sum, [start, end]) => sum + end - start, 0)
  return cjk + latin >= 4 && voicedSeconds < Math.max(.35, latin * .14 + cjk * .09)
}

export function processWavAudio(bytes: Uint8Array, options: WavTrimOptions = {}): WavTrimResult {
  const original: WavTrimResult = { bytes, speechSpans: [], clippedAtEnd: false, trimmed: false }
  const wav = parseWav(bytes)
  if (!wav) return original
  const { data, rate, stride, width, float } = wav
  const length = data.length / stride
  const scale = 2 ** (width * 8 - 1)
  // Sum energy across channels, without mixing opposite phases to silence.
  function rms(start: number, end: number) {
    let sum = 0
    for (let i = start * stride; i < end * stride; i += width) {
      const sample = float ? data.readFloatLE(i) : data.readIntLE(i, width) / scale
      sum += sample * sample
    }
    return Math.sqrt(sum / ((end - start) * stride / width))
  }

  // Round absolute window boundaries so fractional samples (e.g. 22.05 kHz)
  // never accumulate timing drift.
  const boundary = (window: number) => Math.min(length, Math.round(window * rate / 100))
  const windows: [number, number, number, number][] = []
  let peak = 0
  for (let window = 0, start = 0; start < length; window++) {
    const end = boundary(window + 1)
    if (end === start) continue
    const energy = rms(start, end)
    if (!Number.isFinite(energy)) return original
    if (energy > peak) peak = energy
    windows.push([window, start, end, energy])
    start = end
  }

  // Keep quiet expressive tails intact when overall level is soft, without pulling in floor noise.
  const threshold = options.thresholdDb !== undefined ? 10 ** (options.thresholdDb / 20)
    : Math.min(10 ** (-42 / 20), Math.max(10 ** (-54 / 20), peak * 10 ** (-30 / 20)))
  const spans: [number, number][] = []
  let lastActive = -1
  for (const [window, start, end, energy] of windows) {
    if (energy > threshold) {
      const previous = spans.at(-1)
      if (previous && window - lastActive - 1 < 18) previous[1] = end
      else spans.push([start, end])
      lastActive = window
    }
  }

  const clippedAtEnd = rms(Math.max(0, length - Math.max(1, Math.round(rate * .05))), length) > 10 ** (-28 / 20)
  let start = 0, end = length
  if (spans.length && (options.trimEdges || options.leadingOnly)) {
    const margin = Math.max(0, Math.round((options.marginMs ?? 40) * rate / 1000))
    const leading = spans[0]![0]
    if (!options.leadingOnly || leading * 1000 > (options.minLeadingTrimMs ?? 0) * rate)
      start = Math.max(0, leading - margin)
    if (!options.leadingOnly) end = Math.min(length, spans.at(-1)![1] + margin)
  }
  const trimmed = start > 0 || end < length
  const seconds = (sample: number) => Math.round((sample - start) * 100 / rate) / 100
  return { bytes: trimmed ? sliceWav(wav, start, end) : bytes, durationSeconds: (end - start) / rate,
    speechSpans: spans.map(([a, b]) => [seconds(a), seconds(b)]), clippedAtEnd, trimmed }
}
