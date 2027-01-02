import { videoOptionsSchema } from './videoExport'
import { studioPlanSchema, type StudioPlan } from './studioPlan'
import { workflowLibraryRequestSchema } from './workflowLibrary'
import { executionFileContextSchema, officeOnlySchema, type ExecutionFileContext } from './fileContext'
import { acpDesktopRequestSchema, type AcpDesktopRequest, type AcpDesktopResult, type AcpSendInput, type AcpSnapshotEvent } from './acpDesktop'
import { z } from 'zod'
import { validHomePath, conversationDefaultWorkflowSchema, draftTargetSchema, executionAdvancementModeSchema, type ConversationDefaultWorkflow, type ExecutionAdvancementMode, type ConversationElementScope, type ConversationRecord, type WorkspaceRecord } from './conversations'
import { executionDirectOutputs, type ExecutionDirectOutput, type ExecutionContentOutput, type ExecutionOrchestration, type ExecutionRunRecord } from './execution'
import type { ExecutionEventSearchInput, ExecutionEventSearchPage, ExecutionBlobRef, ExecutionEvent, ExecutionEventPage, ExecutionProjection } from './executionEvents'
import type { EditEvent, EditSessionSnapshot } from './editSession'
import { inputAttachmentReferenceSchema, type InputAttachmentReference } from './attachments'
import { executionRoles, type ExecutionRole, type ExecutionSelectionSnapshot, type ExecutionSettingsView } from './executionSettings'
import { userAnswerSchema, type UserAnswer } from './userQuestion'
import { approvalDecisionSchema, executionPermissionModeSchema, type ApprovalDecision, type ExecutionPermissionMode } from './executionPermission'
import { lessonAuthoringMaterialSelectionSchema } from '../lessonAuthoring'
import { componentAuthorRecordSchema } from '../html/preview/contracts'
import { taskCapabilitySelectionSchema } from './taskCapabilities'

const id = z.string().min(1), index = z.number().int().nonnegative()
const textFragmentSchema = z.object({ kind: z.literal('markdown-range'), from: index, to: index }).strict().refine(value => value.to >= value.from)
const executionEditTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('markdown-range'), from: index, to: index }).strict().refine(value => value.to > value.from),
  z.object({ kind: z.literal('text-selection'), fragments: z.array(z.object({ target: textFragmentSchema,
    separatorBefore: z.string().optional() }).strict()).min(1) }).strict(),
  z.object({ kind: z.literal('html-author-field'), authorKey: id, field: z.enum(['text', 'src']), record: componentAuthorRecordSchema,
    source: z.object({ from: index, to: index, quote: z.enum(['"', "'", '']).optional() }).strict().refine(value => value.to >= value.from).optional() }).strict(),
])
export const executionSelectionTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('course-surface'), surfaceId: id, stateId: id.nullable().optional() }).strict(),
  z.object({ kind: z.literal('course-instance'), surfaceId: id, instanceId: id, stateId: id.nullable().optional() }).strict(),
  // A GLX original can be open without a page or a placed instance.
  z.object({ kind: z.literal('source-asset'), path: id }).strict(),
  ...executionEditTargetSchema.options,
])
export type ExecutionSelectionTarget = z.infer<typeof executionSelectionTargetSchema>
export const executionContentOutputSchema = z.object({ kind: z.literal('content'), documentId: id,
  target: executionEditTargetSchema, htmlElement: z.literal(true).optional(), visibleContext: z.string().max(1200).optional() }).strict()
export const executionMaterialsSchema = z.object({ target: z.object({ lessonId: id, rootPath: id }).strict(),
  selections: z.array(lessonAuthoringMaterialSelectionSchema) }).strict()
export type ExecutionMaterials = z.infer<typeof executionMaterialsSchema>
export const webTaskAuthorizationSchema = z.object({ origins: z.array(z.string().url()), actions: z.array(z.enum(['submit', 'upload', 'download'])) }).strict()
export type WebTaskAuthorization = z.infer<typeof webTaskAuthorizationSchema>
const scope = z.union([z.object({ kind: z.literal('document') }).strict(), executionSelectionTargetSchema])
  .refine((target): boolean => target.kind !== 'source-asset', '原件引用不提供写入授权')
