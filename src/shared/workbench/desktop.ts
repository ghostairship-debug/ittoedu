import { z } from 'zod'
import type { PortableOfficePreview, PortableOfficeSelection, IndependentCopyReceipt } from './portableOffice'
import type { WorkspaceEmbeddedSource } from './workspaceLinks'
import { ownJsonValueSchema, ownRecordSchema } from '../ownRecordSchema'
import { flowDocumentRecoverySchema } from '../flowDocumentRecovery'
import type { DocumentBinding, DocumentDispatchOptions, DocumentHostEvent, DocumentKind, DocumentModel, DocumentOperation, DocumentOperationResult, DocumentSnapshot, DocumentSnapshotHead } from './document'
export type { DocumentDispatchOptions } from './document'

/** Recovery discovery is metadata. The model and its History are read only by restore. */
export interface DocumentRecoverySummary {
  glx?: boolean
  locked?: boolean
  documentId: string
  epoch: string
  revision: number
  binding: DocumentBinding
  kind: DocumentKind
  name: string
  dirty: boolean
  recoverable: boolean
  rawInputOnly?: boolean
  recoveryUnavailable?: string
}

export interface DocumentFileObservation {
  bindingVersion: number
  version: string | null
  model: DocumentModel | null
  baseSource?: string
  /** An HTML entry keeps its own disk version even when a linked file changes. */
  dependenciesChanged?: boolean
}
export interface ReconcileDocumentFile {
  documentId: string
  epoch: string
  baseRevision: number
  bindingVersion: number
  version: string | null
  choice: 'disk' | 'local'
  source?: string
}

const id = z.string().min(1).max(512)
/** Auxiliary input recovery only. These records never apply a command or enter History. */
export const advancedDraftRecoverySchema = z.object({ kind: z.enum(['source', 'json', 'surface-content']), projectId: id,
  documentId: id, epoch: id, key: z.string().min(1), payload: ownJsonValueSchema }).strict()
export type AdvancedDraftRecovery = z.infer<typeof advancedDraftRecoverySchema>
export const propertyDraftRecoverySchema = z.object({ bindingKey: z.string().min(1), label: z.string(),
  kind: z.enum(['text', 'number', 'range', 'chart', 'structured']), raw: z.string(), baseline: z.string().optional(), composing: z.boolean() }).strict()
export type PropertyDraftRecovery = z.infer<typeof propertyDraftRecoverySchema>
export const sourceConflictRecoverySchema = z.object({ documentId: id, epoch: id, source: z.string(), diskVersion: z.string().nullable(),
  conflictBaseline: z.string().optional(), hunks: z.array(z.object({ id: z.string(), text: z.string() }).strict()) }).strict()
export type SourceConflictRecovery = z.infer<typeof sourceConflictRecoverySchema>
const authoringRecoveryValueSchema = z.union([advancedDraftRecoverySchema, propertyDraftRecoverySchema, sourceConflictRecoverySchema, flowDocumentRecoverySchema])
export const authoringRecoveryClaimSchema = z.object({ id: id, digest: id }).strict()
export type AuthoringRecoveryClaim = z.infer<typeof authoringRecoveryClaimSchema>
export const authoringRecoveryRecordSchema = authoringRecoveryClaimSchema.extend({ ownerDocumentId: id,
  kind: z.enum(['advanced', 'properties', 'sourceConflict', 'flow']), value: authoringRecoveryValueSchema }).strict()
