import { reviewClockSteps, videoFrameCount } from './videoClock'

type Span = { start: number; end?: number }

// Select on the same grid as reviewClockSteps and the encoder. Across a cut
// the first or last tick can be the *only* visible part of a short gesture.
// Spend the thumbnail budget at both edges before filling in longer spans.
export function movieReviewTimes(selected: readonly number[], windows: readonly Span[],
  timing?: { duration: number; fps?: number }) {
  const fps = timing ? timing.fps ?? 30 : 25
  const last = timing ? videoFrameCount(timing.duration, fps) - 1 : Infinity
  const ticks = new Set<number>()
  const put = (...values: number[]) => {
    for (const tick of values) if (ticks.size < 12 && Number.isFinite(tick))
      ticks.add(Math.min(last, Math.max(0, tick)))
  }
  const points = selected.filter(t => Number.isFinite(t) && t >= 0 && (!timing || t <= timing.duration))
    .map(t => Math.round(t * fps))
  for (const tick of points) put(tick)
  if (points.length) put(points[0]! - 1, points[0]! + 1)
  const spans = windows.flatMap(({ start, end }) => {
    if (!Number.isFinite(start) || start < 0 || timing && start >= timing.duration) return []
    const a = videoFrameCount(start, fps)
    const b = end !== undefined && Number.isFinite(end) && end > start
      ? Math.min(last, videoFrameCount(end, fps) - 1) : undefined
    return [{ a, b }]
  })
  for (const { a, b } of spans) put(b === undefined ? a : Math.round((a + b) / 2))
  for (const { a, b } of spans) {
    put(a - 1, a, a + 1)
    if (b !== undefined) put(b - 1, b, b + 1)
  }
  const gap = Math.max(1, Math.round(fps / 10))
  for (const { a, b } of spans) {
    // Captions can lead or trail the recording. Include a later context
    // frame as well as the exact boundary, without assuming a fade length.
    if (b !== undefined) put(b + 3 * gap)
    put(a - gap, a + gap)
    if (b !== undefined) put(b - gap, b - a < fps ? b - 2 : b + 2 * gap)
  }
  if (!ticks.size) {
    // Unknown time is explicitly labelled as an overview by the caller.
    if (timing) put(0, ...[.15, .4, .65, .9].map(f => Math.round(last * f)), last)
    else put(0, 1, fps, 2 * fps)
  }
  return [...ticks].sort((a, b) => a - b).map(t => t / fps)
}

// Give one chosen moment a short before/after view on the movie's frame grid.
// Keep the author's own frames in the full-size path, even at a rounded cut.
export function motionReviewTimes(chosen: readonly number[], timing: { duration: number; fps?: number }) {
  const fps = timing.fps ?? 30
  const last = videoFrameCount(timing.duration, fps) - 1
  const ticks = [...reviewClockSteps(chosen, timing, true)].map(step => Math.round(step.seconds * fps))
  const focus = ticks.find(tick => tick > 0 && tick < last) ?? ticks[0]
  if (focus === undefined) return []
  const gap = Math.max(1, Math.round(fps / 10))
  return [Math.max(0, focus - gap), Math.min(last, focus + gap)]
    .filter(tick => !ticks.includes(tick))
    .map(tick => tick / fps)
}
