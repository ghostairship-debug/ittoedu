import type { DocumentSlot } from '../document/ports'
import type { DocumentSaveIdentity, DocumentSourcePublication, PreparedDocumentSave } from './documentSave'
import type { CourseProjectDocument } from '../courseProjectTypes'
import type { CompositionContentEdit } from '../composition/edit'
import type { CourseProjectV10 } from '../contracts/component-platform/project'
import type { WorkProjectMigrationMap } from '../contracts/component-platform/workProjectMigration'
import type { ComponentAppliedChanges, ComponentOperationBatch } from '../contracts/component-platform/operations'
import type { ToolTarget } from './tools'
import type { SourceRangeChange } from '../document/sourceMerge'

/** Document identity is independent of the file's project ID and its path. */
export type DocumentId = string
export type DocumentKind = 'markdown' | 'text' | 'course-v9' | 'course-v10'
export type DocumentBinding =
  | { kind: 'untitled'; suggestedName: string }
  | { kind: 'file'; path: string; version: string | null; bindingVersion: number }

/** A document-local identifier, never a path or a grant to read host files. */
export interface MediaBlobRef {
  readonly digest: string
  readonly size: number
  readonly mime: string
  readonly chunkSize: 65536
  readonly storageRef: string
}

export interface DocumentResources {
  assets: Record<string, Uint8Array>
  components: Record<string, Record<string, Uint8Array>>
  /** GLX v2 edits use the source history of the manifest. Media stays outside snapshots. */
  glx?: { media: Record<string, MediaBlobRef> }
}

export type DocumentModel =
  | { kind: 'markdown'; source: string; resources: DocumentResources }
  | { kind: 'text'; source: string; resources: DocumentResources }
  | { kind: 'course-v9'; project: CourseProjectDocument; resources: DocumentResources }
  | { kind: 'course-v10'; project: CourseProjectV10; resources: DocumentResources }

/** Markdown 与纯文本共用的源文判断。附件、解析、渲染和排版仍只认 markdown。 */
export function isSourceDocumentModel(model: DocumentModel): model is Extract<DocumentModel, { kind: 'markdown' | 'text' }> {
  return model.kind === 'markdown' || model.kind === 'text'
}

export function sourceDocumentVersion(snapshot: Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'>, revision = snapshot.revision): string {
  return `document:${snapshot.documentId}:${snapshot.epoch}:${revision}`
}

/** markdown.splice / markdown.replace 是 Markdown 与纯文本共用的源文命令。 */
export type DocumentCommand =
  | ComponentOperationBatch
  | { type: 'markdown.splice'; from: number; to: number; text: string; resources?: DocumentResources }
  | { type: 'markdown.replace'; source: string; resources?: DocumentResources }
  | { type: 'course.replace'; project: CourseProjectDocument; resources?: DocumentResources }
  | { type: 'course.object.patch'; locationId: string; itemId: string; patch: Record<string, unknown> }
  | { type: 'composition.edit'; layerItemId: string; edit: CompositionContentEdit }

export interface DocumentTextChanges {
  source: Array<{ from: number; to: number; inserted: number }>
  flow: Array<{ surfaceId: string; parentId: string | null; blockId: string; slot: DocumentSlot; from: number; to: number; inserted: number }>
  /** Exact aggregate selection ACKs from the host planner, persisted in this same operation. */
  aggregateMappings?: Array<{ before: Extract<ToolTarget, { kind: 'text-selection' }>; after: Extract<ToolTarget, { kind: 'text-selection' }>;
    /** Indexes into source above, in its actual execution order; other batch groups are not owned. */
    sourceIndexes: number[] }>
}

/** Advisory source locations only. They never change command identity or grant
 * authority; Session proves them against its actual accepted before/after. */
export interface DocumentDispatchOptions {
  sourceChangeHints?: SourceRangeChange[]
}

/** Actual source facts for range continuation; resources and Undo remain in the document History. */
export type DocumentSourceChange =
  | { kind: 'unchanged' }
  | { kind: 'changed'; before: string; after: string }
  | { kind: 'edits'; documentKind: 'markdown' | 'text';
      edits: Array<{ from: number; removed: string; text: string }>;
      beforeResources: DocumentResources; afterResources: DocumentResources }

/** Internal lifecycle listeners can consume versions without copying document resources. */
export type DocumentVersionEvent =
  | { type: 'changed'; documentId: DocumentId; epoch: string; revision: number }
  | { type: 'closed'; documentId: DocumentId }

/** Host-owned envelope. Providers receive domain arguments, never this authority. */
export interface DocumentOperation {
  documentId: DocumentId
  epoch: string
  operationId: string
  baseRevision: number
  actor: 'human' | 'agent' | 'external'
  runId?: string
  /** Host-owned document authorization lease; logical runId continues to own receipts and history. */
  runLeaseId?: string
  historyGroup?: string
  /** Trusted gateway's digest of the original tool call, before planning/rebasing. Never accepted by UI IPC. */
  requestDigest?: string
  /** Exact splices computed by the host planner; excluded from UI and model input schemas. */
  textChanges?: DocumentTextChanges
  mutation: { type: 'command'; command: DocumentCommand;
    /** Strictly amend this history head; stale ownership never creates a new Undo entry. */
    amendHistory?: { expectedTopOperationId: string }
  } | { type: 'undo'; expectedTopOperationId?: string } | { type: 'redo' }
}

