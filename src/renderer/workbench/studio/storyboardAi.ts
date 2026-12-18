import { z } from 'zod'
import { maxRate, minRate, minSeconds, shotSchema, shotSeconds, sourceAt, storyTime, storyTimeline, type StoryShot } from './storyboard'
import type { StudioChange } from './StudioObjectAi'

const ms = (seconds: number) => Math.round(seconds * 1000)
const length = (shot: StoryShot) => ms(shotSeconds(shot))
const outPoint = (shot: StoryShot, millis: number) => Number(sourceAt(shot, millis / 1000).toFixed(9))
function retime(shot: StoryShot, patch: StudioChange['patch']) {
  const next = { ...shot, start: Number(patch.start ?? shot.start) }
  if (patch.rate !== undefined) {
    const rate = Number(patch.rate)
    if (shot.duration === null || !(rate >= minRate && rate <= maxRate)) throw new Error('视频倍速超出可用范围。')
    next.rate = rate
  }
  return next
}
const min = ms(minSeconds)
const duration = z.number().min(minSeconds)
const clipIntent = z.object({ seconds: duration }).strict()

export function resolveClip(shot: StoryShot, changes: StudioChange[], intent: unknown) {
  if (intent === undefined) return changes
  const result = clipIntent.safeParse(intent)
  if (!result.success) throw new Error('请指定有效的镜头时长（秒）。')
  const patch = changes[0]?.patch ?? {}
  const end = outPoint(retime(shot, patch), ms(result.data.seconds))
  if (end > (shot.duration ?? 3600)) throw new Error('指定时长超过了该镜头从入点起的可用范围。')
  if (patch.end !== undefined && patch.end !== end) throw new Error('指定时长与出点不一致。')
  return [{ id: shot.id, patch: { ...patch, end } }]
}

const timelineIntent = z.object({
  order: z.array(z.number().int().positive()).optional(),
  totalSeconds: z.union([duration, z.literal('keep')]).optional(),
  weights: z.array(z.number().positive()).optional(),
}).strict()

export const timelineHint = '只有镜头名称和文字数据，无画面。caption 最多 300 字，fit 用 contain 或 cover，视频可改 muted、原片入点 start。'
  + `rate 为播放倍速（${minRate} 至 ${maxRate}），单改倍速保留原片区间。seconds 是变速后时长，原片出点为 start + seconds × rate。`
  + '用 intent.order 提供全部原编号的新顺序，勿修改 position。intent.totalSeconds 设总秒数或 "keep" 保持原总时长。'
  + '软件按当前镜头时长比例分配，也可用 intent.weights 指定按原编号排列的相对节奏权重（默认保留总时长）。'
  + '仅需固定某镜头时长时用 patch.seconds。每镜至少 0.1 秒，原片出点不能超过 sourceSeconds，静帧最多 3600 秒。'

export function timelineItem(shot: StoryShot, index: number) {
  const { id, start, duration: sourceSeconds, caption, fit, muted } = shot
  const values = { position: index + 1, seconds: length(shot) / 1000, caption, fit }
  return { id, label: `镜头 ${index + 1} · ${shot.name}`, sourceSeconds,
    values: sourceSeconds === null ? values : { ...values, start, rate: shot.rate ?? 1, muted } }
}

type Interval = { weight: number; max: number; time: number }

/** Proportional times under source limits. Redistribute any surplus/deficit
 * before assigning whole milliseconds so rounding never drifts across shots. */
function distribute(free: Interval[], remaining: number) {
  if (remaining < free.length * min || remaining > free.reduce((sum, x) => sum + x.max, 0))
    throw new Error('无法达到目标总时长。请核对固定镜头时长、原片剩余时间和每镜至少 0.1 秒的限制。')
  while (free.length) {
    const weight = free.reduce((sum, x) => sum + x.weight, 0)
    if (!Number.isFinite(weight)) throw new Error('镜头权重过大。')
    for (const x of free) x.time = Math.min(x.max, Math.max(min, x.weight / weight * remaining))
    const difference = remaining - free.reduce((sum, x) => sum + x.time, 0)
    if (Math.abs(difference) < 0.00001) {
      free.sort((a, b) => b.time % 1 - a.time % 1)
      for (const x of free) { x.time = Math.floor(x.time); remaining -= x.time }
      for (const x of free) if (remaining && x.time < x.max) { x.time++; remaining-- }
      return
    }
    // Only pin the limiting side. The other side may move back into range.
    free = free.filter(x => {
      if (x.time !== (difference > 0 ? x.max : min)) return true
      remaining -= x.time
      return false
    })
  }
}

