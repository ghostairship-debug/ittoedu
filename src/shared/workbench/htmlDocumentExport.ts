import { z } from 'zod'
import type { DocumentSnapshot, DocumentSnapshotHead } from './document'

export function isHtmlDocument(snapshot: Pick<DocumentSnapshot, 'model' | 'binding'> | Pick<DocumentSnapshotHead, 'kind' | 'binding'>): boolean {
  const { binding } = snapshot
  return ('model' in snapshot ? snapshot.model.kind : snapshot.kind) === 'text' && /\.html?$/i.test(binding.kind === 'file' ? binding.path : binding.suggestedName)
}

/** Main resolves the exact current draft and its resources. No input or output paths cross this request. */
export const htmlDocumentExportSchema = z.object({
  type: z.literal('html-document'),
  documentId: z.string().min(1),
  epoch: z.string().min(1),
  revision: z.number().int().nonnegative(),
  bindingVersion: z.number().int().nonnegative().nullable(),
  readerProfile: z.enum(['safe', 'enhanced', 'uncompressed']).optional(),
}).strict()
export type HtmlDocumentExportRequest = z.infer<typeof htmlDocumentExportSchema>