/** A quote from the visible HTML view. Neither a source address nor a write grant. */
const htmlFocusSchema = z.object({
  page: z.object({ index, count: z.number().int().positive(), title: z.string().max(120), text: z.string().max(1200).optional() })
    .strict().refine(page => page.index < page.count).optional(),
  element: z.object({ label: z.string().min(1).max(120), location: z.string().min(1).max(8192) }).strict().optional(),
}).strict().refine(value => !!(value.page || value.element))
export type HtmlFocus = z.infer<typeof htmlFocusSchema>
export const executionDocumentReferenceSchema = z.object({ documentId: id, epoch: id, revision: index, writable: z.array(scope), selection: z.array(executionSelectionTargetSchema).min(1).optional(),
  /** Composer identity; independent references may address the same document. */
  referenceId: id.optional(), pinned: z.boolean().optional(), displayLabel: id.optional(),
  htmlFocus: htmlFocusSchema.optional(),
  officeOnly: officeOnlySchema.optional(),
  /** Visible page and selected blocks are context only. They grant no write access. */
  glxSelection: z.object({ pageId: id, blockIds: z.array(id) }).strict().optional(),
  /** Click in surface coordinates, separate from selection/writable targets. */
  canvasPoint: z.object({ surfaceId: id, stateId: id.nullable(), epoch: id, revision: index,
    x: z.number().finite(), y: z.number().finite(), rendered: z.string().max(512).optional() }).strict().optional(),
}).strict()
export type ExecutionDocumentReference = z.infer<typeof executionDocumentReferenceSchema>

// Older submissions have the prepared card but no separate draft restriction.
export function restoreOfficeOnly(documents: ExecutionDocumentReference[], context?: ExecutionFileContext) {
  const card = context?.officeCard, project = card?.project
  if (!card?.restrictToSelection || !project) return documents
  return documents.map(ref => ref.documentId === project.documentId && !ref.officeOnly
    ? { ...ref, officeOnly: { path: card.path, selection: card.selection } } : ref)
}

// An unsent quote from an older build may carry only the explicit warning.
// It can require reselection, but cannot supply an address or authorize edits.
function officeOnlyReference(ref: ExecutionDocumentReference) {
  return ref.officeOnly || /^Office · .+\.(?:docx|xlsx|pptx) · 仅修改选区(?: · |$)/i.test(glxFocusLabel(ref) ?? '')
}

export function officeOnlyIssue(documents: readonly ExecutionDocumentReference[], context?: ExecutionFileContext) {
  const ref = documents.find(officeOnlyReference)
  if (!ref) return
  const card = context?.officeCard, limit = ref.officeOnly
  if (!limit?.selection || documents.length !== 1 || !card?.restrictToSelection || !card.project
    || card.project.documentId !== ref.documentId || card.project.epoch !== ref.epoch
    || !card.selection || card.path !== limit.path
    || JSON.stringify(officeOnlySchema.shape.selection.parse(limit.selection))
      !== JSON.stringify(officeOnlySchema.shape.selection.parse(card.selection)))
    return '“仅修改选区”无法确认原选区。请回到原件重新选择，或明确切换引用范围。'
}

export function acpOfficeOnlyIssue(documents: readonly ExecutionDocumentReference[]) {
  if (documents.some(officeOnlyReference))
    return '“仅修改选区”需要果铃内置入口。请切回果铃内置，或明确切换引用范围。'
}

/** A visible relationship label is read context. It cannot be used as a tool address. */
export function glxFocusLabel(reference?: Pick<ExecutionDocumentReference, 'documentId' | 'referenceId' | 'displayLabel'>) {
  return reference?.referenceId?.startsWith(reference.documentId + ':glx-focus:') ? reference.displayLabel : undefined
}

/** The visible page and selected blocks describe the user's focus. They never
 * turn an ordinary request into a writer for the enclosing document. */
export function glxPageSelections(document: { glxSelection?: ExecutionDocumentReference['glxSelection']
  selection?: readonly import('./tools').ToolTarget[] }) {
  const pages = new Map<string, Set<string>>()
  const remember = (pageId: string, blockIds: readonly string[]) => {
    const ids = pages.get(pageId) ?? new Set<string>()
    for (const id of blockIds) ids.add(id)
    pages.set(pageId, ids)
  }
  const focus = document.glxSelection
  if (focus) remember(focus.pageId, focus.blockIds)
  for (const target of document.selection ?? []) {
    if (target.kind === 'course-surface') remember(target.surfaceId, [])
    if (target.kind === 'course-instance') remember(target.surfaceId, [target.instanceId])
  }
  return Array.from(pages, ([pageId, ids]) => ({ pageId, blockIds: [...ids] }))
}
const disclosedRoleSchema = z.object({ connectionId: id, connectionRevision: index, provider: id, model: id,
  billingKind: z.enum(['metered', 'token-plan', 'subscription', 'prepaid', 'unknown']) }).strict()
