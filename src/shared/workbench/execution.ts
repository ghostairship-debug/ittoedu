import type { ExecutionFileContext } from './fileContext'
import type { ModelChatMessage, ModelFailure, ModelSelection } from './modelProvider'
import type { ModelToolCall, ToolResult, ToolTarget } from './tools'
import type { InputAttachmentReference, InputContext, PayloadManifest } from './attachments'
import type { DisclosedExecutionSettings, ExecutionMaterials, ExecutionSendInput, HtmlFocus, WebTaskAuthorization } from './executionDesktop'
import type { ExecutionPermissionMode } from './executionPermission'
import type { ConversationHome, ExecutionAdvancementMode } from './conversations'
import type { EditTarget } from './editSession'
import type { SavedCourseIdentity } from './documentSave'
import type { SpeechSelectionSnapshot } from './speechSettings'
import type { ExecutionSelectionSnapshot } from './executionSettings'
import type { FrozenSearchSelection } from './searchSettings'
import type { TaskCapabilitySelection } from './taskCapabilities'
import type { FrozenReviewIdentity } from './toolPorts'

/** A per-submission request for the existing graph runtime; it grants no additional capability. */
export type ExecutionOrchestration = 'workflow'

/** A host action selected in the UI. No model message or tool call can choose a destination. */
export const executionDirectOutputs = ['html', 'text'] as const
export type ExecutionDirectOutput = typeof executionDirectOutputs[number] | {
  action: 'deliver'; to: string; offline?: string; playback?: string; mp4?: string; save?: boolean
  video?: Partial<import('./videoExport').VideoOptions>
}

/** Only a complete command at the beginning of a message carries execution intent. */
export function parseExecutionCommand(text: string): { instruction: string; orchestration?: ExecutionOrchestration } {
  const prefix = /^ {0,3}\/workflow(?=\s|$)/u.exec(text)
  return prefix ? { orchestration: 'workflow', instruction: text.slice(prefix[0].length).trim() } : { instruction: text }
}

/** Explicit host-bound authoring output. This is task metadata, never model-authored tool arguments. */
export interface ExecutionContentOutput {
  kind: 'content'
  documentId: string
  target: EditTarget
  /** The inspector picked a complete HTML element, not an arbitrary source selection. */
  htmlElement?: true
  /** A short view of neighboring labels at selection time, never an address or a grant. */
  visibleContext?: string
}

/** Main resolves both available and unavailable routes when accepting a submission. */
export interface FrozenToolSelections {
  search: FrozenSearchSelection
  images: Record<'imageGenerate' | 'imageEdit', ExecutionSelectionSnapshot | null>
}

/** Main freezes this from the user's action; model output never supplies authority. */
export interface BrainExecutorConfig {
  kind: 'raw-model' | 'codex-cli' | 'antigravity-cli' | 'claude-cli'
  model?: string
  effort?: string
  allowApprovalInterceptionFallback?: boolean
  openAgentExecutor?: 'codex-cli' | 'antigravity-cli' | 'claude-cli'
}

