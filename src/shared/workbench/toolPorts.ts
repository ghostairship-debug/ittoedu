/**
 * Host-service ports for the five B18 tools (M24 C1–C4), frozen here so the
 * four slices implement against one shape instead of inventing their own.
 *
 * Effect classification uses the mechanisms this codebase actually has, not a
 * separate effect enum:
 *
 * - `ToolDefinition.manual.group` ('read' | 'edit') decides the UI grouping.
 * - `ToolRunGrant.documents[].writable` decides which targets may be written.
 * - A missing service group means the tool is unavailable, never "read-only".
 *
 * A tool that writes a file outside any document (Skill reading is pure read;
 * save/export touch the disk) must still present a document-write or file-write
 * receipt, because Main re-validates authority at the service boundary.
 */
import type { DocumentSnapshot } from './document'
import type { ViewActionFrames, ViewExpectation, ViewGesture } from './viewObservation'
import type { ModelChatMessage, ModelFailure, ModelUsage } from './modelProvider'
import type { TaskFrame } from './taskTargetContext'
import type { ToolTarget } from './tools'
import type { TaskCapabilitySelection } from './taskCapabilities'

/** Files visible to this task, with dependencies read under the same grant. */
export interface WorkflowSource {
  filename: string
  bytes: Uint8Array
  text?: string
  siblingFiles?: ReadonlyMap<string, Uint8Array>
  sourceEntry?: string
  diagnostics?: Array<{
    level: 'info' | 'warning' | 'error'
    code: string
    message: string
    reference?: string
    repairable: true
  }>
}

/** Task-frozen image configuration only; configured does not prove provider execution succeeds. */
export type ImageRoleAvailability = { status: 'configured' } | { status: 'unavailable'; reason: string }
export type ImageRoleAvailabilitySnapshot = Record<'generate' | 'edit', ImageRoleAvailability>

/** Author intent only; Main resolves and freezes source bytes through the existing file/resource owners. */
export interface LocalToolRunIntent {
  command: string
  args?: string[]
  cwd?: string
  stdin?: string
  sources?: string[]
  sourceVersion?: 'current' | 'disk'
  outputs?: string[]
  timeoutMs?: number
}
export interface LocalToolRunPreview {
  executable: string
  args: readonly string[]
  cwd: string
  stdinByteLength: number
  sources: readonly { source: string; name: string; version?: string; byteLength: number }[]
  outputs: readonly string[]
}
export interface ReadonlyDelegationIntent {
  goal: string
  sources: string[]
  sourceVersion?: 'current' | 'disk'
}
/** Main-only immutable runtime authority. Never a delegate tool argument or persisted grant. */
export interface FrozenReviewGrant {
  candidateId: string
  sourceJob: string
  scopes: readonly {
    path: string
    version: string
    snapshot: import('./viewObservation').ViewObservationSnapshot
    locationId: string
    stateId?: string
  }[]
}
/** Original Job provenance only; it cannot recreate a runtime grant after restart. */
export interface FrozenReviewIdentity {
  candidateId: string
  sourceJob: string
  scopes: readonly { path: string; version: string; documentId: string; epoch: string; revision: number; locationId: string; stateId?: string }[]
}
export interface DelegationTarget {
  project?: string
  path: string
  /** Additional exact pages in one independent work unit; never a wildcard scope. */
  paths?: string[]
  /** One preparation's region, not another persisted layout. */
  region?: TaskFrame
}
/** One autonomous task. The host supplies its workspace, model and source versions. */
interface NativeDelegationTask extends TaskCapabilitySelection {
  goal: string
  sources?: string[]
  sourceVersion?: 'current' | 'disk'
  target?: DelegationTarget
  sharedBrief?: string
  /** A context preference, never a separate permission or permanent tool restriction. */
  role?: string
  /** Omit to inherit the parent's frozen selection. Main resolves only configured connections. */
  model?: import('./executionSettings').ExecutionRoleSelection
}
/** File delivery remains the default. Text delivery is explicit and is sealed by the host. */
export type NativeDelegationIntent = NativeDelegationTask & (
  | { delivery?: 'files'; outputs: string[] }
  | { delivery: 'text'; outputs?: never }
  | { delivery: 'document'; target: DelegationTarget; outputs?: never }
)
/** Main derives this from the parent's live page authority; it is never model input. */
export interface NativeDocumentGrant {
  documentId: string
  epoch: string
  revision: number
  target: Extract<ToolTarget, { kind: 'course-surface' }>
  /** When grouped, includes target and every exact authorized page. */
  targets?: Extract<ToolTarget, { kind: 'course-surface' }>[]
  /** The parent's captured authority generation, not a reusable model handle. */
  parentLease: string
}
/** Actual canonical receipts from the child run, not a candidate completion assertion. */
export interface NativeDocumentDelivery extends Omit<NativeDocumentGrant, 'parentLease'> {
  status: 'committed' | 'no-change'
  commits: readonly { operationId: string; revision: number; status: 'applied' | 'unchanged' }[]
}
/** Explicit continuation uses the child's own history; the job owner is resolved by the host. */
export type NativeDelegationResumeIntent = NativeDelegationIntent & { job: string }
export interface NativeDelegationMessageIntent { job: string; text: string }
/** Host-produced snapshot. A source reference or version is never a writer grant. */
export interface PreparedTaskSource {
  source: string
  name: string
  mimeType: string
  bytes: Uint8Array
  version?: string
  /** Resolved by the source owner, limited to exact sources in this frozen capture. */
  moduleBindings?: import('./taskSourceBindings').PreparedTaskModuleBindings
  /** Model-window view only. bytes always retains the complete source. */
  modelRepresentation?: { text: string; mimeType: string; read?: { source: string; version?: string; offset?: number } }
  /** Source-owner classification for a frozen review; never supplied by a model. */
  modelRole?: 'standard-runtime' | 'author-content' | 'asset'
}