const disclosedSettingsSchema = z.object({ profileRevision: index, roles: z.object({
  conversation: disclosedRoleSchema.nullable(), vision: disclosedRoleSchema.nullable(),
  imageGenerate: disclosedRoleSchema.nullable(), imageEdit: disclosedRoleSchema.nullable(),
  compression: disclosedRoleSchema.nullable().optional(),
}).strict() }).strict()
export type DisclosedExecutionSettings = z.infer<typeof disclosedSettingsSchema>
/** Non-secret identity of the settings shown in the send disclosure. */
export function disclosedExecutionSettings(view: ExecutionSettingsView): DisclosedExecutionSettings {
  const roles = {} as DisclosedExecutionSettings['roles']
  for (const role of executionRoles) {
    const selected = view.profile.roles[role]
    const connection = selected && view.connections.find(item => item.connection.id === selected.connectionId)?.connection
    roles[role] = selected && connection ? { connectionId: connection.id, connectionRevision: connection.revision,
      provider: connection.provider, model: selected.model, billingKind: connection.billing.kind } : null
  }
  return { profileRevision: view.profile.revision, roles }
}
export function matchesDisclosedSelection(disclosed: DisclosedExecutionSettings, selected: ExecutionSelectionSnapshot): boolean {
  const expected = disclosed.roles[selected.role as ExecutionRole]
  return Boolean(expected && disclosed.profileRevision === selected.profileRevision
    && expected.connectionId === selected.connection.id && expected.connectionRevision === selected.connection.revision
    && expected.provider === selected.connection.provider && expected.model === selected.model
    && expected.billingKind === selected.connection.billing.kind)
}
const identity = { workspaceId: id, conversationId: id }
/** A conversation home sent by the renderer; `missing` is only ever set by Main. */
const conversationHomeSchema = z.object({ kind: z.enum(['folder', 'file']), path: z.string().refine(validHomePath, '会话所属位置无效') }).strict()
export type ConversationHomeInput = z.infer<typeof conversationHomeSchema>
export const executionSubmissionModeSchema = z.enum(['queue', 'adjust'])
export type ExecutionSubmissionMode = z.infer<typeof executionSubmissionModeSchema>
export type ExecutionSubmissionState = 'queued' | 'starting' | 'accepted' | 'failed' | 'cancelled'
const rendererTimingStampSchema = z.object({ clockInstanceId: id, timeOriginMs: z.number().finite().nonnegative(),
  monotonicMs: z.number().finite().nonnegative(), wallTimeMs: z.number().finite().nonnegative() }).strict()
export type RendererTimingStamp = z.infer<typeof rendererTimingStampSchema>
/** Renderer and Main keep separate monotonic clocks; timeOrigin is an explicit alignment estimate. */
export function captureRendererTiming(): RendererTimingStamp {
  return { clockInstanceId: String(performance.timeOrigin), timeOriginMs: performance.timeOrigin,
    monotonicMs: performance.now(), wallTimeMs: Date.now() }
}
export const brainCliExecutorKindSchema = z.enum(['codex-cli', 'antigravity-cli', 'claude-cli'])
export const brainExecutorChoiceSchema = z.object({
  kind: z.union([brainCliExecutorKindSchema, z.literal('raw-model')]),
  model: z.string().trim().min(1).optional(),
  effort: z.string().trim().min(1).optional(),
  allowApprovalInterceptionFallback: z.boolean().optional(),
  openAgentExecutor: brainCliExecutorKindSchema.optional(),
}).strict()
export type BrainExecutorChoice = z.infer<typeof brainExecutorChoiceSchema>

export const executionDirectOutputSchema = z.union([z.enum(executionDirectOutputs),
      z.object({ action: z.literal('deliver'), to: id, offline: id.optional(), playback: id.optional(), mp4: id.optional(),
        save: z.boolean().optional(), video: videoOptionsSchema.partial().optional() }).strict()])

