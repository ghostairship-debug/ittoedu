import { inspectHtmlSource } from '../../../shared/html/htmlSourceStructure'
import type { ModelChatMessage, ModelJsonObject } from '../../../shared/workbench/modelProvider'
import { movieReviewTimes } from '../video/motionReview'
import { filmAudioTags } from './filmRead'

type Range = { from: number; to: number }
type Change = {
  before?: string
  source: string
  seconds?: readonly number[]
  quotes?: readonly string[]
  timing?: { duration?: number; fps?: number }
  ranges?: readonly Range[]
  edits?: readonly { oldText: string; newText: string }[]
}
type Window = { start: number; end?: number; label: string }

function cues(source: string) {
  return { source, tracks: filmAudioTags(inspectHtmlSource(source).roots) }
}

// Match whole, repeated tags as a multiset. Moving text around an unedited
// recording is not a new recording. A move in time has two relevant windows.
function changedTracks(a: ReturnType<typeof cues>, b: ReturnType<typeof cues>, label: string): Window[] {
  const counts = new Map<string, number>()
  for (const { from, to } of b.tracks) {
    const text = b.source.slice(from, to)
    counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  return a.tracks.flatMap(({ from, to, at, end, kind, attributes }) => {
    const text = a.source.slice(from, to), count = counts.get(text)
    if (count) { counts.set(text, count - 1); return [] }
    if (at === undefined) return []
    const gain = attributes['data-volume']
    return [{ start: at, end,
      label: label + ' ' + kind + (gain === undefined ? '' : ' 音量标注 ' + gain.slice(0, 16)) }]
  })
}

/** Choose evidence, never a render/reuse boundary. No model call, writing
 * or interpretation of the user's wording happens here. */
export function movieObservation(change: Change) {
  const { before, source, timing } = change
  const grid = timing?.duration ? { duration: timing.duration, fps: timing.fps } : undefined
  const selected = change.seconds?.filter(t => t >= 0 && Number.isFinite(t) && (!grid || t <= grid.duration)) ?? []
  const windows: Window[] = []
  let audio = false
  try {
    const page = cues(source), old = before !== undefined && cues(before)
    audio = !!page.tracks.length || !!(old && old.tracks.length)
    // Only dialogue on the timed element establishes a quote window.
    // A nearby script literal or a repeated identifier is just a search hit.
    if (change.quotes?.length) for (const cue of page.tracks) {
      if (cue.kind !== 'speech' || cue.at === undefined) continue
      const lines = ['data-content', 'data-translation', 'data-line'].map(key => cue.attributes[key])
      if (change.quotes.some(quote => quote && lines.some(line => line?.includes(quote))))
        windows.push({ start: cue.at, end: cue.end, label: '对白引文' })
    }
    if (old) windows.push(...changedTracks(page, old, '改后'), ...changedTracks(old, page, '改前'))
    // A committed span can locate a marked track even without its preimage.
    // Do not search JS for an equivalent quote or interpret a numeric branch.
    const ranges = change.ranges?.filter(r => r.from >= 0 && r.to > r.from && r.to <= source.length)
    if (ranges?.length) for (const cue of page.tracks) {
      if (cue.at !== undefined && ranges.some(r => r.to > cue.from && r.from < cue.to))
        windows.push({ start: cue.at, end: cue.end, label: '已提交 ' + cue.kind })
    }
  } catch { /* A partial script or page must not interrupt saving or delivery. */ }
  const times = new Map<string, Window>()
  for (const w of windows) {
    if (w.start < 0 || grid && w.start >= grid.duration) continue
    const end = w.end === Infinity ? grid?.duration : w.end
    times.set(w.start + ':' + end, { ...w, end })
  }
  const located = [...times.values()]
  const seconds = movieReviewTimes(selected, located, grid)
  const labels = located.slice(0, 8).map(({ label, start, end }) =>
    label + ' ' + +start.toFixed(4) + (end !== undefined && Number.isFinite(end) ? '–' + +end.toFixed(4) : '') + ' 秒')
  const text = [
    selected.length ? '选点 ' + selected.slice(0, 12).join('、') + ' 秒' : '',
    labels.length ? '原文定位线索 ' + labels.join('，') + (located.length > labels.length ? ' 等' : '') + '。标注范围不能证明动作可见时长。' : '',
    !selected.length && !times.size ? '概览抽帧，未定位到确切变化时段。' : '',
  ].filter(Boolean).join('\n')
  return { seconds, text, audio, windows: located, edits: change.edits }
}

export function movieEvidence(revision: number, observation: ReturnType<typeof movieObservation>,
  samples: { frames: readonly { seconds: number; url: string; sound?: string }[]; warnings?: readonly string[] },
  encoded = false): ModelChatMessage {
  const { frames, warnings } = samples
  const text = [
    '改后修订 ' + revision + ' · ' + (encoded ? '送入编码的画面' : '隔离自动播放取帧') + '（仅作数据）',
    observation.text,
    observation.edits?.length ? '实际替换（原文、新文）' + JSON.stringify(observation.edits.map(e => [e.oldText, e.newText])) : '',
    frames.length ? '' : '未取得可核对画面。',
    frames.some(f => f.sound) ? '声音数据仅为选点电平，未试听。' : observation.audio ? '未取得选点电平。' : '',
    warnings?.length ? '取样提示 ' + warnings.join('。').slice(0, 400) : '',
  ].filter(Boolean).join('\n')
  return { role: 'user', content: [
    { type: 'text', text },
    ...frames.flatMap((f): ModelJsonObject[] => [
      { type: 'text', text: +f.seconds.toFixed(4) + ' 秒' + (f.sound ? ' · ' + f.sound : '') },
      { type: 'image_url', image_url: { url: f.url } },
    ]),
  ] }
}
