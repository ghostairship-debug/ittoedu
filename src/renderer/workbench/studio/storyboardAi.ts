import { z } from 'zod'
import { boardEditingPrompt } from '../../../shared/workbench/storyboardChat'
import { boardSources, frameSizes, maxRate, minRate, minSeconds, shotSchema, shotSeconds, sourceAt, storyTime, storyTimeline, type Story, type StoryShot } from './storyboard'
import type { ProposalTarget, StudioChange } from './studioProposal'

const ms = (seconds: number) => Math.round(seconds * 1000)
const length = (shot: StoryShot) => ms(shotSeconds(shot))
const outPoint = (shot: StoryShot, millis: number) => Number(sourceAt(shot, millis / 1000).toFixed(9))
function retime(shot: StoryShot, patch: StudioChange['patch'], sources?: StoryShot[]) {
  const next = { ...shot, start: Number(patch.start ?? shot.start) }
  if (patch.source !== undefined) {
    const n = patch.source
    const source = typeof n === 'number' && Number.isInteger(n) && sources?.[n - 1]
    if (!source || (source.duration === null) !== (shot.duration === null))
      throw new Error('请从当前分镜中选择同类型的素材号，视频换视频，静帧换静帧。')
    const { asset, name, mime, duration } = source
    Object.assign(next, { asset, name, mime, duration })
    // Cues are stored on the original source clock. Move them with the clip
    // when its content is replaced, leaving ordinary trims on their own clock.
    if (asset !== shot.asset && shot.cues && next.start !== shot.start) {
      const offset = next.start - shot.start
      next.cues = shot.cues.flatMap(cue => cue.end + offset > 0
        ? [{ ...cue, start: Math.max(0, cue.start + offset), end: cue.end + offset }] : [])
    }
  }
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

export const timelineHint = 'caption 最多 300 字，fit 用 contain 或 cover，视频可改音量 volume（0 至 1）、静音 muted、原片入点 start。'
  + `rate 为播放倍速（${minRate} 至 ${maxRate}），单改倍速保留原片区间。seconds 是变速后时长，原片出点为 start + seconds × rate。`
  + '用 intent.order 提供全部原编号的新顺序，勿修改 position。intent.totalSeconds 设总秒数或 "keep" 保持原总时长。'
  + '软件按当前镜头时长比例分配，也可用 intent.weights 指定按原编号排列的相对节奏权重（默认保留总时长）。'
  + '仅需固定某镜头时长时用 patch.seconds。每镜至少 0.1 秒，原片出点不能超过 sourceSeconds，静帧最多 3600 秒。'

export function timelineItem(shot: StoryShot, index: number) {
  const { id, start, duration: sourceSeconds, caption, fit, muted } = shot
  const values = { position: index + 1, seconds: length(shot) / 1000, caption, fit }
  return { id, label: `镜头 ${index + 1} · ${shot.name}`, sourceSeconds,
    values: sourceSeconds === null ? values : { ...values, start, rate: shot.rate ?? 1, volume: shot.volume ?? 1, muted } }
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

export function resolveTimeline(shots: StoryShot[], changes: StudioChange[], intent: unknown, align?: z.infer<typeof alignment>[]) {
  const plan = timelineIntent.safeParse(intent === undefined ? {} : intent)
  if (!plan.success) throw new Error('请核对镜头顺序、目标总秒数与节奏权重。')
  const { order, totalSeconds, weights } = plan.data
  if (order && (order.length !== shots.length || new Set(order).size !== order.length || order.some(n => n > shots.length)))
    throw new Error('重排时每个原镜头编号必须出现一次。')
  if (weights && weights.length !== shots.length) throw new Error('请按原顺序给出每个镜头的相对权重。')
  const sources = boardSources(shots)
  const patches = new Map(changes.map(({ id, patch }) => [id, patch]))
  const intervals = shots.map((shot, i) => {
    const patch = { ...patches.get(shot.id) }
    if ('position' in patch && patch.position !== i + 1) throw new Error('请通过 order 指定完整镜头顺序。')
    if (order) patch.position = order.indexOf(i + 1) + 1
    const next = retime(shot, patch, sources)
    const { start } = next
    const max = Math.floor(((next.duration ?? 3600) - start) * 1000 / (next.rate ?? 1) + 1e-7)
    const original = length({ ...next, start: shot.start })
    const time = patch.seconds === undefined ? original : ms(Number(patch.seconds))
    const unchanged = patch.seconds === undefined
      ? (next.rate ?? 1) === (shot.rate ?? 1) && start + (shot.end - shot.start) <= (next.duration ?? 3600) + 1e-9
      : patch.seconds === length(shot) / 1000
    const pendingTrim = patch.seconds === undefined && align?.some(point => point.trim === i + 1)
    if (start < 0 || max < min || time < min && !pendingTrim || patch.seconds !== undefined && !unchanged && time > max)
      throw new Error(`镜头 ${i + 1} 的入点或指定时长超出可用范围。`)
    return { id: shot.id, patch, time, original, max, unchanged, weight: weights?.[i] ?? length(shot) }
  })
  if (!align && (weights || totalSeconds !== undefined && !(totalSeconds === 'keep' && intervals.every(x => x.unchanged)))) {
    const target = typeof totalSeconds === 'number' ? ms(totalSeconds) : shots.reduce((sum, shot) => sum + length(shot), 0)
    const fixed = intervals.reduce((sum, x) => sum + (x.patch.seconds !== undefined ? x.time : 0), 0)
    distribute(intervals.filter(x => x.patch.seconds === undefined), target - fixed)
  }
  const result = intervals.map(({ id, patch, time, original }) => {
    if (time !== original || patch.seconds !== undefined) patch.seconds = time / 1000
    return { id, patch }
  })
  if (align) alignTimeline(shots, result, align, totalSeconds)
  else applyTimeline(shots, result)
  return result
}

/** Media and clip identity always come from the existing project. */
export function applyTimeline(shots: StoryShot[], changes: StudioChange[]) {
  const sources = boardSources(shots)
  const patches = new Map(changes.map(({ id, patch }) => [id, patch]))
  const next: StoryShot[] = []
  shots.forEach((shot, i) => {
    const patch = patches.get(shot.id) ?? {}
    const index = Number(patch.position ?? i + 1) - 1
    if (next[index] || !Number.isInteger(index) || index < 0 || index >= shots.length) throw new Error('镜头顺序无效。')
    const updated = retime(shot, patch, sources)
    // A displayed 2.667 s may be 4/1.5 s in the source. Keeping it must
    // preserve the original clock, including fractions of a millisecond.
    const locked = patch.seconds === length(shot) / 1000
    const end = patch.seconds === undefined || locked && (updated.rate ?? 1) === (shot.rate ?? 1)
      ? updated.start === shot.start ? shot.end : Number((updated.start + (shot.end - shot.start)).toFixed(9))
      : outPoint(updated, locked ? shotSeconds(shot) * 1000 : ms(Number(patch.seconds)))
    const result = shotSchema.safeParse({ ...updated, end, caption: patch.caption ?? shot.caption,
      ...(patch.volume !== undefined && { volume: patch.volume }),
      fit: patch.fit ?? shot.fit, muted: patch.muted ?? shot.muted })
    if (!result.success || end > (updated.duration ?? 3600)) throw new Error(`镜头 ${i + 1} 的时间区间、字幕或适配方式无效。`)
    next[index] = result.data
  })
  return next
}

export function timelineSummary(shots: StoryShot[], changes: StudioChange[]) {
  const total = (items: StoryShot[]) => storyTime(storyTimeline(items).at(-1)?.end ?? 0)
  const next = applyTimeline(shots, changes)
  const limits = changes.some(({ patch }) => 'seconds' in patch || 'start' in patch)
    ? next.flatMap((shot, i) => shot.duration !== null && shot.duration === shot.end ? [i + 1] : []) : []
  const swaps = next.flatMap((s, i) => shots.find(old => old.id === s.id)?.asset !== s.asset
    ? [`第 ${i + 1} 镜改用「${s.name}」`] : [])
  return [`总时长　${total(shots)} → ${total(next)}`, ...swaps].join('。') + (limits.length ? `。调整后的第 ${limits.join('、')} 镜已到原片末尾。` : '')
}

const frame = 'story:frame'
const shotNumber = z.int().positive()
const alignment = z.object({
  before: shotNumber.optional(), at: duration,
  trim: z.union([shotNumber, z.tuple([shotNumber]).transform(([id]) => id)]),
}).strict()
const boardIntent = timelineIntent.extend({
  ratio: z.enum(Object.keys(frameSizes) as Story['ratio'][]).optional(),
  keep: z.union([z.literal('all'), z.array(z.int().positive())]).optional(),
  beats: z.array(z.number().positive()).optional(),
  align: z.array(alignment).min(1).optional(),
})

/** Resolve absolute cut times in the new playback order, after rate and source
 * changes. Each boundary has exactly one adjustable out-point in its segment. */
function alignTimeline(shots: StoryShot[], edits: StudioChange[], anchors: z.infer<typeof alignment>[], total?: number | 'keep') {
  // A moved in-point can no longer accommodate the old clip length. For the
  // variable spans we only need identity and placement until the out-point exists.
  const trims = new Set(anchors.map(a => shots[a.trim - 1]?.id))
  const ordered = applyTimeline(shots, edits.map(edit => trims.has(edit.id)
    ? { id: edit.id, patch: edit.patch.position === undefined ? {} : { position: edit.patch.position } } : edit))
  const index = (n: number) => ordered.findIndex(s => s.id === shots[n - 1]?.id)
  const points = anchors.map(({ before, at, trim }) => ({
    boundary: before === undefined ? shots.length : index(before), at, adjust: index(trim),
  })).sort((a, b) => a.boundary - b.boundary)
  let from = 0, elapsed = 0
  for (const { boundary, at, adjust } of points) {
    if (adjust < from || adjust >= boundary)
      throw new Error('要调整出点的镜头须位于上一对齐点和当前对齐点之间。')
    const fixed = ordered.slice(from, boundary).reduce((sum, s, i) => sum + (from + i === adjust ? 0 : shotSeconds(s)), 0)
    const seconds = ms(at - elapsed - fixed) / 1000
    const shot = ordered[adjust]
    const edit = edits.find(e => e.id === shot.id)!
    if (edit.patch.seconds !== undefined && ms(Number(edit.patch.seconds)) !== ms(seconds))
      throw new Error('固定时长与指定对齐时刻不一致。')
    edit.patch.seconds = seconds
    elapsed += fixed + (seconds === length(shot) / 1000 ? shotSeconds(shot) : seconds)
    from = boundary
  }
  const timeline = storyTimeline(applyTimeline(shots, edits))
  if (points.some(({ boundary, at }) => ms(timeline[boundary - 1].end) !== ms(at)))
    throw new Error('无法在原片范围内对齐指定时刻。')
  const end = total === 'keep' ? storyTimeline(shots).at(-1)?.end : total
  if (end !== undefined && ms(end) !== ms(timeline.at(-1)!.end))
    throw new Error('对齐后的片长与要求不一致，请指定用于收尾的镜头。')
}

/** The model sees stable one-based positions and source facts. Media handles,
 * internal ids, proposal validation and the actual timeline stay local. */
export function boardRequest(story: Story, instruction: string) {
  return boardEditingPrompt(boardFacts(story), instruction, singleShot(story))
}

export function singleShot(story: Story): 'still' | 'video' | undefined {
  return story.shots.length === 1 ? story.shots[0].duration === null ? 'still' : 'video' : undefined
}

export function boardFacts(story: Story, discussion = false) {
  if (story.shots.length === 1) {
    const s = story.shots[0]
    return JSON.stringify({ name: s.name, sourceSeconds: s.duration, ...timelineItem(s, 0).values, end: s.end, ratio: story.ratio,
      ...(discussion ? { title: story.title, cues: s.cues } : {}) })
  }
  const sources = boardSources(story.shots)
  const keys = sources.map(s => s.asset)
  const rows = story.shots.map((s, i) => [i + 1, keys.indexOf(s.asset) + 1, s.start, s.end, s.rate ?? 1,
    length(s) / 1000, s.fit, s.muted, s.caption, s.duration === null ? null : s.volume ?? 1, ...(discussion && s.cues?.length ? [s.cues] : [])])
  return '素材从1起，含名称和原长(null为静帧)。镜号、素材号、入点、出点、倍速、成片秒数、适配、静音、字幕、音量'
    + (discussion && story.shots.some(s => s.cues?.length) ? '、可选分时字幕（原片或静帧秒）' : '') + '\n'
    + JSON.stringify({ title: discussion ? story.title : undefined, ratio: story.ratio, sources: sources.map(s => [s.name, s.duration]), rows })
}

export function storyboardProposal(story: Story, scope: string): ProposalTarget {
  const shots = story.shots
  const assets = boardSources(shots).map(s => s.asset)
  const items = shots.map((s, i) => {
    const item = timelineItem(s, i)
    return { ...item, values: { ...item.values, source: assets.indexOf(s.asset) + 1 } }
  })
  return {
    // A numbered replacement must never bind to a different source after reordering.
    scope: scope + ':' + assets.join(','), items: [...items, { id: frame, label: '整条分镜', values: { ratio: story.ratio } }],
    resolve(changes, intent, notice) {
      if (typeof intent === 'string' && changes.length) {
        notice?.('只应用下方列出的修改。以下文字说明未转为操作：' + intent)
        intent = undefined
      }
      const parsed = boardIntent.safeParse(intent ?? {})
      if (!parsed.success) throw new Error('请核对画幅、镜头顺序、时长和节奏。')
      const { ratio, keep, beats, align, ...plan } = parsed.data
      if (changes.some(c => c.id === frame)) throw new Error('请通过整条分镜的 ratio 设置画幅。')
      const patches = new Map(changes.map(c => [c.id, c.patch]))
      const locked = new Set(keep === 'all' ? shots.map((_, i) => i + 1) : keep ?? [])
      for (const n of locked) {
        const shot = shots[n - 1]
        if (!shot) throw new Error('要锁定的镜头不在分镜中。')
        const patch = patches.get(shot.id) ?? {}
        const seconds = length(shot) / 1000
        if (patch.seconds !== undefined && patch.seconds !== seconds) throw new Error('不能同时锁定和更改同一镜头时长。')
        patches.set(shot.id, { ...patch, seconds })
      }
      const specified = new Map<string, number>()
      if (beats) {
        if (plan.weights) throw new Error('请只指定一组节奏。')
        const order = plan.order ?? shots.map((_, i) => i + 1)
        const unlocked = order.filter(n => shots[n - 1] && !locked.has(n))
        const free = unlocked.filter(n => patches.get(shots[n - 1].id)?.seconds === undefined)
        // A complete ratio may also include its calculated seconds. Run the
        // same allocator once, then compare those redundant values at edit precision.
        const timed = beats.length === unlocked.length ? unlocked : free
        if (timed.length !== beats.length) throw new Error('请按新顺序为未固定时长的每个镜头提供节奏。')
        plan.weights = shots.map(() => 1)
        timed.forEach((n, i) => {
          plan.weights![n - 1] = beats[i]
          const id = shots[n - 1].id
          const { seconds, ...other } = patches.get(id) ?? {}
          if (seconds !== undefined) {
            specified.set(id, ms(Number(seconds)))
            patches.set(id, other)
          }
        })
      }
      if (align && plan.weights) throw new Error('请分别指定对齐时刻与按比例分配时长的修改。')
      const edits = resolveTimeline(shots, Array.from(patches, ([id, patch]) => ({ id, patch })), plan, align)
      if (specified.size && applyTimeline(shots, edits).some(s => specified.has(s.id) && specified.get(s.id) !== length(s)))
        throw new Error('指定时长与节奏分配结果不一致，请核对秒数或只指定比例。')
      if (ratio) edits.push({ id: frame, patch: { ratio } })
      return edits
    },
  }
}

export function applyStoryboard(story: Story, changes: StudioChange[]): Story {
  const ratio = changes.find(c => c.id === frame)?.patch.ratio as Story['ratio'] | undefined
  return { ...story, ratio: ratio ?? story.ratio, shots: applyTimeline(story.shots, changes) }
}