export const executionDesktopRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('acp'), request: acpDesktopRequestSchema }).strict(),
  z.object({ type: z.literal('acp-send'), ...identity, ...taskCapabilitySelectionSchema.shape, submissionId: z.uuid(), expectedRevision: index, text: z.string().refine(value => value.trim().length > 0), documents: z.array(executionDocumentReferenceSchema), permission: executionPermissionModeSchema, fileContext: executionFileContextSchema.optional() }).strict(),
  z.object({ type: z.literal('workspace'), root: z.string().min(1).max(32767).nullable() }).strict(),
  z.object({ type: z.literal('workflow-library'), workspaceId: id, request: workflowLibraryRequestSchema }).strict(),
  z.object({ type: z.literal('conversations'), workspaceId: id }).strict(),
  z.object({ type: z.literal('create-conversation'), workspaceId: id, title: z.string().optional(), home: conversationHomeSchema.optional(),
    element: z.object({ kind: z.literal('element'), documentId: id, label: z.string().min(1) }).strict().optional() }).strict(),
  z.object({ type: z.literal('set-conversation-home'), ...identity, home: conversationHomeSchema.nullable() }).strict(),
  z.object({ type: z.literal('set-advancement-mode'), ...identity, advancementMode: executionAdvancementModeSchema }).strict(),
  z.object({ type: z.literal('set-default-workflow'), ...identity, defaultWorkflow: conversationDefaultWorkflowSchema.nullable() }).strict(),
  z.object({ type: z.literal('conversation'), ...identity }).strict(),
  z.object({ type: z.literal('open-reply-html'), ...identity, runId: id, source: z.string().min(1) }).strict(),
  z.object({ type: z.literal('prepare-documents'), ...identity, documents: z.array(executionDocumentReferenceSchema), permission: executionPermissionModeSchema.optional(),
    restorePins: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('draft'), ...identity, expectedRevision: index, text: z.string(), documents: z.array(executionDocumentReferenceSchema), attachments: z.array(inputAttachmentReferenceSchema).default([]), draftTarget: draftTargetSchema.optional() }).strict(),
  z.object({ type: z.literal('rename-conversation'), ...identity, expectedRevision: index, title: z.string().min(1) }).strict(),
  z.object({ type: z.literal('delete-conversation'), ...identity, expectedRevision: index }).strict(),
  z.object({ type: z.literal('send'), ...identity, submissionId: z.uuid(), expectedRevision: index, text: z.string(), documents: z.array(executionDocumentReferenceSchema), attachments: z.array(inputAttachmentReferenceSchema).default([]), mode: executionSubmissionModeSchema.default('queue'), retryOfRunId: id.optional(), disclosedSettings: disclosedSettingsSchema.optional(), permission: executionPermissionModeSchema.optional(),
    orchestration: z.literal('workflow').optional(), studioPlan: studioPlanSchema.optional(), directOutput: executionDirectOutputSchema.optional(),
    editPageId: id.optional(), steeringRunId: id.optional(),
    advancementMode: executionAdvancementModeSchema.optional(), contentOutput: executionContentOutputSchema.optional(),
    materials: executionMaterialsSchema.optional(), webAuthorization: webTaskAuthorizationSchema.optional(), fileContext: executionFileContextSchema.optional(),
    brainExecutor: brainExecutorChoiceSchema.optional(),
    clientTiming: z.object({ click: rendererTimingStampSchema, invoke: rendererTimingStampSchema }).strict().optional() }).strict(),
  z.object({ type: z.literal('timing'), ...identity, submissionId: z.uuid(), stage: z.literal('renderer.first-visible'),
    stamp: rendererTimingStampSchema, itemId: id }).strict(),
  z.object({ type: z.literal('submission'), ...identity, submissionId: z.uuid() }).strict(),
  z.object({ type: z.literal('submissions'), ...identity }).strict(),
  z.object({ type: z.literal('run-queued'), ...identity, submissionId: z.uuid() }).strict(),
  z.object({ type: z.literal('delete-submission'), ...identity, submissionId: z.uuid() }).strict(),
  z.object({ type: z.literal('pause-queue'), ...identity, reason: z.literal('user').optional(), onlyIfPending: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('resume-queue'), ...identity }).strict(),
  z.object({ type: z.literal('run'), runId: id, display: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('delegation-child'), ...identity, parentRunId: id, jobId: id }).strict(),
  z.object({ type: z.literal('delegation-artifact'), ...identity, parentRunId: id, jobId: id, name: id }).strict(),
  z.object({ type: z.literal('delegation-stop'), ...identity, parentRunId: id, jobId: id }).strict(),
  z.object({ type: z.literal('delegation-message'), ...identity, parentRunId: id, jobId: id, text: z.string().trim().min(1), submissionId: z.uuid() }).strict(),
  z.object({ type: z.literal('delegation-resume'), ...identity, parentRunId: id, jobId: id, text: z.string().trim().min(1), submissionId: z.uuid() }).strict(),
  z.object({ type: z.literal('browser-control'), ...identity, runId: id, action: z.enum(['status', 'takeover', 'resume']) }).strict(),
  z.object({ type: z.literal('browser-viewport'), ...identity, runId: id, visible: z.boolean(), bounds: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().positive(), height: z.number().finite().positive() }).strict().optional() }).strict(),
  z.object({ type: z.literal('change-review'), ...identity, runId: id, offset: index.optional(), limit: z.number().int().min(1).max(100).optional() }).strict(),
  z.object({ type: z.literal('change-rollback'), ...identity, runId: id, entryId: id }).strict(),
  z.object({ type: z.literal('checkpoint'), ...identity, runId: id }).strict(),
  z.object({ type: z.literal('fork-checkpoint'), ...identity, runId: id, instruction: z.string().optional() }).strict(),
  z.object({ type: z.literal('stop'), runId: id }).strict(),
  z.object({ type: z.literal('answer'), runId: id, callId: id, answer: userAnswerSchema,
    currentDraft: z.array(z.object({ documentId: id, epoch: id, revision: index }).strict()).optional() }).strict(),
  z.object({ type: z.literal('approve'), runId: id, callId: id, decision: approvalDecisionSchema }).strict(),
  z.object({ type: z.literal('events'), conversationId: id, after: index.optional(), limit: z.number().int().min(1).max(5000).optional() }).strict(),
  z.object({ type: z.literal('search-events'), conversationId: id, query: z.string().trim().min(1), after: index.optional(), limit: z.number().int().min(1).max(100).optional() }).strict(),
  z.object({ type: z.literal('timeline'), conversationId: id, consumerId: id.optional() }).strict(),
  z.object({ type: z.literal('timeline-window'), ...identity, consumerId: id, userHistoryRevision: index,
    userHistoryOffset: index.optional(), includeEndedRuns: z.boolean().optional(), start: index.optional(), limit: z.number().int().min(1).max(100).optional(), anchorKey: id.optional(),
    groups: z.record(id, z.object({ itemStart: index.optional(), itemLimit: z.number().int().min(1).max(100).optional(), fileStart: index.optional(), fileLimit: z.number().int().min(1).max(100).optional() }).strict()).optional() }).strict(),
  z.object({ type: z.literal('timeline-group'), ...identity, consumerId: id, userHistoryRevision: index,
    userHistoryOffset: index.optional(), key: id, itemStart: index.optional(), itemLimit: z.number().int().min(1).max(100).optional(), fileStart: index.optional(), fileLimit: z.number().int().min(1).max(100).optional() }).strict(),
  z.object({ type: z.literal('timeline-body'), ...identity, consumerId: id, userHistoryRevision: index,
    userHistoryOffset: index.optional(), runId: id, itemId: id, part: index, offset: index.optional(), maxChars: z.number().int().positive().optional(), complete: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('release-timeline'), conversationId: id, consumerId: id }).strict(),
  z.object({ type: z.literal('blob'), conversationId: id, ref: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), bytes: index, mime: z.literal('text/plain;charset=utf-8') }).strict() }).strict(),
  z.object({ type: z.literal('edits'), documentId: id }).strict(),
  z.object({ type: z.literal('element-change'), submissionId: id }).strict(),
  z.object({ type: z.literal('element-revert'), submissionId: id, direction: z.enum(['undo', 'redo']), force: z.boolean().optional() }).strict(),
])
export interface ExecutionWorkspace { workspace: WorkspaceRecord; conversations: ConversationRecord[]; recoveryIssues?: string[]; archivedDrafts?: number }
export interface ExecutionSendInput {
  directOutput?: ExecutionDirectOutput
  editPageId?: string
  studioPlan?: StudioPlan
  workspaceId: string
  conversationId: string
  submissionId: string
  clientTiming?: { click: RendererTimingStamp; invoke: RendererTimingStamp }
  expectedRevision: number
  text: string
  orchestration?: ExecutionOrchestration
  advancementMode?: ExecutionAdvancementMode
  documents: ExecutionDocumentReference[]
  contentOutput?: ExecutionContentOutput
  materials?: ExecutionMaterials
  webAuthorization?: WebTaskAuthorization
  /** Open-file discovery and references; never grants write scope. */
  fileContext?: ExecutionFileContext
  brainExecutor?: BrainExecutorChoice
  attachments?: InputAttachmentReference[]
  mode?: ExecutionSubmissionMode
  /** The run shown when the user chose to adjust it. A newer conversation revision cannot retarget it. */
  steeringRunId?: string
  /** Explicit continuation of a terminal run. Repeated requests for that run reuse its child submission. */
  retryOfRunId?: string
  /** Renderer route precondition; Main rejects a changed route before accepting this submission. */
  disclosedSettings?: DisclosedExecutionSettings
  /** Frozen for this task; Main enforces it. Absent means the default workspace level. */
  permission?: ExecutionPermissionMode
}
export interface ExecutionSubmissionRecord {
  directOutput?: ExecutionDirectOutput
  editPageId?: string
  studioPlan?: StudioPlan
  /** Accepted steering remains attached to the existing run and its journal. */
  steeringRunId?: string
  submissionId: string
  workspaceId: string
  conversationId: string
  state: ExecutionSubmissionState
  mode: ExecutionSubmissionMode
  text: string
  orchestration?: ExecutionOrchestration
  advancementMode?: ExecutionAdvancementMode
  documents: ExecutionDocumentReference[]
  contentOutput?: ExecutionContentOutput
  materials?: ExecutionMaterials
  webAuthorization?: WebTaskAuthorization
  /** Open-file discovery and references; never grants write scope. */
  fileContext?: ExecutionFileContext
  brainExecutor?: BrainExecutorChoice
  attachments: InputAttachmentReference[]
  /** Frozen when main accepts the submission. Later settings changes affect only later submissions. */
  model: { provider: string; model: string; accountId: string; billing: string }
  createdAt: number
  updatedAt: number
  position?: number
  runId?: string
  retryOfRunId?: string
  failure?: { code: string; message: string }
  queuePausedReason?: 'user'
  permission?: ExecutionPermissionMode
}
export interface ExecutionSendResult { submission: ExecutionSubmissionRecord; conversation: ConversationRecord; run?: ExecutionRunRecord }

