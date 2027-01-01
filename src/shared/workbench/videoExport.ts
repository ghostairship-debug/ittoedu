import { z } from 'zod'
import { htmlDocumentExportSchema } from './htmlDocumentExport'

const dimension = z.number().int().min(2).max(1920)
const videoDimension = dimension.multipleOf(2)
export const videoOptionsSchema = z.strictObject({
  pageId: z.string().min(1).optional(),
  framing: z.enum(['content', 'page']).optional(),
  stageSelector: z.string().trim().min(1).optional(),
  hideSelector: z.string().trim().min(1).optional(),
  width: videoDimension,
  height: videoDimension,
  fps: z.literal([24, 25, 30, 60]),
  duration: z.number().min(0.1).max(3600),
  audio: z.boolean(),
})

export const gifDefaults = { width: 640, height: 360, fps: 12, startTime: 0, loop: true }
const gifFps = z.number().int().min(1).max(50)
export const animationOptionsSchema = videoOptionsSchema.extend({
  width: dimension, height: dimension,
  fps: z.union([gifFps, z.literal(60)]),
  startTime: z.number().min(0).max(3600).optional(),
  loop: z.boolean().optional(),
})
export const videoFormats = ['mp4', 'webm', 'playback-html', 'gif'] as const
export type VideoFormat = typeof videoFormats[number]
export type PlayerCheck = { screenToggle: boolean; seek: boolean; controlsVisibility: boolean }
export const videoExportSchema = htmlDocumentExportSchema.omit({ type: true, readerProfile: true }).extend({
  requestId: z.string().min(1).max(128),
  format: z.enum(videoFormats),
  alsoPlayback: z.boolean().optional(),
  replaceSound: z.boolean().optional(),
  // Only the manual export dialog offers automatic audio. An audio request
  // from a delivery plan still requires an actual track.
  autoAudio: z.boolean().optional(),
  mode: z.enum(['frames', 'realtime']),
  ...animationOptionsSchema.shape,
}).superRefine((input, ctx) => {
  if (input.replaceSound && (input.format !== 'mp4' || input.mode !== 'frames' || !input.audio || input.alsoPlayback))
    ctx.addIssue({ code: 'custom', message: '只换声音需要单独导出有声 MP4。' })
  if (input.alsoPlayback && (input.format !== 'mp4' || input.mode !== 'frames'))
    ctx.addIssue({ code: 'custom', message: '同时导出纯播放 HTML 需要逐帧导出 MP4。' })
  if (input.format === 'playback-html' && input.mode !== 'frames')
    ctx.addIssue({ code: 'custom', message: '独立播放页仅支持逐帧播放。' })
  if (input.format === 'gif') {
    if (input.mode !== 'frames' || input.audio) ctx.addIssue({ code: 'custom', message: 'GIF 仅支持逐帧渲染，无声。' })
    if (input.fps > 50) ctx.addIssue({ code: 'custom', message: 'GIF 帧率应为 1 到 50。' })
  } else {
    if (input.startTime !== undefined || input.loop !== undefined)
      ctx.addIssue({ code: 'custom', message: '仅 GIF 支持起始时间和循环设置。' })
    if (!videoOptionsSchema.shape.fps.safeParse(input.fps).success || input.width % 2 || input.height % 2)
      ctx.addIssue({ code: 'custom', message: '视频宽高应为偶数，帧率请选择 24、25、30 或 60。' })
  }
})
export type VideoExportRequest = z.infer<typeof videoExportSchema>
export type VideoExportResult = {
  path: string
  warning?: string
  playback?: { status: 'written'; path: string; warning?: string } | { status: 'cancelled' } | { status: 'failed'; reason: string }
}
// A workspace reference for delivery tools only. Renderer requests use a native file picker.
export const pictureFrom = z.string().trim().min(1).optional()
  .describe('沿用画面时给工作区原 MP4，相同规格。默认保留全部画面换声。')
export const keepUntil = z.number().positive().optional().describe('用户明确保留片头、只改后段时，给 pictureFrom 和保留至第几秒。')
export type VideoOptions = z.infer<typeof animationOptionsSchema> & { pictureFrom?: string; keepUntil?: number }
export type VideoExportProgress = { requestId: string; progress: number; message: string; written?: Pick<VideoExportResult, 'path' | 'warning'> }
