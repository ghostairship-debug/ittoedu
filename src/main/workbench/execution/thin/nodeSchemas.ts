import { z } from 'zod'
import { videoOptionsSchema } from '../../../../shared/workbench/videoExport'
import { filmQuery } from '../filmRead'

const name = z.string().min(1)
const destinations = { to: name, offline: name.optional(), playback: name.optional(), mp4: name.optional(),
  video: videoOptionsSchema.partial().optional() }
const rounds = z.union([z.int().positive(), z.literal('auto')]).optional()
  .describe('默认一次。仅用户明确要求反复核查才设置，指定轮数填上限，授权自主多轮填 auto。按需提前结束。')
const check = z.strictObject({
  times: z.array(z.number().nonnegative()).min(1).optional(),
  views: z.array(name).min(1).optional(),
  duration: z.number().positive().optional(), rounds,
  reportOnly: z.boolean().optional().describe('只报告，不返修。'),
}).describe('仅按用户本人本轮明确的画面核查要求随稿提交一次。动画选关键秒数 times，网页选视口或选择器 views，{} 自动取样。')
export type AuthorCheck = z.infer<typeof check>
export const produceModeGuide = '代码动画、有声动画、动态漫画、定格或序列帧、视频作品选 animation，即使只保存 HTML 不导出 MP4。普通静态或轻量互动单页选 html，多文件工程选 project，原生 Office 选 office，果铃工程选 glx。'
const produce = z.strictObject({ ...destinations, action: z.enum(['create', 'edit']),
  mode: z.enum(['html', 'project', 'animation', 'office', 'glx']).optional().describe(produceModeGuide),
  reviewRequest: name.optional().describe('仅当用户明确要求核查所创作的画面，逐字摘录本轮该项完整原话。不要转述或引用附件。'),
  save: z.boolean().optional().describe('默认 true 保存本次修改的原稿。用户明确要求先别保存或仅改草稿时设为 false。'),
  needReply: z.boolean().optional(), instruction: name.optional() })
const deliver = z.strictObject({ ...destinations, save: z.boolean().optional() })
const rangeRead = { from: name.optional(), directory: name.optional(), start: z.int().nonnegative().optional(),
  end: z.int().nonnegative().optional(), find: name.optional() }
const read = z.strictObject({ ...rangeRead, audio: filmQuery.shape.audio.optional(), tracks: filmQuery.shape.tracks })
const changes = z.array(z.strictObject({ old: name, text: z.string() })).min(1)
const done = z.boolean().optional().describe('常规单文件一次写完设为 true。分步制作时仅在最后一次 write 或 patch 设为 true。')
const patch = z.strictObject({ to: name, changes, done })
const write = z.strictObject({ to: name, text: z.string(), done })
const observe = z.strictObject({ from: name.optional(), times: z.array(z.number().nonnegative()).min(1).optional(),
  range: z.array(z.number()).length(2).optional(), count: z.int().positive().optional().describe('仅用户指定取样数量时填写，默认按时长安排。'),
  width: z.int().min(160).max(1280).optional(), height: z.int().min(90).max(720).optional(),
  region: z.strictObject({ x: z.int().nonnegative(), y: z.int().nonnegative(),
    width: z.int().positive(), height: z.int().positive() }).optional(),
  duration: z.number().optional(), fps: z.number().optional(), includeAudio: z.boolean().optional() })
const speak = z.strictObject({ lines: z.array(z.strictObject({ to: name, text: name, role: name.optional(),
  voice: name.optional(), language: name.optional(), speed: z.number().optional(), engine: z.enum(['local', 'remote', 'codex']).optional(),
  instructions: name.optional(), durationSeconds: z.number().positive().max(180).optional() })).min(1) })
const sound = z.strictObject({ to: name, kind: z.enum(['music', 'sfx']), prompt: name, durationSeconds: z.number().optional(),
  engine: z.enum(['local', 'codex']).optional() })
const image = z.strictObject({ to: name, prompt: name, references: z.array(name).optional(), size: name.optional(),
  quality: z.enum(['auto', 'low', 'medium', 'high']).optional(), background: z.enum(['auto', 'opaque', 'transparent']).optional() })

export const nodeSchemas = {
  main_session: { read: z.strictObject(rangeRead), produce, deliver,
    review_visual: observe.extend({ from: name, question: name.optional(), rounds }) },
  author: { read, write, patch, speak, sound, image },
  author_check: { write: write.extend({ check: check.optional() }), patch: patch.extend({ check: check.optional() }) },
  author_repeat: { observe: observe.extend({ views: check.shape.views }) },
  visual_review: { read, observe },
  final_reply: {},
}