/** Status refreshes carry the preview card and usage facts only. The journal
 * remains authoritative for full receipts, media, and continuations. */
export type ExecutionRunDisplay = Pick<ExecutionRunRecord, 'runId' | 'version' | 'status' | 'createdAt' |
  'workflow' | 'delegatedBy' | 'failure' | 'documentPaths' | 'previewDeltas'> & {
  input: Pick<ExecutionRunRecord['input'], 'conversationId' | 'directOutput' | 'selection' | 'permission'>
  requests: Pick<ExecutionRunRecord['requests'][number], 'kind' | 'selection' | 'failure' | 'usage' | 'inputTokens' | 'outputTokens'>[]
  tools: (Pick<ExecutionRunRecord['tools'][number], 'origin' | 'notInvokedReason' | 'state'> & { call: { name: string } })[]
  storyboardProposal?: { version: string; reply: string }
  preview?: { saved: boolean; written?: string; exported?: { name: string; sourceRevision: number }; action?: {
    receipt?: Pick<import('./toolPorts').ActionReceiptFacts, 'operationId' | 'dispatch' | 'application' | 'goal'>
    target?: string; at?: number
  } }
}
/**
 * M15: one element card request's effect on its object. `pending` until the request ends; `none` when it changed
 * nothing of the object; then `applied` or `undone`. `fields` names what it changed; `unavailable` says why the card
 * cannot undo it (a component, a deleted object) — the editor's undo still can.
 */
