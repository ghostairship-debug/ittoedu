import { z } from 'zod'
const handle = z.string().min(1)
export const webReadSchemas = {
  'web.search': z.object({ query: z.string().min(1), limit: z.number().int().min(1).optional(), cursor: handle.optional() }).strict(),
  'web.open': z.object({ url: z.string().min(1).optional(), sourceId: handle.optional(), version: handle.optional(),
    offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).optional() }).strict()
    .refine(input => !!input.url || !!input.sourceId, '须指定 url 或已取得的 sourceId'),
}
