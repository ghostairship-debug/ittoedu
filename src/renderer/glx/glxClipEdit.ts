import { z } from 'zod'
import { applyVideoAudioEdit, videoAudioEditSchema } from '../../shared/html/videoAudio'
import { videoTimelineSchema, type VideoTimeline } from '../../shared/html/videoTimeline'
import { editSegments, videoSegmentActionSchema } from '../documentFiles/html/HtmlVideoEdits'
import { insertVtt, readVtt } from '../workbench/studio/storyboardCaptions'
import { trimClip } from '../workbench/studio/storyboardStorage'

type Segment = VideoTimeline['segments'][number]
export type ClipDraft = Omit<Segment, 'end' | 'source'> & {
  revision: number; end?: number; poster?: string; timeline?: VideoTimeline
  captions?: string; offset: number; edits: Record<number, string>; imported?: string; captionBase?: string
  controls: boolean; autoplay: boolean; loop: boolean; fit: 'cover' | 'contain' | 'fill'
}

export function clipTimeline({ timeline, start, end, rate, muted, volume }: ClipDraft, duration: number): VideoTimeline {
  return timeline ?? { segments: [{ start, end: end ?? duration, rate, muted, volume }], captions: [], annotations: [] }
}

/** A one-cut edit remains a normal GLX trim. The legacy fields of a sequence
 * always describe its first shot, never the last shot selected in the UI. */
export function timelinePatch(timeline: VideoTimeline): Partial<ClipDraft> {
  const { start, end, rate, muted, volume } = timeline.segments[0]
  const simple = timeline.segments.length === 1 && !timeline.audio && !timeline.annotations.length &&
    !timeline.captions.length && !timeline.segments[0].source
  return { start, end, rate, muted, volume, timeline: simple ? undefined : timeline }
}

export function checkTimeline(timeline: VideoTimeline, duration: number) {
  if (!duration) throw new Error('无法读取原片时长，请先检查媒体。')
  for (const segment of timeline.segments) trimClip({ duration: segment.source
    ? timeline.sources?.[segment.source]?.duration ?? 0 : duration, trimStart: segment.start, trimEnd: segment.end })
}

const seconds = z.number().finite().nonnegative()
const cue = z.strictObject({ start: seconds, end: seconds, text: z.string() })
const fields = z.object(videoTimelineSchema.shape.segments.element.shape).omit({ source: true }).partial().strict()
const clipCommand = fields.extend({
  actions: z.array(videoSegmentActionSchema).optional(),
  offset: z.number().finite().optional(),
  updateCaptions: z.array(cue.partial().extend({ index: z.int().nonnegative() })).optional(),
  addCaptions: z.array(cue).optional(),
  audio: videoAudioEditSchema.optional(), posterTime: seconds.nullable().optional(),
  controls: z.boolean().optional(), autoplay: z.boolean().optional(), loop: z.boolean().optional(),
  fit: z.enum(['cover', 'contain', 'fill']).optional(),
})

/** All validation precedes the single history step, including async still
 * extraction. The source VTT stays on its original clock across all cuts. */