export interface ElementChangeView {
  submissionId: string
  /** Same acknowledged snapshot as target/content; a new send must retain this baseline. */
  epoch?: string
  revision?: number
  state: 'pending' | 'none' | 'applied' | 'undone'
  fields: string[]
  unavailable?: string
  /** A Runtime's earlier text edits whose original text the request took out of its source; they no longer apply. */
  lostTexts?: string[]
  /** A text card's range now (after the request, or after its undo), for the next request; absent when it cannot be traced. */
  target?: ExecutionSelectionTarget
  /** What that range holds (see textTargetContent); a card checks it before sending the next request. */
  content?: string
}
export type ElementRevertResult =
  | { status: 'applied'; change: ElementChangeView }
  /** Some fields were changed again after the request; nothing was written. */
  | { status: 'conflict'; fields: string[] }
  | { status: 'unavailable'; message: string }
/** Display selection of an already loaded authoritative conversation; never history content or a write authority. */
export interface ExecutionTimelineViewInput {
  workspaceId: string; conversationId: string; consumerId: string; userHistoryRevision: number; userHistoryOffset?: number
}
export function readRunDisplay(api: Pick<ExecutionDesktopAPI, 'run' | 'runDisplay'>, runId: string) {
  return api.runDisplay?.(runId) ?? api.run(runId)
}

