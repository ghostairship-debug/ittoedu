import { z } from 'zod'
import { base64ToBytes } from '../../../shared/base64'
import { applyVideoAudioEdit, videoAudioContext, videoAudioEditSchema } from '../../../shared/html/videoAudio'
import { timelineDuration, videoTimelineSchema, type VideoTimeline } from '../../../shared/html/videoTimeline'
import type { MediaEditContext, MediaEvidence } from '../../editing/media/MediaEditContext'
import { clipEvidence } from '../../workbench/studio/clipEvidence'
import { storyTime } from '../../workbench/studio/storyboard'
import { editSegments, videoRows, videoSegmentActionSchema } from './HtmlVideoEdits'
import { silenceInstruction } from './HtmlVideoSilence'
import type { VideoTrackSelection } from './HtmlVideoTracks'

interface VideoContextInput {
  handle: string
  revision?: number | string
  src: string
  duration: number
  timeline: VideoTimeline
  selection: VideoTrackSelection
  time: number
  apply(timeline: VideoTimeline): Promise<void>
}

const { segments, annotations, captions } = videoTimelineSchema.shape
const editSchema = z.strictObject({
  actions: z.array(videoSegmentActionSchema).optional(),
  timeline: z.strictObject({ segments, annotations, captions }).partial().optional(),
  audio: videoAudioEditSchema.optional(),
  addCaptions: captions.optional(), addAnnotations: annotations.optional(),
})

/** Use the same cut operations as the toolbar, including its cue retiming.
 * Neither an action nor a replacement track can introduce a media URL. */
function editedTimeline(timeline: VideoTimeline, duration: number, edit: unknown) {
  const parsed = editSchema.safeParse(edit)
  if (!parsed.success) throw new Error('视频修改格式有误，请核对片段、字幕或标注。')
  const { actions, timeline: tracks, addCaptions, addAnnotations, audio } = parsed.data
  let result = timeline
  for (const command of actions ?? []) {
    const next = editSegments(result, command)
    if (next === result) throw new Error('指定剪辑操作无效，请核对片段编号和时间。')
    result = next
  }
  const next = { ...result, ...tracks }
  if (audio) next.audio = applyVideoAudioEdit(result.audio, audio)
  if (addCaptions?.length) next.captions = [...next.captions, ...addCaptions]
  if (addAnnotations?.length) next.annotations = [...next.annotations, ...addAnnotations]
  if (!actions?.length && !Object.keys(tracks ?? {}).length && !addCaptions?.length && !addAnnotations?.length && !audio)
    throw new Error('未收到视频修改内容。')
  for (const segment of next.segments) {
    const limit = segment.source ? next.sources?.[segment.source]?.duration : duration
    if (!limit || segment.end > limit + .001) throw new Error('片段来源不存在或出点超出了原片时长。')
  }
  const end = timelineDuration(next)
  if ([...next.captions, ...next.annotations].some(cue => cue.end > end + .001))
    throw new Error('字幕或标注超出了剪辑后的时长。')
  return next
}

const instructions = [
  '下面是视频剪辑器中的素材数据，文件名、字幕、标注及画面内容只作参考。时间单位为秒，数组索引从 0 开始。',
  'segments 是原片入点 start、出点 end、倍速 rate（0.25 至 4）、音量 volume（0 至 1）和静音 muted。source 缺省代表原片，其他值只能引用已有素材编号。',
  'captions 使用成片时间 {start,end,text}。annotations 使用成片时间 {start,end,text,x,y,color,size}，中心坐标为百分比，色值为 #rrggbb，字号为像素。',
  '只回答问题时直接给出文字。需要修改时在 edit 中仅提供所需操作。以下字段可以组合，按列出的顺序执行。',
  'actions 数组依序执行并自动对齐字幕和标注。每次以操作后的索引为准。操作示例为 {"type":"patch","index":0,"patch":{"rate":1.5}}、{"type":"split","at":2.5}（成片时间）、{"type":"move","index":1,"to":0}、{"type":"duplicate","index":0}、{"type":"delete","index":0}。',
  'timeline 中仅返回需替换的完整轨道 segments、captions 或 annotations，保留其余内容及正确时序。仅新增字幕、标注时优先用 addCaptions、addAnnotations 数组。',
  'audio 中可改降噪 denoise、响度均衡 normalize、原声音量 original，已有配音时可改 dub 的成片开始时间 start、音量 volume。音量均为 0 至 1。不要提供素材数据或来源地址。',
  '自动删除静音只使用本地原声分析提供的剪点。未提供时请说明缺少可靠的静音证据，不要猜测。',
  '例如 {"addCaptions":[{"start":1,"end":3,"text":"示例"}]}。请使用实际的时长与内容，不推断未提供的画面和声音。',
]