export type AuthoringRecoveryRecord = z.infer<typeof authoringRecoveryRecordSchema>
export const authoringDraftRecoverySchema = z.object({ advanced: z.array(advancedDraftRecoverySchema), properties: z.array(propertyDraftRecoverySchema),
  sourceConflict: sourceConflictRecoverySchema.optional(), sourceConflicts: z.array(sourceConflictRecoverySchema).optional(),
  flow: z.array(flowDocumentRecoverySchema).optional(), recoveryRecords: z.array(authoringRecoveryRecordSchema).optional(),
}).strict()
export type AuthoringDraftRecovery = z.infer<typeof authoringDraftRecoverySchema>
export const authoringDraftWriteSchema = authoringDraftRecoverySchema.omit({ recoveryRecords: true }).partial().extend({
  flowSurfaceId: id.optional(), retainedRecords: z.array(authoringRecoveryClaimSchema).optional(),
})
export type AuthoringDraftWrite = z.infer<typeof authoringDraftWriteSchema>
const bytes = z.custom<Uint8Array>(value => value instanceof Uint8Array)
const resources = z.object({ assets: ownRecordSchema(z.string(), bytes), components: ownRecordSchema(z.string(), ownRecordSchema(z.string(), bytes)) }).strict()
const model = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('markdown'), source: z.string(), resources }).strict(),
  z.object({ kind: z.literal('text'), source: z.string(), resources }).strict(),
])
const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('markdown.splice'), from: z.number().int().nonnegative(), to: z.number().int().nonnegative(), text: z.string(), resources: resources.optional() }).strict(),
  z.object({ type: z.literal('markdown.replace'), source: z.string(), resources: resources.optional() }).strict(),
])
const operation = z.object({
  documentId: id, epoch: id, operationId: id, baseRevision: z.number().int().nonnegative(),
  // Desktop UI cannot impersonate an agent, attach a run, or grant itself permissions.
  actor: z.literal('human'),
  historyGroup: id.optional(),
  mutation: z.discriminatedUnion('type', [z.object({ type: z.literal('command'), command, amendHistory: z.object({ expectedTopOperationId: id }).strict().optional() }).strict(), z.object({ type: z.literal('undo'), expectedTopOperationId: id.optional() }).strict(), z.object({ type: z.literal('redo') }).strict()]),
}).strict()
const sourceChangeHints = z.array(z.object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative(), inserted: z.number().int().nonnegative() }).strict()).optional().catch(undefined)

export const saveDirectoryContextSchema = z.object({ workspaceId: z.string().min(1).max(256), directoryEntryId: z.string().min(1).max(256) }).strict()
export type SaveDirectoryContext = z.infer<typeof saveDirectoryContextSchema>