export interface ExecutionStart extends TaskCapabilitySelection {
  brainExecutor?: BrainExecutorConfig
  /** Initial disclosure chosen by the native worker host, independent of grants. */
  initialToolProfile?: 'workflow-html'
  directOutput?: ExecutionDirectOutput
  /** Explicit one-shot page edit. This identifies a document, never grants access to it. */
  editPageId?: string
  /** Local Studio drafts accept a proposal through the owning editor, without tools. */
  studioProposal?: true
  /** Explicit user intent frozen for this task, independent of an already compiled workflow. */
  orchestration?: ExecutionOrchestration
  /** Original composer text when command parsing supplied the planning instruction below. */
  originalInstruction?: string
  /** Optional validated orchestration data. It never grants tools, files or document targets. */
  workflow?: import('./workflow').WorkflowDefinition
  /** A reviewed board with declared slots. Only the run host can resolve current sources. */
  pendingStudioPlan?: import('./studioPlan').StudioPlan
  /** User-selected workflow locked for this run while action/target remain invocation-bound. */
  lockedWorkflow?: import('./studioPlan').StudioPlan
  conversationId: string
  taskId: string
  instruction: string
  /** Conversation preference copied when this task was accepted; later changes are ordered steering. */
  advancementMode?: ExecutionAdvancementMode
  selection: ModelSelection
  /** New-root setting, fixed for this root and all descendant tasks. */
  nativeConcurrencyLimit?: number
  /** Explicit speech route frozen when Main accepted this task, independent of text/image roles. */
  speechSelection?: SpeechSelectionSnapshot
  toolSelections?: FrozenToolSelections
  /** Optional visual fallback fixed when this task was accepted. */
  visionSelection?: ModelSelection
  /** Optional user-selected no-tool compression route; absent uses the frozen main model. */
  compressionSelection?: ModelSelection
  compressionUnavailableReason?: string
  visionUnavailableReason?: string
  /** User-visible role/connection revisions; host role freezing rejects later changes. */
  disclosedSettings?: DisclosedExecutionSettings
  documents: readonly { documentId: string; epoch?: string; revision?: number; pinned?: boolean;
    canvasPoint?: ExecutionSendInput['documents'][number]['canvasPoint']
    glxSelection?: ExecutionSendInput['documents'][number]['glxSelection']
    /** Optional UI descriptions of relationships or cells, separate from authorizations. */
    glxReferences?: readonly string[]
    /** Visible HTML quotations, never write targets. Multiple pins can share one source. */
    htmlReferences?: readonly HtmlFocus[]
    writable: readonly ToolTarget[]; selection?: readonly ToolTarget[] }[]
  contentOutput?: ExecutionContentOutput
  materials?: ExecutionMaterials
  webAuthorization?: WebTaskAuthorization
  /** Frozen discovery and references, independent of write authority. */
  fileContext?: ExecutionFileContext
  /** Compiled, frozen attachment/context messages. No path implies a new grant. */
  context?: readonly ModelChatMessage[]
  inputContext?: InputContext
  selectionSource?: PayloadManifest['selectionSource']
  /** Frozen with the task. Absent means the default workspace level. */
  permission?: ExecutionPermissionMode
  /** Canonical root of this space, including an app-managed space. */
  workspaceRoot?: string | null
  /** The space that owns the conversation and its reusable workflows, frozen by Main. */
  workspaceId?: string
  /** Exact files registered by Main from explicit current references/material selections; never a directory grant. */
  boundReadPaths?: readonly string[]
  /** Advisory location frozen from the conversation when Main accepted this task. */
  conversationHome?: ConversationHome
  /** Canonical root containing conversationHome, which may differ after an in-app cross-space move. */
  conversationHomeRoot?: string
}

/** Main also checks the frozen original's filename and representation before launch. */
export function isDirectHtmlPageReference(item: InputAttachmentReference) {
  return item.delivery === 'source' && item.role === 'reference' && item.representationId === 'original-text' && !item.region
}

