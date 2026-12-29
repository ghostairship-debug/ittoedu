import { sourceAt, storyTimeline, type Story, type StoryCue, type StoryShot } from './storyboard'

const ms = (time: number) => Math.round(time * 1000)
const pad = (n: number) => String(n).padStart(2, '0')
function stamp(value: number) {
  const t = ms(value)
  return pad(Math.floor(t / 3600000)) + ':' + pad(Math.floor(t / 60000) % 60) + ':' +
    pad(Math.floor(t / 1000) % 60) + '.' + String(t % 1000).padStart(3, '0')
}

function seconds(value: string) {
  const parts = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(value)
  if (!parts) throw new Error('无法识别 WebVTT 时间 ' + value)
  return Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) + Number(parts[4]) / 1000
}

const escapes: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f' }

/** Decode after stripping actual tags so escaped angle brackets remain text. */
export function cueText(raw: string) {
  return raw.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, key: string) => escapes[key])
}

export function readVtt(text: string) {
  // Retain the actual separators, cue identifiers, settings and raw text for
  // in-place edits. A normal import still reads the decoded plain-text cues.
  const blocks = text.split(/((?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r(?!\n))+)/)
  const header = blocks[0].replace(/^\uFEFF/, '').trimEnd()
  if (!/^WEBVTT(?:[ \t]|$)/.test(header) || header.includes('-->')) throw new Error('请使用带 WEBVTT 文件头的 UTF-8 字幕。')
  const cues: StoryCue[] = []
  const parts: { index: number; raw: string }[] = []
  const skipped: string[] = []
  let simplified = false, index = 0
  for (let i = 2; i < blocks.length; i += 2) {
    const block = blocks[i].replace(/\r\n?/g, '\n').replace(/\n+$/, '')
    if (!block.trim()) continue
    if (/^NOTE(?:\s|$)/.test(block)) continue
    if (/^(STYLE|REGION)\n/.test(block)) { simplified = true; continue }
    index++
    try {
      const lines = block.split('\n')
      if (!lines[0].includes('-->')) lines.shift() // optional cue identifier
      const range = /^(\S+)\s+-->\s+(\S+)(.*)$/.exec(lines.shift()?.trim() ?? '')
      if (!range || !lines.length || lines.some(line => line.includes('-->')))
        throw new Error('缺少时间、正文或分隔空行')
      const start = seconds(range[1]), end = seconds(range[2])
      if (end <= start) throw new Error('结束时间须晚于开始时间')
      const raw = lines.join('\n')
      if (range[3] || /<[^>]+>/.test(raw)) simplified = true
      const content = cueText(raw)
      if (!content.trim()) throw new Error('没有可显示的文字')
      cues.push({ start, end, text: content })
      parts.push({ index: i, raw })
    } catch (error) {
      skipped.push(`第 ${index} 条${error instanceof Error ? error.message : '无法读取'}`)
    }
  }
  if (!cues.length) throw new Error((skipped[0] ?? '未找到可用的 WebVTT 字幕') + '，原字幕未变。')
  function edit(replacements: Record<number, string>, offset = 0, timings: Record<number, {start: number; end: number}> = {}) {
    if (!Number.isFinite(offset)) throw new Error('字幕偏移量无效。')
    const output = [...blocks]
    parts.forEach(({ index, raw }, i) => {
      const next = replacements[i]?.replace(/\r\n?/g, '\n') ?? raw
      if (next === raw && !offset && !timings[i]) return
      if (next !== raw && (!cueText(next).trim() || next.includes('-->') || next.split('\n').some(line => !line.trim())))
        throw new Error('请检查第 ' + (i + 1) + ' 条字幕的正文，不能包含空行或时间分隔符。')
      const { start, end } = timings[i] ?? cues[i]
      if (ms(end) <= ms(start)) throw new Error('字幕结束时间须晚于开始时间。')
      if (offset + start < 0) throw new Error('第 ' + (i + 1) + ' 条字幕偏移后早于原片开始。')
      const lines = blocks[index].split(/(\r\n?|\n)/)
      const at = lines[0].includes('-->') ? 0 : 2
      if (offset || timings[i]) lines[at] = lines[at].replace(/^(\s*)\S+(\s+-->\s+)\S+/, (_, lead, sep) =>
        lead + stamp(start + offset) + sep + stamp(end + offset))
      if (next !== raw) lines.splice(at + 2, raw.split('\n').length * 2 - 1, next.replaceAll('\n', lines[at + 1]))
      output[index] = lines.join('')
    })
    return output.join('')
  }
  function removeCue(at: number, edits: Record<number, string>) {
    if (!parts[at]) throw new Error('这条字幕已变化，请重新选择。')
    if (parts.length === 1) return undefined
    const output = [...blocks]
    output.splice(parts[at].index - 1, 2)
    const remaining: Record<number, string> = {}
    for (const [key, text] of Object.entries(edits)) {
      if (+key !== at) remaining[+key > at ? +key - 1 : +key] = text
    }
    return { vtt: output.join(''), edits: remaining }
  }
  return { cues, simplified, skipped, parts, edit, removeCue }
}

