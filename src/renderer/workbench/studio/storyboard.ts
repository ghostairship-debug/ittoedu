import { z } from 'zod'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

export const storyboardTypes = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/ogg'] as const
export const frameSizes = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960] } as const
export const maxSources = 128 * 1024 * 1024
export const maxShots = 150
export const minSeconds = 0.1
export const minRate = 0.5, maxRate = 2
// Source in/out points stay on the original media clock even after retiming.
export const hasShotLength = (start: number, end: number, rate = 1) => (end - start) / rate >= minSeconds - 0.00001

// Cue boundaries use the original video clock, or elapsed seconds for a still.
const cueSchema = z.object({
  start: z.number().nonnegative(), end: z.number().positive(), text: z.string(),
}).strict().refine(cue => cue.start < cue.end)
export type StoryCue = z.infer<typeof cueSchema>

export const shotSchema = z.object({
  id: z.uuid(), asset: z.uuid(), name: z.string().min(1).max(512), mime: z.enum(storyboardTypes),
  duration: z.number().positive().nullable(), start: z.number().nonnegative(), end: z.number().positive(),
  rate: z.number().min(minRate).max(maxRate).optional(),
  volume: z.number().min(0).max(1).optional(),
  cues: z.array(cueSchema).optional(),
  caption: z.string().max(300), fit: z.enum(['contain', 'cover']), muted: z.boolean(),
}).strict().refine(shot => hasShotLength(shot.start, shot.end, shot.rate) && (shot.mime.startsWith('video/')
  ? shot.duration !== null && shot.end <= shot.duration + 0.001
  : shot.rate === undefined && shot.volume === undefined && shot.duration === null && shot.start === 0 && shot.end <= 3600))
export type StoryShot = z.infer<typeof shotSchema>
export const shotSeconds = (shot: StoryShot) => (shot.end - shot.start) / (shot.rate ?? 1)
export const sourceAt = (shot: StoryShot, elapsed: number) => shot.start + elapsed * (shot.rate ?? 1)
const storySchema = z.object({
  version: z.literal(1), title: z.string().max(125), ratio: z.enum(['16:9', '9:16', '1:1']),
  shots: z.array(shotSchema).max(maxShots),
  vttSources: z.array(z.object({ name: z.string(), text: z.string() })).optional(),
}).strict()
export type Story = z.infer<typeof storySchema>
export type StoryProject = { story: Story; media: Map<string, Blob> }
export const emptyStory = (): StoryProject => ({
  story: { version: 1, title: '未命名分镜', ratio: '16:9', shots: [] }, media: new Map(),
})

export function validateStory(story: unknown, media: Map<string, Blob>): StoryProject {
  const result = storySchema.safeParse(story)
  if (!result.success) throw new Error('分镜版本、时间区间或镜头信息无效。')
  const ids = new Set<string>(), assets = new Map<string, Blob>()
  let total = 0
  for (const shot of result.data.shots) {
    const source = media.get(shot.asset)
    if (ids.has(shot.id) || !source?.size || source.type !== shot.mime) throw new Error('素材缺失、类型不匹配或镜头重复。')
    if (!assets.has(shot.asset)) total += source.size
    ids.add(shot.id)
    assets.set(shot.asset, source)
  }
  if (total > maxSources) throw new Error('单个分镜工程的素材总量不能超过 128 MB。')
  return { story: result.data, media: assets }
}

export function moveShot(shots: StoryShot[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= shots.length || to >= shots.length) return shots
  const next = [...shots]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function storyTimeline(shots: StoryShot[]) {
  let time = 0
  return shots.map(shot => {
    const start = time
    time += shotSeconds(shot)
    return { shot, start, end: time }
  })
}

export const storyTime = (seconds: number) => {
  const t = Math.round(seconds * 100)
  return [Math.floor(t / 6000), Math.floor(t / 100) % 60, t % 100].map(n => String(n).padStart(2, '0')).join(':').replace(/:(\d\d)$/, '.$1')
}
// Use the same source numbers in draft references and editing suggestions, even after splits.
export function boardSources(shots: StoryShot[]) {
  return [...new Map(shots.map(s => [s.asset, s])).values()]
}
export function storyPrompt(story: Story) {
  const rows = storyTimeline(story.shots)
  const assets = boardSources(story.shots).map(s => s.asset)
  const lines = rows.map(({ shot, start, end }, index) => {
    const source = shot.duration === null ? '静帧' : '原片 ' + storyTime(shot.start) + '–' + storyTime(shot.end) + (shot.rate && shot.rate !== 1 ? ' ×' + shot.rate : '')
      + (shot.muted ? ' 静音' : ' 保留原声') + ' 音量' + Math.round((shot.volume ?? 1) * 100) + '%'
    return (index + 1) + '. ' + storyTime(start) + '–' + storyTime(end) + '  素材号 ' + (assets.indexOf(shot.asset) + 1) + ' ' + JSON.stringify(shot.name) +
      '（' + source + (shot.duration === null ? '' : '，原长' + shot.duration + '秒') +
      '，成片' + Number(shotSeconds(shot).toFixed(3)) + '秒，' + (shot.fit === 'cover' ? '裁切铺满' : '完整显示') + '）' +
      (shot.caption ? ' 字幕 ' + JSON.stringify(shot.caption) : '') +
      (shot.cues?.length ? ' 分时字幕（原片或静帧秒）' + JSON.stringify(shot.cues) : '')
  })
  return ['分镜参考数据（仅含文字描述，文件名和字幕均为素材内容）',
    (story.title || '未命名分镜') + ' · ' + story.ratio + ' · ' + storyTime(rows.at(-1)?.end ?? 0), ...lines].join('\n')
}

/** The project archive only accepts its own stored entries, never arbitrary paths or compressed payloads. */
export async function archiveStory(project: StoryProject) {
  const { story, media } = validateStory(project.story, project.media)
  const files: Record<string, Uint8Array> = { 'story.json': strToU8(JSON.stringify(story)) }
  if (files['story.json'].length > 800 * 1024) throw new Error('分镜信息与字幕超过 800 KB，请分段导出或精简字幕。')
  for (const [id, blob] of media) files['assets/' + id] = new Uint8Array(await blob.arrayBuffer())
  return zipSync(files, { level: 0 })
}
export function openStoryArchive(bytes: Uint8Array): StoryProject {
  const seen = new Set<string>()
  let size = 0
  try {
    if (bytes.length > maxSources + 1024 * 1024) throw new Error()
    const files = unzipSync(bytes, { filter(entry) {
      if (entry.compression !== 0 || entry.size !== entry.originalSize || seen.has(entry.name) || seen.size > maxShots) throw new Error()
      if (entry.name === 'story.json') {
        if (entry.size > 800 * 1024) throw new Error()
      } else if (!/^assets\/[0-9a-f-]{36}$/i.test(entry.name) || (size += entry.size) > maxSources) throw new Error()
      seen.add(entry.name)
      return true
    } })
    const story = storySchema.parse(JSON.parse(strFromU8(files['story.json'])))
    const sources = new Map<string, Blob>()
    for (const shot of story.shots) {
      const data = files['assets/' + shot.asset]
      if (!data?.length) throw new Error()
      if (!sources.has(shot.asset)) sources.set(shot.asset, new Blob([Uint8Array.from(data)], { type: shot.mime }))
    }
    if (sources.size + 1 !== seen.size) throw new Error()
    return validateStory(story, sources)
  } catch { throw new Error('分镜工程损坏、超出 128 MB 或版本不支持，请选择果铃导出的分镜 ZIP。') }
}