/** Check the same action before accepting a draft, restoring its queue entry and starting a run. */
export function directOutputIssue(input: ExecutionSendInput | ExecutionStart): string | undefined {
  if (input.directOutput === undefined) return
  if (input.permission === 'read-only') return '只读模式下不能新建网页或改写正文。请先切换修改权限。'
  const start = 'instruction' in input
  if (input.orchestration || (start ? input.workflow || input.pendingStudioPlan || input.studioProposal : input.studioPlan || input.mode === 'adjust'))
    return '新建网页和正文改写需要独立提交，不能作为工作流、画布建议或当前任务的调整。'
  if (typeof input.directOutput === 'object') {
    if (input.contentOutput || input.directOutput.action !== 'deliver' || !input.directOutput.to)
      return '请指定原稿文件进行交付。'
    return
  }
  if (input.materials || input.fileContext || input.webAuthorization)
    return '本次操作无法读取工作区引用、课程材料或使用网页授权。请移除这些引用，或作为普通任务发送。'
  const attachments = start ? input.inputContext?.attachments : input.attachments
  if (input.directOutput === 'html') {
    if (input.documents.length || input.contentOutput) return '新建网页会创建独立草稿，请移除已有文档和选区引用。'
    if (attachments?.some(item => item.role === 'target' || item.region || item.delivery === 'source' && !isDirectHtmlPageReference(item)))
      return '新建网页可直接发送整张参考图片，也可将完整 HTML 网页作为参考文件附上。请取消区域选择。'
    return
  }
  const output = input.contentOutput, document = input.documents[0]
  if (input.directOutput !== 'text' || input.documents.length !== 1 || !document || document.selection?.length !== 1
    || !output || output.htmlElement || output.documentId !== document.documentId
    || !(output.target.kind === 'html-author-field' && output.target.field === 'text' && output.target.record.kind === 'text')
    || JSON.stringify(document.selection[0]) !== JSON.stringify(output.target))
    return '请只选择一处网页或程序中的文字进行改写。修改图片、样式或其他属性请使用普通任务。'
  if (attachments?.length) return '正文改写只使用所选文字和本次要求。请移除附件，或作为普通任务发送。'
}
export type ExecutionStatus = 'queued' | 'running' | 'stopping' | 'stopped' | 'partial' | 'completed' | 'failed' | 'interrupted'
/** Original frozen-review identity and bounds, not a reusable preview or write grant. */
export interface FrozenReviewRunIdentity extends FrozenReviewIdentity {
  limits: { requests: number; actions: number; tools: number }
  budgetExhausted?: boolean
}
export const executionNodeRoles = ['main_session', 'author', 'visual_review', 'final_reply', 'worker', 'open_agent', 'host_deliver'] as const
export type ExecutionNodeRole = typeof executionNodeRoles[number]

export interface ExecutionToolRecord {
  role?: ExecutionNodeRole
  nodeId?: string
  waitReason?: string
  readyAudio?: ReadyAudio[]
  mediaJob?: { jobId: string; path: string; requestDigest: string; status: 'in_progress' | 'completed' | 'failed' | 'unknown' }
  readyImage?: { path: string; jobId: string; requestDigest: string; mimeType: string; resourceId: string }
  /** Host applications share canonical receipts without inventing provider tool calls. */
  origin?: 'host'
  /** Host receipt: this old call was cancelled at a safe boundary before dispatch. */
  notInvokedReason?: 'steering' | 'workflow' | 'kept-current'
  callId: string
  providerCallId: string
  requestId: string
  call: ModelToolCall
  /** The host confined this matrix to its source selection for this call alone. */
  officeSelectionForCall?: true
  /** Host-selected path for a local media job, recorded before synthesis. */
  audioDestination?: string
  state: 'pending' | 'executing' | 'returned'
  result?: ToolResult
  /** Actual tool dispatch, before any approval wait. */
  startedAt?: number
  /** Durable timestamp makes a reconstructed commit event identical after a crash. */
  receiptTime?: number
  /** Derived from host-issued handles before dispatch; never supplied in model arguments. */
  effectTargets?: Array<{ documentId: string; target: ToolTarget; epoch?: string }>
  /** Canonical file paths returned by the host's mutation preflight before dispatch. */
  effectPaths?: string[]
  /** Journal positions of an explicit local exploration. Its original history stays readable. */
  exploration?: { fromMessage: number; returnMessage?: number }
  /** Host-normalized intent from a missing-parent create refusal; never a successful preflight or effect. */
  rejectedCreationPath?: string
  /** Canonical authored fields captured before dispatch; absent means the host cannot prove coverage. */
  writeScopes?: Array<{ documentId: string; epoch: string; paths: string[][] }>
  /** The initial file version is immutable even if later saves update the run's path binding. */
  hostCreatedCourse?: Pick<SavedCourseIdentity, 'fileVersion' | 'projectId' | 'savedRevision'>
  /** A host creation gate's captured version, kept outside the public model tool arguments. */
  hostExpectedDocument?: { documentId: string; epoch: string; revision: number }
  /** Validated delivery intent removed from file.patch before gateway dispatch. */
  /** A new entry has no document identity until its actual create receipt. */
  revisionDelivery?: { documentId?: string; path: string; destination?: string; format?: 'mp4' | 'playback-html'
    video?: import('./videoExport').VideoOptions; playback?: string; playbackSourceVersion?: string; reuseDestination?: boolean; check?: unknown; members?: string[]; preserveDraft?: true }
  /** Original checked scopes narrow host-created repair jobs; model input cannot supply these facts. */
  hostTaskTargets?: Array<{ path: string; documentId: string; epoch: string; target: unknown }>
  /** Host capture/vision delivery failure after an observation receipt was returned. */
  observationFailure?: { message: string; outcome?: ModelFailure['outcome'] }
}
/** Union of completed model intervals. Media and machine expenses are supplied
 * separately in the caller's accounting currency and never converted to AU. */
