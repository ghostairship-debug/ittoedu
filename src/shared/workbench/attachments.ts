import { z } from 'zod'
import { SUPPORTED_AUDIO_MIME_TYPES, SUPPORTED_VIDEO_MIME_TYPES } from '../constants'
import { visualRegionSchema } from './visualRegion'
import { pictureLayersSchema } from '../html/pictureLayers'
import type { ModelChatMessage, ModelSelection, ModelToolDefinition } from './modelProvider'
import type { ToolTarget } from './tools'
import type { MaterialExtraction, PdfMaterialPage, PdfMaterialSummary } from '../materialExtraction'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const nonnegative = z.number().int().nonnegative()
export const attachmentBlobRefSchema = z.object({ digest, byteLength: nonnegative }).strict()
export type AttachmentBlobRef = z.infer<typeof attachmentBlobRefSchema>
export const attachmentSourceSchema = z.object({
  kind: z.enum(['paste', 'drop', 'file', 'workspace']), authorizationId: z.string().min(1).optional(),
  pathHint: z.string().optional(), readOnly: z.literal(true),
}).strict()
export const attachmentProvenanceSchema = z.object({
  originalDigest: digest, originalByteLength: nonnegative, producer: z.enum(['original-v1', 'utf8-v1', 'sharp-verified-v1', 'pdfjs-v1', 'office-xml-v1', 'pptx-render-v1']),
  complete: z.boolean(), downsampled: z.boolean(),
  locator: z.object({ part: z.string(), page: z.number().int().positive().optional(), paragraph: z.number().int().positive().optional() }).strict().optional(),
  range: z.object({ unit: z.enum(['characters', 'pages']), from: nonnegative, to: nonnegative, total: nonnegative }).strict().optional(),
}).strict()
export type AttachmentProvenance = z.infer<typeof attachmentProvenanceSchema>
const representation = { id: z.string().min(1), mediaType: z.string().min(1), blobRef: attachmentBlobRefSchema, provenance: attachmentProvenanceSchema }
export const attachmentRepresentationSchema = z.discriminatedUnion('kind', [
  z.object({ ...representation, kind: z.literal('file') }).strict(),
  z.object({ ...representation, kind: z.literal('image'), width: z.number().int().positive(), height: z.number().int().positive(),
    /** Original stationary pixels. Absent on older snapshots and animated images. */
    alphaBounds: z.union([z.literal('opaque'), z.literal('empty'),
      z.object({ x: nonnegative, y: nonnegative, width: nonnegative, height: nonnegative }).strict()]).optional(),
  }).strict(),
  z.object({ ...representation, kind: z.literal('text'), characters: nonnegative }).strict(),
])
export const attachmentSnapshotSchema = z.object({
  schemaVersion: z.literal(1), id: z.uuid(), name: z.string().min(1), capturedAt: nonnegative,
  derivedFrom: z.uuid().optional(),
  state: z.literal('added'), source: attachmentSourceSchema, mediaType: z.string().min(1), byteLength: nonnegative,
  digest, blobRef: attachmentBlobRefSchema, representations: z.array(attachmentRepresentationSchema),
  coverage: z.object({ format: z.enum(['pdf', 'docx', 'pptx', 'xlsx']), imageMode: z.enum(['auto', 'all']).optional(), complete: z.boolean(), totalPages: z.number().int().positive().optional(), selectedPages: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).strict().optional() }).strict().optional(),
  gaps: z.array(z.object({ code: z.enum(['extraction-unavailable', 'extraction-gap', 'scanned-page', 'unsupported-image']), message: z.string().min(1), locator: z.object({ part: z.string(), page: z.number().int().positive().optional(), paragraph: z.number().int().positive().optional() }).strict().optional(), resolutionRepresentationId: z.string().optional() }).strict()),
}).strict()
export type AttachmentSnapshot = z.infer<typeof attachmentSnapshotSchema>
export type AttachmentRepresentation = z.infer<typeof attachmentRepresentationSchema>
const playableTypes = new Set<string>([...SUPPORTED_AUDIO_MIME_TYPES, ...SUPPORTED_VIDEO_MIME_TYPES])
export const attachmentMediaType = (mime?: string) => mime && playableTypes.has(mime) ? mime : undefined
export function originalMedia(snapshot: AttachmentSnapshot) {
  const file = snapshot.representations[0]
  return file?.kind === 'file' && attachmentMediaType(file.mediaType) ? file : undefined
}