/** Capabilities that may read bundled authoring Skills. */
export interface SkillServicePort {
  /** Read one manifest-registered file of a bundled skill, paged. */
  read(input: { skill: string; path: string; offset: number; limit: number; version?: string }, runId?: string): Promise<SkillReadResult>
  list?(runId: string, refresh?: boolean, selection?: TaskCapabilitySelection): Promise<{ entries: readonly { name: string; description: string }[]; warnings: readonly string[]; scripts: string }>
  /** Names and one-line purposes only; never skill body text. */
  catalog(runId?: string, selection?: TaskCapabilitySelection): Promise<readonly { name: string; description: string }[]>
}

export type SkillReadResult =
  | { status: 'read'; skill: string; path: string; version: string; content: string; nextOffset?: number; truncated: boolean }
  | { status: 'unknown-skill'; skill: string }
  | { status: 'unknown-path'; skill: string; path: string }

/** Observation image bytes live in the app's run resources, never in V9 assets. */
export interface ObservationImageResource {
  resourceId: string
  mimeType: string
  width: number
  height: number
  byteLength: number
}
export interface ObservationClip { x: number; y: number; width: number; height: number }
export interface ObservationViewport { width: number; height: number }
/** A viewport position, or the current visible centre of an observed element. */
export type PreviewInspect = { x: number; y: number } | { handle: string }
/** Prefix for matching observed callbacks to the current document source. */
export const handlerSampleLength = 500
export interface PreviewSourceSpan {
  label: string
  from: number
  to: number
  line: number
  text: string
  truncated?: true
}
export interface PreviewElementSource {
  revision: number
  dirty: boolean
  element?: PreviewSourceSpan
  linked?: PreviewSourceSpan[]
  candidates?: PreviewSourceSpan[]
}
export interface PreviewHitElement {
  tag: string
  id?: string
  className?: string
  handle?: string
  selected?: true
  rect: ObservationClip
  parent?: string
  previousSibling?: string
  nextSibling?: string
  computed: Record<string, string>
  eventProperties?: string[]
  /** Observed registrations, not a claim about remaining listeners or dispatch. */
  registeredEvents?: string[]
  dynamic?: boolean
  source?: PreviewElementSource
}
export interface PreviewInspection {
  point: { x: number; y: number }
  /** Native pointer hit order, starting with the topmost element. */
  hits: PreviewHitElement[]
  selectedOutsideHits?: PreviewHitElement
  limitations?: string[]
}
/** Facts from an already authorised preview. No handles or authority to operate it. */
export interface PreviewDelta {
  sessionId: string
  documentId: string
  epoch: string
  revision: number
  bindingVersion?: number
  viewport?: ObservationViewport
  operationId?: string
  at: number
  elapsedMs?: number
  kind: 'opened' | 'change' | 'error' | 'closed'
  text: string
}