export type DocumentOperationResult =
  | { status: 'applied' | 'unchanged'; documentId: DocumentId; operationId: string; beforeRevision: number; revision: number; persistence: 'recoverable'; appliedChanges?: ComponentAppliedChanges }
  | { status: 'conflict' | 'denied' | 'cancelled' | 'failed'; documentId: DocumentId; operationId: string; code: string; message: string; applied: false }

export interface DocumentSnapshot {
  documentId: DocumentId
  epoch: string
  revision: number
  /** Durable head order; old in-process adapters may omit it and receive a full refresh. */
  sequence?: number
  binding: DocumentBinding
  model: DocumentModel
  dirty: boolean
  saving: boolean
  /** Live task authority projected by the host; never persisted as document content. */
  humanEditingBlocked?: boolean
  /** Transient facts from this session, not journal availability. */
  saveError?: string | null
  recovered?: boolean
  /** A bounded recovery retained the original input and isolated unusable optional history. */
  recoveryDiagnostics?: string[]
  /** Recovery candidate backed only by retained unsubmitted input; restoring opens a new formal document. */
  rawInputOnly?: boolean
  recoverable: boolean
  recoveryUnavailable?: string
  undoDepth: number
  redoDepth: number
  /** Read-only identity of the next item ordinary Undo would remove. */
  undoHead?: { operationId: string; actor?: DocumentOperation['actor'] }
}

/** Model-free facts for state notifications and existing host identity consumers. */
export interface DocumentSnapshotHead extends Omit<DocumentSnapshot, 'model'> {
  sequence: number
  kind: DocumentKind
  projectId?: string
}

/** Only changed resources cross the UI boundary; null removes the existing entry. */
export interface DocumentResourceChanges {
  assets: Record<string, Uint8Array | null>
  components: Record<string, Record<string, Uint8Array | null> | null>
}
export type DocumentModelUpdate =
  | { kind: 'source'; documentKind: 'markdown' | 'text'; edits: Array<{ from: number; removed: string; text: string }>; resources: DocumentResourceChanges }
  | { kind: 'course-v10'; revision: number; changes: ComponentAppliedChanges; resources: DocumentResourceChanges }

export interface DocumentHistoryEntry {
  operationId: string
  actor?: DocumentOperation['actor']
  runId?: string
  historyGroup?: string
  beforeRevision?: number
  revision?: number
  /** Legacy snapshots are read at the recovery boundary; new entries retain accepted effects. */
  before?: DocumentModel
  after?: DocumentModel
  effects?: DocumentAcceptedChange[]
}

/** Session-owned, already accepted state. Applying it never runs an author command or side effect. */
export type DocumentAcceptedChange =
  | { kind: 'source'; documentKind: 'markdown' | 'text';
      edits: Array<{ from: number; removed: string; text: string }>;
      beforeResources: DocumentResources; afterResources: DocumentResources }
  | { kind: 'course-v10'; beforeRevision: number; revision: number;
      forward: ComponentAppliedChanges; inverse: ComponentAppliedChanges;
      beforeResources: DocumentResources; afterResources: DocumentResources }
  | { kind: 'replace'; before: DocumentModel; after: DocumentModel }

export type DocumentHistoryAction =
  | { type: 'push'; entry: DocumentHistoryEntry }
  | { type: 'amend'; entry: Omit<DocumentHistoryEntry, 'effects' | 'before' | 'after'>; effects: DocumentAcceptedChange[] }
  | { type: 'undo' | 'redo' }
  | { type: 'replace'; past: DocumentHistoryEntry[]; future: DocumentHistoryEntry[] }

/** Internal journal delta; the checkpoint remains the complete authoritative recovery state. */
export interface DocumentStateTransition {
  documentId: DocumentId
  baseSequence: number
  sequence: number
  epoch: string
  revision: number
  savedRevision: number | null
  disposition: DocumentDisposition
  binding?: DocumentBinding
  modelChange?: DocumentAcceptedChange
  savedModel?: { model: DocumentModel } | { clear: true }
  history?: DocumentHistoryAction
  operation?: DurableDocumentState['operations'][number]
  stoppedRuns?: string[]
  courseProjectMigrationIds?: WorkProjectMigrationMap
}