export interface ExecutionDesktopAPI {
  openReplyHtml?(input: { workspaceId: string; conversationId: string; runId: string; source: string }):
    Promise<{ documentId: string; missing: string[] }>
  acp?(request: AcpDesktopRequest): Promise<AcpDesktopResult>
  sendAcp?(input: AcpSendInput): Promise<AcpDesktopResult>
  subscribeAcp?(listener: (event: AcpSnapshotEvent) => void): () => void
  workspace(root: string | null): Promise<ExecutionWorkspace>
  conversations(workspaceId: string): Promise<ConversationRecord[]>
  subscribeElementDraftRecovered?(listener: (workspaceId: string) => void): () => void
  /** `element` makes the conversation behind one element's AI card (M15): unlisted, cleared when its document closes. */
  createConversation(workspaceId: string, title?: string, home?: ConversationHomeInput, element?: ConversationElementScope): Promise<ConversationRecord>
  /** Where a conversation belongs (Owner 2026-09-24); advisory metadata that never changes its revision. */
  setConversationHome?(input: { workspaceId: string; conversationId: string; home: ConversationHomeInput | null }): Promise<ConversationRecord>
  setAdvancementMode?(input: { workspaceId: string; conversationId: string; advancementMode: ExecutionAdvancementMode }): Promise<ConversationRecord>
  setDefaultWorkflow?(input: { workspaceId: string; conversationId: string; defaultWorkflow: ConversationDefaultWorkflow | null }): Promise<ConversationRecord>
  conversation(workspaceId: string, conversationId: string): Promise<ConversationRecord | null>
  draft(input: Omit<ExecutionSendInput, 'submissionId' | 'mode' | 'advancementMode' | 'orchestration' | 'directOutput'> & Pick<ConversationRecord, 'draftTarget'>): Promise<ConversationRecord>
  renameConversation(input: { workspaceId: string; conversationId: string; expectedRevision: number; title: string }): Promise<ConversationRecord>
  deleteConversation(input: { workspaceId: string; conversationId: string; expectedRevision: number }): Promise<void>
  prepareDocuments?(input: Pick<ExecutionSendInput, 'workspaceId' | 'conversationId' | 'documents' | 'permission'> & { restorePins?: boolean }): Promise<ExecutionDocumentReference[]>
  send(input: ExecutionSendInput): Promise<ExecutionSendResult>
  timing?(input: { workspaceId: string; conversationId: string; submissionId: string; stage: 'renderer.first-visible';
    stamp: RendererTimingStamp; itemId: string }): Promise<void>
  submission(input: { workspaceId: string; conversationId: string; submissionId: string }): Promise<ExecutionSubmissionRecord | null>
  submissions(input: { workspaceId: string; conversationId: string }): Promise<ExecutionSubmissionRecord[]>
  runQueued?(input: { workspaceId: string; conversationId: string; submissionId: string }): Promise<ExecutionSendResult>
  deleteSubmission(input: { workspaceId: string; conversationId: string; submissionId: string }): Promise<ExecutionSubmissionRecord>
  pauseQueue(input: { workspaceId: string; conversationId: string; reason?: 'user'; onlyIfPending?: boolean }): Promise<void>
  resumeQueue(input: { workspaceId: string; conversationId: string }): Promise<void>
  run(runId: string): Promise<ExecutionRunRecord | null>
  runDisplay?(runId: string): Promise<ExecutionRunDisplay | null>
  delegationChild?(input: import('./delegation').ExecutionDelegationChildIdentity): Promise<import('./delegation').ExecutionDelegationChildDetail>
  delegationArtifact?(input: import('./delegation').ExecutionDelegationChildIdentity & { name: string }): Promise<{ name: string; byteLength: number; text: string | null }>
  delegationStop?(input: import('./delegation').ExecutionDelegationChildIdentity): Promise<import('./delegation').ExecutionDelegationChildView>
  delegationMessage?(input: import('./delegation').ExecutionDelegationChildIdentity & { text: string; submissionId: string }): Promise<import('./delegation').ExecutionDelegationChildView>
  delegationResume?(input: import('./delegation').ExecutionDelegationChildIdentity & { text: string; submissionId: string }): Promise<import('./delegation').ExecutionDelegationChildView>
  browserControl?(input: { workspaceId: string; conversationId: string; runId: string; action: 'status' | 'takeover' | 'resume' }): Promise<{ state: 'agent' | 'human' | 'transition' | 'stopped'; pageUrl?: string; snapshotId?: string }>
  browserViewport?(input: import('./embeddedBrowser').EmbeddedBrowserViewportRequest): Promise<import('./embeddedBrowser').EmbeddedBrowserViewportState>
  changeReview?(input: { workspaceId: string; conversationId: string; runId: string; offset?: number; limit?: number }): Promise<import('./executionReview').ChangeReviewPage>
  changeRollback?(input: { workspaceId: string; conversationId: string; runId: string; entryId: string }): Promise<import('./executionReview').ChangeRollbackResult>
  checkpoint?(input: { workspaceId: string; conversationId: string; runId: string }): Promise<import('./executionReview').UserCheckpointIndex>
  forkCheckpoint?(input: { workspaceId: string; conversationId: string; runId: string; instruction?: string }): Promise<{
    conversation: ConversationRecord; fork: import('./executionReview').ForkDraft }>
  stop(runId: string): Promise<ExecutionRunRecord | null>
  /** Answers the open ask_user question of a live built-in run with the user's own choice. */
  answer?(input: { runId: string; callId: string; answer: UserAnswer; currentDraft?: { documentId: string; epoch: string; revision: number }[] }): Promise<ExecutionRunRecord>
  /** Decides the open modification approval of a live built-in run. */
  approve?(input: { runId: string; callId: string; decision: ApprovalDecision }): Promise<ExecutionRunRecord>
  /** What an element card's request changed on its object, and whether the card can undo or redo it (M15). */
  elementChange?(submissionId: string): Promise<ElementChangeView>
  /** Undoes or redoes an element card's request on its object as one ordinary edit; later edits of the same fields are reported first. */
  revertElement?(input: { submissionId: string; direction: 'undo' | 'redo'; force?: boolean }): Promise<ElementRevertResult>
  events(conversationId: string, after?: number, limit?: number): Promise<ExecutionEventPage>
  searchEvents(input: ExecutionEventSearchInput): Promise<ExecutionEventSearchPage>
  timeline(conversationId: string, consumerId?: string): Promise<ExecutionProjection>
  timelineWindow?(input: ExecutionTimelineViewInput & import('./executionTimelineWindow').ExecutionTimelinePageRequest): Promise<import('./executionTimelineWindow').ExecutionTimelineEntryPage>
  timelineGroup?(input: ExecutionTimelineViewInput & import('./executionTimelineWindow').ExecutionTimelineGroupRequest): Promise<import('./executionTimelineWindow').ExecutionTimelineGroupPage>
  timelineBody?(input: ExecutionTimelineViewInput & import('./executionTimelineWindow').ExecutionTimelineBodyRequest): Promise<import('./executionTimelineWindow').ExecutionTimelineBodyPage>
  releaseTimeline?(conversationId: string, consumerId: string): Promise<void>
  blob(conversationId: string, ref: ExecutionBlobRef): Promise<string>
  edits(documentId: string): Promise<EditSessionSnapshot[]>
  subscribe(listener: (event: ExecutionEvent) => void): () => void
  subscribeEdits(listener: (event: EditEvent) => void): () => void
}