/** Insert new cues in playback order without regenerating the source VTT. */
export function insertVtt(text: string | undefined, additions: StoryCue[]) {
  const blocks = text?.split(/((?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r(?!\n))+)/) ?? ['WEBVTT']
  const track = text ? readVtt(text) : undefined
  const newline = text?.match(/\r\n?|\n/)?.[0] ?? '\n'
  const separator = newline + newline
  const tail = blocks.length
  for (const cue of [...additions].sort((a,b) => b.start - a.start)) {
    if (!cueText(cue.text).trim() || cue.text.includes('-->') || cue.text.split(/\r\n?|\n/).some(line => !line.trim()))
      throw new Error('请检查字幕正文，不能包含空行或时间分隔符。')
    if (!(cue.start >= 0 && ms(cue.end) > ms(cue.start))) throw new Error('请检查字幕起止时间。')
    const next = track?.cues.findIndex(c => c.start > cue.start) ?? -1
    const at = next < 0 ? tail : track!.parts[next].index
    const line = stamp(cue.start) + ' --> ' + stamp(cue.end) + newline + cue.text.replace(/\r\n?|\n/g, newline)
    if (next < 0) blocks.splice(at, 0, separator, line)
    else blocks.splice(at, 0, line, separator)
  }
  return blocks.join('')
}

// Split intersections at edit boundaries without cutting or duplicating media.
export function importVtt(story: Story, file: { name: string; text: string }) {
  const { cues, simplified, skipped } = readVtt(file.text)
  const rows = storyTimeline(story.shots)
  const total = rows.at(-1)?.end ?? 0
  const parts = rows.map(({ shot, start, end }) => cues.flatMap(cue => {
    const lo = Math.max(cue.start, start), hi = Math.min(cue.end, end)
    if (ms(hi) <= ms(lo)) return []
    return [{ start: sourceAt(shot, lo - start), end: sourceAt(shot, hi - start), text: cue.text }]
  }))
  if (!parts.some(group => group.length)) throw new Error('字幕都在当前分镜时间范围外，未改动原字幕。')
  const warnings = [
    simplified && '定位和样式按纯文字显示',
    skipped.length > 0 && `跳过 ${skipped.length} 条异常字幕（${skipped[0]}）`,
    cues.some(cue => ms(cue.end) > ms(total)) && '超出分镜时长的部分只在原件中保留',
  ].filter(Boolean).join('，')
  const existing = story.shots.some(shot => shot.caption.trim() || shot.cues?.length)
  return {
    name: file.name, existing, warnings,
    apply(replace: boolean): Story {
      const shots = story.shots.map((shot, i) => ({
        ...shot, caption: replace ? '' : shot.caption,
        cues: replace ? parts[i] : [...(shot.cues ?? []), ...parts[i]],
      }))
      return { ...story, shots, vttSources: [...(story.vttSources ?? []), file] }
    },
  }
}

export function captionAt(shot: StoryShot, sourceTime: number) {
  const lines = [shot.caption, ...(shot.cues ?? [])
    .filter(cue => cue.start <= sourceTime + 1e-8 && cue.end > sourceTime + 1e-8).map(cue => cue.text)]
  return lines.filter(text => text.trim()).join('\n')
}

export function splitCaptions(shot: StoryShot, at: number) {
  const shift = shot.duration === null ? at : 0
  const left = shot.cues?.filter(cue => cue.start < at).map(cue => ({ ...cue, end: Math.min(at, cue.end) }))
  const right = shot.cues?.filter(cue => cue.end > at).map(cue => ({
    ...cue, start: Math.max(at, cue.start) - shift, end: cue.end - shift,
  }))
  return { left, right }
}

export function writeVtt(story: Story) {
  const entries: StoryCue[] = []
  for (const { shot, start, end } of storyTimeline(story.shots)) {
    if (shot.caption.trim()) entries.push({ start, end, text: shot.caption })
    const at = (time: number) => start + (time - shot.start) / (shot.rate ?? 1)
    for (const cue of shot.cues ?? []) {
      const lo = Math.max(start, at(cue.start)), hi = Math.min(end, at(cue.end))
      if (ms(hi) > ms(lo) && cue.text.trim()) entries.push({ start: lo, end: hi, text: cue.text })
    }
  }
  if (!entries.length) throw new Error('当前分镜中没有可导出的字幕。')
  return 'WEBVTT\n\n' + entries.sort((a, b) => a.start - b.start).map(({ start, end, text }) => {
    const escaped = text.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replace(/^[ \t]*$/gm, '&nbsp;')
    return stamp(start) + ' --> ' + stamp(end) + '\n' + escaped + '\n\n'
  }).join('')
}
