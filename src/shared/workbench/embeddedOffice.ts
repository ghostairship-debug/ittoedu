import { z } from 'zod'
import type { OfficeDocumentSnapshot } from './officeDocument'
import { officeFieldSourceSchema, officeTableTargetSchema, type OfficeField, type OfficeFieldParagraph, type OfficeFieldSource, type OfficeRangeCell } from './officeFields'
import { officeEditContentSchema, type OfficeContentInspection } from './officeFiles'

const format = z.enum(['docx', 'pptx'])
const bytes = z.custom<Uint8Array>(value => value instanceof Uint8Array)
export type EmbeddedOfficeFormat = z.infer<typeof format>

const fieldId = z.string().min(1)
export const embeddedOfficeFieldEditSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('bind'), id: fieldId, paragraphId: z.string().min(1),
    start: z.number().int().nonnegative(), text: z.string().min(1), value: z.string() }),
  z.strictObject({ type: z.literal('bindRange'), target: officeTableTargetSchema, preview: z.boolean().optional(),
    rows: z.array(z.array(z.strictObject({ cell: z.string().min(1), value: z.string().optional(), reason: z.string().optional() }))) }),
  z.strictObject({ type: z.literal('convert'), id: fieldId, value: z.string() }),
  z.strictObject({ type: z.literal('convertMany'), values: z.record(fieldId, z.string()) }),
  z.strictObject({ type: z.literal('recover'), baseline: bytes }),
  z.strictObject({ type: z.literal('refresh'), values: z.record(fieldId, z.string()) }),
  z.strictObject({ type: z.literal('unlink'), id: fieldId }),
  z.strictObject({ type: z.literal('extract') }),
  z.strictObject({ type: z.literal('externalize'), links: z.record(fieldId,
    z.strictObject({ source: officeFieldSourceSchema, adoptedVersion: z.string().optional() })) }),
])
export type EmbeddedOfficeFieldEdit = z.infer<typeof embeddedOfficeFieldEditSchema>
/** A field with no source points into the GLX asset's officeCells by id. */
export type EmbeddedOfficeField = Omit<OfficeField, 'source'> & { source?: OfficeFieldSource }
export interface EmbeddedOfficeFieldInfo {
  paragraphs: OfficeFieldParagraph[]
  fields: EmbeddedOfficeField[]
  range?: OfficeRangeCell[]
}

/** No path authority. The caller supplies an adopted GLX asset or requests a
 * blank document. PPT's canvas editor can instead submit its full OOXML. */
export const embeddedOfficeRequestSchema = z.strictObject({
  id: z.string().min(1),
  format,
  name: z.string().optional(),
  bytes: bytes.optional(),
  expectedVersion: z.string().min(1).optional(),
  content: officeEditContentSchema.optional(),
  replacement: bytes.optional(),
  mergeOffice: z.strictObject({ base: bytes, version: z.string().min(1), incoming: bytes }).optional(),
  fieldEdit: embeddedOfficeFieldEditSchema.optional(),
})
export type EmbeddedOfficeRequest = z.infer<typeof embeddedOfficeRequestSchema>
export type EmbeddedOfficeSnapshot = OfficeDocumentSnapshot & {
  inspection: Extract<OfficeContentInspection, { format: EmbeddedOfficeFormat }>
  fieldInfo?: EmbeddedOfficeFieldInfo
  /** Keyed by edit step. One-based old paragraph at each new position, zero for a new paragraph. */
  paragraphOrders?: Record<number, number[]>
}
export const extractOfficeRequestSchema = z.strictObject({ format, name: z.string(), bytes })
export type ExtractOfficeRequest = z.infer<typeof extractOfficeRequestSchema>
