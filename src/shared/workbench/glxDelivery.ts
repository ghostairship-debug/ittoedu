import { z } from 'zod'

// The native picker chooses the destination. Only the project branch accepts
// a passphrase, and null explicitly selects an ordinary, app-wrapped copy.
export const glxDeliveryRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project'), passphrase: z.string().min(1).nullable() }).strict(),
  z.object({
    type: z.literal('reader'),
    profile: z.enum(['safe', 'enhanced']),
    protection: z.object({
      preventCopy: z.boolean().optional(),
      visibleWatermark: z.string().optional(),
      invisibleWatermark: z.string().optional(),
    }).strict().optional(),
  }).strict(),
  z.object({ type: z.literal('original'), sourcePath: z.string().min(1) }).strict(),
])

export type GlxDeliveryRequest = z.infer<typeof glxDeliveryRequestSchema>
