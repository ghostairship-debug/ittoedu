import { z } from 'zod'
import { videoAudioSchema } from './videoAudio'

const seconds = z.number().finite().nonnegative()
const interval = { start: seconds, end: seconds }
const range = ({ start, end }: { start: number; end: number }) => end > start
const percent = z.number().finite().min(0).max(100)

/** Segments reference source seconds. Captions and annotations follow the
 * edited clock, after cuts, reordering and changes of playback speed. */
export const videoTimelineSchema = z.object({
  audio: videoAudioSchema.optional(),
  sources: z.record(z.string().min(1), z.object({
    name: z.string(), src: z.string().regex(/^data:video\/(?:mp4|webm|ogg|quicktime);base64,/i),
    duration: seconds.positive(),
  }).strict()).optional(),
  segments: z.array(z.object({
    ...interval, source: z.string().optional(), rate: z.number().min(0.25).max(4),
    volume: z.number().min(0).max(1), muted: z.boolean(),
  }).strict().refine(range)).min(1),
  captions: z.array(z.object({ ...interval, text: z.string() }).strict().refine(range)),
  annotations: z.array(z.object({ ...interval, text: z.string(), x: percent, y: percent,
    color: z.string().regex(/^#[a-f0-9]{6}$/i), size: z.number().finite().positive(),
  }).strict().refine(range)),
}).strict().refine(timeline => timeline.segments.every(s => !s.source || Object.hasOwn(timeline.sources ?? {}, s.source)),
  '剪辑片段引用的视频不存在')

export type VideoTimeline = z.infer<typeof videoTimelineSchema>

export function readVideoTimeline(value: string | null | undefined): VideoTimeline | undefined {
  if (!value) return
  try { return videoTimelineSchema.safeParse(JSON.parse(value)).data }
  catch { return }
}

export function timelineDuration(timeline: VideoTimeline) {
  return timeline.segments.reduce((duration, s) => duration + (s.end - s.start) / s.rate, 0)
}