/** Interactive previews can return the sampled controls without requesting pixels. */
export type PageObservationResult = Omit<ObservationResult, 'image'> & { image?: ObservationImageResource }

export interface ObservationServicePort {
  /** Host-only immutable candidate capture; never changes a task's interactive preview. */
  observeFrozen?(input: {
    runId: string
    requestId: string
    snapshot: import('./viewObservation').ViewObservationSnapshot
    frozenCandidate?: import('./viewObservation').FrozenCandidateObservationBinding
    locationId: string
    stateId?: string | null
    detail?: 'state'
    viewport?: ObservationViewport
    clip?: ObservationClip
    signal?: AbortSignal
  }): Promise<PageObservationResult>
  /**
   * Capture the requested page. Reuses the live host only when its identity
   * matches exactly; otherwise loads a frozen Published snapshot in an isolated
   * hidden window and reports `isolated-published`.
   */
  observe(input: {
    runId: string
    requestId: string
    documentId: string
    epoch: string
    revision: number
    projectId: string
    locationId: string
    stateId?: string | null
    viewGeneration?: string
    detail?: 'state'
    /** Rectangle in the original preview viewport's CSS pixels. */
    clip?: ObservationClip
    /** Actual task-owned preview size; never changes the author's viewport. */
    viewport?: ObservationViewport
    signal?: AbortSignal
  }): Promise<PageObservationResult>
  /** Runtime-only input in the same isolated observation session, never an author edit. */
  actionIdentity?(runId: string): (ObservationResult['identity'] & { frozenCandidate?: import('./viewObservation').FrozenCandidateObservationBinding }) | null
  click?(input: { runId: string; operationId: string; handle: string; detail?: 'state'; gesture?: ViewGesture; frames?: ViewActionFrames; expect?: ViewExpectation; signal?: AbortSignal }): Promise<PageObservationResult>
  input?(input: { runId: string; operationId: string; handle: string; value: string; detail?: 'state'; frames?: ViewActionFrames; expect?: ViewExpectation; signal?: AbortSignal }): Promise<PageObservationResult>
  stopRun?(runId: string): Promise<void> | void
  /** Load real bytes for a previously captured observation resource. */
  readResource(input: { runId: string; resourceId: string }): Promise<{ mimeType: string; bytes: Uint8Array }>
}

/** The actual hit in the sampled frame, including SVG children and their layer selectors. */
export interface PreviewHitBlocker {
  tag: string
  id: string
  className: string
  rect: ObservationClip
  ancestors?: string[]
}

export interface ActionReceiptFacts {
  operationId?: string
  /** Whether Main requested an action from the frame. */
  dispatch: 'not_dispatched' | 'dispatched'
  /** Whether the desktop port sent the trusted input, when directly observed. */
  trustedInputDispatched?: boolean
  /** Input down to release, plus samples relative to down. The final image can follow release. */
  motion?: { durationMs: number; frames: { atMs: number; image: ObservationImageResource }[]
    during?: { atMs: number; text: string[] } }
  application: 'not_applied' | 'applied' | 'unknown'
  goal: 'achieved' | 'mismatch' | 'unverified'
  observation: 'not_requested' | 'complete' | 'failed'
  /** The frame's reason for a definite rejection. */
  reason?: string
  blockedBy?: string
  blocker?: PreviewHitBlocker
  /** CSS coordinates in the frame that evaluated this hit. */
  hitPoint?: { x: number; y: number }
  targetRect?: { x: number; y: number; width: number; height: number }
}

