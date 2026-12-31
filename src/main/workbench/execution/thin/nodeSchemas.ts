import { z } from 'zod'
import { videoOptionsSchema } from '../../../../shared/workbench/videoExport'
import { filmQuery } from '../filmRead'

const name = z.string().min(1)
const destinations = { to: name, offline: name.optional(), playback: name.optional(), mp4: name.optional(),
  video: videoOptionsSchema.partial().optional() }
const produce = z.strictObject({ ...destinations, action: z.enum(['create', 'edit']),
  mode: z.enum(['html', 'project', 'animation']).optional(), needReply: z.boolean().optional(), instruction: name.optional() })
const deliver = z.strictObject({ ...destinations, save: z.boolean().optional() })
const rangeRead = { from: name.optional(), directory: name.optional(), start: z.int().nonnegative().optional(),
  end: z.int().nonnegative().optional(), find: name.optional() }
const read = z.strictObject({ ...rangeRead, audio: filmQuery.shape.audio.optional(), tracks: filmQuery.shape.tracks })
const changes = z.array(z.strictObject({ old: name, text: z.string() })).min(1)
const done = z.boolean().optional().describe('仅作品已完成时设为 true，默认继续创作。')
const patch = z.strictObject({ to: name, changes, done })
const mainPatch = z.strictObject({ to: name, changes: changes.optional(), text: z.string().optional() })
const write = z.strictObject({ to: name, text: z.string(), done })
const observe = z.strictObject({ from: name.optional(), times: z.array(z.number()).optional(),
  range: z.array(z.number()).length(2).optional(), count: z.int().optional(),
  width: z.int().optional(), height: z.int().optional(), duration: z.number().optional(), fps: z.number().optional(),
  region: z.strictObject({ x: z.int(), y: z.int(), width: z.int(), height: z.int() }), includeAudio: z.boolean().optional() })
  .partial({ region: true })
const speak = z.strictObject({ lines: z.array(z.strictObject({ to: name, text: name, role: name.optional(),
  voice: name.optional(), language: name.optional(), speed: z.number().optional(), engine: z.enum(['local', 'remote']).optional(),
  instructions: name.optional() })).min(1) })
const sound = z.strictObject({ to: name, kind: z.enum(['music', 'sfx']), prompt: name, durationSeconds: z.number().optional() })
const image = z.strictObject({ to: name, prompt: name, references: z.array(name).optional(), size: name.optional(),
  quality: z.enum(['auto', 'low', 'medium', 'high']).optional(), background: z.enum(['auto', 'opaque', 'transparent']).optional() })

export const nodeSchemas = {
  main_session: { read: z.strictObject(rangeRead), patch: mainPatch, produce, deliver },
  author: { read, write, patch, observe, speak, sound, image },
  final_reply: {},
}
