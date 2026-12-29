import { videoTimelineSchema, type VideoTimeline } from '../../../shared/html/videoTimeline'
import { z } from 'zod'

type Segment = VideoTimeline['segments'][number]
const index = z.number().int().nonnegative()
const patch = z.object(videoTimelineSchema.shape.segments.element.shape).omit({ source: true }).partial().strict()
export const videoSegmentActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('patch'), index, patch }),
  z.strictObject({ type: z.literal('split'), at: z.number().positive() }),
  z.strictObject({ type: z.literal('move'), index, to: index }),
  z.strictObject({ type: z.enum(['delete', 'duplicate']), index }),
])
type Range = { start: number; end: number }
export type VideoRow = Range & { index: number; segment: Segment }
export type VideoSegmentEdit =
  | { type: 'split'; at: number }
  | { type: 'patch'; index: number; patch: Partial<Segment> }
  | { type: 'move'; index: number; to: number }
  | { type: 'duplicate' | 'delete'; index: number }
  | { type: 'append'; id: string; source: NonNullable<VideoTimeline['sources']>[string] }

export const minClip = 0.1 // source seconds
const epsilon = 1e-8

export function videoRows({ segments }: VideoTimeline): VideoRow[] {
  let end = 0
  return segments.map((segment, index) => {
    const start = end
    end += (segment.end - segment.start) / segment.rate
    return { start, end, index, segment }
  })
}

// Each output row knows its previous occurrence. Two cuts of the same
// footage may carry different captions even when their in/out points match.
function remap<T extends Range>(cues: T[], from: VideoRow[], to: VideoRow[]): T[] {
  const result: T[] = []
  for (const cue of cues) {
    let last: T | undefined
    for (const row of to) {
      const old = from[row.index]
      if (cue.start >= old.end || cue.end <= old.start) continue
      const source = (time: number) => old.segment.start + (time - old.start) * old.segment.rate
      const first = Math.max(old.segment.start, row.segment.start, source(cue.start))
      const final = Math.min(old.segment.end, row.segment.end, source(cue.end))
      if (final - first <= epsilon) continue
      const project = (time: number) => row.start + (time - row.segment.start) / row.segment.rate
      const start = project(first), end = project(final)
      // Avoid creating an extra subtitle boundary where one cue crossed a cut.
      // Copies of a clip remain independently editable.
      if (last && Math.abs(last.end - start) < epsilon && from[row.index - 1] !== old) last.end = end
      else {
        last = { ...cue, start, end }
        result.push(last)
      }
    }
  }
  return result.sort((a, b) => a.start - b.start)
}

export function editSegments(timeline: VideoTimeline, command: VideoSegmentEdit): VideoTimeline {
  if (command.type === 'append') {
    const { id, source } = command
    if (!id || Object.hasOwn(timeline.sources ?? {}, id) ||
      !videoTimelineSchema.shape.sources.unwrap().valueType.safeParse(source).success) return timeline
    const segment = { source: id, start: 0, end: source.duration, rate: 1, muted: false, volume: 1 }
    return { ...timeline, sources: { ...timeline.sources, [id]: source }, segments: [...timeline.segments, segment] }
  }

  const rows = videoRows(timeline)
  if (command.type === 'split') {
    const row = rows.find(r => r.start < command.at && command.at < r.end)
    if (!row) return timeline
    const { segment, index } = row
    const at = segment.start + (command.at - row.start) * segment.rate
    if (at - segment.start < minClip - epsilon || segment.end - at < minClip - epsilon) return timeline
    const segments = [...timeline.segments]
    segments.splice(index, 1, { ...segment, end: at }, { ...segment, start: at })
    return { ...timeline, segments }
  }

  const { index } = command
  const segment = timeline.segments[index]
  if (!segment) return timeline
  let changed: Segment | undefined
  if (command.type === 'patch') {
    const next = { ...segment, ...command.patch }
    if (!videoTimelineSchema.shape.segments.element.safeParse(next).success || next.source !== segment.source) return timeline
    const trimmed = next.start !== segment.start || next.end !== segment.end
    if (trimmed && (next.end - next.start < minClip - epsilon ||
      next.source && next.end > timeline.sources![next.source].duration + epsilon)) return timeline
    if (!trimmed && next.rate === segment.rate && next.volume === segment.volume && next.muted === segment.muted) return timeline
    changed = next
  } else if (command.type === 'delete') {
    if (rows.length === 1) return timeline
    rows.splice(index, 1)
  } else if (command.type === 'move') {
    if (!rows[command.to] || command.to === index) return timeline
    rows.splice(command.to, 0, ...rows.splice(index, 1))
  } else {
    rows.splice(index + 1, 0, rows[index])
  }

  const segments = rows.map(row => row.segment)
  if (changed) segments[index] = changed
  if (command.type === 'duplicate') segments[index + 1] = { ...segment }
  const next = { ...timeline, segments }
  if (command.type === 'delete' && segment.source && !segments.some(s => s.source === segment.source)) {
    next.sources = { ...timeline.sources }
    delete next.sources[segment.source]
    if (!Object.keys(next.sources).length) delete next.sources
  }
  if (changed && changed.start === segment.start && changed.end === segment.end && changed.rate === segment.rate) return next
  const output = videoRows(next)
  return { ...next, captions: remap(timeline.captions, rows, output), annotations: remap(timeline.annotations, rows, output) }
}