export function executionMetrics(requests: readonly ExecutionModelRecord[], costs: { mediaCost?: number; localCost?: number } = {}) {
  let elapsedMs = 0, end = 0, au = 0, missingUsage = 0
  const byRole: Partial<Record<ExecutionNodeRole | 'unknown', number>> = {}
  const intervals: [number, number][] = []
  for (const request of requests) {
    const { timing, usage } = request
    if (timing?.completedAt !== undefined) intervals.push([timing.preparationStartedAt, timing.completedAt])
    const input = usage?.inputTokens ?? request.inputTokens, output = usage?.outputTokens ?? request.outputTokens
    if (input === undefined || output === undefined) { missingUsage++; continue }
    const cached = usage?.cachedInputTokens ?? 0
    const units = Math.max(0, input - cached) + 0.05 * cached + 5 * output
    const role = request.role ?? 'unknown'
    byRole[role] = (byRole[role] ?? 0) + units
    au += units
  }
  for (const [start, stop] of intervals.sort((a, b) => a[0] - b[0])) {
    elapsedMs += Math.max(0, stop - Math.max(start, end))
    end = Math.max(end, stop)
  }
  return { elapsedMs, au, byRole, missingUsage, ...costs }
}

export interface ReadyAudio {
  jobId?: string
  path: string
  requestDigest: string
  resourceId: string
  kind: 'speech' | 'music' | 'sfx'
  model?: string
  voice?: string
  speed?: number
  cue?: string
  durationSeconds?: number
  speechSpans?: readonly (readonly [number, number])[]
  clippedAtEnd?: boolean
  collapsedTake?: boolean
}
export interface ExecutionModelRecord {
  role?: ExecutionNodeRole
  nodeId?: string
  waitReason?: string
  requestId: string
  /** Auxiliary requests are metered alongside conversation requests and have no chat message. */
  kind?: 'visual-analysis' | 'context-summary' | 'file-author' | 'page-repair' | 'component-creation' | 'game-author'
  /** Public answer only. The private composition response is not a conversation turn. */
  componentAnswer?: string
  selection?: { connectionId: string; connectionRevision: number; provider: string; model: string; billingKind: string }
  state: 'sending' | 'completed' | 'failed'
  actualModel?: string
  responseId?: string
  /** Actual provider terminal label; tool arguments are validated independently. */
  finishReason?: string
  /** The endpoint's original truncation reason; normalized length alone does not identify a task limit. */
  finishDetails?: { reason: string; limit?: 'output' | 'context' }
  /** Exact message appended from this completed conversation request; auxiliary requests have none. */
  assistantMessageIndex?: number
  failure?: ModelFailure
  payload?: { phase: 'initial' | 'dynamic'; digest: string; serializedBytes: number;
    prefix?: { previousRequestId: string; stableBytes: number; previousBytes: number;
      firstDifference: 'instructions' | 'tools' | 'messages' | 'parameters' | 'identical' } }
  firstEventWaitMs?: number
  firstContentWaitMs?: number
  /** Diagnostic clocks only. Preparation can include context summarization, not just CPU work. */
  timing?: {
    preparationStartedAt: number
    preparationFinishedAt: number
    adapterEnteredAt?: number
    completedAt?: number
    provider?: import('./modelProvider').ModelProviderTiming
    /** Time spent consuming yielded events, including awaited persistence/display; not upstream generation time. */
    consumption?: { events: number; totalMs: number; maxMs: number }
  }
  /** Local unfinished content only; never calls, model messages, effects or replay inputs. */
  argumentDrafts?: Array<{ state: 'incomplete-prefix'; providerCallId?: string; toolName?: string; argumentsText: string }>
  /** Uncommitted author text at a broken stream, never an operation or a receipt. */
  authorDraft?: string
  /** Latest cumulative provider report for this request; never summed across stream events. */
  usage?: import('./modelProvider').ModelUsage
  /** Provider-reported counters, not balances; used to size the working context. */
  inputTokens?: number
  outputTokens?: number
}
/** A model-authored use/progression choice bound by the host to one real work. */
export interface ExperienceFlowDecision {
  documentId: string
  /** Designed flow includes in-content actions; open works need no explicit progression. */
  mode: 'designed' | 'existing' | 'open'
  summary: string
  sourceRefs?: string[]
}
/** Advisory task memory. The frozen input, host receipts and grants remain authoritative. */
export interface WorkingNote {
  /** A short host-derived pointer to the user's original instruction, not a replacement for it. */
  goal: string
  /** Only host/user code may populate this field; task.note cannot change it. */
  userConstraints: string[]
  /** Model working choices. A sourceRef identifies an existing host input or returned tool call, not proof of the claim. */
  decisions: Array<{ text: string; reason?: string; sourceRefs?: string[] }>
  /** Host-bound choices per work, never a navigation requirement, completion proof or permission. */
  experienceFlows?: ExperienceFlowDecision[]
  /** Required work for the user's current requested result; optional improvements belong in followUps. */
  remaining: string[]
  /** Advisory optional improvements. Never completion evidence or an unfinished-operation obligation. */
  followUps?: string[]
  openQuestions: string[]
  risks: string[]
}
/** Main-observed saved V10 identity; it locates the same work without granting additional targets. */
export type ExecutionDocumentBinding = SavedCourseIdentity
/** Only an unstarted delegation may consume this confirmed author output.
 * The tool journal owns the production choice and, once dispatched, its effects. */
