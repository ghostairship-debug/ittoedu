import { z } from 'zod'

/** Private inputs to the immutable attachment service. The model sees the file operations. */
const identity = { attachmentId: z.uuid() }
const pages = z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).strict()
const representation = z.enum(['auto', 'text', 'image'])
export const materialListSchema = z.object({ attachmentId: z.uuid().optional(), path: z.string().min(1).optional(),
  query: z.string().optional(), pages: pages.optional(), representation: representation.optional(),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(30) }).strict()
  .refine(input => !input.path || !input.attachmentId, '材料路径与 sourceId 不能同时指定')
export const materialReadSchema = z.object({ ...identity, representationId: z.string().min(1).optional(),
  pages: pages.optional(), representation: representation.optional(), cursor: z.string().min(1).optional(),
  offset: z.number().int().nonnegative().default(0), maxChars: z.number().int().min(1).default(6000) }).strict()
const materialReadRequest = materialReadSchema.partial({ attachmentId: true })
  .extend({ path: z.string().min(1).optional() })
  .refine(input => Boolean(input.path) !== Boolean(input.attachmentId), '请指定 path 或 sourceId 其中之一')
  .refine(input => !input.path || !input.cursor && !input.representationId, '续读或读取指定表示时请沿用首次回执的 sourceId')
export const materialFindSchema = z.object({ ...identity, query: z.union([z.string().min(1), z.array(z.string().min(1)).nonempty()]),
  pages: pages.optional(),
  cursor: z.string().min(1).optional(), limit: z.number().int().min(1).max(100).default(20) }).strict()
const materialFindRequest = materialFindSchema.partial({ attachmentId: true }).extend({ path: z.string().min(1).optional() })
  .refine(input => Boolean(input.path) !== Boolean(input.attachmentId), '请指定 path 或 sourceId 其中之一')
  .refine(input => !input.path || !input.cursor, '续查时请沿用首次回执的 sourceId')
export const materialExtractSchema = z.object({ ...identity, pages: pages.optional(), images: z.enum(['auto', 'all']).default('auto') }).strict()
export const materialSchemas = { 'material.list': materialListSchema, 'material.read': materialReadRequest,
  'material.find': materialFindRequest, 'material.extract': materialExtractSchema } as const
export type MaterialToolName = keyof typeof materialSchemas