export type PreviewObservationIssue =
  | { kind: 'font-fallback' | 'image-load-failed' | 'clipped-text'; target: string }
  | { kind: 'control-center-hit-other'; target: string; targetRole?: string; hitTarget: string; blocker?: PreviewHitBlocker; modalBackground?: true }
  | { kind: 'control-center-covered'; target: string; targetRole?: string; blockedBy: string; blocker?: PreviewHitBlocker; modalBackground?: true }
  | { kind: 'clipped-control'; target: string; visibleFraction: number; scrollable?: boolean }
  | { kind: 'component-runtime'; target: string; status: 'failed' | 'partial'; message?: string }
  | { kind: 'runtime-error'; message: string }

/** Facts from the same preview sample. Captured pixels and an empty issue list do not establish quality. */
export interface PreviewQuickFacts {
  render: 'captured'
  readyState?: string
  issues: readonly PreviewObservationIssue[]
  omittedIssues?: number
}

export interface ObservedControlState {
  pressed?: boolean | 'mixed'
  checked?: boolean | 'mixed'
}

export type ObservationResult = {
  frozenCandidate?: import('./viewObservation').FrozenCandidateObservationBinding
  actionReceipt?: ActionReceiptFacts
  inspection?: PreviewInspection
  source: 'live' | 'isolated-published'
  identity: { documentId: string; epoch: string; revision: number; locationId: string; stateId?: string | null; viewGeneration?: string }
  coverage: { width: number; height: number; viewport?: { width: number; height: number };
    clip?: ObservationClip; scale?: { x: number; y: number }; coordinateSpace?: 'preview-viewport-css-pixels' }
  structure: readonly string[]
  diagnostics: readonly string[]
  runtimeDiagnostics?: import('../componentRuntimeObservation').ComponentRuntimeObservation[]
  navigation?: import('../navigationObservation').FormalNavigationObservation
  renderedContent?: import('./renderedContent').RenderedContentObservation
  quickFacts?: PreviewQuickFacts
  image: ObservationImageResource
  /** The unmodified captured PNG stays in the same resource owner when image is cropped. */
  originalImage?: ObservationImageResource
  /** Only a persistent interactive observation supplies handles. */
  generation?: number
  elements?: readonly { handle: string; tag: string; role: string; label: string; within?: string; description?: string; disabled?: boolean; text: string; textRuns?: string[]; editable: boolean; interactive?: boolean; value?: string;
    controlState?: ObservedControlState
    rect: { x: number; y: number; width: number; height: number } }[]
  reason?: string
}

/** Provider facts from a separate visual request; the Engine journals them with the run. */
export type VisualAnalysisRequestEvent =
  | { type: 'usage'; requestId: string; usage: ModelUsage }
  | { type: 'sending'; requestId: string }
  | { type: 'started'; requestId: string; responseId: string; actualModel?: string }
  | { type: 'completed'; requestId: string; responseId: string; actualModel?: string; usage?: ModelUsage }
  | { type: 'failed'; requestId: string; failure: ModelFailure }

/** Vision fallback analysis, performed once against the task-frozen selection. */
export interface VisualAnalysisPort {
  analyze(input: {
    runId: string
    observation: ObservationResult
    question: string
    signal?: AbortSignal
    onRequestEvent?(event: VisualAnalysisRequestEvent): Promise<void>
  }): Promise<
    | { status: 'analyzed'; conclusion: string; actualModel?: string; selection: { model: string; connection: string; billing: string } }
    | { status: 'vision-unavailable'; reason: string; outcome?: 'not-sent' | 'rejected' | 'unknown'; code?: string }
  >
  /** Direct message-image analysis used when a tool returned an image to a text-only conversation model. */
  analyzeImage?(input: {
    runId: string
    sourceId: string
    source: ModelChatMessage
    question: string
    signal?: AbortSignal
    onRequestEvent?(event: VisualAnalysisRequestEvent): Promise<void>
  }): Promise<
    | { status: 'analyzed'; conclusion: string; actualModel?: string; selection: { model: string } }
    | { status: 'vision-unavailable'; reason: string }
  >
}