export const documentHostRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list') }).strict(),
  z.object({ type: z.literal('create'), model, suggestedName: id }).strict(),
  z.object({ type: z.literal('open'), path: z.string().min(1).max(32767), forTab: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('read'), documentId: id }).strict(),
  z.object({ type: z.literal('read-head'), documentId: id }).strict(),
  z.strictObject({ type: z.literal('read-original-html'), documentId: id, epoch: id, revision: z.number().int().nonnegative(),
    path: z.string().min(1).optional() }),
  z.object({ type: z.literal('reveal'), documentId: id }).strict(),
  z.object({ type: z.literal('rename'), documentId: id, epoch: id, name: z.string().trim().min(1).max(200).refine(value => !/[\\/:*?"<>|]/.test(value) && value !== '.' && value !== '..') }).strict(),
  z.object({ type: z.literal('read-authoring-drafts'), documentId: id }).strict(),
  z.object({ type: z.literal('write-authoring-drafts'), documentId: id, epoch: id.optional(), drafts: authoringDraftWriteSchema }).strict(),
  z.object({ type: z.literal('claim-authoring-drafts'), documentId: id, epoch: id, records: z.array(authoringRecoveryClaimSchema) }).strict(),
  z.object({ type: z.literal('clear-authoring-drafts'), documentId: id }).strict(),
  z.object({ type: z.literal('dispatch'), operation, sourceChangeHints }).strict(),
  z.object({ type: z.literal('lookup'), documentId: id, operationId: id }).strict(),
  z.object({ type: z.literal('save'), documentId: id, path: z.string().min(1).max(32767).optional(),
    known: z.strictObject({ epoch: id, revision: z.int().nonnegative() }).optional() }).strict(),
  z.object({ type: z.literal('save-dialog'), documentId: id, saveAs: z.boolean().optional(), suggestedDirectory: saveDirectoryContextSchema.optional() }).strict(),
  z.strictObject({ type: z.literal('inspect-course-sources'), documentId: id, epoch: id }),
  z.strictObject({ type: z.literal('preview-office-copy'), documentId: id, epoch: id,
    directory: z.string().min(1).max(32767).optional() }),
  z.strictObject({ type: z.literal('independent-course-copy'), documentId: id, epoch: id,
    office: z.strictObject({ revision: z.number().int().nonnegative(), selected: z.array(z.string().min(1)).min(1),
      directory: z.string().min(1).max(32767).optional() }).optional() }),
  z.object({ type: z.literal('observe-file'), documentId: id, knownVersion: z.string().nullable().optional(),
    strongCheckBindingVersion: z.number().int().positive().optional() }).strict(),
  z.object({ type: z.literal('reconcile-file'), documentId: id, epoch: id, baseRevision: z.number().int().nonnegative(), bindingVersion: z.number().int().positive(), version: z.string().nullable(), choice: z.enum(['disk', 'local']), source: z.string().optional() }).strict(),
  z.object({ type: z.literal('close'), documentId: id, discardDirty: z.boolean().optional(), expected: z.object({ epoch: id, revision: z.number().int().nonnegative() }).strict().optional() }).strict(),
  z.object({ type: z.literal('close-dialog'), documentId: id, suggestedDirectory: saveDirectoryContextSchema.optional(), discardOnly: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('input-owner'), documentId: id, ownerId: id, active: z.boolean() }).strict(),
  z.object({ type: z.literal('recoverable') }).strict(),
  z.object({ type: z.literal('recovery-summaries') }).strict(),
  z.object({ type: z.literal('restore'), documentId: id, mode: z.enum(['original', 'unbound', 'saved']).optional() }).strict(),
  z.object({ type: z.literal('discard-recovery'), documentId: id }).strict(),
])
export type DocumentHostRequest = z.infer<typeof documentHostRequestSchema>

/** The editor subscribes before reading the live model. Its tab only needs routing and display facts. */
export type DocumentTabInfo = Pick<DocumentSnapshot, 'documentId' | 'binding' | 'dirty'> & { glx: boolean }

export interface DocumentHostAPI {
  list(): Promise<DocumentSnapshot[]>
  create(model: DocumentModel, suggestedName: string): Promise<DocumentSnapshot>
  open(path: string): Promise<DocumentSnapshot>
  openForTab?(path: string): Promise<DocumentTabInfo>
  read(documentId: string): Promise<DocumentSnapshot>
  readHead?(documentId: string): Promise<DocumentSnapshotHead>
  readOriginalHtml?(documentId: string, epoch: string, revision: number, path?: string): Promise<string | undefined>
  rename?(documentId: string, epoch: string, name: string): Promise<DocumentSnapshot>
  reveal?(documentId: string): Promise<void>
  readAuthoringDrafts(documentId: string): Promise<AuthoringDraftRecovery | null>
  writeAuthoringDrafts(documentId: string, drafts: AuthoringDraftWrite, epoch?: string): Promise<void>
  claimAuthoringDrafts?(documentId: string, epoch: string, records: AuthoringRecoveryClaim[]): Promise<void>
  clearAuthoringDrafts(documentId: string): Promise<void>
  dispatch(operation: DocumentOperation, options?: DocumentDispatchOptions): Promise<DocumentOperationResult>
  lookup(documentId: string, operationId: string): Promise<DocumentOperationResult | null>
  save(documentId: string, path?: string): Promise<DocumentSnapshot>
  /** The caller already holds this revision. A concurrent edit still returns the full current document. */
  saveKnownRevision?(documentId: string, epoch: string, revision: number): Promise<DocumentSnapshot | DocumentSnapshotHead>
  saveWithDialog(documentId: string, saveAs?: boolean, suggestedDirectory?: SaveDirectoryContext): Promise<DocumentSnapshot | null>
  inspectCourseSources?(documentId: string, epoch: string): Promise<{ projectId: string; revision: number; internal: WorkspaceEmbeddedSource[] }>
  previewOfficeCopy?(documentId: string, epoch: string, directory?: string): Promise<PortableOfficePreview>
  saveIndependentCopy?(documentId: string, epoch: string, office?: PortableOfficeSelection): Promise<IndependentCopyReceipt | null>
  /** A strong check rereads content and dependencies. Only this binding may reuse the caller's known version. */
  observeFile(documentId: string, knownVersion?: string | null, strongCheckBindingVersion?: number): Promise<DocumentFileObservation>
  reconcileFile(input: ReconcileDocumentFile): Promise<DocumentSnapshot>
  close(documentId: string, discardDirty?: boolean): Promise<void>
  closeWithDialog(documentId: string, suggestedDirectory?: SaveDirectoryContext, discardOnly?: boolean): Promise<boolean>
  setInputOwner?(documentId: string, ownerId: string, active: boolean): Promise<void>
  recoverable(): Promise<DocumentSnapshot[]>
  recoverySummaries?(): Promise<DocumentRecoverySummary[]>
  restore(documentId: string, mode?: 'original' | 'unbound' | 'saved'): Promise<DocumentSnapshot>
  discardRecovery(documentId: string): Promise<void>
  subscribe(listener: (event: DocumentHostEvent) => void): () => void
}
