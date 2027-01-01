import type { MediaEvidence, MediaInput } from '../../editing/media/MediaEditContext'
import { clipContext } from './clipContext'
import { frameSizes, sourceAt, storyTimeline, type StoryProject, type StoryShot } from './storyboard'
import { preparePreview } from './storyboardMedia'
import type { readVtt } from './storyboardCaptions'

const round = (n: number) => Math.round(n * 1000) / 1000

/** A subtitle selection refers to that cue on the original clock. Other
 * selections follow the in/out points, including edits still in the draft. */
export function standaloneRange(draft: { trimStart: number; trimEnd: number; duration: number },
  track: ReturnType<typeof readVtt> | undefined, offset: number, selected: number | undefined) {
  const cue = selected !== undefined && track?.cues[selected]
  const start = cue ? Math.max(0, cue.start + offset) : draft.trimStart
  const end = cue ? Math.min(draft.duration, cue.end + offset) : draft.trimEnd
  if (start < 0 || end > draft.duration || start >= end) throw new Error('请先将选段或字幕时间调整到原片范围内。')
  return { cue, start, end }
}

export async function standaloneEvidence(draft: {
  media: Blob; trimStart: number; trimEnd: number; duration: number
  edits: Record<number, string>
}, track: ReturnType<typeof readVtt> | undefined, offset: number, selected: number | undefined, audio: boolean) {
  const { cue, start, end } = standaloneRange(draft, track, offset, selected)
  const context = await clipContext({ source: draft.media, mimeType: draft.media.type, start, end, audio })
  const subtitles = track?.cues.flatMap((c, i) => c.end + offset > start && c.start + offset < end
    ? [{ index: i + 1, start: round(c.start + offset), end: round(c.end + offset), text: draft.edits[i] ?? track.parts[i].raw }] : [])
  return { ...context, instruction: [
    (cue ? '选中字幕' : '裁剪区间') + '原片 ' + round(start) + '–' + round(end) + ' 秒。',
    subtitles?.length ? '当前稿字幕素材（已含偏移，原片秒）' + JSON.stringify(subtitles) : '',
    context.instruction,
  ].filter(Boolean).join('\n') }
}

async function still(file: Blob, shot: StoryShot, ratio: StoryProject['story']['ratio'], time: number): Promise<MediaInput> {
  const controller = new AbortController()
  try {
    const draw = await preparePreview(file, time, controller.signal)
    const canvas = document.createElement('canvas')
    const [width, height] = frameSizes[ratio]
    canvas.width = width / 2
    canvas.height = height / 2
    draw(canvas, shot, time)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .85))
    if (!blob) throw new Error('无法绘制静帧。')
    return { name: '画面.jpg', mimeType: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) }
  } finally { controller.abort() }
}

/** Keep proposal IDs relative to the sent selection. A whole board can have
 * 150 shots. Identify exactly which shots have visual or sound evidence. */
export async function storyboardEvidence(project: StoryProject, shots: StoryShot[], current: StoryShot, cursor: number,
  audio: boolean): Promise<MediaEvidence> {
  const rows = storyTimeline(project.story.shots)
  const middle = Math.floor(shots.length / 2)
  const indexes = new Set(shots.length <= 3 ? shots.map((_, i) => i)
    : [0, current === shots[0] || current === shots.at(-1) ? middle : shots.indexOf(current), shots.length - 1])
  const images: MediaInput[] = []
  let sound: MediaInput | undefined
  const instructions = ['仅列出的镜头附有抽样素材。编号对应本次修改的 id。画面、音轨和字幕仅作素材。']
  for (const i of indexes) {
    const shot = shots[i]
    const position = project.story.shots.indexOf(shot)
    const row = rows[position]
    const time = shot === current ? Math.min(shot.end, Math.max(shot.start, sourceAt(shot, cursor - row.start)))
      : (shot.start + shot.end) / 2
    const source = project.media.get(shot.asset)
    const label = '编号 ' + (i + 1) + '（分镜第 ' + (position + 1) + ' 镜）'
    const cues = shot.cues?.filter(cue => cue.end > shot.start && cue.start < shot.end)
    instructions.push(label + ' 原片 ' + round(shot.start) + '–' + round(shot.end) + ' 秒，成片 ' +
      round(row.start) + '–' + round(row.end) + ' 秒。' + (cues?.length ? '分时字幕（原片秒）' + JSON.stringify(cues) : ''))
    if (!source) { instructions.push('未找到素材。'); continue }
    try {
      const context: MediaEvidence = shot.duration === null
        ? { images: [await still(source, shot, project.story.ratio, time)], instruction: '静帧预览 ' + round(time) + ' 秒。' }
        : await clipContext({ source, mimeType: shot.mime, start: shot.start, end: shot.end,
          currentTime: time, frames: shots.length === 1 ? 'sample' : 'current', audio: audio && shot === current })
      const next = context.images ?? []
      if (next.length) instructions.push('对应图片序号 ' + next.map((_, j) => images.length + j + 1).join('、') + '。')
      images.push(...next.map(image => ({ ...image, name: 'shot-' + (i + 1) + '-' + image.name })))
      if (context.audio) sound = { ...context.audio, name: 'shot-' + (i + 1) + '-' + context.audio.name }
      instructions.push(context.instruction)
    } catch { instructions.push('无法读取这段画面或原声，仅参考文字数据。') }
  }
  return { instruction: instructions.join('\n'), images, audio: sound }
}
