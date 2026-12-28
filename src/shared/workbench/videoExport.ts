import { z } from 'zod'
import { htmlDocumentExportSchema } from './htmlDocumentExport'

const dimension = z.number().int().min(2).max(1920).multipleOf(2)
export const videoExportSchema = htmlDocumentExportSchema.omit({ type: true, readerProfile: true }).extend({
  requestId: z.string().min(1).max(128),
  pageId: z.string().min(1).optional(),
  format: z.enum(['mp4', 'webm']),
  mode: z.enum(['frames', 'realtime']),
  width: dimension,
  height: dimension,
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
  duration: z.number().min(0.1).max(3600),
  audio: z.boolean(),
})
export type VideoExportRequest = z.infer<typeof videoExportSchema>
export type VideoExportProgress = { requestId: string; progress: number; message: string }