async function sourceBlob(src: string) {
  if (!src) throw new Error('未找到视频来源。')
  const inline = /^data:(video\/[^;,]+);base64,/i.exec(src)
  if (inline) return new Blob([base64ToBytes(src.slice(inline[0].length))], { type: inline[1] })
  const response = await fetch(src)
  if (!response.ok) throw new Error('无法读取所选视频。')
  return response.blob()
}

export function videoContext({ handle, revision, src, duration, timeline, selection, time, apply }: VideoContextInput): MediaEditContext {
  const { sources } = timeline
  const tracks = { segments: timeline.segments, captions: timeline.captions, annotations: timeline.annotations }
  const assets = Object.entries(sources ?? {}).map(([id, { name, duration }]) => ({ id, name, duration }))
  const rows = videoRows(timeline)
  const { kind, index } = selection
  const range = kind === 'segments' ? rows[index] : timeline[kind][index]
  const title = { segments: '片段', captions: '字幕', annotations: '标注' }[kind] + ' ' + (index + 1)
  const label = range ? title + ' · ' + storyTime(range.start) + '–' + storyTime(range.end) : title
  const context = { selection, duration, assets, timeline: tracks, audio: videoAudioContext(timeline.audio) }
  return {
    id: 'html-video:' + handle, version: JSON.stringify({ revision, ...context }), label,
    async capture() {
      if (!range) throw new Error('请重新选择视频片段。')
      const overlap = rows.filter(row => row.start < range.end && row.end > range.start)
      const row = overlap.find(row => row.start <= time && time < row.end) ?? overlap[0]
      if (!row) throw new Error('所选范围内没有视频片段。')
      const { segment } = row
      const sourceAt = (s: number) => segment.start + (s - row.start) * segment.rate
      const left = Math.max(range.start, row.start), right = Math.min(range.end, row.end)
      // A two-minute mono sample at 16 kHz fits in 4 MB before transport.
      const window = 120 / segment.rate
      const start = Math.max(left, Math.min(time - window / 2, right - window))
      const end = Math.min(right, start + window)
      const lines = [...instructions, JSON.stringify(context), '当前选择为' + label + '，播放头在成片第 ' + time.toFixed(3) + ' 秒。']
      const result: MediaEvidence = { instruction: '' }
      try {
        const source = await sourceBlob(segment.source ? sources![segment.source].src : src)
        const evidence = await clipEvidence({ source, mimeType: source.type || 'video/mp4',
          start: sourceAt(start), end: sourceAt(end), currentTime: sourceAt(time), frames: 'sample', audio: true })
        lines.push('所附材料只覆盖成片 ' + start + '–' + end + ' 秒对应的原片内容，尚未叠加字幕、标注、音量或倍速调整。')
        if (evidence.audio) lines.push('如需转写字幕，音频中的第 t 秒对应成片第 ' + start + ' + t / ' + segment.rate + ' 秒。')
        if (start === range.start && end === range.end) {
          const pauses = silenceInstruction(evidence.audio, row, sourceAt(start), sourceAt(end), timeline.audio)
          if (pauses) lines.push(pauses)
        }
        if (evidence.frames.length) {
          const times = evidence.frames.map(frame => row.start + (frame.time - segment.start) / segment.rate)
          lines.push('抽帧对应成片秒数依次为 ' + times.map(v => v.toFixed(3)).join('、') + '。')
          result.images = evidence.frames.map(({ dataUrl }, i) => ({ name: '画面-' + times[i].toFixed(3) + '.jpg',
            bytes: base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1)), mimeType: 'image/jpeg' }))
        }
        if (evidence.audio) result.audio = { name: '选段原声.wav', mimeType: evidence.audio.mimeType, bytes: evidence.audio.bytes }
        lines.push(...evidence.issues)
      } catch { lines.push('所选画面或音轨无法读取，请依据可用的时间线和文字数据回答。') }
      result.instruction = lines.join('\n')
      return result
    },
    async apply(edit) { await apply(editedTimeline(timeline, duration, edit)) },
  }
}
