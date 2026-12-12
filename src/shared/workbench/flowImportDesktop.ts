import { z } from 'zod'
import { fileArtifactBindingSchema, type FileArtifactBinding } from './mediaFiles'
import { saveDirectoryContextSchema, type SaveDirectoryContext } from './desktop'
import type { NativeTableCellStyle } from '../contracts/native-v1/types'
import type { DocumentBlock } from '../document/content'
import type { ComponentAsset } from '../contracts/component-platform'

export type FlowImportHandler = (directory?: SaveDirectoryContext, sourceEntryId?: string, wordDraft?: FileArtifactBinding) => void | Promise<void>
export const flowImportRequestSchema = z.object({
  directory: saveDirectoryContextSchema.optional(),
  sourceEntryId: z.string().min(1).optional(),
  wordDraft: fileArtifactBindingSchema.optional(),
}).strict().refine(input => !input.wordDraft || !input.directory && !input.sourceEntryId, '一次只能选择一个导入来源')
// Layout belongs to the native table. Flow's text projection carries content and stable row/column IDs.
export interface FlowImportedTableLayout {
  widths: Record<string, number>
  heights: Record<string, number>
  cells: Record<string, Record<string, NativeTableCellStyle>>
}
export interface FlowImportResult {
  tableLayouts?: Record<string, FlowImportedTableLayout>
  name: string
  surfaceTitle?: string
  blocks: DocumentBlock[]
  assets: { asset: ComponentAsset; bytes: Uint8Array }[]
  issues: string[]
}
export interface FlowImportDesktopAPI {
  read(input?: z.infer<typeof flowImportRequestSchema>): Promise<FlowImportResult | null>
}