/** Complete recovery state; binary resources and history share the commit boundary. */
export type DocumentDisposition = 'active' | 'closed' | 'discarded'
export interface DurableDocumentState {
  /** V1 is legacy active; V2 adds disposition; V3 stores already accepted History/receipt effects. */
  schemaVersion: 1 | 2 | 3
  disposition?: DocumentDisposition
  documentId: DocumentId
  epoch: string
  sequence: number
  revision: number
  savedRevision: number | null
  /** Last acknowledged disk model, kept separate from later local edits. */
  savedModel?: DocumentModel
  /** Actual recovery degradation and the retained original's location; never author content. */
  recoveryDiagnostics?: string[]
  /** Read-boundary identity relation for this legacy work; internal recovery metadata, never author content. */
  courseProjectMigrationIds?: WorkProjectMigrationMap
  binding: DocumentBinding
  model: DocumentModel
  past: DocumentHistoryEntry[]
  future: DocumentHistoryEntry[]
  operations: { operationId: string; digest: string; result: DocumentOperationResult; actor?: DocumentOperation['actor']; runId?: string;
    before?: DocumentModel; after?: DocumentModel;
    textChanges?: DocumentTextChanges; sourceChange?: DocumentSourceChange; effect?: DocumentAcceptedChange;
    /** Receipt identity/result still prevent replay; its optional history payload is archived. */
    historyUnavailable?: boolean }[]
  stoppedRuns: string[]
}

export type DocumentEvent =
  | { type: 'changed'; snapshot: DocumentSnapshot; head?: DocumentSnapshotHead; update?: { baseRevision: number; baseSequence: number; model: DocumentModelUpdate }; operationId?: string; appliedChanges?: ComponentAppliedChanges }
  | { type: 'state'; head: DocumentSnapshotHead; operationId?: string }
  | { type: 'closed'; documentId: DocumentId; epoch: string }

/** The same event stream can carry an accepted update when the view already owns its base. */
export type DocumentHostEvent = DocumentEvent
  | { type: 'updated'; head: DocumentSnapshotHead; baseRevision: number; baseSequence: number; model: DocumentModelUpdate; operationId?: string; appliedChanges?: ComponentAppliedChanges }

export interface DocumentDriver {
  readonly kind: DocumentKind
  validate(model: DocumentModel): void
  apply(model: DocumentModel, command: DocumentCommand): DocumentModel | Promise<DocumentModel>
  /** Canonical batch planning only: detach/validate the initial model once, then keep
   * per-command expectations and edit semantics. Candidates are provisional and must
   * be committed by the ordinary Session command path, which validates the full result. */
  beginPlanningBatch?(model: DocumentModel): { apply(command: DocumentCommand): DocumentModel | Promise<DocumentModel> }
  /** Session-only: input is an owned, validated snapshot. Do not mutate it; validate the candidate once.
   * Unchanged resource bytes may be shared because public snapshots remain detached. */
  applyValidated?(model: DocumentModel, command: DocumentCommand): DocumentModel | Promise<DocumentModel>
  /** Same canonical apply, with its already computed change facts for History/ACK/views. */
  applyValidatedWithChanges?(model: DocumentModel, command: DocumentCommand): { model: DocumentModel; appliedChanges: ComponentAppliedChanges }
    | Promise<{ model: DocumentModel; appliedChanges: ComponentAppliedChanges }>
  /** Adjust only the revision of a validated model; retain the driver's revision constraints. */
  withRevision(model: DocumentModel, revision: number): DocumentModel
  load(bytes: Uint8Array): DocumentModel | Promise<DocumentModel>
  serialize(model: DocumentModel): Uint8Array | Promise<Uint8Array>
  describeChanges?(before: DocumentModel, after: DocumentModel): ComponentAppliedChanges
}

/** No filesystem, Electron, DOM or renderer dependency is permitted in the core. */
export interface DocumentPersistence {
  append(state: DurableDocumentState): Promise<void>
  /** Preserve the exact original before a degraded restore can replace its checkpoint. */
  preserveRecovery?(state: DurableDocumentState): Promise<string>
  /** Session-only immutable input. Codec writes this small transition;
   * checkpoint is encoded only when a standalone record is required, never cloned per input. */
  appendTransition?(transition: DocumentStateTransition, checkpoint: DurableDocumentState): Promise<void>
  /** Durably end the supplied active state at sequence + 1 before its Session closes. */
  finalize?(state: DurableDocumentState, disposition: Exclude<DocumentDisposition, 'active'>): Promise<void>
  /** File owner captures dependencies of the frozen source, before serialization/publication. */
  prepareSave?(input: { model: DocumentModel; sourceBinding: DocumentBinding; targetBinding: DocumentBinding }): Promise<PreparedDocumentSave>
  save(input: { documentId: DocumentId; revision: number; model: DocumentModel; binding: DocumentBinding; bytes: Uint8Array;
    sourcePublication?: DocumentSourcePublication; saveIdentity?: DocumentSaveIdentity }): Promise<Extract<DocumentBinding, { kind: 'file' }>>
  /** Session's already detached fixed-revision input; no second whole-model freeze. */
  savePrepared?(input: Parameters<DocumentPersistence['save']>[0]): ReturnType<DocumentPersistence['save']>
}
