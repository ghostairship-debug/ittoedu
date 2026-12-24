import { z } from 'zod'
import { deliveryScopeSchema } from '../../core/v2/glxDeliveryScope'

export const slideMediaExtensions: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'video/mp4': 'mp4',
}

// The native picker chooses the destination. Only the project branch accepts
// a passphrase, and null explicitly selects an ordinary, app-wrapped copy.
export const glxDeliveryRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project'), passphrase: z.string().min(1).nullable() }).strict(),
  z.object({
    type: z.literal('reader'),
    scope: deliveryScopeSchema.optional(),
    profile: z.enum(['safe', 'enhanced']),
    preloadPages: z.boolean().optional(),
    readerProgress: z.boolean().optional(),
    presentation: z.boolean().optional(),
    protection: z.object({
      preventCopy: z.boolean().optional(),
      visibleWatermark: z.string().optional(),
      invisibleWatermark: z.string().optional(),
    }).strict().optional(),
  }).strict(),
  z.object({ type: z.literal('original'), sourcePath: z.string().min(1) }).strict(),
  z.strictObject({
    type: z.literal('print'),
    output: z.enum(['preview', 'pdf', 'print', 'pptx', 'docx']),
    scope: deliveryScopeSchema.optional(),
    cameraId: z.string().min(1).optional(),
    paper: z.enum(['A4', 'A3', 'Letter']),
    landscape: z.boolean(),
    fit: z.enum(['contain', 'cover', 'actual']),
  }),
])

export type GlxDeliveryRequest = z.infer<typeof glxDeliveryRequestSchema>
export type GlxPrintRequest = Extract<GlxDeliveryRequest, { type: 'print' }>
export interface GlxDeliveryReceipt {
  path?: string
  warnings?: string[]
  printed?: boolean
  pageCount?: number
  pdf?: Uint8Array
}