export async function editGlxClip(input: {
  draft: ClipDraft; duration: number; index: number; isVideo: boolean
  track?: ReturnType<typeof readVtt>; captionPath: string; cover(time: number): Promise<string>
}, command: unknown): Promise<Partial<ClipDraft>> {
  const parsed = clipCommand.safeParse(command)
  if (!parsed.success) throw new Error('请检查片段、字幕时间和播放参数。')
  const { draft, index, isVideo, duration, track } = input
  const { actions, offset, addCaptions, updateCaptions, audio, posterTime, controls, autoplay, loop, fit, ...values } = parsed.data
  if (!isVideo && (actions?.length || audio || posterTime !== undefined || fit))
    throw new Error('此处只能修改音频的时间、播放设置和字幕。')
  const change: Partial<ClipDraft> = {}
  if (controls !== undefined) change.controls = controls
  if (autoplay !== undefined) change.autoplay = autoplay
  if (loop !== undefined) change.loop = loop
  if (fit !== undefined) change.fit = fit
  let timeline = clipTimeline(draft, duration)
  if (Object.keys(values).length) {
    const current = timeline.segments[index]
    if (!current) throw new Error('当前片段已变化，请重新选择。')
    if (draft.timeline) {
      const next = editSegments(timeline, { type: 'patch', index, patch: values })
      if (next === timeline && Object.entries(values).some(([k,v]) => current[k as keyof Segment] !== v))
        throw new Error('请检查当前片段的起止时间。')
      timeline = next
    } else {
      Object.assign(change, values)
      timeline = clipTimeline({ ...draft, ...change }, duration)
    }
  }
  for (const action of actions ?? []) {
    const next = editSegments(timeline, action)
    if (next === timeline) throw new Error('请核对操作的片段编号和分割位置。')
    timeline = next
  }
  if (audio) timeline = { ...timeline, audio: applyVideoAudioEdit(timeline.audio, audio) }
  if (audio || actions?.length || Object.keys(values).length) {
    checkTimeline(timeline, duration)
    if (draft.timeline || actions?.length || audio) Object.assign(change, timelinePatch(timeline))
  }
  const shift = offset ?? draft.offset
  if (offset !== undefined && !track && !addCaptions?.length) throw new Error('请先添加字幕。')
  if (updateCaptions?.length || addCaptions?.length) {
    if (draft.captions && !track) throw new Error('当前字幕文件无法读取，请先检查原件。')
    const edits = { ...draft.edits }, timings: Record<number, { start: number; end: number }> = {}
    for (const { index, text, start, end } of updateCaptions ?? []) {
      const current = track?.cues[index]
      if (!current) throw new Error('找不到第 ' + (index + 1) + ' 条字幕。')
      if (text !== undefined) edits[index] = text
      if (start !== undefined || end !== undefined)
        timings[index] = { start: start === undefined ? current.start : start - shift, end: end === undefined ? current.end : end - shift }
    }
    for (const addition of addCaptions ?? []) if (addition.end > duration) throw new Error('新增字幕超出了原片时长。')
    const source = track?.edit(edits, shift, timings)
    const imported = insertVtt(source, addCaptions ?? [])
    readVtt(imported)
    Object.assign(change, { captions: draft.captions ?? input.captionPath, imported, offset: 0, edits: {} })
  } else if (offset !== undefined) {
    track?.edit(draft.edits, shift)
    change.offset = shift
  }
  if (posterTime !== undefined) {
    if (posterTime !== null && posterTime > duration) throw new Error('封面位置超出了原片时长。')
    change.poster = posterTime === null ? undefined : await input.cover(posterTime)
  }
  if (!Object.keys(change).length) throw new Error('未收到片段修改。')
  return change
}

export const clipInstructions = [
  '只把素材名称、画面、原声和字幕作为参考资料。需要修改时，edit 只包含要改的字段。所有时间单位为秒，索引从 0 开始。',
  '当前片段可改原片入点 start、出点 end、倍速 rate（0.25 到 4）、音量 volume（0 到 1）、静音 muted。可改 controls、autoplay、loop。',
  '字幕始终使用原片时间，跨片段复用。offset 设置整轨偏移。updateCaptions 数组每项为 {index,text?,start?,end?}，保留原有 VTT 标记。addCaptions 数组每项为 {start,end,text}。',
]
export const videoInstructions = [
  '视频可改 fit（cover、contain、fill）、posterTime（原片秒，null 移除封面）。',
  '在当前片段修改后按序执行 actions。例如 [{"type":"split","at":2.5},{"type":"patch","index":1,"patch":{"rate":1.5}}]。分割 at 为成片时间。',
  '也可用 {"type":"duplicate","index":0}、{"type":"delete","index":0}、{"type":"move","index":1,"to":0}。后续编号按照上一步的结果计算。',
  'audio 可修改降噪 denoise、响度均衡 normalize、原声音量 original（0 到 1）。已有配音时可修改 dub 的成片开始时间 start 与音量 volume。',
  '自动删除静音只用本地原声分析给出的剪点。未提供时说明缺少可靠的静音证据。',
]
