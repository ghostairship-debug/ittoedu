import { z } from 'zod'
import { documentRelativePathSchema } from '../document/resources'
import { officeFieldRecoveryChoiceSchema, type OfficeFieldRecovery } from './officeFieldRecovery'
import { fileArtifactBindingSchema, type FileArtifactBinding } from './mediaFiles'
import { officeExcelLocationSchema, officeExcelRangeSourceSchema, officeExcelSourceSchema, officeFieldSourceSchema, officeTableTargetSchema,
  officeWordSourceSchema, type OfficeFieldInspection, type OfficeRangeCell, type OfficeWordSource } from './officeFields'
import { parseXlsxSelectionRange } from './xlsxSelection'

const id = z.string().min(1)
const sourcePath = z.union([officeExcelSourceSchema.shape.path, officeWordSourceSchema.shape.path])
const baseline = { path: documentRelativePathSchema.refine(path => /\.pptx$/i.test(path)),
  commit: officeWordSourceSchema.shape.commit }
const tableRange = {
  target: officeTableTargetSchema,
  source: officeExcelRangeSourceSchema.refine(source => {
    try { parseXlsxSelectionRange(source.range); return true } catch { return false }
  }, '请输入一个连续的 Excel 区域，如 A1:C3。'),
}
export type OfficeRangeSource = z.infer<typeof officeExcelRangeSourceSchema>
export const workspaceOfficeLinksRequestSchema = z.strictObject({
  type: z.literal('workspace-office-links'),
  workspaceId: id,
  binding: fileArtifactBindingSchema,
  request: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('inspect') }),
    z.strictObject({ action: z.literal('compare'), ...baseline }),
    z.strictObject({ action: z.literal('recover'), ...baseline, version: id, choices: z.array(officeFieldRecoveryChoiceSchema).min(1) }),
    officeExcelLocationSchema.safeExtend({ action: z.literal('sheet'), sheet: id.optional(), commit: officeExcelSourceSchema.shape.commit }),
    z.strictObject({ action: z.literal('word'), path: officeWordSourceSchema.shape.path, commit: officeWordSourceSchema.shape.commit }),
    z.strictObject({ action: z.literal('previewRange'), ...tableRange }),
    z.strictObject({ action: z.literal('bindRange'), ...tableRange, version: id }),
    z.strictObject({ action: z.literal('bind'), paragraphId: id, start: z.number().int().nonnegative(), text: z.string().min(1), source: officeFieldSourceSchema, sourceVersion: id.optional() }),
    z.strictObject({ action: z.literal('relink'), id, source: officeFieldSourceSchema, sourceVersion: id.optional() }),
    z.strictObject({ action: z.literal('relocate'), from: sourcePath, to: sourcePath, fieldIds: z.array(id).min(1) }),
    z.strictObject({ action: z.literal('mode'), id, mode: z.enum(['live', 'manual']) }),
    z.strictObject({ action: z.literal('unlink'), id }),
    z.strictObject({ action: z.literal('unlinkMany'), fieldIds: z.array(id).min(1) }),
    z.strictObject({ action: z.literal('refresh'), id: id.optional(), fieldIds: z.array(id).optional(), liveOnly: z.boolean().optional(), changedPaths: z.array(z.string()).optional(),
      checkOnly: z.boolean().optional(), observed: z.record(id, z.string()).optional(), review: z.array(id).optional() }),
  ]),
})

export type WorkspaceOfficeLinksRequest = z.infer<typeof workspaceOfficeLinksRequestSchema>
export interface WordSourceItem { target: OfficeWordSource['target']; label: string; value: string }
export function wordTargetKey(target: OfficeWordSource['target']) {
  if (target.kind === 'title') return 'title'
  return target.kind === 'field' ? 'field:' + target.id : 'paragraph:' + target.paraId.toUpperCase()
}

export interface WorkspaceOfficeLinksResponse {
  binding: FileArtifactBinding
  inspection: OfficeFieldInspection
  changed: boolean
  conflicts: string[]
  notices: string[]
  /** The saved XLSX or DOCX shown in the source picker. Pinned sources use their commit. */
  sourceVersion?: string
  /** Source revisions observed in this draft session, keyed by field id. */
  observed?: Record<string, string>
  /** Reopened fields with a different or unavailable reading await explicit adoption. */
  review?: string[]
  recovery?: OfficeFieldRecovery & { version: string }
  range?: { version: string; cells: OfficeRangeCell[] }
  word?: WordSourceItem[]
  workbook?: {
    sheets: string[]
    sheet: string
    cells: Array<{ cell: string; value: string }>
  }
}
