import type { VideoTimeline } from '../../../shared/html/videoTimeline'
import type { ClipEvidence } from '../../workbench/studio/clipEvidence'
import type { VideoRow } from './HtmlVideoEdits'

/** Read the existing mono PCM16 evidence only. Require a real contrast
 * between sound and sustained near-zero samples, leaving a guard on each
 * side of a pause. Short plosives and quiet speech break a quiet run. */
export function silenceInstruction(audio: ClipEvidence['audio'], row: VideoRow, start: number, end: number,
  mix?: VideoTimeline['audio']) {
  const { segment } = row
  if (!audio?.complete || mix?.dub || mix?.original === 0 || segment.muted || !segment.volume ||
    Math.abs(audio.start - start) > .001 || Math.abs(audio.end - end) > .001 ||
    start < segment.start - .001 || end > segment.end + .001) return ''
  const { bytes } = audio
  const rate = 16000, block = rate / 50
  const samples = (bytes.length - 44) / 2
  if (samples < rate * .6 || samples !== Math.round((end - start) * rate)) return ''
  const wav = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (wav.getUint16(22, true) !== 1 || wav.getUint32(24, true) !== rate || wav.getUint16(34, true) !== 16) return ''

  const ranges: { start: number; end: number }[] = []
  const outputTime = (sample: number) => Number((row.start + (start + sample / rate - segment.start) / segment.rate).toFixed(5))
  let quiet = 0, audible = 0
  const finish = (at: number) => {
    if (at - quiet >= rate * .6) {
      const margin = rate * .16
      ranges.push({ start: outputTime(quiet + margin), end: outputTime(at - margin) })
    }
  }
  for (let i = 0; i + block <= samples; i += block) {
    let energy = 0, peak = 0
    for (let j = i; j < i + block; j++) {
      const value = wav.getInt16(44 + j * 2, true)
      energy += value * value
      peak = Math.max(peak, Math.abs(value))
    }
    if (energy >= block * 160 ** 2) audible++
    if (peak > 32 || energy > block * 16 ** 2) {
      finish(i)
      quiet = i + block
    }
  }
  finish(samples - samples % block)
  if (audible < 3 || !ranges.length) return '原声中未找到明显停顿，勿推测静音剪点。'
  // Later cuts leave earlier positions intact. Reuse split/delete so caption
  // and annotation edits follow the same remapping as a manual operation.
  const actions = ranges.slice().reverse().flatMap(({ start, end }) => [
    { type: 'split', at: start }, { type: 'split', at: end }, { type: 'delete', index: row.index + 1 },
  ])
  return '本地原声分析发现持续至少 0.6 秒的近静音。以下候选剪除区间使用成片秒，两端各保留 0.16 秒原声缓冲。' +
    JSON.stringify(ranges) + '。仅在用户要求删除这些停顿时，按从后向前的顺序使用对应操作。全部剪除的 edit 为' + JSON.stringify({ actions })
}
