import { z } from 'zod'

// Script and literal ordinals are looked up again in the current authorized
// source. A preview never supplies source paths, offsets or replacement code.
const index = z.int().nonnegative()
export const observedTextSchema = z.object({
  writer: index, record: index, field: index,
  invalid: z.boolean().optional(), shared: z.boolean().optional(),
  instance: z.object({ attribute: z.enum(['item','id','data-id','data-key','aria-label']), value: z.string().min(1) }).optional(),
  shadow: z.object({ host: z.string(), run: index }).optional(),
  host: z.string().optional(), attribute: z.string().optional(), item: z.string().optional(), hostIndex: index.optional(),
})
export type ObservedText = z.infer<typeof observedTextSchema>
