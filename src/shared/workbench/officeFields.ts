import { z } from 'zod'
import { documentRelativePathSchema } from '../document/resources'
import type { OfficeFieldRecoveryChoice } from './officeFieldRecovery'
import { position } from './xlsxCoordinates'
import { normalizeWorkspacePath } from '../workspaceIdentity'
import { embeddedWorkbookOriginSchema, type EmbeddedWorkbookOrigin } from './workbookStructureSchema'

const version = {
  mode: z.enum(['live', 'manual', 'pinned']),
  commit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
}
const validVersion = (source: { mode: string; commit?: string }) => (source.mode === 'pinned') === !!source.commit
const versionNotice = '固定版本需指定提交，实时或手动关联请使用当前文件。'

type BookLocation = { path: string; embedded?: EmbeddedWorkbookOrigin }
export function officeWorkbookKey(source: BookLocation) {
  const path = normalizeWorkspacePath(source.path)
  return source.embedded ? JSON.stringify([path, source.embedded.projectId, source.embedded.assetId]) : path
}
export const validOfficeWorkbook = (source: BookLocation) => /\.glx$/i.test(source.path) === !!source.embedded
export const officeWorkbookNotice = '请选择一个 Excel 文件或指定 GLX 中的一本工作簿。'
export const officeExcelLocationSchema = z.strictObject({
  path: documentRelativePathSchema.refine(path => /\.(xlsx|glx)$/i.test(path), officeWorkbookNotice),
  embedded: embeddedWorkbookOriginSchema.optional(),
}).refine(validOfficeWorkbook, officeWorkbookNotice)
const sheet = z.string().min(1)
const cell = z.string().trim().toUpperCase().refine(cell => !!position(cell), '请输入单个单元格地址')
// Embedded books use a move index, standalone books use a saved version.
const anchor = z.strictObject({ sheet, cell, from: z.union([z.number().int().nonnegative(), z.string().min(1)]), prefix: z.string().optional() })

/** Existing workbook references have no discriminator. Preserve their wire and OOXML form. */
export const officeExcelSourceSchema = z.strictObject({
  ...officeExcelLocationSchema.shape, sheet, cell, anchor: anchor.optional(),
  ...version,
}).refine(validVersion, versionNotice).refine(validOfficeWorkbook, officeWorkbookNotice)
export type OfficeExcelSource = z.infer<typeof officeExcelSourceSchema>
export type OfficeExcelCell = Pick<OfficeExcelSource, 'sheet' | 'cell' | 'anchor'>

export const officeExcelRangeSourceSchema = z.strictObject({
  ...officeExcelLocationSchema.shape, sheet,
  range: z.string().trim().toUpperCase().min(1),
  ...version,
}).refine(validVersion, versionNotice).refine(validOfficeWorkbook, officeWorkbookNotice)

/** Table and grid coordinates match the zero-based selection of each editor. */
const index = z.number().int().nonnegative()
export const officeTableTargetSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('docx'), table: index, row: index, column: index }),
  z.strictObject({ format: z.literal('pptx'), part: z.string().min(1), shapeId: z.string().min(1), row: index, column: index }),
])
export type OfficeTableTarget = z.infer<typeof officeTableTargetSchema>
export type OfficeRangeReading = { cell: string; value?: string; reason?: string }
export type OfficeRangeCell = OfficeRangeReading & { row: number; column: number; before: string; fieldId?: string }

export const wordTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('title') }),
  z.strictObject({ kind: z.literal('paragraph'), paraId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('field'), id: z.string().min(1) }),
])
export const officeWordSourceSchema = z.strictObject({
  kind: z.literal('docx'),
  path: documentRelativePathSchema.refine(path => /\.docx$/i.test(path), '请选择工作空间内的 Word 文档'),
  target: wordTargetSchema,
  ...version,
}).refine(validVersion, versionNotice)
export type OfficeWordSource = z.infer<typeof officeWordSourceSchema>
export const officeFieldSourceSchema = z.union([officeExcelSourceSchema, officeWordSourceSchema])
export type OfficeFieldSource = z.infer<typeof officeFieldSourceSchema>

export function isWordSource(source: OfficeFieldSource): source is OfficeWordSource {
  return 'kind' in source && source.kind === 'docx'
}

export function wordSourceLabel(target: OfficeWordSource['target']) {
  if (target.kind === 'field') return '关联字段所在段落'
  return target.kind === 'title' ? '文档主标题' : '段落 ' + target.paraId.slice(-8)
}

export function officeSourceLabel(source: OfficeFieldSource): string {
  return isWordSource(source) ? wordSourceLabel(source.target)
    : (source.embedded ? source.embedded.name + ' · ' : '') + source.sheet + '!' + source.cell
}

/** Selection offsets use the same UTF-16 coordinates as browser text selections.
 * A paragraph id belongs to the current inspection. A field id follows its text. */
export interface OfficeFieldParagraph {
  id: string
  label: string
  text: string
  paragraph: number
  slide?: number
  shapeId?: string
  shapeName?: string
  /** DrawingML physical grid coordinates. Only the top-left cell owns merged text. */
  tableCell?: { row: number; column: number; continuation?: boolean }
}
export interface OfficeField {
  id: string
  /** Current inspection coordinates. The id follows the text across edits. */
  tableCell?: { row: number; column: number }
  /** A copied marker can be operated on locally but cannot identify a source for a different document. */
  duplicateId?: boolean
  paragraphId: string
  start: number
  source: OfficeFieldSource
  adoptedVersion?: string
  value: string
  lastValue: string
  conflict: boolean
}
export interface OfficeFieldInspection {
  format: 'docx' | 'pptx'
  paragraphs: OfficeFieldParagraph[]
  fields: OfficeField[]
}

export type OfficeFieldEdit =
  | { type: 'bind'; paragraphId: string; start: number; text: string; source: OfficeFieldSource; value: string; adoptedVersion?: string }
  | { type: 'bindRange'; target: OfficeTableTarget; source: Omit<OfficeExcelSource, 'cell' | 'anchor'>; rows: OfficeRangeReading[][];
      anchors?: Record<string, NonNullable<OfficeExcelSource['anchor']>>; adoptedVersion: string; preview: boolean }
  | { type: 'unlink'; id: string }
  | { type: 'unlinkMany'; fieldIds: string[] }
  | { type: 'mode'; id: string; mode: 'live' | 'manual'; value?: string; adoptedVersion?: string; cell?: OfficeExcelCell }
  | { type: 'relink'; id: string; source: OfficeFieldSource; value: string; adoptedVersion?: string }
  | { type: 'relocate'; from: string; to: string; fieldIds: string[] }
  | { type: 'recover'; baseline: Uint8Array; choices: OfficeFieldRecoveryChoice[] }
  | { type: 'refresh'; values: Record<string, string>; adoptedVersions?: Record<string, string>; cells?: Record<string, OfficeExcelCell> }
