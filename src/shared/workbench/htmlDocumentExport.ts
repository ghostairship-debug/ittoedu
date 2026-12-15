import { z } from 'zod'

/** Main resolves the exact current draft and its resources. No input or output paths cross this request. */
export const htmlDocumentExportSchema = z.object({
  type: z.literal('html-document'),
  documentId: z.string().min(1),
  epoch: z.string().min(1),
  revision: z.number().int().nonnegative(),
  bindingVersion: z.number().int().nonnegative().nullable(),
}).strict()
export type HtmlDocumentExportRequest = z.infer<typeof htmlDocumentExportSchema>
