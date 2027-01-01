import { z } from 'zod'
import { inspectHtmlSource, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { filmSourceExcerpts } from './filmSourceExcerpts'
import { movieSourceTimes } from './movieSourceTimes'

const track = z.enum(['speech', 'music', 'sfx', 'other'])
export const filmQuery = z.strictObject({
  from: z.string().optional(),
  audio: z.array(z.number()).length(2).describe('当前原稿的起止秒，终点不含。按 data-at 和标注时长取相交音轨及相关原文。'),
  tracks: z.array(track).nonempty().optional().describe('可选类别。other 包含未分类的 audio。'),
})

// Keep the source order and raw spans. Repeated sounds can have interleaved
// start times, and a script or template can contain unrelated audio markup.
export function filmAudioTags(roots: HtmlSourceNode[]) {
  const items: { from: number; to: number; kind: z.infer<typeof track>; at: number | undefined; end?: number
    attributes: HtmlSourceNode['attributes']; caption: boolean }[] = []
  function visit(node: HtmlSourceNode) {
    if (node.name === 'template') return
    if (node.name === 'audio' && node.address) {
      const a = node.attributes, value = Number(a['data-at']), length = Number(a['data-duration'])
      const at = a['data-at']?.trim() && Number.isFinite(value) ? value : undefined
      const tag = a['data-video-track']
      items.push({ from: node.address.from, to: node.address.to, at,
        end: 'loop' in a ? Infinity : at !== undefined && length > 0 && Number.isFinite(length) ? at + length : undefined,
        kind: tag === 'speech' || tag === 'music' || tag === 'sfx' ? tag : 'other',
        attributes: a, caption: 'data-content' in a || 'data-translation' in a || 'data-line' in a })
    }
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  return items
}

/** Literal quotes help locate a passage in the current source and its
 * timed speech element. They never establish a write or render boundary. */
export function quotedSpeech(source: string, tracks: ReturnType<typeof filmAudioTags>, quotes: readonly string[]) {
  const lines = new Map<number, { text: string; tracks: typeof tracks }>()
  for (const key of quotes) {
    if (!key) continue
    let at = source.indexOf(key)
    while (at >= 0 && lines.size < 4) {
      const from = Math.max(source.lastIndexOf('\n', at) + 1, at - 150)
      const nl = source.indexOf('\n', at + key.length)
      const text = source.slice(from, Math.min(nl < 0 ? source.length : nl, at + key.length + 150))
      if (!lines.has(from) && !text.includes('base64,')) {
        const speech = tracks.filter(cue => {
          if (cue.kind !== 'speech') return false
          const id = cue.attributes.id
          return cue.from <= at && at < cue.to || id && ['"', "'", '\x60'].some(q => text.includes(q + id + q))
        })
        lines.set(from, { text, tracks: speech })
      }
      at = source.indexOf(key, at + key.length)
    }
  }
  return lines
}

function filmCues(roots: HtmlSourceNode[]) {
  return filmAudioTags(roots).filter((cue): cue is typeof cue & { at: number } => cue.at !== undefined)
}

export function filmAudioIndex(roots: HtmlSourceNode[]) {
  const all = filmCues(roots)
  if (!all.length) return ''
  const groups = track.options.flatMap(kind => {
    const group = all.filter(cue => cue.kind === kind)
    if (!group.length) return []
    const times = group.map(cue => cue.at)
    return [kind + '×' + group.length + ' ' + Math.min(...times) + '–' + Math.max(...times)]
  })
  const roles = [...new Set(all.map(cue => cue.attributes['data-role']).filter(Boolean))]
  return '原稿 audio 起播秒：' + groups.join('，') + (roles.length ? '，data-role ' + roles.join('/').slice(0, 100) : '')
    + (all.some(cue => cue.caption) ? '，含字幕字段' : '') + '。纯播放页是导出副本。'
}

export function readFilmAudio(source: string, { audio, tracks }: z.infer<typeof filmQuery>, expose?: (from: number, to: number) => void) {
  const [start, stop] = audio
  if (start === undefined || stop === undefined || stop <= start) throw new Error('audio 终点须大于起点。')
  const { roots } = inspectHtmlSource(source)
  const all = filmCues(roots).filter(cue => !tracks || tracks.includes(cue.kind))
  // Old hand-authored tags may not state a duration. Include the preceding
  // start per track as a reading position, never assert that it is playing.
  const previous = new Map<string, number>()
  for (const cue of all) if (cue.at < start && cue.at > (previous.get(cue.kind) ?? -Infinity))
    previous.set(cue.kind, cue.at)
  const parts = [], selected = []
  for (const cue of all) {
    const prior = cue.end === undefined && previous.get(cue.kind) === cue.at
    if (!prior && (cue.at >= stop || cue.at < start && (cue.end ?? cue.at) <= start)) continue
    selected.push(cue)
    expose?.(cue.from, cue.to)
    parts.push((prior ? '此前起播，时长未标 ' : '') + '[' + cue.from + ',' + cue.to + ')\n' + source.slice(cue.from, cue.to))
  }
  const hints = movieSourceTimes(source, roots, [{ from: 0, to: source.length }])
    .filter(hint => hint.start < stop && (hint.end === undefined ? hint.start >= start : hint.end > start))
    .map(({ label, start, end }) => label + ' ' + start + (end === undefined ? '' : '–' + end) + ' 秒')
  const text = selected.length ? parts.join('\n') + filmSourceExcerpts(source, roots, selected, start, stop, expose)
    : '该时段未找到相应的 data-at 标签。'
  return text + (hints.length ? '\n原稿时间线索（仅供定位）\n' + hints.join('\n') : '')
}