/** Document save/export producers. Renderer builds bytes; Main verifies and writes. */
export interface DocumentDeliveryServicePort {
  save(input: {
    runId: string
    operationId: string
    requestDigest: string
    documentId: string
    epoch: string
    baseRevision: number
    destination?: string
  }): Promise<SaveReceipt>
  export(input: {
    runId: string
    operationId: string
    requestDigest: string
    documentId: string
    epoch: string
    revision: number
    /** Only a delivery explicitly tied to a host-confirmed save pins its version before draft flush. */
    expectedRevision?: number
    format: import('./documentDelivery').DeliveryFormat
    destination?: string
    /** Host-resolved candidate only. It carries no explicit-path overwrite authority. */
    reuseDestination?: true
    options?: ExportPageOptions
  }): Promise<import('./documentDelivery').DeliveryExportReceipt>
  lookup(input: { runId: string; operationId: string; requestDigest: string }): Promise<SaveReceipt | import('./documentDelivery').DeliveryExportReceipt | null>
}

export const readerFormats = ['html-offline', 'html-online', 'web-package'] as const
export const exportFormats = [...readerFormats, 'mp4', 'playback-html', 'gif'] as const
export type ExportFormat = typeof exportFormats[number]

/** Output choices belong to the captured request, never to mutable editor state. */
export interface ExportPageOptions extends Partial<import('./videoExport').VideoOptions> {
  scope?: import('../../core/v2/glxDeliveryScope').DeliveryScope
  /** Browser reader protection for GLX v2 and standalone HTML. */
  readerProfile?: 'safe' | 'enhanced'
}

export type DeliveryFailureCode = 'write-conflict' | 'source-syntax' | 'missing-audio'

export type SaveReceipt = {
  failureCode?: DeliveryFailureCode
  status: 'saved' | 'rejected' | 'failed'
  /** HTML references missing at publication. Omitted if not inspected. */
  missing?: string[]
  /** Script syntax parse errors at publication. Omitted if empty or not inspected. */
  syntaxErrors?: string[]
  path?: string
  documentId: string
  epoch: string
  savedRevision?: number
  currentRevision: number
  fileVersion?: string | null
  dirty: boolean
  warnings: readonly string[]
  reason?: string
}

export type ExportReceipt = {
  failureCode?: DeliveryFailureCode
  /** A transient renderer failure before publication. The host may retry this missing output once. */
  videoBuildFailed?: true
  /** Work observed by the movie renderer, in frames. */
  renderStats?: { frames: number; redrawn: number; encoded: number; reusedPrefix: number; reusedSuffix: number; sharedMix?: boolean }
  /** Missing local files found in a submitted movie's companion before encoding. */
  playbackMissing?: readonly string[]
  /** Saved HTML and captured dependencies for a submitted movie or its independent companion. */
  playbackSourceVersion?: string
  /** The existing destination was explicitly preserved before publication. */
  destinationConflict?: true
  /** `generated` means bytes exist but nothing was written yet. */
  status: 'written' | 'generated' | 'rejected' | 'failed'
  path?: string
  documentId: string
  epoch: string
  /** Older operation journals also contain static course exports. */
  format: import('./documentDelivery').DeliveryFormat | 'pptx' | 'pdf' | 'docx'
  fileVersion?: string | null
  exportedRevision?: number
  video?: import('./videoExport').VideoOptions
  /** Present only when the renderer reported an embedded or muxed track. video.audio is the request. */
  hasAudio?: boolean
  /** End of the last marked speech clip in the mix, including any recorded silence. */
  speechEnd?: number
  /** Controls actually exercised in the isolated player window during export. */
  playerCheck?: import('./videoExport').PlayerCheck
  /** Standalone HTML packaging facts for this revision, independent of runtime checks. */
  offlineHtml?: string
  files?: readonly { path?: string; fileVersion?: string; suggestedName: string; byteLength: number }[]
  currentRevision: number
  warnings: readonly string[]
  reason?: string
}
