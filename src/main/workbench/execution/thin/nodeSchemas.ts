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
  range: z.array(z.number().nonnegative()).length(2).optional().describe('起止秒 [start, end]，与 times 二选一。'),
  count: z.int().positive().optional().describe('区间采样数量，默认按时长安排。'),
  region: z.strictObject({ x: z.int().nonnegative(), y: z.int().nonnegative(),
    width: z.int().positive(), height: z.int().positive() }).optional(),
  views: z.array(name).min(1).optional(),
  duration: z.number().positive().optional(), fps: z.number().positive().optional(), includeAudio: z.boolean().optional(),
}).describe('动画选关键秒数 times 或 range，网页选视口或选择器 views。region 按视口像素裁剪，includeAudio 只提供音轨与能量。')
export type AuthorCheck = z.infer<typeof check>
export const produceModeGuide = '代码动画、有声动画、动态漫画、定格或序列帧、视频作品选 animation，即使只保存 HTML 不导出 MP4。普通静态或轻量互动单页选 html，多文件工程选 project，原生 Office 选 office，果铃工程选 glx。'
const produce = z.strictObject({ ...destinations, action: z.enum(['create', 'edit']),
  mode: z.enum(['html', 'project', 'animation', 'office', 'glx']).optional().describe(produceModeGuide),
  workflow: z.enum(['create', 'create_review', 'create_refine']).optional().describe(
    '默认 create 快速交稿。用户明确要求检查成稿画面选 create_review，集中核查一次。仅明确要求反复视觉核查或边做边看才选 create_refine，按需多轮，消耗较高。参考素材和品质要求本身均用默认流程。'),
  rounds: z.int().positive().optional().describe('仅 create_refine 且用户指定观察批数时填上限。'),
  reportOnly: z.boolean().optional().describe('用户只要核查报告、不允许看后修改时设为 true。'),
  save: z.boolean().optional().describe('默认 true 保存本次修改的原稿。用户明确要求先别保存或仅改草稿时设为 false。'),
  needReply: z.boolean().optional(), instruction: name.optional() })
const deliver = z.strictObject({ ...destinations, save: z.boolean().optional() })
const rangeRead = { from: name.optional(), cursor: name.optional(), directory: name.optional(), start: z.int().nonnegative().optional(),
  end: z.int().nonnegative().optional(), find: name.optional() }
const read = z.strictObject({ ...rangeRead, audio: filmQuery.shape.audio.optional(), tracks: filmQuery.shape.tracks })
const changes = z.array(z.strictObject({ old: name, text: z.string() })).min(1)
const done = z.boolean().optional().describe('交稿结束标记，仅在最后一次 write 或 patch 设为 true。')
export const candidatePatch = z.strictObject({ to: name, changes, done })
const patch = candidatePatch.extend({ changes: changes.optional(),
  retry: name.optional().describe('使用本次 patch-mismatch 回执的 retry 更正整组。'),
  omit: z.array(z.int().positive()).min(1).optional().describe('更正时按原项号（从 1 起）依次用 changes 替换，缺项删除。') })
const write = z.strictObject({ to: name, text: z.string(), done })
const observe = check.omit({ views: true }).extend({ from: name.optional(),
  width: z.int().min(160).max(1280).optional(), height: z.int().min(90).max(720).optional() })
const speak = z.strictObject({ lines: z.array(z.strictObject({ to: name, text: name, role: name.optional(),
  voice: name.optional(), language: name.optional(), speed: z.number().optional(), engine: z.enum(['local', 'remote', 'codex']).optional(),
  instructions: name.optional(), durationSeconds: z.number().positive().max(180).optional() })).min(1) })
const wait = z.boolean().optional().describe('需要立即使用结果时传 true，否则可后台生成，交稿时自动等待。')
const sound = z.strictObject({ to: name, wait, kind: z.enum(['music', 'sfx']), prompt: name, durationSeconds: z.number().optional(),
  engine: z.enum(['local', 'codex']).optional() })
const image = z.strictObject({ to: name, wait, prompt: name, references: z.array(name).optional(), size: name.optional(),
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