const imageReference = { attachmentId: z.uuid(), representationId: z.string().min(1) }
/** Source seconds, with omitted endpoints at the media boundaries. Only inline delivery requests analysis. */
export const mediaClipSchema = z.object({
  start: z.number().nonnegative().optional(), end: z.number().optional(), audio: z.boolean().optional(),
}).strict().refine(({ start, end }) => end === undefined || end > (start ?? 0), '结束时间须晚于开始时间')
export type MediaClip = z.infer<typeof mediaClipSchema>
export const inputAttachmentReferenceSchema = z.object({
  ...imageReference, role: z.enum(['reference', 'target']).optional(), delivery: z.enum(['source', 'inline']).optional(),
  mediaClip: mediaClipSchema.optional(),
  region: visualRegionSchema.optional(),
  // Local editing source for this reference. Only the outer, composited picture and region label go to the model.
  drawing: z.object({ ...imageReference, layers: pictureLayersSchema }).strict().optional(),
}).strict()
export type InputAttachmentReference = z.infer<typeof inputAttachmentReferenceSchema>
// One historical picture can be cited twice, and updating a citation may replace its image.
export function inputAttachmentIdentity(ref: InputAttachmentReference) {
  return ref.region?.id ? 'region:' + ref.region.id : `${ref.attachmentId}:${ref.representationId}`
}
export interface AttachmentReader {
  readSnapshot?(attachmentId: string): Promise<AttachmentSnapshot>
  officePreview?(source: AttachmentSnapshot, signal?: AbortSignal): Promise<string>
  readRepresentation(attachmentId: string, representationId: string, preparedSnapshot?: AttachmentSnapshot): Promise<{ snapshot: AttachmentSnapshot; representation: AttachmentRepresentation; bytes: Uint8Array }>
}
export interface InputContextProvenance {
  kind: 'history' | 'document' | 'selection' | 'runtime'
  id: string
  /** Exact additional history message sources advertised by the main-process index. */
  historySourceIds?: readonly string[]
  documentId?: string
  revision?: number
  range?: { from: number; to: number }
}
/** Frozen by the input owner from actual user actions. Paths and attachment roles never grant write authority. */
export interface InputContext {
  id: string
  capturedAt: number
  instruction: string
  context: readonly { message: ModelChatMessage; provenance: InputContextProvenance }[]
  attachments: readonly InputAttachmentReference[]
  writeScope?: readonly { documentId: string; targets: readonly ToolTarget[] }[]
}
export interface PayloadManifest {
  schemaVersion: 1
  inputContextId: string
  scope: 'initial-payload'
  laterDynamicReads: 'separately-recorded'
  provider: { connectionId: string; revision: number; provider: string; model: string; authKind: string; billingKind: string }
  selectionSource?: { role: 'conversation' | 'vision'; reason: string; profileRevision?: number }
  payloadDigest: string
  totals: { serializedBytes: number; originalBytes: number; representationBytes: number; imageBytes: number; textCharacters: number; base64Characters: number }
  userMessageIndex?: number
  userText: { messageIndex: number; characters: number; digest: string } | null
  automaticContext: { messageIndex: number; provenance: InputContextProvenance; digest: string; serializedBytes: number }[]
  regionAttachmentCount?: number
  retainedAttachments?: string[]
  explicitAttachments: { messageIndex: number; contentIndex: number; contentDigest?: string; attachmentId: string; representationId: string; name: string; role?: 'reference' | 'target'; delivery?: 'source' | 'inline'; previewCharacters?: number; originalDigest: string; representationDigest: string; mediaType: string; provenance: AttachmentProvenance }[]
  tools: { name: string; digest: string }[]
  delivery: { status: 'prepared' } | { status: 'sent'; requestId: string; acceptedAt: number }
  readStatus: 'unknown'
}
export interface CompiledPayload { messages: ModelChatMessage[]; tools: ModelToolDefinition[]; serialized: string; manifest: PayloadManifest }
export interface PayloadSerializerInput { selection: ModelSelection; messages: readonly ModelChatMessage[]; tools: readonly ModelToolDefinition[] }

export interface AttachmentPageRange { from: number; to: number }
export interface AttachmentExtractionInput { bytes: Uint8Array; filename: string; pages?: AttachmentPageRange; maxPages?: number; fromPage?: number; images?: 'auto' | 'all' }
export interface AttachmentExtractionResult {
  material: MaterialExtraction
  totalPages?: number
  selectedPages?: AttachmentPageRange
  pageImages: { assetId: string; width: number; height: number; downsampled: boolean }[]
}
export interface AttachmentExtractor {
  extract(input: AttachmentExtractionInput, options?: { signal?: AbortSignal }): Promise<AttachmentExtractionResult>
}

/** Private extraction-host job protocol; existing complete extraction API stays unchanged. */
export interface AttachmentExtractionJobInput extends AttachmentExtractionInput { streamPdfPages?: true }
export type AttachmentExtractionJobResult = AttachmentExtractionResult | PdfMaterialSummary
export interface AttachmentExtractionJobOptions {
  onProgress?: (page: number, total: number) => void
  onPage?: (page: PdfMaterialPage) => Promise<void>
}
export interface PdfPageSinkOptions extends AttachmentExtractionJobOptions { signal?: AbortSignal; onPage: (page: PdfMaterialPage) => Promise<void> }
export interface StreamingAttachmentExtractor extends AttachmentExtractor {
  streamPdfPages(input: AttachmentExtractionInput, options: PdfPageSinkOptions): Promise<PdfMaterialSummary>
}