export interface PendingAuthorHandoff {
  requestId: string
  callId: string
  steering: number
  production: ModelToolCall['input']
  operations: Array<{ main: boolean; call: ModelToolCall; authorVersion?: string }>
  versions: Array<[string, { version: string; sampled: boolean; referenceOnly?: true; referenceVersion?: string
    ranges?: Array<{ version: string; offset: number; text: string; toEnd: boolean; submitted?: true }> }]>
  note?: string
  frames?: number[]
  reviewed?: number
  exportCurrent?: boolean
}

export interface ExecutionRunRecord {
  pendingAuthorHandoff?: PendingAuthorHandoff
  brainExecutor?: BrainExecutorConfig
  schemaVersion: 1
  previewDeltas?: import('./toolPorts').PreviewDelta[]
  /** A preview in the current Studio draft. This response never writes the project. */
  storyboardSuggestionIndex?: number
  /** ThinExecutionEngine owns graph progress in this same durable run, not a second journal. */
  workflow?: import('./workflow').WorkflowState
  /** Main-owned parent/job identity; model input cannot supply this relationship. */
  delegatedBy?: { runId: string; jobId: string }
  /** Kept in the existing journal. DOM state, handles and the live grant never persist. */
  frozenReview?: FrozenReviewRunIdentity
  runId: string
  version: number
  input: ExecutionStart
  status: ExecutionStatus
  createdAt: number
  updatedAt: number
  messages: ModelChatMessage[]
  /** Provenance of host-created data messages; originals remain at these journal positions. */
  hostDataMessageIndexes?: number[]
  /** Index of the saved-file receipt shown in place of a final model response. */
  deliveryReplyIndex?: number
  initialMessageCount: number
  /** Stable original-message position. The initial payload manifest describes the actual sent projection. */
  initialUserMessageIndex?: number
  initialPayload?: PayloadManifest
  /** File bindings observed by Main at run preparation; used only to locate ancestor resources. */
  documentPaths?: Record<string, string>
  /** Successful save/open bindings, keyed by the document session actually associated with this run. */
  documentBindings?: Record<string, ExecutionDocumentBinding>
  /** Host-created current-run mechanical assembly. Not an author project or user destination. */
  assemblyRoot?: string
  firstUsableDraftAt?: number
  requests: ExecutionModelRecord[]
  tools: ExecutionToolRecord[]
  /** Durable user adjustments; the original provider, grant and input remain frozen. */
  steering?: { submissionId: string; text: string; senderRunId?: string; replyJob?: string; senderRole?: string;
    advancementMode?: ExecutionAdvancementMode; acceptedAt: number; messageIndex?: number; appliedAt?: number }[]
  failure?: { code: string; message: string; outcome?: ModelFailure['outcome'] }
  /** Fact summary contains only actual tool returns; it cannot grant permissions. */
  compacted?: { atRequest: number; facts: string; fromMessage?: number
    /** Model-authored note merged from the archived excerpt; advisory, never a new grant. */
    summary?: string
    /** Only a completed summary advances this exclusive source-message watermark. */
    summaryThroughMessage?: number
    /** Messages before this index were re-projected with bounded text excerpts. */
    boundedThroughMessage?: number
    /** The per-message text threshold used for that bounded projection. */
    boundedTextLimit?: number
    /** Cross-turn summary coverage uses frozen history source identities, never the mutable sent positions. */
    history?: { sourceIds: string[]; summary: string } }
  /** Optional additive checkpoint field; older runs remain readable without migration. */
  workingNote?: WorkingNote
  /** Explicit remaining-section update, including an empty list. Absence may use the prior task note. */
  workingNoteRemainingUpdated?: boolean
  /** Advisory semantic goal continuation. It confers no document, export, file or history authority. */
  goalContinuationRunId?: string
  /** Advisory unresolved goal, separate from tool settlement and transport completion. */
  remainingGoal?: string[]
  /** Non-blocking HTML diagnostics and attachment notes for the draft creation event, including recovery. */
  htmlDraftNotice?: string
  continuedFrom?: string
  /** Explicit user continuation only. Conversation memory/queued messages do not inherit delivery obligations. */
  taskContinuedFrom?: string
  /** Host-verified image resource reissued from an ancestor run under this run's authority. */
  hostContinuationImages?: Array<{ sourceRunId: string; sourceJobId: string; resourceId: string;
    sourceDocumentId: string; destinationDocumentId: string; documentId: string; resource: string }>
  /** Image owner identities by original message index; context.read preserves these sources. */
  imageContextSources?: Record<number, string[]>
  /** Historical auxiliary vision receipts. Later success settles only the same original source. */
  visualAnalyses?: Array<{ source: string; sourceMessage: string; status: 'analyzed' | 'vision-unavailable'; reason?: string }>
}

/** The latest accepted preference, derived from the original freeze and its ordered adjustments. */
export function executionAdvancementMode(record: Pick<ExecutionRunRecord, 'input' | 'steering'>): ExecutionAdvancementMode | undefined {
  return record.steering?.filter(value => value.advancementMode && !value.senderRunId).at(-1)?.advancementMode ?? record.input.advancementMode
}