export function resolveTimeline(shots: StoryShot[], changes: StudioChange[], intent: unknown) {
  const plan = timelineIntent.safeParse(intent === undefined ? {} : intent)
  if (!plan.success) throw new Error('请核对镜头顺序、目标总秒数与节奏权重。')
  const { order, totalSeconds, weights } = plan.data
  if (order && (order.length !== shots.length || new Set(order).size !== order.length || order.some(n => n > shots.length)))
    throw new Error('重排时每个原镜头编号必须出现一次。')
  if (weights && weights.length !== shots.length) throw new Error('请按原顺序给出每个镜头的相对权重。')
  const patches = new Map(changes.map(({ id, patch }) => [id, patch]))
  const intervals = shots.map((shot, i) => {
    const patch = { ...patches.get(shot.id) }
    if ('position' in patch && patch.position !== i + 1) throw new Error('请通过 order 指定完整镜头顺序。')
    if (order) patch.position = order.indexOf(i + 1) + 1
    const next = retime(shot, patch)
    const { start } = next
    const max = Math.floor(((shot.duration ?? 3600) - start) * 1000 / (next.rate ?? 1) + 1e-7)
    const original = length({ ...next, start: shot.start })
    const time = patch.seconds === undefined ? original : ms(Number(patch.seconds))
    if (start < 0 || max < min || time < min || patch.seconds !== undefined && time > max)
      throw new Error(`镜头 ${i + 1} 的入点或指定时长超出可用范围。`)
    return { id: shot.id, patch, time, original, max, weight: weights?.[i] ?? length(shot) }
  })
  if (totalSeconds !== undefined || weights) {
    const target = typeof totalSeconds === 'number' ? ms(totalSeconds) : shots.reduce((sum, shot) => sum + length(shot), 0)
    const fixed = intervals.reduce((sum, x) => sum + (x.patch.seconds !== undefined ? x.time : 0), 0)
    distribute(intervals.filter(x => x.patch.seconds === undefined), target - fixed)
  }
  const result = intervals.map(({ id, patch, time, original }) => {
    if (time !== original || patch.seconds !== undefined) patch.seconds = time / 1000
    return { id, patch }
  })
  applyTimeline(shots, result)
  return result
}

/** The proposal can only change timing, order, captions and presentation.
 * Media, clip identity and source type always come from the existing project. */
export function applyTimeline(shots: StoryShot[], changes: StudioChange[]) {
  const patches = new Map(changes.map(({ id, patch }) => [id, patch]))
  const next: StoryShot[] = []
  shots.forEach((shot, i) => {
    const patch = patches.get(shot.id) ?? {}
    const index = Number(patch.position ?? i + 1) - 1
    if (next[index] || !Number.isInteger(index) || index < 0 || index >= shots.length) throw new Error('镜头顺序无效。')
    const updated = retime(shot, patch)
    const end = patch.seconds === undefined
      ? updated.start === shot.start ? shot.end : Number((updated.start + (shot.end - shot.start)).toFixed(9))
      : outPoint(updated, ms(Number(patch.seconds)))
    const result = shotSchema.safeParse({ ...updated, end, caption: patch.caption ?? shot.caption,
      fit: patch.fit ?? shot.fit, muted: patch.muted ?? shot.muted })
    if (!result.success || end > (shot.duration ?? 3600)) throw new Error(`镜头 ${i + 1} 的时间区间、字幕或适配方式无效。`)
    next[index] = result.data
  })
  return next
}

export function timelineSummary(shots: StoryShot[], changes: StudioChange[]) {
  const total = (items: StoryShot[]) => storyTime(storyTimeline(items).at(-1)?.end ?? 0)
  const next = applyTimeline(shots, changes)
  const limits = changes.some(({ patch }) => 'seconds' in patch || 'start' in patch)
    ? next.flatMap((shot, i) => shot.duration !== null && shot.duration === shot.end ? [i + 1] : []) : []
  return `总时长　${total(shots)} → ${total(next)}` + (limits.length ? `。调整后的第 ${limits.join('、')} 镜已到原片末尾。` : '')
}
