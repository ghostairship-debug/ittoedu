import { focusPathKey, officeFocus } from './officeFocus'
import { captureGlxOfficeConversation, mergeGlxOfficeContext, officeQuoteCaption } from '../documentFiles/office/glxOfficeConversation'
import { NutChimeMark } from '../ui/NutChimeMark'
import { useXlsxChartSources } from '../documentFiles/html/useXlsxChartSources'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { serializeTsv } from '../documentFiles/office/xlsxGridModel'
import { captureFileContext, refreshFileContextVersions, fileFocusReference, fileReferenceIdentity, fileReferenceLabel, fileReferenceLocation, fileScopeOptions, type FileReferenceChoice } from './composerFileReferences'
import { replaceHeldDocumentScope, resolveFileScope } from './composerReferenceScope'
import type { ExecutionFileReference } from '../../shared/workbench/fileContext'
import { AcpAgentSelector, AcpConfigurationPicker, AcpPermissionRequests, AcpSetupNotice, findAcpConfigurationControl } from '../components/AcpAgentSelector'
import { acpReadOnly, type AcpHostSnapshot } from '../../shared/workbench/acp'
import type { AcpDesktopRequest, AcpDesktopResult } from '../../shared/workbench/acpDesktop'
import { selectionReference, workbenchSelection, type ContextualEditRequest } from './SelectionContextController'
import { elementCards } from './elementCards/elementCardController'
import './selectionContext.css'
import { lazy, Suspense, forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Workflow, File, Folder, Plus, MoreHorizontal, Sparkles, Pin, X, Paperclip, Images, Send, MessageSquare, Square, ListPlus, Pencil, Pause, Monitor, Hand, Play, Settings, ChevronDown, ChevronRight, SlidersHorizontal, PanelRight, PanelBottom, History, Box, Zap, Shield, Bot, MousePointer2, FileText, Plug } from 'lucide-react'
import { ConversationInput } from './ConversationInput'
import { studioDraftReferences, studioReferenceChoices } from './studioDraftReferences'
import { proposedStoryboard } from '../../shared/workbench/storyboardChat'
import { dispatchRevealInExplorer } from './revealInExplorer'
import { useDismissableDetails } from '../ui/useDismissableDetails'
import { originalMessageTarget, type ConversationRecord, type DraftTarget } from '../../shared/workbench/conversations'
import { parseExecutionCommand, type ExecutionRunRecord, type ExecutionContentOutput } from '../../shared/workbench/execution'
import { readRunDisplay, type BrainExecutorChoice, type ExecutionRunDisplay, captureRendererTiming, disclosedExecutionSettings, executionSelectionTargetSchema, glxFocusLabel, glxPageSelections, acpOfficeOnlyIssue, officeOnlyIssue, restoreOfficeOnly, type ExecutionDesktopAPI, type ExecutionDocumentReference, type ExecutionSendInput, type ExecutionSubmissionMode, type ExecutionSubmissionRecord } from '../../shared/workbench/executionDesktop'
import { HTML_DRAFT_COMMIT_ITEM_ID, emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent, type ExecutionProjection } from '../../shared/workbench/executionEvents'
import type { ExecutionTimelineEntryPage, ExecutionTimelinePageRequest, ExecutionTimelineWindowControl } from '../../shared/workbench/executionTimelineWindow'
import type { InputAttachmentReference } from '../../shared/workbench/attachments'
import type { ExecutionConnectionView, ExecutionRoleSelection, ExecutionSettingsView } from '../../shared/workbench/executionSettings'
import type { DiscoveredModel, DiscoveredModels, DiscoveredReasoningEffort, ExecutionSettingsAPI } from '../../shared/workbench/executionSettingsDesktop'
import { readModelReasoningEffort, readModelThinkingBudget, resolveModelReasoning, withModelReasoning, withoutManagedModelReasoning } from '../../shared/workbench/modelReasoning'
import { ModelThinkingBudgetControl } from './ModelThinkingBudgetControl'
import { ModelReferencePicker } from './ModelReferencePicker'
import { findModelKnowledgeReference, type ModelKnowledgeEntry } from '../../shared/workbench/modelKnowledge'
import { effectiveModelProtocol, isOpenAIPlanConnection } from '../../shared/workbench/modelRouting'
import { modelCapabilitySelection } from '../../shared/workbench/modelCapabilities'
import type { ExternalMcpAPI } from '../../shared/workbench/external'
import { ExecutionSettingsPanel } from './ExecutionSettingsPanel'
import { ChatGPTQuota } from './ChatGPTQuota'
import { chatGPTAccountLabel, chatGPTAlternatives, currentChatGPTAccount, switchChatGPTAccount } from './chatGPTAccounts'
import { supportsChatGPTOAuthImages } from '../../shared/workbench/images'
import { ExternalMcpPanel } from './ExternalMcpPanel'
import { useExternalUiStateProvider } from './useExternalUiState'
import { ExecutionTimeline, type ExecutionTimelineProps, type ExecutionTimelineReadingState } from './ExecutionTimeline'
import { GlxTurnUndo } from './GlxTurnUndo'
import { createExecutionDelegationInteraction, type ExecutionDelegationInteraction, type ExecutionDelegationTimeline } from './ExecutionDelegationChildren'
import { ExecutionChangeReview, type ExecutionChangeReviewProps } from './ExecutionChangeReview'
import type { UserCheckpointIndex } from '../../shared/workbench/executionReview'
import { ExecutionQuestionCard, type QuestionDraft } from './ExecutionQuestionCard'
import { ExecutionApprovalCard } from './ExecutionApprovalCard'
import { htmlDraftDocumentId, pendingApproval, pendingQuestion } from './executionTimelineModel'
import { DEFAULT_PERMISSION_MODE, recordedPermissionMode, executionPermissionModes, permissionDescriptions, permissionLabels, permissionShortLabels, type ExecutionPermissionMode } from '../../shared/workbench/executionPermission'
import { RegionDraft, type RegionDraftHandle } from './attachments/RegionDraft'
import { isDraftRegion, pendingRegionDraft, regionNumber } from './attachments/regionDraftModel'
import { isRegionLocation } from '../../shared/workbench/visualRegion'
import { isIncompleteModelResponse, modelAcceptsImages, needsVisionRole } from '../../shared/workbench/modelProvider'
import { DismissibleError } from '../ui/DismissibleError'
import { AttachmentComposer, type AddMediaClip } from './attachments/AttachmentComposer'
import { attachmentDraftChange, canonicalJSON, sameAttachments } from './attachments/attachmentDraftChange'
import { userMessageWindow } from './userMessageWindow'
import { executionInputMessages, isExecutionInputError } from '../../shared/workbench/executionInputMessages'
import { LocateDocumentButton } from './LocateDocumentButton'
import './executionAssistant.css'
import { bodyStreamingLabel, bodyStreamingRecord, configuredBodyStreamingAlternatives } from '../../shared/workbench/bodyStreaming'
import { useWorkbenchSurface } from '../lessonWorkspace/view/WorkbenchSurface'
import { StudioRunUsage } from './StudioRunUsage'
import type { StudioSection } from './studio/WorkflowStudio'
import { useWorkbenchSessionDock } from './WorkbenchSessionPortal'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { TaskBrowserViewport } from './browserEmbedded/TaskBrowserViewport'
import type { LessonMaterialTarget } from '../../shared/materialExtraction'
import type { LessonAuthoringMaterialSelection } from '../../shared/lessonAuthoring'
import { currentExport, exportFact, savedFilePath } from '../../core/tools/modelToolResult'
import { automaticComposerReferences, isGlxReference, isMediaReference, projectSaveStatus, wholeDocumentReference, documentReferenceLocation, documentScopeOptions, mergeAutomaticReferences, pinReferences, referenceIdentity, regionLocation, singleHtmlTextReference, splitComposerReferences } from './composerReferences'
import { distinguishTabNames } from '../lessonWorkspace/view/workspaceFileLabels'
import { ReferenceFilename, ReferenceScopePicker, shortReferenceName } from './ReferenceScopePicker'

import { isStudioInstruction, isUnboundAuthorPlan, studioInstruction, studioRequiresWrite, type StudioPlan } from '../../shared/workbench/studioPlan'
import { StudioClock, StudioSchedule } from './studio/StudioSchedule'
import type { WorkflowLibraryItem } from '../../shared/workbench/workflowLibrary'
import { insertLibraryItem, libraryPlan } from '../../shared/workbench/workflowComposition'

const WorkflowShelf = lazy(() => import('./studio/WorkflowShelf').then(module => ({ default: module.WorkflowShelf })))
const WorkflowStudio = lazy(() => import('./studio/WorkflowStudio'))
const ExcelTrialAttachment = lazy(() => import('./ExcelTrialAttachment'))
const StudioDesign = lazy(() => import('./studio/StudioDesign').then(module => ({ default: module.StudioDesign })))
const StudioStoryboard = lazy(() => import('./studio/StudioStoryboard').then(module => ({ default: module.StudioStoryboard })))
const StudioLibrary = lazy(() => import('./studio/StudioLibrary').then(module => ({ default: module.StudioLibrary })))

export interface ExecutionAssistantHandle { preserveDraft(): Promise<void> }
type BrowserControlState = Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['browserControl']>>>

export interface ExecutionAssistantProps {
  root: string | null
  captureDocuments(writable: boolean, prepare?: boolean): Promise<ExecutionDocumentReference[]>
  captureMaterials?(): Promise<{ target: LessonMaterialTarget; selections: LessonAuthoringMaterialSelection[] } | undefined>
  prepareSend(documents?: readonly Pick<ExecutionDocumentReference, 'documentId' | 'epoch'>[], officePaths?: readonly string[]): Promise<boolean>
  api?: ExecutionDesktopAPI
  settingsAPI?: ExecutionSettingsAPI
  externalAPI?: ExternalMcpAPI
  onLocateDocument?(documentId: string, replyTitle?: string): void
  captureNavigationIdentity?(): string
}

const billingLabels = { metered: '按量付费', 'token-plan': 'Token Plan', subscription: '订阅', prepaid: '预付费', unknown: '计费未知' }
const checkpointStatusLabels: Record<ExecutionRunRecord['status'], string> = {
  queued: '等待中', running: '进行中', stopping: '正在停止', stopped: '已停止', partial: '部分完成',
  completed: '本轮已结束', failed: '失败', interrupted: '已中断',
}
const effortLabels: Record<DiscoveredReasoningEffort, string> = { none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }
const knowledgeKey = (entry: ModelKnowledgeEntry) => entry.provider ? `${entry.provider}/${entry.id}` : entry.id
const knownModelGuidance: Record<string, string> = {
  'gpt-6-sol': '日常创作与开发',
  'gpt-6-luna': '简单、快速的任务',
  'gpt-6-astra': '复杂任务与架构分析',
}
const shortAccount = (id: string) => {
  const compact = id.replace(/[^a-zA-Z0-9]/g, '')
  return !id.includes('@') && compact.length > 12 ? `尾号 ${compact.slice(-4)}` : id
}
const accountLabel = (entry: ExecutionSettingsView['connections'][number]) => {
  const id = entry.connection.accountId
  if (entry.connection.auth.kind !== 'oauth') return id
  if (!isOpenAIPlanConnection(entry.connection)) return chatGPTAccountLabel(entry)
  return `ChatGPT 套餐直连 · ${shortAccount(id)}`
}
type ModelRoute = ExecutionSubmissionRecord['model'] & { authKind?: 'api-key' | 'oauth' }
const modelRoute = (model: string, connection: ExecutionConnectionView['connection']): ModelRoute => ({
  model, provider: connection.provider, accountId: connection.accountId, billing: connection.billing.kind, authKind: connection.auth.kind,
})
function modelRouteLabel(route: ModelRoute, alternatives: ModelRoute[], display: 'summary' | 'panel' | 'queue' = 'summary') {
  const same = alternatives.filter(other => other.model === route.model && other.provider === route.provider)
  const parts: string[] = []
  if (display === 'queue' || alternatives.some(other => other.model === route.model && other.provider !== route.provider)) parts.push(route.provider)
  if (same.some(other => other.accountId !== route.accountId)) {
    // A queued receipt only carries its original account and billing. Keep unknown IDs masked.
    const knownAlias = route.authKind === 'api-key' || (!route.authKind && same.some(other =>
      other.accountId === route.accountId && other.billing === route.billing && other.authKind === 'api-key'))
    parts.push(knownAlias ? route.accountId : shortAccount(route.accountId))
  }
  if (same.some(other => other.billing !== route.billing))
    parts.push(billingLabels[route.billing as keyof typeof billingLabels] ?? billingLabels.unknown)
  const detail = parts.filter(Boolean).join(' · ')
  return detail ? detail + (display === 'panel' ? '\n' : ' · ') + route.model : route.model
}
const updateConversation = (list: ConversationRecord[], next: ConversationRecord) => list.map(value => value.conversationId === next.conversationId ? next : value)
const attachmentDraftError = '原会话的附件草稿未保存，请返回该会话重试。'
type AttachmentOwner = {
  conversation: ConversationRecord
  directory?: string
  value: InputAttachmentReference[]
  preparing?: boolean
  retained?: boolean
  saving?: Promise<void>
}
const pendingRegions = (record: ConversationRecord) => pendingRegionDraft(record.workspaceId, 'main:' + record.conversationId)
// Main may restore a failed turn after the next screenshot was numbered but before it arrived.
// Keep the new draft separate. The previous turn remains available in conversation history.
function restoredOverCapture(record: ConversationRecord, reserved: readonly { number?: number; id: string }[]) {
  return !!reserved.length && record.inputAttachments.every(ref => record.attachmentIds.includes(ref.attachmentId))
    && record.inputAttachments.some(ref => isDraftRegion(ref)
      && reserved.some(slot => slot.number === ref.region.number && slot.id !== ref.region.id))
}
const restoredDocuments = (conversation: ConversationRecord): ExecutionDocumentReference[] => conversation.frozenContextRefs.map(value => ({
  documentId: value.documentId, epoch: value.epoch, revision: value.revision,
  ...(value.selection?.length ? { selection: value.selection as ExecutionDocumentReference['selection'] } : {}),
  ...((value.glxSelection || value.selection?.length) && { glxSelection: value.glxSelection ?? glxPageSelections(value)[0] }),
  ...(value.canvasPoint && { canvasPoint: value.canvasPoint }),
  ...(value.htmlFocus && { htmlFocus: value.htmlFocus }),
  ...(value.officeOnly && { officeOnly: value.officeOnly }),
  writable: (value.writeScope ?? []).flatMap<ExecutionDocumentReference['writable'][number]>(scope => {
    if (scope.kind === 'document') return [{ kind: 'document' as const }]
    const restored = executionSelectionTargetSchema.safeParse(scope)
    return restored.success && restored.data.kind !== 'source-asset' ? [restored.data] : []
  }),
  referenceId: value.referenceId ?? value.contextRefId, pinned: value.pinned === true,
  ...(value.displayLabel ? { displayLabel: value.displayLabel } : {}),
}))
// Structural equality: Main returns schema-ordered keys while the composer builds its own
// order, so object keys are sorted; array order (documents, ranges) stays significant.
const sameDocuments = (a: readonly ExecutionDocumentReference[], b: readonly ExecutionDocumentReference[]) => canonicalJSON(a) === canonicalJSON(b)
// Sending projects the selected permission onto writable scopes. That does not edit the teacher's
// pinned references. Keep the exact scopes for persistence, continuation and authorization checks.
const draftPins = (references: readonly ExecutionDocumentReference[]) => canonicalJSON(
  references.filter(reference => reference.pinned === true).map(({ writable: _scope, ...pin }) => pin))
const sameExecutionReferences = (a: readonly ExecutionDocumentReference[], b: readonly ExecutionDocumentReference[]) => sameDocuments(
  a.map(({ referenceId: _id, pinned: _pin, displayLabel: _label, ...reference }) => reference),
  b.map(({ referenceId: _id, pinned: _pin, displayLabel: _label, ...reference }) => reference))
const canRestoreDraft = (item: ExecutionSubmissionRecord) => item.state === 'failed' || item.state === 'starting' && !!item.failure
function refusedSelectionDocument(item: ExecutionSubmissionRecord) {
  if (item.failure?.code !== 'not-accepted' || !item.failure.message.includes(executionInputMessages['document-range-changed'][0])) return
  const documentId = item.documents.find(ref => ref.selection?.length)?.documentId
  if (documentId && item.documents.every(ref => ref.documentId === documentId)) return documentId
}
const closedBeforeSend = (item: ExecutionSubmissionRecord) => item.state === 'cancelled' && !item.runId
  && item.failure?.code === 'document-close-cancelled'
function useRestoreAttachmentNames(submissions: ExecutionSubmissionRecord[], conversationId: string | undefined, showClosed: boolean) {
  const [names, setNames] = useState(new Map<string, string>())
  useEffect(() => {
    const service = window.desktopAPI?.attachments
    if (!service?.snapshot) return
    const ids = new Set(submissions.flatMap(item => item.conversationId === conversationId
      && (item.state === 'queued' || canRestoreDraft(item) || showClosed && closedBeforeSend(item))
      ? item.attachments.map(ref => ref.attachmentId) : []))
    if (names.size === ids.size && [...ids].every(id => names.has(id))) return
    let current = true
    // One metadata lookup per snapshot, shared by the card and its confirmation.
    void Promise.all([...ids].map(async id => {
      const name = names.get(id) ?? await service.snapshot(id).then(snapshot => snapshot.name, () => '')
      return [id, name] as const
    })).then(entries => { if (current) setNames(new Map(entries)) })
    return () => { current = false }
  }, [submissions, conversationId, names, showClosed])
  return names
}
function queuedReferenceSummary(item: ExecutionSubmissionRecord, root: string | null) {
  // Resolve pins from this submission. The editor can already be showing another file.
  const prefix = root && focusPathKey(root).replace(/\/+$/, '') + '/'
  const label = (path: string | undefined, scope: string) => {
    const name = path && prefix && focusPathKey(path).startsWith(prefix)
      ? path.slice(prefix.length).split(/[\\/]/).join(' / ') : path?.split(/[\\/]/).at(-1)
    return [name, scope].filter(Boolean).join(' · ')
  }
  const references = item.documents.filter(doc => doc.pinned).map(doc => {
    const file = item.fileContext?.openFiles.find(value => value.documentId === doc.documentId)
    return label(file?.path, doc.displayLabel || (doc.selection?.length ? '所选内容' : '整个文档'))
  })
  for (const file of item.fileContext?.references ?? []) {
    if (file.pinned) references.push(label(file.path, fileReferenceLabel(file)))
  }
  return references.length ? <p><small style={{ display: 'block', maxHeight: '5lh', overflow: 'auto' }}>
    {references.map(name => '引用 ' + name).join('\n')}
  </small></p> : null
}
function restoreAttachmentSummary(item: ExecutionSubmissionRecord, names: ReadonlyMap<string, string>) {
  const refs = new Map(item.attachments.map(ref => [ref.attachmentId, ref]))
  if (!refs.size) return null
  return <small style={{ display: 'block', maxHeight: '5lh', overflow: 'auto', overflowWrap: 'anywhere' }}>
    附件 {refs.size} 个
    {[...refs.values()].map(ref => <span key={ref.attachmentId} style={{ display: 'block' }}>
      {ref.role === 'target' ? '待处理附件' : '参考资料'}
      {names.has(ref.attachmentId) && ' · ' + (names.get(ref.attachmentId) || '名称不可用')}
    </span>)}
  </small>
}
type DisplayedRun = ExecutionRunDisplay | ExecutionRunRecord
const missingConversationModel = (run: DisplayedRun) => {
  const request = run.requests.at(-1)
  return !request?.kind && request?.failure?.code === 'model_not_found'
}
const connectionFailure = (run: DisplayedRun | null) => {
  if (!run || !['failed', 'partial', 'interrupted'].includes(run.status)) return null
  const request = run.requests.at(-1), failure = request?.failure
  if (!failure) return null
  const notice = (message: string, action = '连接恢复后继续此任务') => ({ message, action })
  const status = failure.httpStatus && failure.httpStatus >= 400 ? `（HTTP ${failure.httpStatus}）` : ''
  if (failure.code === 'context_length_exceeded') return notice('本次输入超过模型实际上下文窗口。已有成果保留，请缩小当前输入或调整必要材料后继续。')
  if (missingConversationModel(run)) return notice(`上次请求的模型不存在或当前账号无权使用${status}。更换模型后可继续此任务，切换不会自动重发。`, '继续此任务')
  if (failure.kind === 'auth') return notice(`模型连接认证失败${status}。请重新登录或检查密钥，连接恢复后可继续此任务。`)
  if (failure.kind === 'quota') return notice(`模型服务拒绝本次额度或付款${status}。请检查额度与计费设置，恢复后可继续此任务。`)
  if (failure.kind === 'rate-limit') return notice(`模型服务暂时限制请求${status}。请按连接提示稍后继续此任务。`)
  if (failure.kind === 'transport' || failure.kind === 'timeout') return notice(failure.outcome === 'unknown'
    ? '模型连接中断，本次请求结果未知，未自动重发。请先核对已有成果和工具回执，检查网络后再继续。'
    : '模型连接中断。已有成果和工具回执保留，请检查网络后继续此任务。')
  // A reply can need manual review even when its provider does not allow automatic retries.
  const incomplete = failure.code === 'responses-provider-response-incomplete' || failure.code === 'chatgpt-provider-response-incomplete'
  const reported = request?.usage && Object.values(request.usage).some(value => typeof value === 'number')
  const usage = reported ? '服务方已报告用量，实际计费请以服务方记录为准。' : '本次结果和用量未知，可能已计费。'
  if (incomplete && failure.providerCode === 'content_filter')
    return notice(`模型服务因内容过滤中断回复。${usage}请核对已有成果，调整要求后可作为新消息发送。`, '按原要求继续此任务')
  if (incomplete || isIncompleteModelResponse(failure) || failure.code === 'responses-stream-truncated')
    return notice(`模型响应不完整。${usage}已有成果和工具回执保留，请先核对当前内容。`, '核对结果后继续此任务')
  if (failure.code === 'provider-configuration-sse')
    return notice('模型服务不接受当前请求参数。请调整所选模型或请求配置。', '调整配置后继续此任务')
  if (['invalid-json-event', 'responses-protocol-mismatch', 'chatgpt-protocol-mismatch'].includes(failure.code))
    return notice(`模型回复格式无法解析。${usage}请检查连接配置和所选协议。`, '检查配置后继续此任务')
  if (failure.kind === 'server') return notice(`模型服务异常${status}，本轮已中断。已有成果保留，服务恢复后可继续此任务。`)
  if (failure.kind === 'protocol') return notice(`模型服务返回了无法继续处理的响应${status}。已有成果保留，请检查连接配置后继续此任务。`)
  return null
}
function openedGlxDocumentId(output: string): string | null {
  const result = JSON.parse(output)
  const data = result?.kind === 'read' ? result.data : null
  return data?.kind === 'glx-v2' && data.writable === true && typeof data.target === 'string' && typeof data.documentId === 'string'
    ? data.documentId : null
}
type PendingAcpSubmission = { workspaceId: string; conversationId: string; submissionId: string; text: string }
const pendingAcpKey = (identity: { workspaceId: string; conversationId: string }) => `guoling.acp.pending.v1:${identity.workspaceId}:${identity.conversationId}`
const permissionKey = (workspaceId: string) => `guoling.execution.permission.v1:${workspaceId}`
function readPermission(workspaceId: string): ExecutionPermissionMode {
  try {
    const value = window.localStorage.getItem(permissionKey(workspaceId))
    return (executionPermissionModes as readonly string[]).includes(value ?? '') ? value as ExecutionPermissionMode : DEFAULT_PERMISSION_MODE
  } catch { return DEFAULT_PERMISSION_MODE }
}
// Before permissions were separated, the only preference governed both
// built-in tasks and Guoling's MCP tools. Migrate restrictions, never a
// blanket grant to run commands on behalf of a different Agent.
const bridgeKey = (workspaceId: string, agent: string) => `guoling.acp.tools.v1:${agent}:${workspaceId}`
function readBridgeGrant(key: string, workspaceId: string): ExecutionPermissionMode {
  try {
    const stored = window.localStorage.getItem(key) ?? window.localStorage.getItem(bridgeKey(workspaceId, 'legacy'))
    return executionPermissionModes.find(mode => mode === stored) ?? 'workspace'
  } catch { return 'read-only' }
}
/** Owner 2026-09-24: the level decides writes at send time. A selection is also a writable target, so a local
 * edit can go straight to the selected words; an inline "edit here" keeps exactly its selection. Main re-checks. */
export function documentsForPermission(documents: readonly ExecutionDocumentReference[], permission: ExecutionPermissionMode): ExecutionDocumentReference[] {
  return documents.map(document => {
    if (permission === 'read-only') return { ...structuredClone(document), writable: [] }
    if (isGlxReference(document) || !document.writable.length || document.writable.some(scope => scope.kind !== 'document')) return structuredClone(document)
    return { ...structuredClone(document), writable: [{ kind: 'document' as const }, ...structuredClone((document.selection ?? []).filter(target => target.kind !== 'source-asset'))] }
  })
}

const executorNames = {
  'raw-model': '果铃内置 AI',
  'codex-cli': 'Codex CLI',
} as const
type ExecutorKind = keyof typeof executorNames
const executorLabel = (kind: ExecutorKind) => executorNames[kind] + (kind === 'raw-model' ? '' : '（工作流受控）')

function defaultExecutionAPI(): ExecutionDesktopAPI | undefined {
  return (window.desktopAPI as typeof window.desktopAPI & { execution?: ExecutionDesktopAPI }).execution
}

export const ExecutionAssistant = forwardRef<ExecutionAssistantHandle, ExecutionAssistantProps>(function ExecutionAssistant({ root, captureDocuments, captureMaterials, prepareSend, api: suppliedAPI, settingsAPI: suppliedSettingsAPI, externalAPI: suppliedExternalAPI, onLocateDocument, captureNavigationIdentity }, ref) {
  const sessionDock = useWorkbenchSessionDock()
  const selectionVersion = useSyncExternalStore(workbenchSelection.subscribe, workbenchSelection.readVersion)
  const fileFocusVersion = useSyncExternalStore(officeFocus.subscribe, officeFocus.readVersion)
  const api = suppliedAPI ?? defaultExecutionAPI()
  const timelineConsumerId = useId(), timelineGeneration = useRef(0)
  const settingsAPI = suppliedSettingsAPI ?? window.desktopAPI?.executionSettings
  const externalAPI = suppliedExternalAPI ?? window.desktopAPI?.externalMcp
  const [workspaceId, setWorkspaceId] = useState('')
  useExternalUiStateProvider(externalAPI, workspaceId, captureDocuments)
  const [conversations, setConversations] = useState<ConversationRecord[]>([])
  const [sessionActivity, setSessionActivity] = useState(new Map<string, { runId: string; label: string; pendingChildren?: Set<string> }>())
  // Each run can have one unanswered question. Several runs can share the parent transcript.
  const questionDrafts = useRef(new Map<string, { key: string; draft: QuestionDraft }>())
  const activeTimelineEvent = useRef<((event: ExecutionEvent) => void) | null>(null)
  const [active, setActive] = useState<ConversationRecord | null>(null)
  const [acpState, setAcpState] = useState<AcpHostSnapshot | null>(null)
  // The subscription may already have delivered the end of a turn while IPC was returning its acknowledgement.
  const applyAcpReplyState = (snapshot: AcpHostSnapshot) =>
    setAcpState(current => current === acpState ? snapshot : current)
  const acpExternal = Boolean(acpState && acpState.selectedAgentId !== 'builtin')
  const [executors, setExecutors] = useState<Record<string, ExecutorKind>>({})
  const executorKey = JSON.stringify([active?.workspaceId, active?.conversationId])
  const executorKind = executors[executorKey] ?? 'raw-model'
  const brainExecutor: BrainExecutorChoice | undefined = acpExternal || executorKind === 'raw-model'
    ? undefined : { kind: executorKind, openAgentExecutor: executorKind }
  const usingModel = !acpExternal && !brainExecutor
  const nativeMode = acpExternal && acpState ? findAcpConfigurationControl(acpState, 'mode') : undefined
  const nativePermissionMode = acpState?.selectedAgentId === 'codex' || acpState?.selectedAgentId === 'claude'
  const nativeModeLabel = nativeMode?.type === 'select' ? nativeMode.options.find(option => option.value === nativeMode.currentValue)?.name ?? nativeMode.currentValue
    : nativeMode ? nativeMode.currentValue ? '开启' : '关闭' : undefined
  const nativeModeChange = useRef(false)
  // Only an unconfirmed request pointer; the Main conversation remains the execution truth.
  const pendingAcpSubmissions = useRef(new Map<string, PendingAcpSubmission>())
  const [, refreshPendingAcp] = useState(0)
  const readPendingAcp = (identity: { workspaceId: string; conversationId: string }): PendingAcpSubmission | undefined => {
    const key = pendingAcpKey(identity), cached = pendingAcpSubmissions.current.get(key)
    if (cached) return cached
    try {
      const value = JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as PendingAcpSubmission | null
      if (value && value.workspaceId === identity.workspaceId && value.conversationId === identity.conversationId
        && typeof value.submissionId === 'string' && value.submissionId && typeof value.text === 'string') {
        pendingAcpSubmissions.current.set(key, value); return value
      }
    } catch { /* Main history remains authoritative if an old UI cache is unavailable. */ }
    return undefined
  }
  const rememberPendingAcp = (value: PendingAcpSubmission) => {
    const key = pendingAcpKey(value)
    // Store before dispatch, so a renderer reload can query the original identity.
    try { window.sessionStorage.setItem(key, JSON.stringify(value)) } catch { /* Main history remains authoritative if storage is unavailable or full. */ }
    pendingAcpSubmissions.current.set(key, value); refreshPendingAcp(version => version + 1)
  }
  const forgetPendingAcp = (value: PendingAcpSubmission) => {
    const key = pendingAcpKey(value)
    if (readPendingAcp(value)?.submissionId !== value.submissionId) return
    try { window.sessionStorage.removeItem(key) } catch { /* Main history remains authoritative if storage is unavailable. */ }
    pendingAcpSubmissions.current.delete(key)
    refreshPendingAcp(version => version + 1)
  }
  const pendingAcp = active ? readPendingAcp(active) : undefined
  const [delegationInteractions, setDelegationInteractions] = useState<Record<string, ExecutionDelegationInteraction>>({})
  const emptyDelegationInteraction = useMemo(createExecutionDelegationInteraction, [active?.workspaceId, active?.conversationId])
  const delegationKey = active ? `${active.workspaceId}:${active.conversationId}` : ''
  const currentDelegationInteraction = delegationInteractions[delegationKey] ?? emptyDelegationInteraction
  const delegationTimeline = useMemo<ExecutionDelegationTimeline | undefined>(() => api && active ? {
    api, workspaceId: active.workspaceId, ownerConversationId: active.conversationId, interaction: currentDelegationInteraction,
    onInteraction: update => setDelegationInteractions(values => ({ ...values, [delegationKey]: update(values[delegationKey] ?? emptyDelegationInteraction) })),
  } : undefined, [api, active?.workspaceId, active?.conversationId, currentDelegationInteraction, delegationKey, emptyDelegationInteraction])
  const [draft, setDraft] = useState('')
  const [documents, setDocuments] = useState<ExecutionDocumentReference[]>([])
  const [filePins, setFilePins] = useState<ExecutionFileReference[]>([])
  const filePinsRef = useRef<ExecutionFileReference[]>([])
  const [referenceTurn, setReferenceTurn] = useState(0)
  const removedFileAutomatic = useRef(new Set<string>())
  const [attachments, setAttachments] = useState<InputAttachmentReference[]>([])
  const [permission, setPermissionState] = useState<ExecutionPermissionMode>(DEFAULT_PERMISSION_MODE)
  const externalId = acpExternal ? acpState?.selectedAgentId : undefined
  const [access, setAccess] = useState<{ key: string; grant: ExecutionPermissionMode }>()
  const bridge = externalId && workspaceId ? bridgeKey(workspaceId, externalId) : undefined
  const nativeReadOnly = !!acpState && acpReadOnly(acpState)
  const bridgePending = acpExternal && !nativeReadOnly && (!bridge || access?.key !== bridge)
  const toolGrant = nativeReadOnly || !access || access.key !== bridge ? 'read-only' : access.grant
  const [contextFrozen, setContextFrozen] = useState(false)
  const [projection, setProjection] = useState<ExecutionProjection>(() => emptyExecutionProjection(''))
  const [timelinePage, setTimelinePage] = useState<ExecutionTimelineEntryPage | null>(null)
  const timelinePageRef = useRef<ExecutionTimelineEntryPage | null>(null)
  const timelineReaders = useRef<Omit<ExecutionTimelineWindowControl, 'page' | 'busy'> | null>(null)
  const refreshTimeline = useRef<(() => void) | null>(null)
  const timelineContext = useRef('')
  const timelineReadings = useRef(new Map<string, ExecutionTimelineReadingState>())
  const [run, setRun] = useState<DisplayedRun | null>(null)
  const [settings, setSettings] = useState<ExecutionSettingsView | null>(null)
  const [lastEndedRun, setLastEndedRun] = useState<string>()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const surface = useWorkbenchSurface()
  const [ignoredTimeline, setIgnoredTimeline] = useState<string>()
  const panelControls = !!surface && surface.mode !== 'home'
  const rightDock = surface?.assistantDock === 'right'
  const dockLabel = rightDock ? '移到底部' : '固定到右侧'
  const [standaloneStudio, setStandaloneStudio] = useState<StudioSection | null>(null)
  const studioOpen = surface ? surface.section : standaloneStudio
  const openStudio = surface?.openStudio ?? setStandaloneStudio
  const closeStudio = surface?.closeStudio ?? (() => setStandaloneStudio(null))
  const appendNewConversations = useCallback(() => {
    const ticket = generation.current
    void api?.conversations(workspaceId).then(records => {
      if (ticket === generation.current) setConversations(current => {
        const known = new Set(current.map(item => item.conversationId))
        return [...current, ...records.filter(item => !known.has(item.conversationId))]
      })
    }).catch(() => { /* A background refresh must not interrupt the active conversation. */ })
  }, [api, workspaceId])
  useEffect(() => {
    if (!workspaceId) return
    return api?.subscribeElementDraftRecovered?.(id => {
      if (id === workspaceId) appendNewConversations()
    })
  }, [api, workspaceId, appendNewConversations])
  const [settingsEntry, setSettingsEntry] = useState<'default' | 'chatgpt-oauth' | { connectionId: string }>('default')
  const [externalOpen, setExternalOpen] = useState(false)
  const [historySearchOpen, setHistorySearchOpen] = useState(false)
  const [reviewRunId, setReviewRunId] = useState<string | null>(null)
  const [reviewCheckpoint, setReviewCheckpoint] = useState<UserCheckpointIndex | null>(null)
  const [checkpointBusy, setCheckpointBusy] = useState(false)
  const [forkAdvisory, setForkAdvisory] = useState<{ conversationId: string; remaining: string[] } | null>(null)
  type Popup = 'references' | 'plus' | 'images' | 'trial' | 'config' | 'permission' | 'model' | 'effort' | 'dock' | 'sessions'
  const [popup, setPopup] = useState<Popup | null>(null)
  const modelMenuOpen = popup === 'model', effortMenuOpen = popup === 'effort'
  const plusOpen = popup === 'plus', permissionOpen = popup === 'permission', configOpen = popup === 'config'
  const [modelQuery, setModelQuery] = useState('')
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [favoriteError, setFavoriteError] = useState('')
  const [modelCatalogs, setModelCatalogs] = useState<Record<string, DiscoveredModels>>({})
  const [modelCatalogErrors, setModelCatalogErrors] = useState<Record<string, string>>({})
  const [modelKnowledge, setModelKnowledge] = useState<ModelKnowledgeEntry[]>([])
  const [knowledgeError, setKnowledgeError] = useState('')
  const catalogRequested = useRef(new Set<string>())
  const moreRef = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(moreRef)
  const popupRef = useRef<HTMLDivElement>(null), popupAnchor = useRef<HTMLElement | null>(null)
  const [popupPosition, setPopupPosition] = useState<React.CSSProperties>({ left: 8, bottom: 8, width: 280, maxHeight: 320 })
  const configButton = useRef<HTMLButtonElement>(null), permissionButton = useRef<HTMLButtonElement>(null)
  const mentionButton = useRef<HTMLButtonElement>(null)
  const modelButtonRef = useRef<HTMLButtonElement>(null), modelSummaryId = useId()
  const effortButtonRef = useRef<HTMLButtonElement>(null), nativeModelRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [submissions, setSubmissions] = useState<ExecutionSubmissionRecord[]>([])
  const closedMessages = useMemo(() => submissions.filter(item => item.conversationId === active?.conversationId
    && closedBeforeSend(item)), [submissions, active?.conversationId])
  const [expandedClosed, setExpandedClosed] = useState<string>()
  const showClosed = !!active && expandedClosed === active.conversationId
  const restoreAttachmentNames = useRestoreAttachmentNames(submissions, active?.conversationId, showClosed)
  const refreshQueue = useRef<(() => void) | null>(null)
  const builtinSelected = !api?.acp || (acpState?.selectedAgentId === 'builtin' && acpState.phase === 'idle')
  const mergeSubmissions = useCallback((updates: ExecutionSubmissionRecord | ExecutionSubmissionRecord[]) => {
    setSubmissions(current => {
      const byId = new Map(current.map(item => [item.submissionId, item]))
      for (const item of Array.isArray(updates) ? updates : [updates]) {
        // List reads and send acknowledgements can cross. A submission already bound
        // to a run or cancelled cannot return to the queue under the same ID.
        const previous = byId.get(item.submissionId)
        if (previous?.state === 'accepted' || previous?.state === 'cancelled') continue
        byId.set(item.submissionId, item)
      }
      return [...byId.values()]
    })
  }, [])
  const requestFailure = run?.requests.at(-1)?.failure
  const authConnection = run && requestFailure?.kind === 'auth' && !missingConversationModel(run)
    ? run.requests.at(-1)?.selection?.connectionId ?? run.input.selection.connection.id : undefined
  const interrupted = run?.status === 'interrupted' && run.failure?.code === 'application-interrupted'
    && (!requestFailure || requestFailure.code === 'interrupted-request')
  const failureNotice = interrupted ? null : connectionFailure(run)
  const continuationNotice = !interrupted ? failureNotice?.message ?? null
    : requestFailure ? '应用中断，最后一次请求的结果未知，未自动重发。请先核对已有成果。'
    : '应用中断时任务尚未结束，已有结果会先核对。'
  const continuationSource = continuationNotice && run && active && run.input.conversationId === active.conversationId
    ? submissions.find(item => item.runId === run.runId && !item.steeringRunId
      && item.conversationId === active.conversationId && item.workspaceId === active.workspaceId)
    : undefined
  const [userHistoryOffsets, setUserHistoryOffsets] = useState<Record<string, number>>({})
  const userHistoryOffset = active ? userHistoryOffsets[active.conversationId] ?? 0 : 0
  const userHistoryOffsetRef = useRef(userHistoryOffset); userHistoryOffsetRef.current = userHistoryOffset
  const [latestRequest, setLatestRequest] = useState<ExecutionTimelineProps['latestRequest']>()
  const [sessionSearch, setSessionSearch] = useState('')
  const [pickerSearch, setPickerSearch] = useState('')
  const [sessionAction, setSessionAction] = useState<{ id: string; picker: boolean; kind: 'menu' | 'rename' } | null>(null)
  const railSearchRef = useRef<HTMLInputElement>(null), pickerSearchRef = useRef<HTMLInputElement>(null)
  const [renameDraft, setRenameDraft] = useState('')
  useEffect(() => {
    if (sessionAction?.picker && popup !== 'sessions') setSessionAction(null)
  }, [popup, sessionAction])
  const [documentNames, setDocumentNames] = useState<Record<string, string>>({})
  const [documentReferenceDetails, setDocumentReferenceDetails] = useState<Record<string, { path?: string; location?: string; status?: string }>>({})
  const [currentDocuments, setCurrentDocuments] = useState<ExecutionDocumentReference[]>([])
  const [documentReferenceIssues, setDocumentReferenceIssues] = useState<Record<string, string>>({})
  const [pendingRestore, setPendingRestore] = useState<ExecutionSubmissionRecord | null>(null)
  const localComposerRef = useRef<HTMLTextAreaElement>(null)
  const composerRef = surface?.composerRef ?? localComposerRef
  const [picker, setPicker] = useState(false)
  const [openPlan, setOpenPlan] = useState<StudioPlan>()
  const [choices, setChoices] = useState<Record<string, { once?: WorkflowLibraryItem; preferred?: WorkflowLibraryItem; staleDefault?: string }>>({})
  const choiceKey = workspaceId + '/' + active?.conversationId
  const choice = choices[choiceKey]
  const recipe = choice?.once ?? choice?.preferred
  const choose = (value: typeof choice) => setChoices(all => ({ ...all, [choiceKey]: value }))
  const persistDefaultWorkflow = (item: WorkflowLibraryItem | null) => {
    if (!api?.setDefaultWorkflow || !workspaceId || !active?.conversationId) return
    const defaultWorkflow = item ? { id: item.id, revision: item.revision, name: item.plan.name } : null
    void api.setDefaultWorkflow({ workspaceId, conversationId: active.conversationId, defaultWorkflow }).then(updated => {
      setConversations(list => updateConversation(list, updated))
      if (activeRef.current?.conversationId === updated.conversationId) { setActive(updated); activeRef.current = updated }
    }, () => undefined)
  }
  useEffect(() => {
    const saved = active?.defaultWorkflow
    const library = window.desktopAPI?.workflowLibrary
    if (!saved || !library || !workspaceId || !active?.conversationId) return
    let live = true
    void library.list(workspaceId).then(items => {
      if (!live) return
      const exact = items.find(item => item.id === saved.id && item.revision === saved.revision)
      setChoices(all => {
        const key = workspaceId + '/' + active.conversationId
        const cur = all[key]
        if (exact) return { ...all, [key]: { ...cur, preferred: exact, staleDefault: undefined } }
        return { ...all, [key]: { ...cur, preferred: undefined,
          staleDefault: `会话默认工作流「${saved.name ?? saved.id}」（第 ${saved.revision} 版）已更新或移除，未自动切换。` } }
      })
    }, () => undefined)
    return () => { live = false }
  }, [workspaceId, active?.conversationId, active?.defaultWorkflow?.id, active?.defaultWorkflow?.revision])
  useEffect(() => {
    const ref = surface?.workflowPicker
    if (!ref) return
    ref.current = () => setPicker(true)
    return () => { ref.current = null }
  }, [surface?.workflowPicker])
  useEffect(() => { setPicker(false); setOpenPlan(undefined) }, [workspaceId])
  const workflows = window.desktopAPI?.workflowLibrary && workspaceId && !acpExternal ? {
    workspaceId, open: () => setPicker(true), select: (item: WorkflowLibraryItem) => {
      choose({ ...choice, once: item })
      setPicker(false)
      surface?.revealComposer?.()
      requestAnimationFrame(() => composerRef.current?.focus())
    },
  } : undefined
  const openWorkflowBoard = (plan?: StudioPlan, history = false) => {
    const command = parseExecutionCommand(draftRef.current)
    if (!history && command.orchestration) updateText(command.instruction)
    setPicker(false)
    setOpenPlan(plan)
    openStudio('board')
  }
  const mediaIntake = useRef<AddMediaClip>(null)
  const regionDraft = useRef<RegionDraftHandle>(null)
  const [taskBrowser, setTaskBrowser] = useState<({ runId: string } & BrowserControlState) | null>(null)
  const [browserPanelOpen, setBrowserPanelOpen] = useState(false)
  const [browserViewportReady, setBrowserViewportReady] = useState(false)
  const browserObservation = useRef(0)
  const [busy, setBusy] = useState(false), [regionBusy, setRegionBusy] = useState(false)
  const [error, setError] = useState<string | { kind: 'assistant-not-ready' }>('')
  const generation = useRef(0), capturePromise = useRef<Promise<ExecutionDocumentReference[]> | null>(null)
  const fileOpenTicket = useRef(0)
  const locateDocumentRef = useRef(onLocateDocument); locateDocumentRef.current = onLocateDocument
  const currentSurface = useRef(surface); currentSurface.current = surface
  const draftDestination = useRef<{ taskId: string; navigation?: string } | null>(null)
  const observedDocumentOpens = useRef(new Set<string>())
  const documentsByConversation = useRef(new Map<string, ExecutionDocumentReference[]>())
  const activeRef = useRef<ConversationRecord | null>(null), draftRef = useRef('')
  const timedSubmissions = useRef(new Map<string, { workspaceId: string; conversationId: string }>())
  const runRef = useRef<DisplayedRun | null>(null)
  const documentsRef = useRef<ExecutionDocumentReference[]>([])
  const attachmentsRef = useRef<InputAttachmentReference[]>([])
  const [attachmentOwners, setAttachmentOwners] = useState<AttachmentOwner[]>([])
  const attachmentBusy = regionBusy || attachmentOwners.some(owner => owner.preparing && owner.conversation.conversationId === active?.conversationId)
  const pendingAttachments = useRef(new Set<{ owner: ConversationRecord; previous: readonly InputAttachmentReference[]; next: InputAttachmentReference[] }>())
  const pendingFor = (conversation: ConversationRecord) => [...pendingAttachments.current].filter(({ owner }) =>
    owner.workspaceId === conversation.workspaceId && owner.conversationId === conversation.conversationId)
  const clearPendingAttachments = (conversation: ConversationRecord) => {
    for (const change of pendingFor(conversation)) pendingAttachments.current.delete(change)
  }
  const contextFrozenRef = useRef(false)
  const persistQueue = useRef<Promise<unknown>>(Promise.resolve())
  const submittingRef = useRef(false), composingRef = useRef(false)
  const sendingDraft = useRef<ExecutionSendInput | null>(null)
  const referenceCapture = useRef(0), removedAutomatic = useRef(new Set<string>()), automaticFocus = useRef('')

  const followScope = useRef<{ documentId: string; choice: string } | undefined>(undefined)
  const [fileScope, setFileScope] = useState<{ version: number; choice: FileReferenceChoice }>()
  const activeScope = fileScope?.version === fileFocusVersion ? fileScope.choice : undefined

  // A held input can deliberately have no target. Its file and document
  // references must never be replenished independently from different tabs.
  const heldTarget = useRef<{ kind: NonNullable<DraftTarget['held']>; file?: ExecutionFileReference } | undefined>(undefined)
  const drafting = Boolean(draft.trim() || attachments.some(item => item.region))
  const heldDraft = !!heldTarget.current || documents.some(isGlxReference) && drafting
  const withdrawn = heldTarget.current?.kind === 'withdrawn'
  const heldFiles = (refs: ExecutionDocumentReference[]) => heldTarget.current ?? (drafting && refs.some(ref => !ref.pinned && isGlxReference(ref)) ? {} : undefined)
  const captureFiles = () => captureFileContext(officeFocus.capture(), filePinsRef.current, removedFileAutomatic.current, heldFiles(documentsRef.current), activeScope)
  const openFiles = useMemo(() => officeFocus.capture(), [fileFocusVersion])
  const currentFile = openFiles.find(file => file.active)
  const excel = useXlsxChartSources()
  const selectedRange = excel.sources.find(item => item.active)
  const trialChoices = useMemo(() => {
    if ((!plusOpen && popup !== 'trial') || !selectedRange || selectedRange.disabledReason) return []
    try { return excel.trials(selectedRange.id) }
    catch { return [] }
  }, [excel, selectedRange, plusOpen, popup])
  const currentFileScopes = currentFile && !currentFile.documentId ? fileScopeOptions(currentFile.path, currentFile) : undefined
  const fileReferences = captureFileContext(openFiles, filePins, removedFileAutomatic.current, heldFiles(documents), activeScope).references
  const setDraftReferences = (conversationId: string, refs: ExecutionDocumentReference[]) => {
    documentsRef.current = refs; setDocuments(refs)
    documentsByConversation.current.set(conversationId, refs)
    const frozen = refs.some(reference => reference.pinned)
    contextFrozenRef.current = frozen; setContextFrozen(frozen)
  }
  const beginNextInput = (consumed = false) => {
    regionDraft.current?.close()
    setIgnoredTimeline(undefined)
    heldTarget.current = undefined
    followScope.current = undefined; setFileScope(undefined)
    removedAutomatic.current.clear(); removedFileAutomatic.current.clear(); setReferenceTurn(value => value + 1)
    if (!consumed) return
    const remaining = documentsRef.current.filter(value => !isRegionLocation(value))
    if (remaining.length === documentsRef.current.length) return
    documentsRef.current = remaining; setDocuments(remaining)
    const frozen = remaining.some(value => value.pinned)
    contextFrozenRef.current = frozen; setContextFrozen(frozen)
    if (activeRef.current) documentsByConversation.current.set(activeRef.current.conversationId, remaining)
  }
  const updateFilePins = (next: ExecutionFileReference[]) => {
    filePinsRef.current = next; setFilePins(next)
  }
  const restoreTarget = (target?: DraftTarget) => {
    const files = target?.files ?? []
    heldTarget.current = target?.held ? { kind: target.held, file: files.find(file => !file.pinned) } : undefined
    updateFilePins(files.filter(file => file.pinned))
  }
  const restoreHeldInput = (record: ConversationRecord) => {
    if (!record.draftTarget?.held || (!record.inputDraft && !record.inputAttachments.length)) return false
    restoreTarget(record.draftTarget)
    setDraftReferences(record.conversationId, restoredDocuments(record))
    return true
  }

  useEffect(() => { activeRef.current = active }, [active])
  useEffect(() => { runRef.current = run }, [run])
  useEffect(() => { setReviewRunId(null); setReviewCheckpoint(null) }, [active?.conversationId])
  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => { documentsRef.current = documents; workbenchSelection.setPinned(documents) }, [documents])
  useEffect(() => () => workbenchSelection.setPinned([]), [])
  useEffect(() => { attachmentsRef.current = attachments }, [attachments])
  // Only in-flight composers need a snapshot while another conversation is visible.
  const updateAttachmentOwner = (id: string, update: (current: AttachmentOwner | undefined) => AttachmentOwner | undefined) => {
    setAttachmentOwners(owners => {
      const current = owners.find(item => item.conversation.conversationId === id)
      const next = update(current)
      if (current === next) return owners
      if (!next?.preparing && !next?.retained && !next?.saving) return owners.filter(item => item !== current)
      return current ? owners.map(item => item === current ? next : item) : [...owners, next]
    })
  }
  const closePopup = () => {
    setPopup(null)
    // Removing the last reference also removes its button in a new conversation.
    if (popupAnchor.current?.isConnected) popupAnchor.current.focus()
    else if (popup === 'references') composerRef.current?.focus({ preventScroll: true })
  }
  const togglePopup = (kind: Popup, button: HTMLElement | null) => {
    const anchor = panelControls && kind !== 'plus' && kind !== 'references' && kind !== 'sessions' ? configButton.current : button
    if (!anchor || popup === kind) { setPopup(null); return }
    if (kind === 'model') { setModelQuery(''); setFavoriteError('') }
    popupAnchor.current = anchor
    const rect = anchor.getBoundingClientRect()
    if (kind === 'sessions') {
      const top = rect.bottom + 4, width = Math.min(320, window.innerWidth - 16)
      setPickerSearch('')
      setPopupPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top, width,
        maxHeight: Math.min(340, window.innerHeight - top - 8) })
      setPopup(kind)
      return
    }
    const width = Math.min(kind === 'references' ? 420 : kind === 'model' ? 340 : kind === 'plus' ? 248 : 320, window.innerWidth - 16)
    const left = kind === 'plus' ? rect.left : panelControls ? rect.left + (rect.width - width) / 2 : rect.right - width
    const bottom = Math.max(8, window.innerHeight - rect.top + (panelControls ? 16 : 6))
    setPopupPosition({ left: Math.max(8, Math.min(left, window.innerWidth - width - 8)), bottom, width,
      maxHeight: Math.max(0, window.innerHeight - bottom - 8) })
    setPopup(kind)
  }
  const toggleModelMenu = () => togglePopup('model', modelButtonRef.current)
  const toggleEffortMenu = () => togglePopup('effort', effortButtonRef.current)
  useEffect(() => {
    if (!popup) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (!popupAnchor.current?.contains(target) && !popupRef.current?.contains(target)
        && !(target instanceof Element && target.closest('.acp-menu'))) setPopup(null)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('.acp-menu')) return
      event.preventDefault(); event.stopPropagation(); closePopup()
    }
    const close = () => setPopup(null)
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape); window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); window.removeEventListener('resize', close)
    }
  }, [popup])
  useLayoutEffect(() => {
    if (popup) popupRef.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')?.focus({ preventScroll: true })
  }, [popup])

  // Each active conversation mounts its own textarea. Only a user-initiated
  // switch should transfer focus, and only while the same editor is still active.
  const composerSelections = useRef(new Map<string, {
    value: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection']
  }>())
  const captureSwitch = () => {
    const origin = document.activeElement
    return { origin, query: origin instanceof HTMLInputElement ? origin.value : undefined,
      navigation: captureNavigationIdentity?.(), mode: surface?.mode, section: surface?.section }
  }
  const pendingFocus = useRef<ReturnType<typeof captureSwitch> | null>(null)
  useLayoutEffect(() => {
    const intent = pendingFocus.current
    if (!intent || busy || !active) return
    pendingFocus.current = null
    const input = composerRef.current, selection = composerSelections.current.get(active.conversationId)
    composerSelections.current.delete(active.conversationId)
    if (!input || input.closest('[hidden], [inert]') || intent.navigation !== captureNavigationIdentity?.()
      || intent.mode !== surface?.mode || intent.section !== surface?.section
      || document.activeElement !== document.body && document.activeElement !== intent.origin
      || intent.origin instanceof HTMLInputElement && intent.origin.value !== intent.query) return
    input.focus({ preventScroll: true })
    if (selection?.value === input.value) input.setSelectionRange(selection.start, selection.end, selection.direction)
    else input.setSelectionRange(input.value.length, input.value.length)
  }, [active?.conversationId, busy])

  const applyConversation = async (conversation: ConversationRecord, intent?: ReturnType<typeof captureSwitch>) => {
    // A recovered draft may deliberately have no target, or retain a withdrawn message's original target.
    const held = conversation.draftTarget?.held
    const remembered = held ? undefined : documentsByConversation.current.get(conversation.conversationId)
    // Older GLX drafts already recorded their starting selection and write scope.
    const glxDraft = !conversation.draftTarget && (conversation.inputDraft.trim() || conversation.inputAttachments.some(item => item.region))
    let restored = (remembered ?? restoredDocuments(conversation)).filter(reference =>
      held || reference.pinned || glxDraft && isGlxReference(reference))
    // Only the selected conversation needs its pinned sessions. Resolve them
    // before badges and the send barrier read the current session identity.
    if (!remembered && api?.prepareDocuments && restored.some(ref => ref.pinned && !ref.selection?.length)) {
      const ticket = generation.current
      restored = await api.prepareDocuments({ workspaceId: conversation.workspaceId,
        conversationId: conversation.conversationId, documents: restored, restorePins: true }).catch(() => restored)
      if (ticket !== generation.current) return
    }
    setLatestRequest(undefined)
    setHistorySearchOpen(false)
    setPendingRestore(null)
    setPopup(null)
    if (moreRef.current) moreRef.current.open = false
    const previous = activeRef.current, input = composerRef.current
    if (intent && previous && input && input.selectionStart !== input.value.length) {
      composerSelections.current.set(previous.conversationId, {
        value: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection,
      })
    }
    pendingFocus.current = intent ?? null
    setActive(conversation); activeRef.current = conversation
    beginNextInput()
    restoreTarget(conversation.draftTarget)
    const pending = pendingRegions(conversation)
    const keepCapture = pending && restoredOverCapture(conversation, pending.pending)
    const text = keepCapture ? pending.props.text : conversation.inputDraft
    let pictures = keepCapture ? [...pending.props.attachments] : conversation.inputAttachments
    // Intake may finish while the target or its pinned documents are being read.
    // Publish those changes before the first blur can capture the new composer.
    for (const change of pendingFor(conversation))
      pictures = attachmentDraftChange(pictures, change.previous, change.next)
    setDraft(text); draftRef.current = text
    setAttachments(pictures); attachmentsRef.current = pictures
    setRun(null); setSubmissions([]); setProjection(emptyExecutionProjection(conversation.conversationId)); setTimelinePage(null); timelinePageRef.current = null; setError('')
    setDraftReferences(conversation.conversationId, restored)
  }

  // Advisory metadata remains separate from the composer's revision and unsent input.
  const applyConversationMetadata = (latest: ConversationRecord) => {
    setConversations(list => list.map(value => value.conversationId === latest.conversationId && value.updatedAt <= latest.updatedAt
      ? { ...value, home: latest.home, advancementMode: latest.advancementMode, updatedAt: latest.updatedAt } : value))
    const current = activeRef.current
    if (current?.conversationId !== latest.conversationId || current.workspaceId !== latest.workspaceId || current.updatedAt > latest.updatedAt) return
    const next = { ...current, home: latest.home, advancementMode: latest.advancementMode, updatedAt: latest.updatedAt }
    activeRef.current = next; setActive(next)
  }

  useEffect(() => {
    const ticket = ++generation.current
    submittingRef.current = false; sendingDraft.current = null
    documentsByConversation.current.clear()
    restoreTarget()
    composerSelections.current.clear(); pendingFocus.current = null
    activeRef.current = null; draftRef.current = ''; documentsRef.current = []; attachmentsRef.current = []; contextFrozenRef.current = false
    setWorkspaceId(''); setConversations([]); setActive(null); setDraft(''); setDocuments([]); setCurrentDocuments([]); setAttachments([]); setSubmissions([]); setUserHistoryOffsets({})
    setLatestRequest(undefined)
    setContextFrozen(false); setRun(null); setError('')
    if (!api) { setError('当前环境没有统一执行服务。'); return }
    setBusy(true)
    void api.workspace(root).then(async value => {
      if (ticket !== generation.current) return
      setWorkspaceId(value.workspace.workspaceId); setConversations(value.conversations)
      let selected = value.conversations[0]
      if (!selected) selected = await api.createConversation(value.workspace.workspaceId)
      if (ticket !== generation.current) return
      setConversations(list => list.some(item => item.conversationId === selected!.conversationId) ? list : [...list, selected!])
      await applyConversation(selected)
    }).catch(() => { if (ticket === generation.current) setError('会话空间暂不可读取，请稍后重试。') })
      .finally(() => { if (ticket === generation.current) setBusy(false) })
    return () => { ++generation.current }
  }, [api, root])

  // A GLX draft retains the view it was started from. The foreground view
  // still drives cards and the explicit "use current selection" action.
  useEffect(() => {
    const selected = activeRef.current
    if (!selected) return
    const ticket = ++referenceCapture.current
    // Display-only observation must not drain inputs: drain publishes a new
    // document view, which renders the host and recaptures these references.
    const pending = captureDocuments(true, false).then(captured => {
      if (ticket !== referenceCapture.current || activeRef.current?.conversationId !== selected.conversationId) return documentsRef.current
      setCurrentDocuments(previous => sameDocuments(previous, captured) ? previous : captured)
      // A new Office restriction can target the same canvas block. Do not
      // carry a previous page or whole-work choice into that selection.
      const focus = canonicalJSON([splitComposerReferences(captured).map(referenceIdentity), captured.map(ref => ref.officeOnly)])
      if (focus !== automaticFocus.current) {
        automaticFocus.current = focus; removedAutomatic.current.clear(); followScope.current = undefined
      }
      const automatic = automaticComposerReferences(captured, followScope.current)
      elementCards.setFocus(captured[0]?.documentId ?? null, captured[0] ? glxPageSelections(captured[0])[0]?.pageId ?? null : null, captured)
      if (heldTarget.current) return documentsRef.current
      if ((draftRef.current.trim() || attachmentsRef.current.some(item => item.region)) &&
        documentsRef.current.some(isGlxReference)) return documentsRef.current
      const refs = mergeAutomaticReferences(documentsRef.current, automatic, removedAutomatic.current)
      if (!sameDocuments(refs, documentsRef.current)) { setDocuments(refs); documentsRef.current = refs; documentsByConversation.current.set(selected.conversationId, refs) }
      return refs
    }).catch(() => documentsRef.current).finally(() => { if (capturePromise.current === pending) capturePromise.current = null })
    capturePromise.current = pending
    return () => { if (referenceCapture.current === ticket) ++referenceCapture.current }
  }, [captureDocuments, active?.conversationId, selectionVersion, referenceTurn, fileFocusVersion, filePins, drafting])

  useEffect(() => {
    const subscribe = window.desktopAPI?.onWorkspaceFilesChanged
    if (!api || !workspaceId || !subscribe) return
    let live = true, request = 0
    const unsubscribe = subscribe(() => {
      const ticket = ++request
      void api.workspace(root).then(value => {
        if (!live || ticket !== request || value.workspace.workspaceId !== workspaceId) return
        setConversations(previous => value.conversations.map(latest => {
          const current = previous.find(item => item.conversationId === latest.conversationId)
          return current && current.updatedAt > latest.updatedAt ? current : latest
        }))
        const latest = value.conversations.find(item => item.conversationId === activeRef.current?.conversationId)
        if (latest) applyConversationMetadata(latest)
      }).catch(() => undefined)
    })
    return () => { live = false; ++request; unsubscribe() }
  }, [api, root, workspaceId])

  useEffect(() => {
    setAcpState(null)
    if (!api?.acp || !active) return
    const identity = { workspaceId: active.workspaceId, conversationId: active.conversationId }
    let live = true
    const refreshConversation = () => { void api.conversation(identity.workspaceId, identity.conversationId).then(latest => {
      const previous = activeRef.current
      if (!live || !latest || previous?.conversationId !== latest.conversationId || previous.revision > latest.revision) return
      setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest
      // An empty editor can be an unsaved deletion. Restore only into an unchanged empty draft.
      if (!previous.inputDraft && draftRef.current === previous.inputDraft && latest.inputDraft) {
        setDraft(latest.inputDraft); draftRef.current = latest.inputDraft
        restoreHeldInput(latest)
      }
    }).catch(() => undefined) }
    void api.acp({ action: 'status', ...identity }).then(result => { if (live) setAcpState(current => current ?? result.snapshot) })
      .catch(failure => { if (live) setError(failure instanceof Error ? failure.message : 'Agent 状态暂不可读取') })
    const unsubscribe = api.subscribeAcp?.(event => {
      if (!live || event.workspaceId !== identity.workspaceId || event.conversationId !== identity.conversationId) return
      setAcpState(event.snapshot)
      if (!['prompting', 'switching', 'authenticating', 'installing'].includes(event.snapshot.phase)) refreshConversation()
    })
    return () => { live = false; unsubscribe?.() }
  }, [api, active?.workspaceId, active?.conversationId])

  useEffect(() => {
    if (!acpState?.setup) return
    setPopup(value => value === 'config' ? null : value)
    if (panelControls) surface.expand()
  }, [acpState?.setup?.agentId])

  const operateAcp = async (request: Omit<AcpDesktopRequest, 'workspaceId' | 'conversationId'>) => {
    const current = activeRef.current
    if (!api?.acp || !current) throw new Error('Agent 服务尚未就绪')
    // Preserve the current draft before a switch can stop a task and publish its final history.
    if (request.action === 'select' || request.action === 'install') {
      if (readPendingAcp(current)) throw new Error('请先核对原提交，再切换 Agent；停止操作仍然可用。')
      await persist()
    }
    const result = await api.acp({ ...request, workspaceId: current.workspaceId, conversationId: current.conversationId } as AcpDesktopRequest)
    if (activeRef.current?.conversationId === current.conversationId) {
      applyAcpReplyState(result.snapshot)
      if (activeRef.current.revision <= result.conversation.revision) {
        setConversations(value => updateConversation(value, result.conversation))
        setActive(result.conversation); activeRef.current = result.conversation
      }
      setPopup(null)
    }
    return result
  }
  const chooseNativeMode = async (value: string | boolean) => {
    if (!nativeMode || nativeModeChange.current) return
    nativeModeChange.current = true; setBusy(true)
    try { await operateAcp({ action: 'configure', values: { [nativeMode.id]: value } } as AcpDesktopRequest); closePopup() }
    catch (failure) { setError(failure instanceof Error ? failure.message : '原生设置未保存') }
    finally { nativeModeChange.current = false; setBusy(false) }
  }

  useEffect(() => {
    if (!settingsAPI) { setSettings(null); return }
    let disposed = false
    void settingsAPI.read().then(value => { if (!disposed) setSettings(value) }).catch(() => { if (!disposed) setSettings(null) })
    return () => { disposed = true }
  }, [settingsAPI])
  // Inline cards record streaming evidence without changing the model profile.
  // Refresh just that evidence when the user opens the model picker.
  useEffect(() => {
    if (!settingsAPI || !modelMenuOpen) return
    let disposed = false
    void settingsAPI.read().then(({ bodyStreamingObservations }) => {
      if (!disposed) setSettings(current => current && { ...current, bodyStreamingObservations })
    }).catch(() => { /* Keep the last observations when settings cannot be read. */ })
    return () => { disposed = true }
  }, [settingsAPI, modelMenuOpen])
  const refreshModelCatalog = useCallback((entry: ExecutionConnectionView, mode?: 'auto') => {
    if (!settingsAPI || !entry.hasCredential || entry.revoked) return
    const { id, revision, auth, provider } = entry.connection
    const key = `${id}:${revision}`
    if (catalogRequested.current.has(key)) return
    catalogRequested.current.add(key)
    const request = mode ? settingsAPI.discoverModels(id, revision, mode) : settingsAPI.discoverModels(id, revision)
    void request.then(async value => {
      if (value.connectionId !== id || value.connectionRevision !== revision) return
      if (value.models.length === 0) throw new Error('服务返回了空模型目录，请重试目录或检查账号订阅权限与网络连接。已有选择已保留。')
      setModelCatalogs(current => ({ ...current, [key]: value }))
      setModelCatalogErrors(current => { const next = { ...current }; delete next[key]; return next })
      if (auth.kind === 'oauth' && value.source === 'live') {
        const latest = await settingsAPI.read().catch(() => null)
        if (latest) setSettings(current => !current || latest.profile.revision > current.profile.revision ? latest : current)
      }
    }).catch(error => setModelCatalogErrors(current => ({ ...current, [key]: error instanceof Error ? error.message : `${provider} 的模型目录暂不可读取。已有选择仍可使用。` })))
      .finally(() => catalogRequested.current.delete(key))
  }, [settingsAPI])
  // Updating streaming observations or favorites leaves the directory inputs unchanged.
  const catalogConnections = settings?.connections
  const catalogRoles = settings?.profile.roles
  useEffect(() => {
    if (!catalogConnections || !catalogRoles || acpExternal) return
    const { conversation, imageGenerate, imageEdit } = catalogRoles
    const managedImageConnections = new Set([imageGenerate, imageEdit]
      .filter(role => role?.followOAuthDefault).map(role => role?.connectionId))
    const refresh = () => {
      for (const entry of catalogConnections) {
        const { id, auth } = entry.connection
        const activeOAuth = auth.kind === 'oauth' && (id === conversation?.connectionId || managedImageConnections.has(id))
        if (modelMenuOpen || activeOAuth || effortMenuOpen && id === conversation?.connectionId)
          refreshModelCatalog(entry, 'auto')
      }
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [acpExternal, catalogConnections, catalogRoles, effortMenuOpen, modelMenuOpen, refreshModelCatalog])
  useEffect(() => {
    if ((!modelMenuOpen && !effortMenuOpen) || !settingsAPI) return
    let current = true
    setKnowledgeError('')
    void settingsAPI.knownModels().then(entries => {
      if (current) setModelKnowledge([...new Map(entries.map(entry => [knowledgeKey(entry), entry])).values()])
    }).catch(() => { if (current) setKnowledgeError('型号资料暂不可读取；已有模型与参数保留。') })
    return () => { current = false }
  }, [modelMenuOpen, effortMenuOpen, settingsAPI])

  useEffect(() => {
    setTaskBrowser(null)
    if (!api?.browserControl || !active || !run || run.status !== 'running') return
    const { runId } = run, conversationId = active.conversationId
    let disposed = false
    const refresh = async () => {
      const observation = ++browserObservation.current
      const state = await api.browserControl!({ workspaceId, conversationId, runId, action: 'status' }).catch(() => null)
      if (!disposed && observation === browserObservation.current) setTaskBrowser(state ? { runId, ...state } : null)
    }
    void refresh()
    const unsubscribe = api.subscribe(event => {
      if (event.conversationId !== conversationId || event.runId !== runId) return
      if (event.type === 'run.state' && event.itemId !== 'preview-live' || event.type === 'tool' && event.data.toolName === 'mcp.invoke') void refresh()
    })
    return () => { disposed = true; unsubscribe() }
  }, [api, workspaceId, active?.conversationId, run?.runId, run?.status])

  useEffect(() => { setBrowserPanelOpen(false); setBrowserViewportReady(false) }, [active?.conversationId, run?.runId])

  useEffect(() => {
    const documentsAPI = window.desktopAPI?.documents
    let disposed = false
    if (!documentsAPI || documents.length === 0) { setDocumentNames({}); setDocumentReferenceDetails({}); setDocumentReferenceIssues({}); return }
    const latestMetadata = new Map<string, { id: string; name: string; issue: string; path?: string; status?: string }>()
    void Promise.all(documents.map(async reference => {
      try {
        // Name placements from the editor's matching projection. A page title
        // should not require transferring the whole project on every edit.
        const placement = reference.selection?.some(target => target.kind === 'course-instance' || target.kind === 'course-surface')
        const view = placement ? elementCards.referenceView(reference.documentId) : undefined
        const local = view && view.snapshot.epoch === reference.epoch && view.snapshot.revision === reference.revision ? view : undefined
        const needsModel = placement || reference.selection?.some(target => target.kind === 'markdown-range')
        const snapshot = local?.snapshot ?? (!needsModel && documentsAPI.readHead
          ? await documentsAPI.readHead(reference.documentId) : await documentsAPI.read(reference.documentId))
        const name = snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).at(-1) || '已绑定文档' : snapshot.binding.suggestedName
        const path = snapshot.binding.kind === 'file' ? snapshot.binding.path : undefined
        return { id: reference.documentId, name, path, status: projectSaveStatus(snapshot), identity: referenceIdentity(reference),
          details: { path, location: documentReferenceLocation(reference, 'model' in snapshot ? snapshot : undefined, local?.project) },
          issue: snapshot.epoch !== reference.epoch ? '原引用需要重新选择' : '' }
      } catch {
        const path = activeRef.current?.frozenContextRefs.find(item => item.documentId === reference.documentId)?.pinnedPath
        return { id: reference.documentId, path, name: documentNames[reference.documentId] ?? path?.split(/[\\/]/).at(-1) ?? '原文档',
          identity: referenceIdentity(reference), issue: '原文档尚未打开' }
      }
    })).then(entries => { if (!disposed) {
      for (const entry of entries) if (!latestMetadata.has(entry.id)) latestMetadata.set(entry.id, entry)
      const current = entries.map(value => latestMetadata.get(value.id) ?? value)
      setDocumentNames(Object.fromEntries(current.map(value => [value.id, value.name])))
      setDocumentReferenceDetails(previous => Object.fromEntries(entries.map(value => {
        const details = value.details ?? previous[value.identity]
        const latest = latestMetadata.get(value.id)
        return [value.identity, { ...details, path: latest?.path ?? details?.path, status: latest?.issue ? undefined : latest?.status }]
      })))
      setDocumentReferenceIssues(Object.fromEntries(current.filter(value => value.issue).map(value => [value.id, value.issue])))
    } })
    const unsubscribe = documentsAPI.subscribe?.(event => {
      const facts = event.type === 'changed' ? event.head ?? event.snapshot : event.type === 'closed' ? null : event.head
      const id = event.type === 'closed' ? event.documentId : facts!.documentId
      const reference = documents.find(value => value.documentId === id)
      if (disposed || !reference) return
      const snapshot = facts
      const name = snapshot ? snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).at(-1) || '已绑定文档' : snapshot.binding.suggestedName
        : latestMetadata.get(id)?.name ?? documentNames[id] ?? '原文档'
      const issue = snapshot ? snapshot.epoch !== reference.epoch ? '原引用需要重新选择' : '' : '原文档尚未打开'
      const path = snapshot?.binding.kind === 'file' ? snapshot.binding.path : latestMetadata.get(id)?.path
      const status = snapshot && !issue ? projectSaveStatus(snapshot) : undefined
      latestMetadata.set(id, { id, name, issue, path, status })
      setDocumentReferenceDetails(previous => {
        const next = { ...previous }
        for (const value of documents) if (value.documentId === id) {
          const identity = referenceIdentity(value)
          next[identity] = { ...previous[identity], path, status }
        }
        return next
      })
      setDocumentNames(previous => previous[id] === name ? previous : { ...previous, [id]: name })
      setDocumentReferenceIssues(previous => {
        if ((previous[id] ?? '') === issue) return previous
        const next = { ...previous }; if (issue) next[id] = issue; else delete next[id]; return next
      })
    })
    return () => { disposed = true; unsubscribe?.() }
  }, [documents])

  // Keep the one event subscription across tab and workspace changes. Only the
  // active conversation owns timeline reads, but a background run can end or ask for input.
  useEffect(() => {
    setSessionActivity(previous => previous.size ? new Map() : previous)
    return api?.subscribe(event => {
      const { conversationId, runId, type, itemId, data } = event
      if (event.source === 'builtin' && (type === 'run.end' || type === 'tool' && !data.delegationRef && data.question && data.status !== 'waiting')) {
        questionDrafts.current.delete(runId)
      }
      if (event.source === 'builtin' && type === 'tool' && data.delegationRef) {
        // Only projected interactions need the user's attention in the parent conversation.
        const pending = data.status === 'waiting' && !!data.question || data.status === 'approval' && !!data.approval
        setSessionActivity(previous => {
          const current = previous.get(conversationId)
          if (current?.runId !== runId || !!current.pendingChildren?.has(itemId) === pending) return previous
          const pendingChildren = new Set(current.pendingChildren)
          if (pending) pendingChildren.add(itemId)
          else pendingChildren.delete(itemId)
          return new Map(previous).set(conversationId, { ...current, pendingChildren })
        })
      } else if (event.source === 'builtin' && (type === 'run.end' || type === 'run.state' && itemId === 'run-state')) {
        const label = type === 'run.end' ? '' : data.status === 'stopping' ? '正在停止'
          : data.status === 'waiting' ? data.phase === 'user' ? '等你处理' : '等待中' : '进行中'
        setSessionActivity(previous => {
          const current = previous.get(conversationId)
          if (label ? current?.runId === runId && current.label === label : current?.runId !== runId) return previous
          const next = new Map(previous)
          if (label) next.set(conversationId, current?.runId === runId ? { ...current, label } : { runId, label })
          else next.delete(conversationId)
          return next
        })
      }
      activeTimelineEvent.current?.(event)
    })
  }, [api])

  useEffect(() => {
    const conversationId = active?.conversationId
    timelineContext.current = JSON.stringify([conversationId, active?.revision, userHistoryOffsetRef.current])
    setTimelinePage(null); timelinePageRef.current = null; timelineReaders.current = null
    if (!api || !conversationId) { setProjection(emptyExecutionProjection(conversationId ?? '')); return }
    const consumerId = `${timelineConsumerId}:${++timelineGeneration.current}`
    const windowed = Boolean(api.timelineWindow && api.timelineGroup && api.timelineBody)
    if (windowed) setProjection(emptyExecutionProjection(conversationId))
    let disposed = false
    let current = emptyExecutionProjection(conversationId)
    let published = current
    let initial = true, catchingUp = false, catchUpPending = false, refreshingConversation = false
    const observedEndedRuns = new Set<string>(), pendingEndedRuns = new Set<string>()
    // Main writes a task's reply, its restored input and the next queued request after run.end, and serves a
    // conversation read only after those writes, so one read per ended batch is its final record. The read must
    // never hold up the event cursor or repeat for old failures on every text update.
    const refreshConversation = () => {
      if (refreshingConversation || disposed || pendingEndedRuns.size === 0) return
      refreshingConversation = true
      void (async () => {
        while (!disposed && pendingEndedRuns.size > 0) {
          const endedRuns = [...pendingEndedRuns]
          pendingEndedRuns.clear()
          const selected = activeRef.current
          if (selected?.conversationId === conversationId) {
            const needsReply = endedRuns.some(runId => !selected.messages.some(message => message.role === 'assistant' && message.runId === runId))
            if (!needsReply) continue
            const latest = await api.conversation(selected.workspaceId, conversationId)
            const activeNow = activeRef.current
            if (latest && !disposed && activeNow?.conversationId === conversationId && latest.revision > activeNow.revision) {
              const hasLocalDraft = !!pendingRegions(activeNow) || draftRef.current !== activeNow.inputDraft || !sameAttachments(attachmentsRef.current, activeNow.inputAttachments)
                || draftPins(documentsRef.current) !== draftPins(restoredDocuments(activeNow))
              setActive(latest); activeRef.current = latest
              setConversations(value => updateConversation(value, latest))
              if (!hasLocalDraft) {
                setDraft(latest.inputDraft); draftRef.current = latest.inputDraft
                setAttachments(latest.inputAttachments); attachmentsRef.current = latest.inputAttachments
                const draftChanged = latest.inputDraft !== activeNow.inputDraft || !sameAttachments(latest.inputAttachments, activeNow.inputAttachments)
                  || canonicalJSON(latest.draftTarget) !== canonicalJSON(activeNow.draftTarget)
                  || !sameDocuments(restoredDocuments(latest), restoredDocuments(activeNow))
                if (draftChanged && (latest.inputDraft || latest.inputAttachments.length) && !restoreHeldInput(latest)) {
                  const following = documentsRef.current.filter(reference => !reference.pinned)
                  setDraftReferences(conversationId, mergeAutomaticReferences(restoredDocuments(latest), following))
                }
              }
            }
          }
        }
      })().catch(() => { if (!disposed) setError('任务过程暂不可读取，已保留会话内容。') })
        .finally(() => { refreshingConversation = false; refreshConversation() })
    }
    const observeEndedRun = (runId: string) => {
      if (observedEndedRuns.has(runId)) return
      observedEndedRuns.add(runId); pendingEndedRuns.add(runId)
    }
    const savedReading = timelineReadings.current.get(conversationId)
    let windowRequest: ExecutionTimelinePageRequest = savedReading && !savedReading.following
      ? { start: savedReading.range.start, limit: Math.max(1, savedReading.range.end - savedReading.range.start),
        anchorKey: savedReading.anchorKey, groups: savedReading.groups } : { groups: savedReading?.groups }
    let windowTicket = 0
    const viewInput = () => {
      const selected = activeRef.current
      if (disposed || selected?.conversationId !== conversationId) throw new Error('任务过程视图已关闭')
      return { workspaceId: selected.workspaceId, conversationId, consumerId,
        userHistoryRevision: selected.revision, userHistoryOffset: userHistoryOffsetRef.current }
    }
    const readWindow = async (input: ExecutionTimelinePageRequest, select = false) => {
      // Navigation is the user's current display intent as soon as they choose it.
      // A newer durable refresh follows that range while this request is in flight.
      if (select) windowRequest = { ...input, groups: input.groups ?? windowRequest.groups }
      const request = select ? windowRequest : input
      const ticket = ++windowTicket
      const page = await api.timelineWindow!({ ...viewInput(), ...request })
      if (!disposed && ticket === windowTicket && page.cursor >= (timelinePageRef.current?.cursor ?? 0)) {
        const groups = windowRequest.groups
        windowRequest = request.start === undefined && !request.anchorKey ? { groups }
          : { start: page.start, limit: request.limit, anchorKey: page.anchorKey, groups }
        timelinePageRef.current = page; setTimelinePage(page)
        page.endedRunIds?.forEach(observeEndedRun)
      }
      return page
    }
    if (windowed) timelineReaders.current = {
      readPage: input => readWindow(input, true),
      readGroup: async input => {
        const { key, ...range } = input
        windowRequest = { ...windowRequest, groups: { ...windowRequest.groups, [key]: range } }
        return api.timelineGroup!({ ...viewInput(), ...input })
      },
      readBody: input => api.timelineBody!({ ...viewInput(), ...input }),
    }
    let conversationRefreshPending = false
    const catchUp = (refresh = true) => {
      catchUpPending = true
      conversationRefreshPending ||= refresh
      if (catchingUp || disposed) return
      catchingUp = true
      void (async () => {
        while (!disposed && catchUpPending) {
          catchUpPending = false
          const refresh = conversationRefreshPending
          conversationRefreshPending = false
          if (windowed) {
            await readWindow({ ...windowRequest, includeEndedRuns: initial })
            initial = false
            if (!disposed && refresh) refreshConversation()
            continue
          }
          if (initial) {
            current = await api.timeline(conversationId, consumerId)
            initial = false
            current.items.filter(item => item.type === 'run.end').forEach(item => observeEndedRun(item.runId))
          }
          while (!disposed) {
            const page = await api.events(conversationId, current.cursor, 5000)
            if (page.events.length > 0) {
              const cursor = current.cursor
              const next = foldExecutionEvents(current, page.events)
              if (next.cursor !== cursor) current = next
              page.events.filter(event => event.sequence > cursor && event.type === 'run.end').forEach(event => observeEndedRun(event.runId))
            }
            if (!page.hasMore) break
          }
          if (!disposed) {
            if (current !== published) { setProjection(current); published = current }
            if (refresh) refreshConversation()
          }
        }
      })().catch(() => { if (!disposed) setError('任务过程暂不可读取，已保留会话内容。') })
        .finally(() => { catchingUp = false; if (catchUpPending && !disposed) catchUp(false) })
    }
    const runReads = new Map<string, boolean>()
    let openedDocumentSequence = 0
    const focusCreatedDocument = async (event: ExecutionEvent) => {
      if (!locateDocumentRef.current) return
      const draftId = htmlDraftDocumentId(event)
      if (!draftId) {
        if (event.source !== 'builtin' || event.type !== 'tool' || !['completed', 'written', 'draft-applied'].includes(event.data.status ?? '')) return
        const tool = event.data.toolName
        // Physical opens carry the host document ID. Avoid loading blobs for ordinary file reads.
        if (tool === 'file.read' || tool === 'file.open') {
          if (!event.data.documentId) return
        } else if (tool !== 'file.write' && tool !== 'file.create') return
      }
      const key = JSON.stringify([event.runId, event.itemId])
      if (observedDocumentOpens.current.has(key)) return
      observedDocumentOpens.current.add(key)
      try {
        let documentId: string | null | undefined = draftId
        if (!documentId) {
          const output = event.data.output ?? (event.data.outputRef ? await api.blob(conversationId, event.data.outputRef) : undefined)
          if (output === undefined) return
          documentId = openedGlxDocumentId(output)
        }
        if (!documentId || disposed || activeRef.current?.conversationId !== conversationId || event.sequence <= openedDocumentSequence) return
        // A completed page remains available in its message if the user
        // has moved on to another task or begun working in another tab.
        const destination = draftDestination.current
        if (draftId && (currentSurface.current && currentSurface.current.mode !== 'home'
          || destination && (destination.taskId !== event.taskId || destination.navigation !== captureNavigationIdentity?.()))) return
        openedDocumentSequence = event.sequence
        if (draftId && event.itemId !== HTML_DRAFT_COMMIT_ITEM_ID && event.data.targetLabel) await locateDocumentRef.current?.(documentId, event.data.targetLabel)
        else await locateDocumentRef.current?.(documentId)
      } catch {
        if (!disposed && activeRef.current?.conversationId === conversationId) setError(draftId
          ? '网页草稿已创建，暂时无法显示。请在任务记录中点击“打开草稿”。' : '工程已打开，但暂时无法显示。请在项目文件中打开。')
      }
    }
    let submissionsTicket = 0
    const refreshRun = (runId: string, changed = false) => {
      if (runReads.has(runId)) { if (changed) runReads.set(runId, true); return }
      runReads.set(runId, false)
      void readRunDisplay(api, runId).then(value => {
        if (!value || disposed) return
        const previous = runRef.current
        if (previous && (previous.runId === value.runId ? previous.version > value.version
          || !['queued', 'running', 'stopping'].includes(previous.status) && ['queued', 'running', 'stopping'].includes(value.status)
          : previous.createdAt > value.createdAt)) return
        setRun(value); runRef.current = value
      }).catch(() => { if (!disposed) setError('当前任务状态暂不可读取，已保留任务内容。') })
        .finally(() => { const pending = runReads.get(runId); runReads.delete(runId); if (pending && !disposed) refreshRun(runId) })
    }
    const refreshSubmissions = () => {
      const selected = activeRef.current, ticket = ++submissionsTicket
      if (selected) void api.submissions({ workspaceId: selected.workspaceId, conversationId }).then(value => {
        if (!disposed && ticket === submissionsTicket) mergeSubmissions(value)
      }).catch(() => { if (!disposed) setError('排队消息暂不可读取，已保留输入。') })
    }
    activeTimelineEvent.current = event => {
      if (event.conversationId !== conversationId) return
      if (event.data.delegationChild || event.data.delegationPublishedFiles) { catchUp(false); return }
      // Only new results received by the selected conversation navigate.
      // Loading a timeline or catching up history must never reopen an old document.
      void focusCreatedDocument(event)
      if (windowed && event.type === 'run.end') observeEndedRun(event.runId)
      catchUp()
      // A completed action may have no subsequent DOM changes or model request.
      const checked = event.type === 'tool' && event.data.toolName === 'view.check'
        && (event.data.status === 'completed' || event.data.status === 'failed')
      if (checked || event.type === 'run.end' || event.type === 'run.state' || runRef.current?.runId !== event.runId) {
        if (event.type === 'run.end') {
          if (event.source === 'builtin') setLastEndedRun(event.runId)
          void settingsAPI?.read().then(setSettings).catch(() => undefined)
        }
        refreshRun(event.runId, checked || event.type === 'run.end' || event.type === 'run.state')
        if (event.type === 'run.end' || event.type === 'run.state' && event.itemId !== 'preview-live') refreshSubmissions()
      }
    }
    refreshTimeline.current = catchUp
    refreshQueue.current = refreshSubmissions
    refreshSubmissions()
    catchUp()
    const latestRunId = active.runIndex.builtinRunIds.at(-1)
    if (latestRunId) refreshRun(latestRunId)
    return () => {
      disposed = true; activeTimelineEvent.current = null; refreshTimeline.current = null; refreshQueue.current = null; timelineReaders.current = null
      void api.releaseTimeline?.(conversationId, consumerId).catch(() => undefined)
    }
  }, [api, active?.conversationId, timelineConsumerId, mergeSubmissions])
  useEffect(() => {
    // Switching Agent can pause waiting work even when no run was active to emit a state change.
    if (builtinSelected && submissions.some(item => item.state === 'queued')) refreshQueue.current?.()
  }, [builtinSelected])
  useEffect(() => {
    const context = JSON.stringify([active?.conversationId, active?.revision, userHistoryOffset])
    if (context === timelineContext.current) return
    timelineContext.current = context
    if (api?.timelineWindow) refreshTimeline.current?.()
  }, [api, active?.conversationId, active?.revision, userHistoryOffset])

  const selectedTimelinePage = timelinePage?.conversationId === active?.conversationId ? timelinePage : null
  const timelineWindow = useMemo<ExecutionTimelineWindowControl | undefined>(() => selectedTimelinePage && timelineReaders.current
    ? { page: selectedTimelinePage, ...timelineReaders.current } : undefined, [selectedTimelinePage])
  const openQuestion = useMemo(() => selectedTimelinePage ? selectedTimelinePage.pendingQuestion : pendingQuestion(projection), [projection, selectedTimelinePage])
  const questionOwner = openQuestion?.runId ?? ''
  const questionKey = openQuestion ? JSON.stringify([selectedTimelinePage?.conversationId ?? projection.conversationId, questionOwner, openQuestion.callId]) : ''
  const savedAnswer = questionDrafts.current.get(questionOwner)
  const openApproval = useMemo(() => selectedTimelinePage ? selectedTimelinePage.pendingApproval : pendingApproval(projection), [projection, selectedTimelinePage])
  const reviewAPI = api
  const reviewLoader = useMemo(() => reviewAPI?.changeReview && active
    ? (input: Parameters<ExecutionChangeReviewProps['loadPage']>[0]) => reviewAPI.changeReview!({
      ...input, workspaceId: active.workspaceId, conversationId: active.conversationId }) : undefined,
  [api, active?.workspaceId, active?.conversationId])
  const reviewRollback = useMemo(() => reviewAPI?.changeRollback && active
    ? (input: Parameters<ExecutionChangeReviewProps['rollback']>[0]) => reviewAPI.changeRollback!({
      ...input, workspaceId: active.workspaceId, conversationId: active.conversationId }) : undefined,
  [api, active?.workspaceId, active?.conversationId])
  const readCheckpoint = async () => {
    if (!reviewAPI?.checkpoint || !active || !reviewRunId || checkpointBusy) return
    setCheckpointBusy(true); setError('')
    try {
      setReviewCheckpoint(await reviewAPI.checkpoint({ workspaceId: active.workspaceId,
        conversationId: active.conversationId, runId: reviewRunId }))
    } catch (reason) { setError(reason instanceof Error ? reason.message : '检查点暂不可读取') }
    finally { setCheckpointBusy(false) }
  }
  const forkFromCheckpoint = async () => {
    if (!reviewAPI?.forkCheckpoint || !active || !reviewRunId || busy || checkpointBusy) return
    setBusy(true); setError('')
    try {
      await persist()
      const result = await reviewAPI.forkCheckpoint({ workspaceId: active.workspaceId,
        conversationId: active.conversationId, runId: reviewRunId })
      setConversations(value => value.some(item => item.conversationId === result.conversation.conversationId)
        ? updateConversation(value, result.conversation) : [...value, result.conversation])
      setSessionSearch('')
      await applyConversation(result.conversation)
      setForkAdvisory({ conversationId: result.conversation.conversationId, remaining: result.fork.advisoryRemaining })
    } catch (reason) { setError(reason instanceof Error ? reason.message : '无法从检查点新建会话') }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (!workspaceId) return
    const previous = readPermission(workspaceId)
    setPermissionState(previous)
    try {
      const key = bridgeKey(workspaceId, 'legacy')
      if (window.localStorage.getItem(key) === null)
        window.localStorage.setItem(key, previous === 'full' ? 'workspace' : previous)
    } catch { /* A session without storage cannot inherit unrestricted access. */ }
  }, [workspaceId])
  useEffect(() => { if (bridge) setAccess({ key: bridge, grant: readBridgeGrant(bridge, workspaceId) }) }, [bridge, workspaceId])
  // Element AI cards (M15) belong to this space and use the permission level shown here.
  useEffect(() => { elementCards.setWorkspace(workspaceId || null); return () => elementCards.setWorkspace(null) }, [workspaceId])
  useEffect(() => { elementCards.setPermission(permission) }, [permission])
  useEffect(() => {
    if (!settingsAPI) return
    elementCards.openModelSettings = () => { setSettingsEntry('default'); setSettingsOpen(true) }
    return () => { elementCards.openModelSettings = undefined }
  }, [settingsAPI])
  const choosePermission = (value: ExecutionPermissionMode) => {
    if (bridge) {
      if (nativeReadOnly) return
      setAccess({ key: bridge, grant: value })
      try { window.localStorage.setItem(bridge, value) } catch { /* The active Agent keeps the choice. */ }
      closePopup()
      return
    }
    setPermissionState(value); closePopup()
    try { if (workspaceId) window.localStorage.setItem(permissionKey(workspaceId), value) } catch { /* This session keeps the choice. */ }
  }
  const conversationSelection = settings?.profile.roles.conversation
  const connection = settings?.connections.find(value => value.connection.id === conversationSelection?.connectionId)
  const chatVision = connection?.connection.capabilities?.vision ?? 'unknown'
  const visionRole = needsVisionRole(chatVision) && settings?.profile.roles.vision
  const imageConnection = visionRole ? settings?.connections.find(entry => entry.connection.id === visionRole.connectionId) : connection
  const builtinImages = !!window.desktopAPI?.attachments && modelAcceptsImages(imageConnection?.connection.capabilities?.vision ?? 'unknown')
  const canReceiveImage = brainExecutor ? executorKind === 'codex-cli' && !!window.desktopAPI?.attachments : !acpExternal && builtinImages
  const canCapture = !surface || (surface.mode === 'document' && surface.hasDocument)
  useEffect(() => { elementCards.setImageSupport(builtinImages) }, [builtinImages])
  const modelConfigured = Boolean(conversationSelection && connection?.hasCredential && !connection.revoked)
  const configured = !!brainExecutor || modelConfigured
  const selectedModel = conversationSelection && connection ? { connection: connection.connection, model: conversationSelection.model,
    parameters: conversationSelection.parameters, capabilityModel: conversationSelection.capabilityModel } : undefined
  const bodyStreaming = selectedModel ? bodyStreamingRecord(settings?.bodyStreamingObservations ?? [], selectedModel) : undefined
  const streamingAlternatives = settings ? configuredBodyStreamingAlternatives(settings, selectedModel) : []
  const modelDescription = useMemo(() => {
    if (!conversationSelection) return '未配置对话模型'
    if (!connection) return `模型 ${conversationSelection.model} · 连接不可用`
    return `对话与规划 · ${connection.connection.provider} · ${conversationSelection.model} · ${accountLabel(connection)} · ${billingLabels[connection.connection.billing.kind]}`
  }, [connection, conversationSelection])
  const modelOptions = useMemo(() => {
    if (!settings) return []
    const options: { selection: ExecutionRoleSelection; connection?: ExecutionSettingsView['connections'][number]; catalogModel?: DiscoveredModel }[] = []
    const add = (selection: ExecutionRoleSelection | null, catalogModel?: DiscoveredModel) => {
      if (!selection) return
      const entry = settings.connections.find(value => value.connection.id === selection.connectionId)
      const existing = options.find(value => value.selection.connectionId === selection.connectionId && value.selection.model === selection.model)
      if (existing) { if (catalogModel) existing.catalogModel = catalogModel; return }
      options.push({ selection, connection: entry, catalogModel })
    }
    add(settings.profile.roles.conversation)
    for (const favorite of settings.modelFavorites ?? []) add(favorite)
    for (const value of streamingAlternatives) add(value)
    for (const record of settings.capabilityRecords ?? []) {
      const entry = settings.connections.find(value => value.connection.id === record.connectionId && value.connection.revision === record.connectionRevision)
      if (!entry?.hasCredential || entry.revoked || record.facts.tools?.status !== 'supported') continue
      const selection = modelCapabilitySelection(record, entry.connection)
      if (selection) add({ connectionId: record.connectionId, ...selection })
    }
    for (const entry of settings.connections) {
      const catalog = modelCatalogs[`${entry.connection.id}:${entry.connection.revision}`]
      if (!catalog) continue
      for (const model of catalog.models) {
        const reasoning = resolveModelReasoning(entry.connection, model)
        const effort = model.defaultReasoningEffort
        add({ connectionId: entry.connection.id, model: model.id,
          ...(effort && reasoning.choices.some(choice => choice.effort === effort)
            ? { parameters: withModelReasoning({}, effort, reasoning) } : {}) }, model)
      }
    }
    return options
  }, [settings, streamingAlternatives, modelCatalogs])
  const { pendingMessages, earlierRefusals } = useMemo(() => {
    // An unconfirmed receipt still needs attention even after a later message succeeds.
    let latestSend = 0
    for (const item of submissions) if (item.conversationId === active?.conversationId && item.state === 'accepted')
      latestSend = Math.max(latestSend, item.createdAt)
    const pendingMessages: ExecutionSubmissionRecord[] = [], earlierRefusals: ExecutionSubmissionRecord[] = []
    for (const item of submissions) {
      if (item.state === 'accepted' || item.state === 'cancelled' || item.conversationId !== active?.conversationId) continue
      if (item.state === 'failed' && item.failure?.code === 'not-accepted' && item.updatedAt < latestSend) earlierRefusals.push(item)
      else pendingMessages.push(item)
    }
    return { pendingMessages, earlierRefusals }
  }, [submissions, active?.conversationId])
  const runningRoute = run && ['queued', 'running', 'stopping'].includes(run.status)
    ? modelRoute(run.input.selection.model, run.input.selection.connection) : undefined
  const routes: ModelRoute[] = pendingMessages.map(item => item.model)
  if (runningRoute) routes.push(runningRoute)
  for (const option of modelOptions) {
    if (option.connection?.hasCredential && !option.connection.revoked)
      routes.push(modelRoute(option.selection.model, option.connection.connection))
  }
  const modelSummary = selectedModel
    ? modelRouteLabel(modelRoute(selectedModel.model, selectedModel.connection), routes, panelControls ? 'panel' : 'summary')
    : conversationSelection?.model ?? '未配置对话模型'
  const showModelRoute = selectedModel && modelSummary !== selectedModel.model
  const runningSummary = runningRoute && modelRouteLabel(runningRoute, routes)
  const favorites = settings?.modelFavorites ?? []
  const query = modelQuery.trim().toLocaleLowerCase()
  const connectionDescription = (entry: ExecutionSettingsView['connections'][number]) =>
    `${entry.connection.provider} · ${accountLabel(entry)} · ${billingLabels[entry.connection.billing.kind]}`
  const modelGroups: { id: string; entry?: ExecutionSettingsView['connections'][number]; label: string; options: typeof modelOptions }[] = (settings?.connections ?? []).map(entry => ({
    id: entry.connection.id, entry, label: connectionDescription(entry),
    options: modelOptions.filter(value => value.selection.connectionId === entry.connection.id).sort((a, b) =>
      Number(favorites.some(f => f.connectionId === b.selection.connectionId && f.model === b.selection.model))
      - Number(favorites.some(f => f.connectionId === a.selection.connectionId && f.model === a.selection.model))),
  }))
  for (const value of modelOptions) {
    if (value.connection) continue
    const existing = modelGroups.find(group => group.id === value.selection.connectionId)
    if (existing) existing.options.push(value)
    else modelGroups.push({ id: value.selection.connectionId, label: `${value.selection.connectionId} · 连接不可用`, options: [value] })
  }
  modelGroups.sort((a, b) => Number(favorites.some(f => f.connectionId === b.id)) - Number(favorites.some(f => f.connectionId === a.id)))
  const matchingModelGroups = modelGroups.map(group => ({ ...group,
    options: group.options.filter(value => !query || `${group.label} ${group.id} ${value.selection.model} ${value.catalogModel?.displayName ?? ''} ${value.catalogModel?.description ?? ''}`.toLocaleLowerCase().includes(query)),
  })).filter(group => !query || group.options.length > 0 || `${group.label} ${group.id}`.toLocaleLowerCase().includes(query))
  const toggleFavorite = async (selection: ExecutionRoleSelection, favorite: boolean) => {
    if (!settingsAPI || favoriteBusy) return
    setFavoriteBusy(true); setFavoriteError('')
    try {
      const modelFavorites = await settingsAPI.setModelFavorite({ connectionId: selection.connectionId, model: selection.model, favorite })
      setSettings(current => current ? { ...current, modelFavorites } : current)
    } catch { setFavoriteError('收藏未保存；原偏好保留，请重试。') }
    finally { setFavoriteBusy(false) }
  }
  const modelChoice = ({ selection, connection: entry, catalogModel }: typeof modelOptions[number]) => {
    const current = conversationSelection?.connectionId === selection.connectionId && conversationSelection.model === selection.model
    const available = entry?.hasCredential && !entry.revoked && entry.connection.capabilities.tools !== 'unsupported'
    const favorite = favorites.some(value => value.connectionId === selection.connectionId && value.model === selection.model)
    const label = entry ? connectionDescription(entry) : `${selection.connectionId} · 连接不可用`
    const guidance = knownModelGuidance[selection.model]
    return <div className="execution-assistant__model-row" key={`${selection.connectionId}:${selection.model}`}>
      <button type="button" className="execution-assistant__model-option"
      aria-pressed={current} disabled={busy || !available} onClick={() => void switchConversationModel(selection)}>
      <span>{catalogModel?.displayName ?? selection.model}</span>
      <small>{label}{!available && entry ? ' · 连接不可用' : current ? ' · 当前' : ''}{catalogModel ? ' · 目录能力未验证' : ''}</small>
      {guidance ? <small>建议 · {guidance}</small> : catalogModel?.description && <small>{catalogModel.description}</small>}
      </button>
      <button type="button" className="execution-assistant__model-star" aria-label={`${favorite ? '取消收藏' : '收藏'} ${selection.model} · ${label}`}
        aria-pressed={favorite} disabled={favoriteBusy || busy} onClick={() => void toggleFavorite(selection, !favorite)}
        title={favorite ? '取消收藏' : '收藏模型'}><span aria-hidden="true">{favorite ? '★' : '☆'}</span></button>
    </div>
  }
  const activeCatalogModel = connection && conversationSelection
    ? modelCatalogs[`${connection.connection.id}:${connection.connection.revision}`]?.models.find(value => value.id === conversationSelection.model)
    : undefined
  const referenceModel = findModelKnowledgeReference(modelKnowledge, conversationSelection?.capabilityModel)
  const refreshedMetadata = activeCatalogModel?.metadataSource === 'models.dev' && activeCatalogModel.metadata
    ? findModelKnowledgeReference(modelKnowledge, knowledgeKey(activeCatalogModel.metadata)) : undefined
  const reasoningModel = conversationSelection ? { ...(activeCatalogModel ?? { id: conversationSelection.model }),
    ...(referenceModel || refreshedMetadata ? { metadata: referenceModel ?? refreshedMetadata } : {}) } : undefined
  const resolvedReasoning = connection && conversationSelection
    ? resolveModelReasoning(connection.connection, reasoningModel!) : undefined
  const effortOptions = resolvedReasoning?.choices ?? []
  const effortSource = resolvedReasoning?.source ?? 'unknown'
  const selectedEffort = resolvedReasoning ? readModelReasoningEffort(conversationSelection?.parameters, resolvedReasoning) : undefined
  const reasoningToolsNeedResponses = selectedModel && effectiveModelProtocol(selectedModel) === 'openai-chat'
    && (resolvedReasoning?.toolRequirement === 'responses'
      || resolvedReasoning?.toolRequirement === 'responses-when-thinking' && selectedEffort !== 'none')
  useLayoutEffect(() => {
    const row = toolbarRef.current
    if (!row || panelControls) return
    let live = true
    const fit = () => {
      if (!live || row.clientWidth === 0) return
      row.removeAttribute('data-clip')
      row.style.setProperty('--composer-option-font', '13px')
      if (row.scrollWidth <= row.clientWidth) return
      let low = 10, high = 13
      for (let step = 0; step < 9; step++) {
        const size = (low + high) / 2
        row.style.setProperty('--composer-option-font', size + 'px')
        if (row.scrollWidth > row.clientWidth) high = size
        else low = size
      }
      row.style.setProperty('--composer-option-font', low + 'px')
      row.toggleAttribute('data-clip', low === 10)
    }
    fit()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    resize?.observe(row)
    void document.fonts?.ready.then(fit)
    return () => { live = false; resize?.disconnect() }
  }, [panelControls, executorKind, modelSummary, selectedEffort, nativeModeLabel, acpState?.configuration])

  const chooseEffort = (effort?: DiscoveredReasoningEffort) => {
    if (!conversationSelection || !resolvedReasoning) return
    const parameters = withModelReasoning(conversationSelection.parameters ?? {}, effort, resolvedReasoning)
    void switchConversationModel({ ...conversationSelection, parameters })
  }
  const chooseReferenceModel = (key: string) => {
    if (!conversationSelection) return
    const { capabilityModel: _previous, followOAuthDefault, ...selection } = conversationSelection
    void switchConversationModel({ ...selection, parameters: withoutManagedModelReasoning(selection.parameters ?? {}),
      ...(key ? { capabilityModel: key } : { followOAuthDefault }) }, true)
  }
  const openChatGPTAccounts = () => { setPopup(null); setSettingsEntry('chatgpt-oauth'); setSettingsOpen(true) }
  const chooseChatGPTAccount = async (target: ExecutionConnectionView) => {
    if (!settingsAPI || !settings || busy) return
    setBusy(true); setError('')
    try {
      setSettings(await switchChatGPTAccount(settingsAPI, settings, target))
      if (modelMenuOpen) closePopup()
    } catch (failure) {
      const refreshed = await settingsAPI.read().catch(() => null)
      if (refreshed) setSettings(refreshed)
      setError(failure instanceof Error ? failure.message : '账号切换失败，请检查连接或重试。')
    } finally { setBusy(false) }
  }
  const switchConversationModel = async (choice: ExecutionRoleSelection, keepMenuOpen = false) => {
    if (!settingsAPI || !settings || busy) return
    const selected = settings.profile.roles.conversation
    if (selected && selected.connectionId === choice.connectionId && selected.model === choice.model
      && selected.capabilityModel === choice.capabilityModel
      && selected.followOAuthDefault === choice.followOAuthDefault
      && JSON.stringify(selected.parameters ?? {}) === JSON.stringify(choice.parameters ?? {})) {
      if (!keepMenuOpen) { closePopup() }
      return
    }
    const entry = settings.connections.find(value => value.connection.id === choice.connectionId)
    if (!entry?.hasCredential || entry.revoked || entry.connection.capabilities.tools === 'unsupported') {
      setError('这个模型的连接不可用；当前模型没有改变。')
      return
    }
    setBusy(true); setError('')
    try {
      await settingsAPI.saveProfile({ expectedRevision: settings.profile.revision,
        roles: { ...settings.profile.roles, conversation: choice } })
      const refreshed = await settingsAPI.read()
      setSettings(refreshed)
      const actual = refreshed.profile.roles.conversation
      if (!actual || actual.connectionId !== choice.connectionId || actual.model !== choice.model
        || actual.capabilityModel !== choice.capabilityModel
        || JSON.stringify(actual.parameters ?? {}) !== JSON.stringify(choice.parameters ?? {})) {
        setError('模型配置在切换时发生变化，请查看当前模型后重试。')
      } else if (!keepMenuOpen) { closePopup() }
    } catch {
      const refreshed = await settingsAPI.read().catch(() => null)
      if (refreshed) setSettings(refreshed)
      setError('模型切换未保存；原配置保留，请检查连接或重试。')
    } finally { setBusy(false) }
  }

  const matchesComposer = (sent: ExecutionSendInput | ExecutionSubmissionRecord) =>
    activeRef.current?.workspaceId === sent.workspaceId && activeRef.current.conversationId === sent.conversationId &&
    draftRef.current === sent.text && sameAttachments(attachmentsRef.current, sent.attachments ?? [])
  const persist = (documentOverride?: ExecutionDocumentReference[], held = heldTarget.current?.kind) => {
    const ticket = generation.current
    const selected = activeRef.current
    const localDraft = draftRef.current
    const inputAttachments = [...attachmentsRef.current]
    const hasInput = !!(localDraft.trim() || inputAttachments.length)
    const files = captureFiles().references.filter(file => file.pinned || held || hasInput)
    // This whole draft includes all previous attachment changes seen here.
    if (selected) clearPendingAttachments(selected)
    // Capture this at blur. Main may have consumed this draft by the time the queued read returns.
    const alreadySending = sendingDraft.current && matchesComposer(sendingDraft.current)
    const fallbackReferences = [...documentsRef.current]
    const capture = capturePromise.current
    const task = persistQueue.current.then(async () => {
      if (!api || !selected) return selected
      const captured = await (capture ?? Promise.resolve(fallbackReferences))
      const refs = documentOverride ?? (ticket === generation.current && captured.length > 0 ? captured : fallbackReferences)
      // A following target is live while typing. On re-entry, the foreground
      // selection may already belong to another conversation or workspace.
      const kind = held ?? (hasInput && (refs.some(ref => !ref.pinned) || files.some(file => !file.pinned)) ? 'draft' : undefined)
      const draftTarget: DraftTarget | undefined = kind || files.length ? { held: kind, files } : undefined
      const base = await api.conversation(selected.workspaceId, selected.conversationId) ?? selected
      if (alreadySending) return base
      // A blur during an unknown ACP ACK must not put the accepted input back into the composer record.
      const pending = readPendingAcp(selected)
      if (pending?.text === localDraft && inputAttachments.length === 0) return base
      if (localDraft === base.inputDraft && sameAttachments(inputAttachments, base.inputAttachments) && sameDocuments(refs, restoredDocuments(base))
        && canonicalJSON(draftTarget) === canonicalJSON(base.draftTarget)) return base
      const write = (base: ConversationRecord) => api.draft({ workspaceId: base.workspaceId, conversationId: base.conversationId,
        expectedRevision: base.revision, text: localDraft, documents: refs, attachments: inputAttachments, ...(draftTarget && { draftTarget }) })
      // Main also writes this record after a task ends (its reply, a restored input, the next queued run). The unsaved
      // composer stays the newer teacher draft, so it is saved once more on the latest record instead of failing every later save.
      const saved = await write(base).catch(async error => {
        if (!isExecutionInputError(error, 'conversation-draft-changed')) throw error
        const latest = await api.conversation(selected.workspaceId, selected.conversationId).catch(() => null)
        if (!latest || latest.revision === base.revision) throw error
        return write(latest)
      })
      if (ticket !== generation.current || activeRef.current?.conversationId !== selected.conversationId) return saved
      documentsByConversation.current.set(saved.conversationId, refs)
      setConversations(value => updateConversation(value, saved)); setActive(saved); activeRef.current = saved
      return saved
    })
    persistQueue.current = task.catch(() => undefined)
    return task
  }

  useImperativeHandle(ref, () => ({ preserveDraft: async () => { await persist() } }))

  const changeOwnedAttachments = (owner: ConversationRecord, previous: readonly InputAttachmentReference[], next: InputAttachmentReference[]) => {
    const isActive = () => activeRef.current?.conversationId === owner.conversationId && activeRef.current?.workspaceId === owner.workspaceId
    if (isActive()) {
      const value = attachmentDraftChange(attachmentsRef.current, previous, next)
      attachmentsRef.current = value; setAttachments(value)
    }
    const ownerDraft = isActive() ? { text: draftRef.current, documents: [...documentsRef.current], attachments: [...attachmentsRef.current] } : null
    // Intake can still finish on the departing conversation after its blur
    // captured the draft. Keep that change until it is saved or superseded.
    if (ownerDraft) clearPendingAttachments(owner)
    const change = ownerDraft ? { owner, previous: owner.inputAttachments, next: ownerDraft.attachments } : { owner, previous, next }
    pendingAttachments.current.add(change)
    let included = [change]
    // Use the same draft queue and Main CAS as ordinary text saves; the completion carries its original owner.
    const task = persistQueue.current.then(async () => {
      if (!api) return
      // Earlier failures still belong to this draft. Stop at this intake:
      // later siblings must keep their own pending changes until their turn.
      if (!ownerDraft && pendingAttachments.current.has(change)) {
        const queued = pendingFor(owner)
        included = queued.slice(0, queued.indexOf(change) + 1)
      }
      const latest = await api.conversation(owner.workspaceId, owner.conversationId)
      if (!latest) return // Deleted conversations are never recreated or redirected.
      const write = (base: ConversationRecord) => {
        const first = included[0]!
        const replaced = !ownerDraft && !first.previous.length && restoredOverCapture(base, first.next.filter(isDraftRegion).map(ref => ref.region))
        const source = replaced ? first.owner : base
        const attachments = ownerDraft?.attachments ?? included.reduce((current, item) =>
          attachmentDraftChange(current, item.previous, item.next), replaced ? [] : base.inputAttachments)
        return api.draft({ workspaceId: owner.workspaceId, conversationId: owner.conversationId,
          expectedRevision: base.revision, text: ownerDraft?.text ?? source.inputDraft,
          documents: ownerDraft?.documents ?? restoredDocuments(source), attachments, ...(source.draftTarget && { draftTarget: source.draftTarget }) })
      }
      const saved = await write(latest).catch(async failure => {
        if (!isExecutionInputError(failure, 'conversation-draft-changed')) throw failure
        const refreshed = await api.conversation(owner.workspaceId, owner.conversationId)
        if (!refreshed) return null
        return write(refreshed)
      })
      if (!saved) return
      setConversations(value => updateConversation(value, saved))
      // Activation already applied these changes. A late acknowledgement
      // must not undo a subsequent removal or role change.
      if (isActive()) { setActive(saved); activeRef.current = saved }
    })
    updateAttachmentOwner(owner.conversationId, item => item && {
      ...item, saving: task, value: attachmentDraftChange(item.value, previous, next),
    })
    // A failed background write leaves the snapshot in this conversation's
    // pending changes. Reopening it applies the change to the latest draft.
    persistQueue.current = task.then(
      () => {
        for (const item of included) pendingAttachments.current.delete(item)
        if (!pendingAttachments.current.size) setError(message => message === attachmentDraftError ? '' : message)
      },
      () => { setError(attachmentDraftError) },
    ).finally(() => {
      updateAttachmentOwner(owner.conversationId, item => item?.saving === task ? { ...item, saving: undefined } : item)
    })
  }

  const select = async (conversation: ConversationRecord) => {
    if (!active || conversation.workspaceId !== workspaceId || busy) return
    if (popup === 'sessions') closePopup()
    setSessionAction(null)
    if (panelControls) surface.expand()
    if (conversation.conversationId === active.conversationId) return
    const intent = captureSwitch()
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      await persist()
      if (ticket !== generation.current) return
      const opening = persistQueue.current.then(async () => {
        if (ticket !== generation.current) return
        const latest = await api?.conversation(conversation.workspaceId, conversation.conversationId)
        if (ticket === generation.current) await applyConversation(latest ?? conversation, intent)
      })
      persistQueue.current = opening.catch(() => undefined)
      await opening
    } catch { if (ticket === generation.current) setError('草稿未保存，已留在当前会话，请重试。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const create = async () => {
    if (!api || !workspaceId || busy) return
    setSessionAction(null)
    const intent = captureSwitch()
    if (panelControls) surface.expand()
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      await persist()
      if (ticket !== generation.current) return
      const created = await api.createConversation(workspaceId)
      if (ticket !== generation.current) return
      setConversations(value => [...value, created]); setSessionSearch(''); await applyConversation(created, intent)
    } catch { if (ticket === generation.current) setError('新会话暂未创建。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const renameConversationItem = async (conversation: ConversationRecord, title: string, picker: boolean) => {
    if (!api || conversation.workspaceId !== workspaceId || !title.trim() || busy) return
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      if (activeRef.current?.conversationId === conversation.conversationId) await persist()
      const latest = await api.conversation(conversation.workspaceId, conversation.conversationId)
      if (!latest) throw new Error('会话名称未保存：会话已不存在。')
      const saved = await api.renameConversation({ workspaceId: latest.workspaceId, conversationId: latest.conversationId,
        expectedRevision: latest.revision, title: title.trim() })
      if (ticket !== generation.current) return
      setConversations(value => updateConversation(value, saved))
      if (activeRef.current?.conversationId === saved.conversationId) { setActive(saved); activeRef.current = saved }
      const search = picker ? pickerSearch : sessionSearch
      if (search && !saved.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) {
        const setSearch = picker ? setPickerSearch : setSessionSearch
        setSearch(current => current === search ? '' : current)
      }
      setSessionAction(null)
    } catch (failure) { if (ticket === generation.current) setError(failure instanceof Error ? failure.message : '会话名称未保存，请重试。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const removeConversationItem = async (conversation: ConversationRecord) => {
    if (!api || conversation.workspaceId !== workspaceId || busy) return
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      const latest = await api.conversation(conversation.workspaceId, conversation.conversationId)
      if (!latest) throw new Error('Conversation no longer exists')
      await api.deleteConversation({ workspaceId: latest.workspaceId, conversationId: latest.conversationId, expectedRevision: latest.revision })
      if (ticket !== generation.current) return
      documentsByConversation.current.delete(conversation.conversationId)
      composerSelections.current.delete(conversation.conversationId)
      clearPendingAttachments(conversation)
      setAttachmentOwners(owners => owners.filter(owner => owner.conversation.conversationId !== conversation.conversationId))
      setUserHistoryOffsets(value => {
        const next = { ...value }
        delete next[conversation.conversationId]
        return next
      })
      let remaining = conversations.filter(value => value.conversationId !== conversation.conversationId)
      if (remaining.length === 0) remaining = [await api.createConversation(workspaceId)]
      if (ticket !== generation.current) return
      setConversations(remaining)
      if (activeRef.current?.conversationId === conversation.conversationId) await applyConversation(remaining[0]!)
      setSessionAction(null)
    } catch { if (ticket === generation.current) setError('会话未删除；关联文件没有改变。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const revealSubmission = (submission: ExecutionSubmissionRecord) => {
    if (submission.state !== 'queued' && submission.state !== 'accepted') return
    setUserHistoryOffsets(value => ({ ...value, [submission.conversationId]: 0 }))
    setLatestRequest({ conversationId: submission.conversationId, submissionId: submission.submissionId })
  }
  // A confirmation belongs to the earlier message. Its receipt may arrive before
  // the user's next draft has been persisted, or after it is already on disk.
  const applySendResult = (result: Awaited<ReturnType<ExecutionDesktopAPI['send']>>, retry?: ExecutionSubmissionRecord) => {
    mergeSubmissions(result.submission)
    setConversations(value => updateConversation(value, result.conversation)); setActive(result.conversation); activeRef.current = result.conversation
    if (!retry || matchesComposer(retry)) {
      setDraft(result.conversation.inputDraft); draftRef.current = result.conversation.inputDraft
      setAttachments(result.conversation.inputAttachments); attachmentsRef.current = result.conversation.inputAttachments
      if (result.submission.state === 'queued' || result.submission.state === 'accepted') {
        beginNextInput(true)
        documentsByConversation.current.set(result.conversation.conversationId, documentsRef.current)
        const frozen = documentsRef.current.some(reference => reference.pinned)
        setContextFrozen(frozen); contextFrozenRef.current = frozen
      }
      // A fast failure may have restored the original draft before the
      // send result arrived. Apply that decision after consuming the turn.
      restoreHeldInput(result.conversation)
    }
    if (result.run) setRun(result.run)
    revealSubmission(result.submission)
  }
  const applyAcpAcknowledgement = (pending: PendingAcpSubmission, result: AcpDesktopResult) => {
    const accepted = result.conversation.messages.find(message => message.messageId === pending.submissionId)
    if (accepted && (accepted.role !== 'user' || accepted.text !== pending.text)) throw new Error('原提交身份与会话记录不符，请保留输入并查看原记录。')
    if (activeRef.current?.conversationId === pending.conversationId) {
      applyAcpReplyState(result.snapshot)
      if (activeRef.current.revision <= result.conversation.revision) {
        setConversations(value => updateConversation(value, result.conversation))
        setActive(result.conversation); activeRef.current = result.conversation
      }
      if (accepted && draftRef.current === pending.text && !attachmentsRef.current.length) {
        setDraft(result.conversation.inputDraft); draftRef.current = result.conversation.inputDraft
      }
      if (accepted) { beginNextInput(true); setUserHistoryOffsets(value => ({ ...value, [pending.conversationId]: 0 })); setLatestRequest(undefined) }
    }
    forgetPendingAcp(pending)
    return Boolean(accepted)
  }
  const finishSubmission = (ticket: number) => {
    if (ticket !== generation.current) return
    sendingDraft.current = null; submittingRef.current = false; setBusy(false)
  }
  const confirmAcpSubmission = async () => {
    const current = activeRef.current, pending = current && readPendingAcp(current)
    if (!pending || !api?.acp || submittingRef.current) return
    const ticket = generation.current
    submittingRef.current = true; setBusy(true); setError('')
    try {
      // Waits for the original Main acceptance attempt, without preparing documents or sending a prompt.
      const result = await api.acp({ action: 'confirm', workspaceId: pending.workspaceId,
        conversationId: pending.conversationId, submissionId: pending.submissionId })
      const accepted = applyAcpAcknowledgement(pending, result)
      if (!accepted && activeRef.current?.conversationId === pending.conversationId) setError('原提交未被接收，输入已保留；核对后可以发送。')
    } catch (failure) { if (ticket === generation.current) setError(failure instanceof Error ? failure.message : '原提交仍无法确认，请稍后继续核对。') }
    finally { finishSubmission(ticket) }
  }
  const submitAcp = async () => {
    const current = activeRef.current
    if (!current || !api?.sendAcp || submittingRef.current || bridgePending) return
    const ticket = generation.current
    if (readPendingAcp(current)) { setError('请先核对原提交，避免重复执行。'); return }
    if (acpState?.phase !== 'ready') { setError('所选 Agent 尚未就绪，请先连接或完成原生认证。'); return }
    if (attachmentsRef.current.length) { setError('当前原生 Agent 接入先支持文字与果铃文档引用；附件已保留，可切回果铃内置发送。'); return }
    submittingRef.current = true; setBusy(true); setError('')
    try {
      const fileCapture = captureFiles()
      const references = structuredClone(documentsRef.current)
      const issue = acpOfficeOnlyIssue(references)
      if (issue) throw new Error(issue)
      if (!await prepareSend(references, fileCapture.references.map(file => file.path))) throw new Error('引用文档的输入尚未同步，请处理后再发送。')
      const persisted = await persist()
      if (!persisted || activeRef.current?.conversationId !== current.conversationId) throw new Error('会话已切换，消息没有发送。')
      const pending = { workspaceId: current.workspaceId, conversationId: current.conversationId,
        submissionId: crypto.randomUUID(), text: draftRef.current }
      if (parseExecutionCommand(pending.text).orchestration) throw new Error('/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。')
      rememberPendingAcp(pending)
      draftDestination.current = { taskId: pending.submissionId, navigation: captureNavigationIdentity?.() }
      const result = await api.sendAcp({ ...pending, expectedRevision: persisted.revision,
        documents: documentsForPermission(references, toolGrant), permission: toolGrant, fileContext: refreshFileContextVersions(fileCapture, officeFocus.capture()) })
      applyAcpAcknowledgement(pending, result)
    } catch (failure) { if (ticket === generation.current) setError(failure instanceof Error ? failure.message : '原生 Agent 消息未确认，请核对原提交；当前输入保留。') }
    finally { finishSubmission(ticket) }
  }
  const submit = async (mode: ExecutionSubmissionMode = 'queue', options: {
    retry?: ExecutionSubmissionRecord; continueRun?: DisplayedRun; contentOutput?: ExecutionContentOutput; studioPlan?: StudioPlan
  } = {}) => {
    const { retry, continueRun, contentOutput } = options
    let { studioPlan } = options
    const clicked = !retry ? captureRendererTiming() : undefined
    const selected = activeRef.current
    if (!api || !selected || submittingRef.current || attachmentBusy || !retry && !continueRun && !studioPlan && !draftRef.current.trim() && attachmentsRef.current.length === 0) return
    // The submission belongs to its original conversation. After a root
    // change Main keeps its result, while this composer owns a different draft.
    const ticket = generation.current
    const stillSelected = () => ticket === generation.current && activeRef.current?.workspaceId === selected.workspaceId
      && activeRef.current.conversationId === selected.conversationId
    // Keep the selected pages reachable while a visual edit runs. The compact
    // status still opens the full transcript on demand.
    if (surface?.mode !== 'home' && !attachmentsRef.current.some(isDraftRegion)) surface?.expand()
    const beforeSend = draftRef.current
    const fromChat = !studioPlan && !retry && !continueRun && !contentOutput && workflows && mode === 'queue'
    const commandDraft = parseExecutionCommand(beforeSend)
    const consumeRecipe = () => {
      if (fromChat && choice?.once) choose({ preferred: choice.preferred })
    }
    if (fromChat && commandDraft.orchestration && (!choice?.once || !commandDraft.instruction)) {
      workflows.open()
      return
    }
    if (fromChat && choice?.staleDefault && !choice.once) {
      setError(choice.staleDefault + ' 请重新选择工作流或清除默认后再发送。')
      return
    }
    let unboundLocked = false
    if (fromChat && recipe && !isStudioInstruction(beforeSend)) {
      try {
        if (isUnboundAuthorPlan(recipe.plan)) {
          studioPlan = insertLibraryItem(null, recipe, {}, commandDraft.instruction)
          unboundLocked = true
        } else {
          studioPlan = libraryPlan(recipe, commandDraft.instruction)
        }
        if (permission === 'read-only' && studioRequiresWrite(studioPlan)) throw new Error('只读权限无法运行创作工作流。')
      } catch (error) { setError(error instanceof Error ? error.message : '请打开画布补全工作流输入。'); return }
    }
    const submittedText = studioPlan && !unboundLocked ? studioInstruction(studioPlan)
      : commandDraft.orchestration && unboundLocked ? commandDraft.instruction : beforeSend
    if (!retry && !continueRun && isStudioInstruction(submittedText)) {
      if (submissions.some(item => {
        if (item.conversationId !== selected.conversationId || (item.state !== 'starting' && item.failure?.code !== 'ack-unconfirmed')) return false
        if (item.text === submittedText) return true
        if (!studioPlan?.delivery || !item.studioPlan?.delivery) return false
        // A fresh review assigns new filenames. It cannot replace an unconfirmed send of the same work.
        return item.text === beforeSend || item.text === studioInstruction({ ...studioPlan,
          delivery: { ...studioPlan.delivery, key: item.studioPlan.delivery.key } })
      })) {
        setError('此工作流还没有回执，请点击“用同一提交确认”，避免重复运行。')
        return
      }
      if (!studioPlan) { setError('该草稿来自工作流画布，请打开画布核对并重新运行。'); return }
    }
    const command = !retry && !continueRun ? parseExecutionCommand(submittedText) : undefined
    if ((retry?.directOutput === 'html' || continueRun?.input.directOutput === 'html') && permission === 'read-only') {
      setError('只读模式无法新建网页草稿，输入和附件已保留。')
      return
    }
    if (command?.orchestration) {
      const reason = !command.instruction ? '请在 /workflow 后填写任务目标。'
        : mode === 'adjust' ? '/workflow 用于新任务；请使用“加入队列”提交，当前草稿已保留。'
          : acpExternal ? '/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。' : undefined
      if (reason) { await persist().catch(() => undefined); setError(reason); return }
    }
    if (readPendingAcp(selected)) { setError('上一条原生消息尚未确认，请先核对原提交；新输入已保留。'); return }
    if (acpExternal) {
      if (mode === 'adjust' || retry || continueRun || contentOutput) { setError('请先切回果铃内置助手再进行此操作。'); return }
      await submitAcp(); return
    }
    // A confirmation keeps its original route. Steering is owned by the running task.
    const executor = retry ? retry.brainExecutor : mode === 'adjust'
      ? submissions.find(item => item.runId === run?.runId && item.mode !== 'adjust')?.brainExecutor : brainExecutor
    const controlled = executor && executor.kind !== 'raw-model'
    if ((api.acp && !acpState) || (!controlled && !modelConfigured && mode !== 'adjust')) {
      setError({ kind: 'assistant-not-ready' })
      return
    }
    const submissionModel = controlled
      ? { provider: executor.kind, model: executor.kind, accountId: executor.kind, billing: 'unknown' }
      : { provider: connection?.connection.provider ?? '当前连接', model: conversationSelection?.model ?? '当前模型',
          accountId: connection?.connection.accountId ?? '', billing: connection?.connection.billing.kind ?? 'unknown' }
    submittingRef.current = true; setBusy(true); setError('')
    let request: ExecutionSendInput | undefined
    const fileCapture = captureFiles()
    const capturedReferences = structuredClone(documentsRef.current)
    try {
      // A stored adjustment can include the original task's references. Confirmation resends only the user's text.
      if (retry?.mode === 'adjust') request = { workspaceId: retry.workspaceId, conversationId: retry.conversationId,
        submissionId: retry.submissionId, expectedRevision: selected.revision, text: retry.text, documents: [], attachments: [],
        mode: 'adjust', steeringRunId: retry.steeringRunId, permission: retry.permission, advancementMode: retry.advancementMode }
      else if (retry) request = { workspaceId: retry.workspaceId, conversationId: retry.conversationId, submissionId: retry.submissionId,
        expectedRevision: selected.revision, text: retry.text, documents: structuredClone(retry.documents), attachments: structuredClone(retry.attachments),
        mode: retry.mode, ...(retry.retryOfRunId ? { retryOfRunId: retry.retryOfRunId } : {}), ...(retry.permission ? { permission: retry.permission } : {}), ...(retry.contentOutput ? { contentOutput: retry.contentOutput } : {}),
        ...(retry.directOutput ? { directOutput: retry.directOutput } : {}),
        ...(retry.editPageId ? { editPageId: retry.editPageId } : {}),
        ...(retry.advancementMode ? { advancementMode: retry.advancementMode } : {}),
        ...(retry.studioPlan ? { studioPlan: retry.studioPlan } : {}),
        ...(retry.orchestration ? { orchestration: retry.orchestration } : {}),
        ...(retry.materials ? { materials: structuredClone(retry.materials) } : {}), ...(retry.fileContext ? { fileContext: structuredClone(retry.fileContext) } : {}) }
      else if (continueRun) {
        const source = continuationSource
        if (!source || source.runId !== continueRun.runId || source.conversationId !== selected.conversationId || source.workspaceId !== selected.workspaceId)
          throw new Error('原任务提交记录不可读取，尚未重试。')
        // Blur may already be saving a newer teacher draft. Settle that queue
        // before deciding whether the old frozen task may consume the composer.
        const persisted = await persist()
        if (!persisted || persisted.conversationId !== selected.conversationId || activeRef.current?.conversationId !== selected.conversationId)
          throw new Error('会话已切换；新草稿已保留，原任务尚未继续。')
        // Same rule as Main: an empty composer or the restored original may be consumed;
        // any other text or attachment is a newer teacher draft and must stay untouched.
        const consumable = (text: string, attachments: readonly InputAttachmentReference[]) =>
          (!text || text === source.text) && (attachments.length === 0 || sameAttachments(attachments, source.attachments))
        // A continuation still uses the original submission's frozen references.
        const originalPins = originalMessageTarget(source.fileContext).files.filter(reference => reference.pinned)
        const draftDocuments = restoredDocuments(persisted).filter(reference => reference.pinned)
        const originalDocuments = draftDocuments.some(reference => reference.officeOnly)
          ? restoreOfficeOnly(source.documents, source.fileContext) : source.documents
        const conflictingPins = filePinsRef.current.length > 0
          && JSON.stringify(filePinsRef.current.map(fileReferenceIdentity)) !== JSON.stringify(originalPins.map(fileReferenceIdentity))
        if (!consumable(draftRef.current, attachmentsRef.current) || !consumable(persisted.inputDraft, persisted.inputAttachments)
          || !sameExecutionReferences(draftDocuments, originalDocuments.filter(reference => reference.pinned === true))
          || conflictingPins)
          throw new Error('输入框已有新的文字、附件或文档引用；新草稿已保留。请先处理新草稿，再继续原任务。')
        request = { workspaceId: source.workspaceId, conversationId: source.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: persisted.revision, text: source.text, documents: structuredClone(source.documents),
          attachments: structuredClone(source.attachments), mode: 'queue', retryOfRunId: continueRun.runId,
          ...(source.studioPlan ? { studioPlan: source.studioPlan } : {}),
          ...(source.orchestration ? { orchestration: source.orchestration } : {}),
          permission: recordedPermissionMode(source.permission), ...(source.contentOutput ? { contentOutput: source.contentOutput } : {}),
          ...(source.directOutput ? { directOutput: source.directOutput } : {}),
          ...(source.materials ? { materials: structuredClone(source.materials) } : {}), ...(source.fileContext ? { fileContext: structuredClone(source.fileContext) } : {}) }
      }
      else if (mode === 'adjust') {
        const original = run
        if (!original || original.input.conversationId !== selected.conversationId || !['queued', 'running'].includes(original.status))
          throw new Error('当前任务已结束，补充输入已保留，请作为新任务发送')
        if (attachmentsRef.current.length || permission !== recordedPermissionMode(original.input.permission))
          throw new Error('新增材料或权限请加入队列作为新任务。')
        const persisted = await persist()
        const current = activeRef.current
        if (!current || !persisted || current.conversationId !== selected.conversationId || persisted.conversationId !== selected.conversationId) throw new Error('会话已切换，消息没有发送。')
        // Main owns the original run's documents, provider and authority. A text adjustment captures none anew.
        request = { workspaceId: current.workspaceId, conversationId: current.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: current.revision, text: draftRef.current, documents: [], attachments: [], mode: 'adjust', steeringRunId: original.runId, permission }
      }
      else {
        const office = !studioPlan && !contentOutput && !command?.orchestration
          ? captureGlxOfficeConversation(capturedReferences, permission === 'read-only') : undefined
        const [materials] = await Promise.all([captureMaterials?.(), regionDraft.current?.flushDrawing()])
        const embeddedOffice = await office?.()
        const issue = officeOnlyIssue(capturedReferences, embeddedOffice)
        if (issue) throw new Error(issue)
        const ready = await prepareSend(capturedReferences, fileCapture.references.map(file => file.path))
        if (!ready) { setError('引用文档的输入尚未同步；请处理对应文档后重试。'); return }
        const preparedDocuments = api.prepareDocuments ? await api.prepareDocuments({ workspaceId: selected.workspaceId,
          conversationId: selected.conversationId, documents: capturedReferences, permission }) : capturedReferences
        if (studioPlan) {
          if (activeRef.current?.conversationId !== selected.conversationId || beforeSend !== draftRef.current)
            throw new Error('会话或草稿已更新，请在画布中重新确认。')
          setDraft(submittedText); draftRef.current = submittedText
        }
        // A click blurs the textarea first. Wait for that CAS, then freeze one exact payload.
        const persisted = await persist()
        const current = activeRef.current
        if (!current || !persisted || current.conversationId !== selected.conversationId || persisted.conversationId !== selected.conversationId) throw new Error('会话已切换，消息没有发送。')
        if (studioPlan && draftRef.current !== submittedText) throw new Error('当前草稿已改变，工作流没有发送。')
        const captured = preparedDocuments
        request = { workspaceId: current.workspaceId, conversationId: current.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: current.revision, text: draftRef.current, documents: documentsForPermission(captured, permission), attachments: structuredClone(attachmentsRef.current), mode, permission, ...(contentOutput ? { contentOutput } : {}),
          ...(studioPlan ? { studioPlan } : {}),
          ...(parseExecutionCommand(draftRef.current).orchestration ? { orchestration: 'workflow' as const } : {}),
          ...(materials ? { materials: structuredClone(materials) } : {}),
          fileContext: mergeGlxOfficeContext(refreshFileContextVersions(fileCapture, officeFocus.capture()), embeddedOffice) }
        if (draftBoard && request.fileContext && !request.fileContext.references.length && !request.fileContext.officeCard
          && !captured.length && !materials && !attachmentsRef.current.length && !contentOutput && !studioPlan
          && !request.orchestration && beforeSend === draftRef.current && draft === beforeSend) {
          request.fileContext.storyboard = { version: draftBoard.version, data: explicitBoard ? draftBoard.data : draftBoard.compact ?? draftBoard.data,
            ...(draftBoard.single ? { single: draftBoard.single } : {}) }
        }
      }
      // Owner 2026-09-24: no service notice. The route shown in the model menu is frozen with the task.
      if (executor) request.brainExecutor = executor
      if (mode !== 'adjust' && !controlled) {
        const shownSettings: ExecutionSettingsView | null = settingsAPI ? await settingsAPI.read() : settings
        if (!shownSettings) return
        request.disclosedSettings = disclosedExecutionSettings(shownSettings)
        setSettings(shownSettings)
      }
      if (!stillSelected()) return
      if (!retry) {
        const now = Date.now()
        mergeSubmissions({ submissionId: request.submissionId, workspaceId: request.workspaceId, conversationId: request.conversationId,
          state: 'starting', mode, text: request.text, documents: request.documents, attachments: request.attachments ?? [],
          ...(executor && { brainExecutor: executor }),
          ...(request.steeringRunId ? { steeringRunId: request.steeringRunId } : {}),
          ...(request.editPageId ? { editPageId: request.editPageId } : {}),
          ...(request.studioPlan ? { studioPlan: request.studioPlan } : {}),
          ...(request.orchestration ? { orchestration: request.orchestration } : {}),
          ...(request.contentOutput ? { contentOutput: request.contentOutput } : {}),
          ...(request.directOutput ? { directOutput: request.directOutput } : {}),
          ...(request.advancementMode ? { advancementMode: request.advancementMode } : {}),
          ...(request.materials ? { materials: structuredClone(request.materials) } : {}),
          ...(request.fileContext ? { fileContext: structuredClone(request.fileContext) } : {}),
          ...(request.retryOfRunId ? { retryOfRunId: request.retryOfRunId } : {}), ...(request.permission ? { permission: request.permission } : {}),
          model: submissionModel, createdAt: now, updatedAt: now })
      }
      if (clicked) {
        request.clientTiming = { click: clicked, invoke: captureRendererTiming() }
        timedSubmissions.current.set(request.submissionId, { workspaceId: request.workspaceId, conversationId: request.conversationId })
      }
      const sent = request
      if (!retry && mode !== 'adjust') draftDestination.current = { taskId: sent.submissionId, navigation: captureNavigationIdentity?.() }
      sendingDraft.current = sent
      const result = await api.send(sent).catch(async failure => {
        // Refused before acceptance: Main wrote this conversation after this view last read it (a reply, the next queued run).
        // The same payload is sent once more on that revision only when the stored draft is exactly this payload; any other
        // stored draft stays for the teacher to check, and the next send starts from the latest record.
        if (!stillSelected() || !isExecutionInputError(failure, 'conversation-draft-changed')) throw failure
        const latest = await api.conversation(sent.workspaceId, sent.conversationId).catch(() => null)
        if (!stillSelected() || !latest || latest.revision === sent.expectedRevision) throw failure
        setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest
        if (latest.inputDraft !== sent.text || !sameAttachments(latest.inputAttachments, sent.attachments ?? [])) throw failure
        const { clientTiming: _clientTiming, ...again } = sent
        return api.send({ ...again, expectedRevision: latest.revision })
      })
      if (!stillSelected()) return
      applySendResult(result, retry)
      if (result.submission.state !== 'failed') consumeRecipe()
      if (result.submission.state === 'failed') setError(result.submission.failure?.message ?? '消息未启动，输入和附件已恢复。')
    } catch (failure) {
      if (!stillSelected()) return
      let known: ExecutionSubmissionRecord | null = null, lookedUp = false
      if (request) try { known = await api.submission({ workspaceId: request.workspaceId, conversationId: request.conversationId, submissionId: request.submissionId }); lookedUp = true } catch { /* keep the exact local pending card */ }
      if (!stillSelected()) return
      if (known) {
        mergeSubmissions(known)
        const latest = await api.conversation(known.workspaceId, known.conversationId).catch(() => null)
        if (!stillSelected()) return
        if (latest) { setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest }
        if (known.state === 'accepted' || known.state === 'queued') {
          consumeRecipe()
          if (!retry || matchesComposer(retry)) {
            beginNextInput(true)
            const restored = latest && restoreHeldInput(latest) ? latest : undefined
            draftRef.current = restored?.inputDraft ?? ''; setDraft(draftRef.current)
            attachmentsRef.current = restored?.inputAttachments ?? []; setAttachments(attachmentsRef.current)
          }
          revealSubmission(known)
        }
        setError(known.state === 'starting' ? '提交状态尚在确认中；再次确认会复用同一提交，不会创建第二次运行。' : known.failure?.message ?? '')
      } else if (request) {
        const closedDocument = isExecutionInputError(failure, 'document-session-changed')
        // Main records a submission before anything runs: holding no record after the send settled, it refused this one
        // and nothing ran. Only a send whose record cannot be read leaves the outcome unknown.
        const reason = failure instanceof Error ? failure.message : '消息没有发送。'
        mergeSubmissions({ submissionId: request.submissionId, workspaceId: request.workspaceId, conversationId: request.conversationId,
          state: 'failed', mode: request.mode ?? 'queue', text: request.text, documents: request.documents, attachments: request.attachments ?? [],
          ...(executor && { brainExecutor: executor }),
          ...(request.steeringRunId ? { steeringRunId: request.steeringRunId } : {}),
          ...(request.editPageId ? { editPageId: request.editPageId } : {}),
          ...(request.permission ? { permission: request.permission } : {}),
          ...(request.studioPlan ? { studioPlan: request.studioPlan } : {}),
          ...(request.orchestration ? { orchestration: request.orchestration } : {}),
          ...(request.contentOutput ? { contentOutput: request.contentOutput } : {}),
          ...(request.directOutput ? { directOutput: request.directOutput } : {}),
          ...(request.advancementMode ? { advancementMode: request.advancementMode } : {}),
          ...(request.materials ? { materials: structuredClone(request.materials) } : {}),
          ...(request.fileContext ? { fileContext: structuredClone(request.fileContext) } : {}),
          ...(request.retryOfRunId ? { retryOfRunId: request.retryOfRunId } : {}),
          model: submissionModel,
          createdAt: Date.now(), updatedAt: Date.now(), failure: closedDocument
            ? { code: 'document-session-changed', message: '目标文档已关闭或重新打开；本次未发送。可移除文档引用，核对草稿后重新发送。' }
            : !sendingDraft.current ? { code: 'not-sent', message: `未发送：${reason}` }
            : lookedUp ? { code: 'not-accepted', message: `已拒绝，未执行：${reason}` }
            : { code: 'ack-unconfirmed', message: '未确认执行器是否收到；输入和附件仍保留，可用同一提交再次确认。' } })
        setError(failure instanceof Error ? failure.message : '消息状态未确认；输入和附件仍保留。')
      } else setError(failure instanceof Error ? failure.message : '消息尚未发送；草稿已保留。')
    } finally { finishSubmission(ticket) }
  }
  const contextualHandler = useRef<(request: ContextualEditRequest) => void>(() => {})
  contextualHandler.current = request => {
    if (!activeRef.current || busy || submittingRef.current) throw new Error('助手尚未就绪，请稍后再发送。')
    if (request.draftOnly) {
      const added = splitComposerReferences([selectionReference(request.selection, true)])
          .filter(ref => ref.selection?.some(target => target.kind !== 'course-surface'
            || request.selection.targets.some(selected => selected.kind === 'course-surface' && selected.surfaceId === target.surfaceId)))
      const refs = pinReferences(documentsRef.current, added)
      setDraftReferences(activeRef.current.conversationId, refs)
      if (request.instruction) {
        const next = [draftRef.current, request.instruction].filter(Boolean).join('\n\n')
        draftRef.current = next; setDraft(next)
      }
      surface?.expand()
      requestAnimationFrame(() => composerRef.current?.focus())
      void persist(refs).catch(() => setError('引用草稿未保存，请重试。'))
      return
    }
    if (draftRef.current.trim() || attachmentsRef.current.length || contextFrozenRef.current) throw new Error('主输入框已有草稿或固定引用，请先发送或取消该草稿后再提交局部修改。')
    const refs = [selectionReference(request.selection, true)]
    setDraftReferences(activeRef.current.conversationId, refs)
    capturePromise.current = null
    draftRef.current = request.instruction; setDraft(request.instruction)
    void submit('queue', { contentOutput: request.contentOutput })
  }
  useEffect(() => workbenchSelection.onRequest(request => contextualHandler.current(request)), [])
  // A modal cannot leave the selected origin in focus after closing. Capture
  // while it is still in front, then pin it beside the existing draft.
  useEffect(() => workbenchSelection.onAppendGlxFocus(async (documentId, focus) => {
    const owner = activeRef.current
    if (!owner || busy || submittingRef.current) throw new Error('助手尚未就绪，请稍后再引用。')
    const captured = await captureDocuments(true, false)
    const added = captured.filter(value => value.documentId === documentId && glxFocusLabel(value))
    if (!added.length || JSON.stringify(workbenchSelection.getGlxFocus(documentId)) !== JSON.stringify(focus)
      || activeRef.current?.conversationId !== owner.conversationId || submittingRef.current)
      throw new Error('选择或会话已改变，请再引用一次。')
    const refs = pinReferences(documentsRef.current, added)
    setDraftReferences(owner.conversationId, refs)
    await persist(refs)
    if (activeRef.current?.conversationId === owner.conversationId) {
      surface?.revealComposer?.()
      requestAnimationFrame(() => composerRef.current?.focus())
    }
  }), [busy, captureDocuments, surface])
  /** "+" menu: reference the current document, or its current selection, for this message. */
  const changeSelection = async (requireSelection = true, replaceStale = false, wholeDocument = false) => {
    const owner = activeRef.current, ticket = generation.current
    if (!owner) return
    const stillOwned = () => ticket === generation.current && activeRef.current?.workspaceId === owner.workspaceId && activeRef.current?.conversationId === owner.conversationId
    setPopup(null)
    try {
      const captured = await captureDocuments(true, false)
      if (!stillOwned()) return
      if (!captured.length) throw new Error('当前没有打开的文档，原引用仍保留。')
      const split = splitComposerReferences(captured)
      const added = wholeDocument || replaceStale && !requireSelection ? captured.map(wholeDocumentReference)
        : requireSelection && captured.some(glxFocusLabel) ? captured.filter(glxFocusLabel)
        : requireSelection ? automaticComposerReferences(captured).filter(reference => reference.htmlFocus?.element || reference.canvasPoint?.rendered ||
          reference.selection?.some(target => target.kind !== 'course-surface'))
        : split.filter(reference => !reference.selection && !reference.htmlFocus?.element || reference.selection?.[0]?.kind === 'course-surface')
      if (!added.length) throw new Error('当前没有有效选区，原引用仍保留。')
      let refs: ExecutionDocumentReference[]
      if (replaceStale) {
        const keep = documentsRef.current.filter(ref => ref.pinned && !documentReferenceIssues[ref.documentId])
        heldTarget.current = undefined
        removedAutomatic.current.clear()
        followScope.current = requireSelection ? undefined : { documentId: captured[0]!.documentId, choice: 'file' }
        refs = mergeAutomaticReferences(keep, added.map(ref => ({ ...ref, pinned: false })))
      } else {
        const base = documentsRef.current.filter(reference => !(wholeDocument && !reference.pinned && !isGlxReference(reference)
          && captured.some(value => value.documentId === reference.documentId)))
        refs = pinReferences(base, added)
      }
      setDraftReferences(owner.conversationId, refs)
      await persist(refs)
    } catch (failure) { if (stillOwned()) setError(failure instanceof Error ? failure.message : '选区未改变。') }
  }
  const changeFocusedReference = async (choice: FileReferenceChoice) => {
    const current = officeFocus.current()
    if (!current || current.documentId) { await changeSelection(choice === 'focus' || choice === 'object' || choice === 'range', false, choice === 'file'); return }
    setPopup(null)
    if (!activeRef.current) return
    try {
      // Pinning observes focus only. Sending prepares bytes and refreshes this same target's
      // version; an asynchronous save here could race Send or unexpectedly save while citing.
      const reference = fileFocusReference(current, choice, true)
      if (!reference) throw new Error('当前文件没有可引用的对应页面或对象，请先在编辑区选择。')
      const identity = fileReferenceIdentity(reference)
      updateFilePins([...filePinsRef.current.filter(value => fileReferenceIdentity(value) !== identity), reference])
      removedFileAutomatic.current.delete(identity)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '文件引用没有改变。') }
  }
  const switchFileScope = (reference: ExecutionFileReference, choice: FileReferenceChoice) => {
    if (busy || !activeRef.current) return
    const next = resolveFileScope(reference, officeFocus.current(), choice)
    if (!next) { setError('请先在该文件中选择要引用的位置。'); return }
    const oldIdentity = fileReferenceIdentity(reference), newIdentity = fileReferenceIdentity(next)
    const held = heldTarget.current
    if (held?.file && fileReferenceIdentity(held.file) === oldIdentity)
      heldTarget.current = { ...held, file: { ...next, pinned: false } }
    if (!reference.pinned) {
      removedFileAutomatic.current.delete(newIdentity)
      setFileScope({ version: fileFocusVersion, choice })
      return
    }
    updateFilePins([...filePinsRef.current.filter(value => {
      const identity = fileReferenceIdentity(value)
      return identity !== oldIdentity && identity !== newIdentity
    }), next])
    removedFileAutomatic.current.delete(newIdentity)
  }
  const switchDocumentScope = (reference: ExecutionDocumentReference, target: ExecutionDocumentReference, choice: string) => {
    const owner = activeRef.current
    if (busy || !owner) return
    if (!reference.pinned) {
      followScope.current = heldDraft ? undefined : { documentId: reference.documentId, choice }
      const next = heldDraft ? replaceHeldDocumentScope(documentsRef.current, reference, target)
        : mergeAutomaticReferences(documentsRef.current, automaticComposerReferences(currentDocuments, followScope.current))
      setDraftReferences(owner.conversationId, next)
      void persist(next).catch(() => setError('引用草稿未保存，请重试。'))
      return
    }
    for (const value of automaticComposerReferences(currentDocuments))
      if (value.documentId === reference.documentId && (value.htmlFocus || isGlxReference(value))) removedAutomatic.current.add(referenceIdentity(value))
    // The chosen reference and the view in which a request was started are
    // distinct. A whole-work pin can still describe the current page.
    const context = !target.selection && reference.glxSelection ? { ...target, glxSelection: reference.glxSelection } : target
    const next = pinReferences(documentsRef.current.filter(value => referenceIdentity(value) !== referenceIdentity(reference)
      && (value.pinned || value.documentId !== reference.documentId || drafting && isGlxReference(reference))), [context])
    setDraftReferences(owner.conversationId, next)
    void persist(next).catch(() => setError('引用草稿未保存，请重试。'))
  }
  const applyCurrentSelection = (clearPins = false) => {
    const owner = activeRef.current
    if (busy || !owner) return
    removedAutomatic.current.clear()
    followScope.current = undefined
    heldTarget.current = undefined
    removedFileAutomatic.current.clear()
    setFileScope(undefined)
    const next = mergeAutomaticReferences(clearPins ? [] : documentsRef.current, automaticComposerReferences(currentDocuments))
    setDraftReferences(owner.conversationId, next)
    void persist(next).catch(() => setError('引用草稿未保存，请重试。'))
  }
  /** Chip ×: drop one document reference (or all) from this message; the other references stay. */
  const removeDocumentReferences = async (referenceId?: string) => {
    const selected = activeRef.current
    if (!selected || busy || !documentsRef.current.length) return
    setBusy(true); setError('')
    try {
      await (capturePromise.current ?? Promise.resolve())
      if (activeRef.current?.conversationId !== selected.conversationId) throw new Error('会话已切换')
      const clicked = referenceId ? documentsRef.current.find(value => referenceIdentity(value) === referenceId) : undefined
      const page = clicked?.selection?.[0]
      const removed = referenceId ? documentsRef.current.filter(value => referenceIdentity(value) === referenceId
        || clicked?.pinned === false && !glxFocusLabel(clicked) && value.pinned === false && value.documentId === clicked.documentId &&
          (!page || page.kind === 'course-surface' && value.selection?.some(item => item.kind === 'course-instance' && item.surfaceId === page.surfaceId))) : documentsRef.current
      const removedIds = new Set(removed.map(referenceIdentity))
      const remaining = documentsRef.current.filter(value => !removedIds.has(referenceIdentity(value)))
      if (!remaining.length && removed.some(isGlxReference)) {
        // A GLX draft can still refer to A while B is open. Removing A must
        // not attach B on the next refresh of that same editor focus.
        for (const reference of currentContext) removedIds.add(referenceIdentity(reference))
      }
      const hold = heldTarget.current?.kind ?? (!remaining.length || removed.some(value => !value.pinned) ? 'draft' : undefined)
      await persist(remaining, hold)
      if (hold && !heldTarget.current) heldTarget.current = { kind: hold, file: captureFiles().references.find(file => !file.pinned) }
      for (const id of removedIds) removedAutomatic.current.add(id)
      setDraftReferences(selected.conversationId, remaining)
      setSubmissions(value => value.filter(item => item.conversationId !== selected.conversationId || item.failure?.code !== 'document-session-changed'))
    } catch { setError('文档引用未移除；草稿和原引用已保留，请重试。') }
    finally { setBusy(false) }
  }
  const removeQueued = async (submission: ExecutionSubmissionRecord) => {
    if (!api || busy) return
    setBusy(true); setError('')
    try {
      const result = await api.deleteSubmission({ workspaceId: submission.workspaceId, conversationId: submission.conversationId, submissionId: submission.submissionId })
      if (activeRef.current?.conversationId !== submission.conversationId) return
      mergeSubmissions(result)
      // Cancellation returns just the removed item. Waiting positions change without a run event.
      refreshQueue.current?.()
      return result.state === 'cancelled'
    } catch (failure) { setError(failure instanceof Error ? failure.message : '排队消息未删除。') }
    finally { setBusy(false) }
  }
  const applyRestoredSubmission = async (submission: ExecutionSubmissionRecord) => {
    if (busy || activeRef.current?.conversationId !== submission.conversationId) return
    if (attachmentBusy || pendingRegions(activeRef.current)) {
      setPendingRestore(null); setError('附件或选区还在加入消息，请稍后再恢复输入。'); return
    }
    if (submission.state === 'queued') {
      // A turn can start while the user decides. Only a confirmed removal returns an editable draft.
      setPendingRestore(null)
      if (!(await removeQueued(submission))) return
    }
    setDraft(submission.text); draftRef.current = submission.text
    setAttachments(submission.attachments); attachmentsRef.current = submission.attachments
    beginNextInput()
    // Restoring a cancelled request must not silently pick the editor's new target.
    const closed = closedBeforeSend(submission)
    if (closed) setExpandedClosed(undefined)
    restoreTarget(originalMessageTarget(closed ? undefined : submission.fileContext))
    setDraftReferences(submission.conversationId, restoreOfficeOnly(submission.documents, submission.fileContext))
    setPendingRestore(null)
    composerRef.current?.focus()
  }
  // The dialog focuses its own button after it opens; the composer takes focus back only once the dialog is gone
  // (confirm, cancel or Escape), so an early click cannot leave focus on a button that is about to be removed.
  const cancelRestore = useCallback(() => setPendingRestore(null), [])
  const restoreDialogOpen = pendingRestore !== null, restoreDialogWasOpen = useRef(false)
  useLayoutEffect(() => {
    if (restoreDialogWasOpen.current && !restoreDialogOpen) composerRef.current?.focus()
    restoreDialogWasOpen.current = restoreDialogOpen
  }, [restoreDialogOpen])
  const restoreSubmission = async (submission: ExecutionSubmissionRecord) => {
    await capturePromise.current
    if (activeRef.current?.conversationId !== submission.conversationId) return
    const hasInput = draftRef.current.length > 0 || attachmentsRef.current.length > 0
    const replacedPins = documentsRef.current.some(doc => doc.pinned) && draftPins(documentsRef.current) !== draftPins(submission.documents)
      || filePinsRef.current.length > 0 && canonicalJSON(filePinsRef.current) !== canonicalJSON(submission.fileContext?.references.filter(ref => ref.pinned) ?? [])
    if (replacedPins || hasInput && (draftRef.current !== submission.text || !sameAttachments(attachmentsRef.current, submission.attachments)
      || !sameDocuments(documentsRef.current, submission.documents))) { setPendingRestore(submission); return }
    await applyRestoredSubmission(submission)
  }
  /** A queued message runs now: stop the current task and continue with it ("立即执行"). */
  const runQueuedNow = async (submission: ExecutionSubmissionRecord) => {
    if (!api || busy) return
    setBusy(true); setError('')
    try {
      if (!api.runQueued) throw new Error('当前执行服务需要更新，排队消息和输入均保留。')
      const result = await api.runQueued({ workspaceId: submission.workspaceId, conversationId: submission.conversationId, submissionId: submission.submissionId })
      mergeSubmissions(result.submission)
      if (activeRef.current?.conversationId === submission.conversationId) {
        setActive(result.conversation); activeRef.current = result.conversation
        if (result.run) setRun(result.run)
        revealSubmission(result.submission)
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : '排队消息未能立即执行，原输入仍保留。') }
    finally { setBusy(false) }
  }

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || composingRef.current || event.nativeEvent.isComposing) return
    const composer = event.currentTarget.closest('.execution-assistant__composer')
    if (event.currentTarget.getAttribute('aria-expanded') === 'true'
      || composer?.querySelector('[role="listbox"]:not([hidden]),[role="menu"]:not([hidden])')) return
    event.preventDefault()
    void submit('queue')
  }

  const controlBrowser = async (action: 'takeover' | 'resume') => {
    if (!api?.browserControl || !active || !run || busy) return
    if (action === 'takeover' && api.browserViewport && !browserViewportReady) return
    const { runId } = run, conversationId = active.conversationId
    const applyState = (state: BrowserControlState | null) => {
      if (activeRef.current?.conversationId !== conversationId || runRef.current?.runId !== runId) return
      browserObservation.current++
      setTaskBrowser(state ? { runId, ...state } : null)
    }
    browserObservation.current++
    setBusy(true); setError('')
    try {
      const state = await api.browserControl({ workspaceId, conversationId: active.conversationId, runId: run.runId, action })
      applyState(state)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '浏览器接管未完成')
      const state = await api.browserControl({ workspaceId, conversationId: active.conversationId, runId: run.runId, action: 'status' }).catch(() => null)
      applyState(state)
    } finally { setBusy(false) }
  }

  const stop = async (pauseFollowing = false) => {
    if (!api || !run || !['queued', 'running', 'stopping'].includes(run.status)) return
    composerRef.current?.focus({ preventScroll: true })
    setBusy(true); setError('')
    try {
      if (pauseFollowing && active) await api.pauseQueue({ workspaceId, conversationId: active.conversationId, reason: 'user', onlyIfPending: true })
      const stopped = await api.stop(run.runId)
      setRun(current => current?.runId === run.runId ? stopped : current)
    }
    catch { setError('停止请求没有到达执行器，请重试。') }
    finally { setBusy(false) }
  }

  const userHistory = useMemo(() => userMessageWindow(active?.messages ?? [], userHistoryOffset), [active?.messages, userHistoryOffset])
  const readTimelineBlob = useMemo<ExecutionTimelineProps['readBlob']>(() => api && active
    ? ref => api.blob(active.conversationId, ref) : undefined, [api, active?.conversationId])
  const searchTimelineEvents = useMemo<ExecutionTimelineProps['searchEvents']>(() => api && active
    ? input => api.searchEvents({ conversationId: active.conversationId, ...input }) : undefined, [api, active?.conversationId])
  const openHtmlReply = useMemo<ExecutionTimelineProps['onOpenHtmlReply']>(() =>
    api?.openReplyHtml && active && onLocateDocument ? async (runId, source, replyTitle) => {
      const { workspaceId, conversationId } = active
      const ticket = ++fileOpenTicket.current
      const result = await api.openReplyHtml!({ workspaceId, conversationId, runId, source })
      if (ticket !== fileOpenTicket.current || activeRef.current?.conversationId !== conversationId) return
      await locateDocumentRef.current?.(result.documentId, replyTitle)
      if (result.missing.length) setError('网页已打开。缺少本地文件 ' + result.missing.join('、'))
      surface?.showDocument()
    } : undefined, [api, active?.conversationId, active?.workspaceId, !!onLocateDocument, surface?.showDocument])
  const openSavedFile = useMemo<ExecutionTimelineProps['onOpenSavedFile']>(() => api && active ? (runId, itemId) => {
    const conversationId = active.conversationId, ticket = generation.current, openTicket = ++fileOpenTicket.current
    void api.run(runId).then(record => {
      if (ticket !== generation.current || openTicket !== fileOpenTicket.current || activeRef.current?.conversationId !== conversationId) return
      const tool = record?.input.conversationId === conversationId ? record.tools.find(value => value.callId === itemId) : undefined
      const exported = tool?.state === 'returned' ? exportFact(tool.call.name, tool.result) : null
      const path = exported && currentExport(exported)
        ? exported.path : tool?.state === 'returned' && savedFilePath(tool)
      if (!path) throw new Error('这份文件的保存位置暂不可读取。')
      dispatchRevealInExplorer({ path, kind: 'file', open: true })
    }).catch(() => {
      if (ticket === generation.current && openTicket === fileOpenTicket.current && activeRef.current?.conversationId === conversationId) setError('保存结果暂不可打开，请在项目文件中查找。')
    })
  } : undefined, [api, active?.conversationId])
  const moveUserHistory = (offsetFromLatest: number) => {
    if (!active) return
    setUserHistoryOffsets(value => ({ ...value, [active.conversationId]: offsetFromLatest }))
  }

  const sessionRows = conversations.map(conversation => {
    const id = conversation.conversationId, current = id === active?.conversationId
    const title = conversation.title || '新会话'
    // Untitled conversations share the same stored name. Show only their first
    // editable line so users can distinguish drafts without renaming either.
    const text = current ? draft : conversation.inputDraft
    const preview = title === '新会话' ? text.trimStart().slice(0, 60).split('\n', 1)[0].trim() : ''
    const hasAttachments = (current ? attachments : conversation.inputAttachments).length > 0
    const hint = preview || (title === '新会话' && hasAttachments ? '已添加附件' : '')
    const session = sessionActivity.get(id)
    const activity = session?.pendingChildren?.size && session.label !== '正在停止' ? '等你处理' : session?.label
    const description = [activity, hint && '草稿 · ' + hint].filter(Boolean).join(' · ')
    return { conversation, id, current, title, hint, activity, description }
  })
  const renderSessions = (picker: boolean) => {
    // Searching the temporary picker must not filter the sidebar when it reopens.
    const search = picker ? pickerSearch : sessionSearch
    const setSearch = picker ? setPickerSearch : setSessionSearch
    const searchRef = picker ? pickerSearchRef : railSearchRef
    const query = search.trim().toLocaleLowerCase()
    const rows = query ? sessionRows.filter(({ title, hint }) => title.toLocaleLowerCase().includes(query)
      || hint.toLocaleLowerCase().includes(query)) : sessionRows
    const clear = () => { setSearch(''); searchRef.current?.focus({ preventScroll: true }) }
    const restoreMenuFocus = (row: Element | null) => requestAnimationFrame(() => {
      if (document.activeElement === document.body) row?.querySelector<HTMLButtonElement>('.execution-assistant__session-menu > button')?.focus()
    })
    const cancel = (row: Element | null) => { setSessionAction(null); restoreMenuFocus(row) }
    return <>
      <input ref={searchRef} aria-label={picker ? '筛选会话' : '搜索会话'} value={search}
        onChange={event => { setSearch(event.target.value); setSessionAction(null) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape' && search) { event.preventDefault(); event.stopPropagation(); clear() }
          if (event.key === 'Enter' && rows.length === 1) { event.preventDefault(); void select(rows[0].conversation) }
        }} placeholder="搜索会话" />
      <nav aria-label={picker ? '可切换会话' : '工作空间会话'}>
        {rows.length === 0 && <div className="execution-assistant__session-empty">
          <p role="status">{query ? '没有匹配的会话。' : '还没有会话，点击“新建会话”开始。'}</p>
          {query && <button type="button" onClick={clear}>清除搜索</button>}
        </div>}
        {rows.map(({ conversation, id, title, hint, current, activity, description }) => {
          const action = sessionAction?.picker === picker && sessionAction.id === id ? sessionAction.kind : null
          const Icon = hint ? Pencil : MessageSquare
          return <div className="execution-assistant__session-row" key={id} onKeyDown={event => {
            if (!action || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault(); event.stopPropagation()
            cancel(event.currentTarget)
          }}>
            {action === 'rename' ? <form onSubmit={event => {
              event.preventDefault()
              const row = event.currentTarget.parentElement
              void renameConversationItem(conversation, renameDraft, picker).then(() => restoreMenuFocus(row))
            }}>
              <input aria-label={`重命名 ${title}`} autoFocus value={renameDraft} onFocus={event => event.target.select()}
                readOnly={busy} onChange={event => setRenameDraft(event.target.value)} />
              <button type="submit" disabled={busy || !renameDraft.trim()}>保存</button>
              <button type="button" disabled={busy} onClick={event => cancel(event.currentTarget.closest('.execution-assistant__session-row'))}>取消</button>
            </form> : <>
              <button type="button" className={current ? 'is-active' : ''} aria-current={current ? 'page' : undefined}
                onClick={() => void select(conversation)} disabled={busy} aria-label={title} aria-description={description || undefined}
                title={description ? title + ' · ' + description : title}>
                <Icon size={14} aria-hidden="true" />
                <span className="execution-assistant__session-label"><span className="execution-assistant__session-title">{title}</span>
                  {(activity || hint) && <small>
                    {activity && <b>{activity}</b>}{activity && hint && ' · '}{hint}
                  </small>}
                </span>
              </button>
              <div className="execution-assistant__session-menu" onBlur={event => {
                if (action === 'menu' && !event.currentTarget.contains(event.relatedTarget)) setSessionAction(null)
              }}>
                <button type="button" aria-label={`管理会话 ${title}`} title="管理会话" aria-haspopup="menu" aria-expanded={action === 'menu'}
                  onClick={() => setSessionAction(action === 'menu' ? null : { id, picker, kind: 'menu' })} disabled={busy}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
                {action === 'menu' && <div role="menu" aria-label={`会话操作 ${title}`}>
                  <button type="button" role="menuitem" onClick={() => { setRenameDraft(title); setSessionAction({ id, picker, kind: 'rename' }) }}>重命名</button>
                  <button type="button" role="menuitem" onClick={() => void removeConversationItem(conversation)}>删除会话</button>
                </div>}
              </div>
            </>}
          </div>
        })}
      </nav>
    </>
  }
  const sessionList = <aside className="execution-assistant__sessions" aria-label="会话列表">
    <header><strong>会话列表</strong><button type="button" aria-label="新建会话" title="新建会话" onClick={() => void create()} disabled={busy || !workspaceId}><Plus size={16} /></button></header>
    {renderSessions(false)}
  </aside>

  const insertStudioMedia: AddMediaClip = (file, clip) => {
    if (!active || activeRef.current?.conversationId !== active.conversationId || submittingRef.current || !mediaIntake.current)
      throw new Error('当前会话暂时无法插入，请等待会话就绪。')
    mediaIntake.current(file, clip)
    if (surface) surface.revealComposer?.()
    else closeStudio()
    requestAnimationFrame(() => composerRef.current?.focus())
  }
  const insertStudioDraft = (text: string) => {
    if (!active || activeRef.current?.conversationId !== active.conversationId || submittingRef.current)
      throw new Error('当前会话暂时无法插入，请等待会话就绪。')
    const next = [draftRef.current, text].filter(Boolean).join('\n\n')
    setDraft(next); draftRef.current = next
    if (!surface) closeStudio()
    else if (studioDraftReferences(text).snapshots.length) surface.revealComposer?.()
    else surface.expand()
    requestAnimationFrame(() => composerRef.current?.focus())
  }
  const isEmptySession = Boolean(
    active &&
    active.messages.length === 0 &&
    active.runIndex.builtinRunIds.length === 0 &&
    active.runIndex.externalRunIds.length === 0
  )
  const showWelcome = !panelControls && (isEmptySession || !active && surface?.mode === 'home')
    && (selectedTimelinePage?.total ?? projection.items.length) === 0 && submissions.length === 0 && !historySearchOpen
  const homeWelcome = showWelcome && surface?.mode === 'home'
  // Let the first keystroke reach a blank start page without pulling focus
  // back from a file, search or menu chosen while the workspace was loading.
  const awaitingFirstSession = useRef(true)
  useLayoutEffect(() => {
    if (!awaitingFirstSession.current || busy || !active) return
    awaitingFirstSession.current = false
    if (!homeWelcome || document.activeElement !== document.body) return
    const input = composerRef.current
    if (!input || input.closest('[hidden],[inert]')) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
  }, [active, busy, homeWelcome])
  const studio = studioOpen && workspaceId && api && <Suspense fallback={<span role="status">正在打开工作流…</span>}>
      <WorkflowStudio openPlan={openPlan} onPlanOpened={() => setOpenPlan(undefined)} openSections={surface?.studioTabs} initialSection={studioOpen} key={workspaceId} workspaceId={workspaceId} route={[brainExecutor ? executorLabel(executorKind) : conversationSelection?.model ?? '尚未连接模型', permissionLabels[permission]].join(' · ')}
        disabledReason={!active ? '请先新建会话。' : acpExternal ? '请切回果铃内置助手后运行。' : !configured ? '请先连接对话模型。'
          : busy || pendingAcp || attachmentBusy || api.acp && !acpState ? '正在同步会话，请稍后再运行。' : undefined}
        readOnly={permission === 'read-only'} runningPlan={run ? submissions.find(item => item.runId === run.runId)?.studioPlan : undefined}
        usage={run?.workflow && run.input.conversationId === active?.conversationId && !['queued', 'running', 'stopping'].includes(run.status)
          ? <StudioRunUsage key={run.runId} run={run} api={api} /> : undefined}
        draft={draft} workflow={run?.workflow} onClose={closeStudio} onSectionChange={openStudio} conversationId={active?.conversationId} onInsert={insertStudioDraft}
        onRun={plan => {
          if (!active || activeRef.current?.conversationId !== active.conversationId || draft !== draftRef.current || submittingRef.current) return
          if (surface) surface.expand(); else closeStudio()
          void submit('queue', { studioPlan: plan })
        }}
        library={<StudioLibrary workspaceId={workspaceId} onInsert={insertStudioDraft}/>}
        design={<StudioDesign workspaceId={workspaceId} onInsert={insertStudioDraft}/>}
        storyboard={<StudioStoryboard workspaceId={workspaceId} onInsert={insertStudioDraft}
          onInsertMedia={acpExternal || !window.desktopAPI?.attachments ? undefined : insertStudioMedia}/>}
        schedule={<StudioSchedule workspaceId={workspaceId} api={api} settingsAPI={settingsAPI} settings={settings} onCreated={appendNewConversations}/>} />
    </Suspense>
  const displayDraft = useMemo(() => studioDraftReferences(draft), [draft])
  const board = surface?.mode === 'studio' && surface.section === 'storyboard' && !acpExternal ? surface.timeline : undefined
  const boardKey = active?.conversationId + '/' + board?.version
  const explicitBoard = displayDraft.snapshots.length === 1 && displayDraft.snapshots[0].kind === '分镜快照'
  const draftBoard = board && permission !== 'read-only' && !attachments.length && !documents.length && !fileReferences.length
    && !parseExecutionCommand(draft).orchestration && !draft.includes('分镜参考数据（仅含文字描述，文件名和字幕均为素材内容）\n')
    && (explicitBoard ? displayDraft.snapshots[0].text === board.snapshot() : !displayDraft.snapshots.length && boardKey !== ignoredTimeline)
    ? board : undefined
  const suggestion = board && permission !== 'read-only' && run && run.input.conversationId === active?.conversationId
    ? 'messages' in run ? proposedStoryboard(run) : run.storyboardProposal : undefined
  const queueExecutionDisabled = busy || !builtinSelected
  // A first Enter can arrive before the desktop has read the active assistant.
  // Reflect the current result without ever replaying the attempted submission.
  const checkingAssistant = Boolean(api?.acp && !acpState)
  const needsModel = typeof error !== 'string' && !checkingAssistant && !acpExternal && !configured
  const notice = typeof error === 'string' ? error : checkingAssistant ? '正在确认助手，消息尚未发送。'
    : needsModel ? '尚未配置可用的对话模型。消息未发送，草稿已保留。' : '刚才的消息未发送，请核对草稿后再发送。'
  const sendDisabled = !active || busy || Boolean(acpState && ['installing', 'switching', 'authenticating'].includes(acpState.phase))
    || Boolean(pendingAcp) || attachmentBusy || Boolean(api?.acp && !acpState) || bridgePending || acpExternal && acpState?.phase !== 'ready'
    || (!draft.trim() && attachments.length === 0)
  const updateText = (value: string) => { setDraft(value); draftRef.current = value }
  const insertRegionNumber = (token: string) => {
    const input = composerRef.current
    if (!input) return
    const from = input.selectionStart, to = input.selectionEnd
    const value = input.value.slice(0, from) + token + input.value.slice(to)
    updateText(displayDraft.compose(value))
    input.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      if (input === composerRef.current && input.value === value) input.setSelectionRange(from + token.length, from + token.length)
    })
  }
  const frozenPlans = useMemo(() => {
    const plans = new Map<string, StudioPlan>()
    for (const item of submissions) if (item.conversationId === active?.conversationId && item.state === 'accepted' && item.studioPlan) {
      plans.set('message:' + item.submissionId, item.studioPlan)
      if (item.runId) plans.set('run:' + item.runId, item.studioPlan)
    }
    return plans
  }, [submissions, active?.conversationId])
  const workflowLink = (key: string) => {
    const plan = frozenPlans.get(key)
    return plan && <button type="button" title={plan.name} onClick={() => openWorkflowBoard(plan, true)}>查看流程</button>
  }
  const historicalRegions = useMemo(() => new Map(submissions.flatMap(item => {
    if (item.conversationId !== active?.conversationId || item.state !== 'accepted') return []
    const refs = item.attachments.filter(ref => ref.region)
    return refs.length ? [[item.submissionId, refs] as const] : []
  })), [active?.conversationId, submissions])
  const selectedTextReference = singleHtmlTextReference(documents)
  const firstDocument = selectedTextReference ?? documents[0]
  const rangeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const ref of documents) if (ref.selection?.length === 1 && ref.selection[0]?.kind === 'markdown-range')
      counts.set(ref.documentId, (counts.get(ref.documentId) ?? 0) + 1)
    return counts
  }, [documents])
  const firstFile = fileReferences[0]
  // Open tabs can outlive a workspace switch. Match the tab's folder hint by document ID.
  const hasDocumentReference = Boolean(firstDocument)
  const referenceNames = useMemo(() => {
    if (!hasDocumentReference || openFiles.length < 2) return documentNames
    const labels = { ...documentNames }
    const files = openFiles.map(({ documentId, path, name }) => ({ documentId, path, name: name || path.split(/[\\/]/).at(-1) || path }))
    const names = distinguishTabNames(files)
    files.forEach((file, index) => {
      if (file.documentId && names[index] !== file.name) labels[file.documentId] = names[index]!
    })
    return labels
  }, [openFiles, documentNames, hasDocumentReference])
  const firstRangeCount = firstDocument && rangeCounts.get(firstDocument.documentId)
  const documentLabel = firstDocument && firstRangeCount && firstRangeCount > 1
    ? `${referenceNames[firstDocument.documentId] ?? '当前文档'} · ${firstRangeCount} 条文字引用`
    : firstDocument && (documentReferenceDetails[referenceIdentity(firstDocument)]?.location
    || (firstDocument.displayLabel === '文档' ? undefined : firstDocument.displayLabel)
    || referenceNames[firstDocument.documentId] || firstDocument.displayLabel)
  const firstReference = displayDraft.snapshots[0]?.name
    ?? (firstFile ? fileReferenceLabel(firstFile) + ' · ' + firstFile.path.split(/[\\/]/).at(-1)
      : selectedTextReference?.displayLabel ?? documentLabel)
  const currentContext = useMemo(() => automaticComposerReferences(currentDocuments), [currentDocuments])
  const panelStart = panelControls && isEmptySession && !historySearchOpen && !submissions.length && !busy && !error
    && !checkingAssistant && !acpExternal && !configured ? (
      <div className="execution-timeline__start">
        <NutChimeMark size={36} />
        <strong>尚未连接对话模型</strong>
        <span>可以先写下要求，连接后再发送。</span>
        <button type="button" className="primary-button" onClick={() => { setSettingsEntry('default'); setSettingsOpen(true) }}>连接模型</button>
      </div>
    ) : undefined
  const liveFile = currentFile && !currentFile.documentId ? fileFocusReference(currentFile) : undefined
  const changedFocus = heldDraft && (liveFile && !fileReferences.some(file => fileReferenceIdentity(file) === fileReferenceIdentity(liveFile))
    || currentContext.some(reference =>
    !documents.some(value => value.documentId === reference.documentId && value.epoch === reference.epoch && value.revision === reference.revision
      && canonicalJSON(value.officeOnly) === canonicalJSON(reference.officeOnly)
      && (referenceIdentity(value) === referenceIdentity(reference) && canonicalJSON(value.canvasPoint) === canonicalJSON(reference.canvasPoint)
        || !value.selection && !glxFocusLabel(reference) && reference.glxSelection && canonicalJSON(value.glxSelection) === canonicalJSON(reference.glxSelection)))))
  const referenceDetails = <>
    {changedFocus && <button type="button" disabled={busy} onClick={() => applyCurrentSelection()}>改用当前选择</button>}
    {contextFrozen && documents.some(isGlxReference) && <button type="button" disabled={busy} onClick={() => applyCurrentSelection(true)}>清空并恢复跟随</button>}
    {displayDraft.snapshots.map((snapshot, index) => <details className="attachment-composer__reference" key={index}>
      <summary><strong>{snapshot.name}</strong><span className="attachment-composer__source">{snapshot.kind}</span>
        <button type="button" disabled={busy} aria-label={'移除' + snapshot.kind + ' ' + snapshot.name} onClick={event => {
          event.preventDefault()
          if (snapshot.kind === '分镜快照') setIgnoredTimeline(boardKey)
          updateText(displayDraft.compose(displayDraft.body, index))
          void persist().catch(() => setError('引用草稿未保存，请重试。'))
        }}>×</button>
      </summary>
      <pre>{snapshot.text}</pre>
    </details>)}
  </>
  const referenceChips = <>
    {fileReferences.length > 0 && <div className="execution-assistant__references" aria-label="本条消息的文件引用">
      {fileReferences.map(value => {
        const identity = fileReferenceIdentity(value), name = value.path.split(/[\\/]/).at(-1) ?? value.path
        const focused = currentFile && focusPathKey(currentFile.path) === focusPathKey(value.path) ? currentFile : undefined
        return <div className="execution-assistant__chip" key={identity} data-pinned={value.pinned}>
          {!value.pinned && <small>{withdrawn ? '原消息' : heldFiles(documents) ? '起草时' : '跟随'}</small>}
          <ReferenceFilename name={name} path={value.path} />
          <ReferenceScopePicker name={name} path={value.path} label={fileReferenceLabel(value)} location={fileReferenceLocation(value)}
            caption={value.scope === 'object' && value.focus?.page !== undefined && value.focus.shapeIds?.length === 1 && !value.focus.tableCells?.length
              ? `第 ${value.focus.page + 1} 页 · 对象 ${value.focus.shapeIds[0]}` : undefined}
            options={fileScopeOptions(value.path, focused)} disabled={busy} onSelect={choice => switchFileScope(value, choice)} />
          <button type="button" aria-label={`${value.pinned ? '取消固定' : '固定'} ${name}`} aria-pressed={!!value.pinned} disabled={busy} title={value.pinned ? '取消固定' : '固定引用'}
            onClick={() => updateFilePins(value.pinned ? filePinsRef.current.filter(item => fileReferenceIdentity(item) !== identity)
              : [...filePinsRef.current, { ...value, pinned: true }])}><Pin size={13} /><span>{value.pinned ? '已固定' : '固定'}</span></button>
          <button type="button" aria-label={`移除文件引用 ${name}`} title="仅移除本次输入的引用" disabled={busy} onClick={() => {
            const held = heldTarget.current
            if (!value.pinned || held?.file && fileReferenceIdentity(held.file) === identity
              || !held && liveFile && fileReferenceIdentity(liveFile) === identity)
              heldTarget.current = { kind: held?.kind ?? 'draft' }
            removedFileAutomatic.current.add(identity)
            updateFilePins(filePinsRef.current.filter(item => fileReferenceIdentity(item) !== identity))
            setReferenceTurn(turn => turn + 1)
          }}><X size={13} /></button>
        </div>
      })}
    </div>}
    {(documents.length > 0 || contextFrozen) && <div className="execution-assistant__references" aria-label="本条消息的引用">
      {documents.map(value => {
        const identity = referenceIdentity(value)
        const file = openFiles.find(file => file.documentId === value.documentId)
        const details = documentReferenceDetails[identity]
        const path = file?.path ?? details?.path
        const name = referenceNames[value.documentId] ?? file?.name ?? path?.split(/[\\/]/).at(-1) ?? '已绑定文档'
        const location = value.htmlFocus ? documentReferenceLocation(value) : details?.location ?? documentReferenceLocation(value)
        const page = value.htmlFocus?.page
        const sole = value.selection?.length === 1 ? value.selection[0] : undefined
        const placement = sole?.kind === 'course-instance' && !glxFocusLabel(value) ? location
          : sole?.kind === 'markdown-range' && (rangeCounts.get(value.documentId) ?? 0) > 1
            ? `选中时 ${sole.from + 1}–${sole.to}` : undefined
        const office = officeQuoteCaption(value)
        const controlName = placement ? `${name} ${placement}` : name
        const choices = documentScopeOptions(value, currentDocuments.find(current => current.documentId === value.documentId),
          file?.format === 'glx' || !!value.glxSelection || Boolean(value.selection?.some(target => 'surfaceId' in target)))
        return <div className="execution-assistant__chip" key={identity} data-pinned={value.pinned}>
          {!value.pinned && <small>{withdrawn ? '原消息' : heldDraft ? '起草时' : '跟随'}</small>}
          <ReferenceFilename name={office?.name ?? name} path={office ? name + ' · ' + office.path : path} />
          <ReferenceScopePicker name={name} path={path} label={value.htmlFocus ? location ?? value.displayLabel ?? '当前页'
            : glxFocusLabel(value) ?? placement ?? (value.selection?.length ? value.displayLabel ?? '所选内容' : isGlxReference(value) ? '全作' : '整个文档')}
            caption={office?.caption ?? (page && !value.htmlFocus?.element && !value.selection?.length ? page.count > 1 ? `第 ${page.index + 1} 页` : '当前页' : undefined)}
            location={location}
            liveStatus={isMediaReference(value) ? details?.status : undefined}
            options={choices.map(option => ({ ...option, available: Boolean(option.target) }))} disabled={busy}
            onSelect={choice => { const target = choices.find(option => option.id === choice)?.target; if (target) switchDocumentScope(value, target, choice) }} />
          <button type="button" aria-label={`${value.pinned ? '取消固定' : '固定'} ${controlName} ${value.displayLabel ?? ''}`} aria-pressed={!!value.pinned} disabled={busy} onClick={() => {
            const owner = activeRef.current
            if (!owner) return
            const toggled = documentsRef.current.map(reference => referenceIdentity(reference) === referenceIdentity(value) ? { ...reference, pinned: !reference.pinned } : reference)
            if (value.pinned) {
              removedAutomatic.current.clear()
              if (followScope.current?.documentId === value.documentId) followScope.current = undefined
            }
            // Changing one pin cannot replace another chip's drafting context.
            const refs = heldDraft ? toggled : mergeAutomaticReferences(toggled, automaticComposerReferences(currentDocuments, followScope.current), removedAutomatic.current)
            setDraftReferences(owner.conversationId, refs)
            void persist(refs).catch(() => setError('引用草稿未保存，请重试。'))
          }} title={value.pinned ? '取消固定' : '固定引用'}><Pin size={13} /><span>{value.pinned ? '已固定' : '固定'}</span></button>
          <button type="button" aria-label={`移除引用 ${controlName}${value.displayLabel ? ` ${value.displayLabel}` : ''}`} title="移除引用" disabled={busy} onClick={() => void removeDocumentReferences(referenceIdentity(value))}><X size={13} /></button>
        </div>
      })}
      {contextFrozen && documents.length === 0 && <span className="execution-assistant__chip is-muted">本条消息不引用文档</span>}
    </div>}
  </>
  const agentSwitch = api?.acp && acpState && <div className="execution-assistant__agent-switch"
    title="原生 ACP 直连（外部会话）" style={{ alignItems: 'center', whiteSpace: 'nowrap' }}>
    {panelControls && <Plug size={16}/>}{acpExternal ? '原生 ACP' : '会话'}
    <AcpAgentSelector snapshot={acpState}
            onSelect={agentId => operateAcp({ action: 'select', agentId } as AcpDesktopRequest)}
            onInstall={agentId => operateAcp({ action: 'install', agentId } as AcpDesktopRequest)}
            onDocumentation={agentId => operateAcp({ action: 'documentation', agentId } as AcpDesktopRequest)}
            onAuthenticate={methodId => operateAcp({ action: 'authenticate', methodId } as AcpDesktopRequest)} /></div>
  const thinkingBudget = resolvedReasoning && readModelThinkingBudget(conversationSelection?.parameters, resolvedReasoning)
  const effortSummary = thinkingBudget?.type === 'enabled' ? thinkingBudget.budgetTokens + ' tokens'
    : thinkingBudget?.type === 'disabled' ? '关闭' : resolvedReasoning?.kind === 'fixed' ? '固定开启'
    : effortOptions.find(choice => choice.effort === selectedEffort)?.label ?? (selectedEffort ? effortLabels[selectedEffort] : '默认')
  const nativeLabel = nativePermissionMode ? '原生权限' : 'Agent 工作模式'
  const nativeName = acpState?.agents.find(item => item.id === externalId)?.name ?? 'Agent'
  const nativeSummary = nativeModeLabel ?? ('由 ' + nativeName + ' 管理')
  const chatGPTAccount = settings && currentChatGPTAccount(settings)
  const accountButtons = (settings ? chatGPTAlternatives(settings) : []).map(entry =>
    <button key={entry.connection.id} type="button" className="execution-assistant__account-switch"
      disabled={busy} onClick={() => void chooseChatGPTAccount(entry)}>切换到 {chatGPTAccountLabel(entry)}</button>)
  const lastFailure = run?.requests.at(-1)?.failure?.kind
  const chatGPTLimit = usingModel && run && (lastFailure === 'quota' || lastFailure === 'rate-limit')
    && supportsChatGPTOAuthImages(run.input.selection.connection) && chatGPTAccount?.hasCredential && !chatGPTAccount.revoked
  const routeLabel = acpExternal ? '原生 ACP 直连（外部会话） · ' + nativeName : executorLabel(executorKind)
  const configAction = panelControls && <button ref={configButton} type="button" className="execution-assistant__config" aria-label="配置" title={routeLabel + ' · 配置助手、模型和权限'}
    aria-haspopup="dialog" aria-expanded={Boolean(popup && !plusOpen && popup !== 'images' && popup !== 'references')} onClick={event => togglePopup('config', event.currentTarget)}>
    <SlidersHorizontal size={17}/><span>{brainExecutor ? executorNames[executorKind] : acpExternal ? '原生 ACP' : '配置'}</span>
  </button>
  const queueMessage = !acpExternal && run && ['queued', 'running', 'stopping'].includes(run.status)
  const controls = <>
    {panelControls && agentSwitch}
    {panelControls && agentSwitch && <small>{acpExternal ? '原生 ACP 直连，由外部会话执行。' : '果铃 AI 使用统一工作流。切换到外部会话将使用原生 ACP 直连。'}</small>}
    {!acpExternal && <label className="execution-assistant__agent-switch" style={{ whiteSpace: 'nowrap' }}>
      {panelControls && <><Bot size={16}/>执行器</>}
      <select aria-label="执行器" title={routeLabel} disabled={!active || busy || checkingAssistant}
        style={{ minWidth: 0, flex: panelControls ? 1 : undefined, width: brainExecutor ? '16em' : '8em', border: 0,
          background: 'var(--panel-bg)', color: 'inherit', fontSize: 'var(--composer-option-font, 13px)', padding: '4px 0' }}
        value={executorKind} onChange={event => {
          const kind = event.target.value as ExecutorKind
          setExecutors(current => ({ ...current, [executorKey]: kind }))
          setError(current => typeof current === 'string' ? current : '')
        }}>
        {(Object.keys(executorNames) as ExecutorKind[]).map(kind => <option key={kind} value={kind}>{executorLabel(kind)}</option>)}
      </select>
    </label>}
    {acpExternal && acpState && <div className="execution-assistant__native-controls" ref={nativeModelRef}>
      {(['model', 'effort'] as const).map(kind => findAcpConfigurationControl(acpState, kind) && <div key={kind}>
        {panelControls && (kind === 'model' ? <><Box size={16}/>模型</> : <><Zap size={16}/>思考强度</>)}
        <AcpConfigurationPicker snapshot={acpState} kind={kind} onConfigure={values => operateAcp({ action: 'configure', values } as AcpDesktopRequest)} />
      </div>)}
    </div>}
      {usingModel && <div className="execution-assistant__composer-model" aria-label="当前模型" title={modelDescription}>
        <span className={configured ? 'is-ready' : 'is-unavailable'} aria-hidden="true" />

        <button ref={modelButtonRef} type="button" aria-label="切换模型" aria-describedby={modelSummaryId}
          title={showModelRoute ? modelDescription : undefined} aria-expanded={modelMenuOpen} aria-controls="assistant-model-choices" onClick={toggleModelMenu}>
          {panelControls && <><Box size={16}/>模型</>}
          <span id={modelSummaryId} className={showModelRoute ? 'execution-assistant__model-route' : undefined}>
            {modelSummary}{!configured && conversationSelection ? ' · 不可用' : ''}
          </span>
          {panelControls ? <ChevronRight size={14}/> : <span aria-hidden="true">▾</span>}
        </button>
        {modelMenuOpen && createPortal(<div ref={popupRef} id="assistant-model-choices" className="execution-assistant__model-menu" role="group" aria-label="对话模型选择"
          data-unconfigured={modelGroups.length === 0} style={popupPosition}>
          <strong>下次任务使用</strong>
          <div className="execution-assistant__model-list" role="group" aria-label="全部连接与模型">
              <input aria-label="搜索模型" value={modelQuery} onChange={event => setModelQuery(event.target.value)} placeholder="搜索模型或连接" />
              {!query && accountButtons}
              {matchingModelGroups.map(group => {
                const key = group.entry ? `${group.id}:${group.entry.connection.revision}` : undefined
                const available = group.entry?.hasCredential && !group.entry.revoked
                return <div className="execution-assistant__model-group" key={group.id} role="group" aria-label={`连接 ${group.label}`}>
                  <strong>{group.label}</strong>
                  {!available && <small>连接不可用</small>}
                  {group.options.map(modelChoice)}
                  {group.options.length === 0 && <p>{!available ? '该连接当前不可用。'
                    : key && !modelCatalogs[key] && !modelCatalogErrors[key] ? '正在读取模型目录…' : '暂无匹配的模型。'}</p>}
                  {key && <DismissibleError className="execution-assistant__catalog-error" message={modelCatalogErrors[key]}>
                    <button type="button" onClick={() => { if (group.entry) refreshModelCatalog(group.entry) }}>重试目录</button></DismissibleError>}
                </div>
              })}
              {matchingModelGroups.length === 0 && <p>{query ? '没有匹配的模型或连接。' : '还没有连接。可以接入 API 或登录 ChatGPT。'}</p>}
          </div>
          <DismissibleError message={favoriteError} onDismiss={() => setFavoriteError('')} />
          <p>{bodyStreamingLabel(bodyStreaming)}</p>
          <button type="button" className="execution-assistant__manage-models" onClick={openChatGPTAccounts}>登录 ChatGPT（OAuth）…</button>
          <button type="button" className="execution-assistant__manage-models" onClick={() => { setPopup(null); setSettingsEntry('default'); setSettingsOpen(true) }}>管理模型与连接…</button>
        </div>, document.body)}
      </div>}
      {usingModel && (!panelControls || conversationSelection) && <div className="execution-assistant__composer-effort">
        <button ref={effortButtonRef} type="button" aria-label="切换思考强度" aria-expanded={effortMenuOpen}
          aria-controls="assistant-effort-choices" title="思考强度" onClick={toggleEffortMenu}>
          {panelControls && <><Zap size={16}/>思考强度</>}<span>{effortSummary}</span>{panelControls ? <ChevronRight size={14}/> : <ChevronDown size={11} />}
        </button>
        {effortMenuOpen && createPortal(<div ref={popupRef} id="assistant-effort-choices"
          className="execution-assistant__model-menu execution-assistant__effort-menu" role="group" aria-label="思考强度选择"
          style={popupPosition}>
          {conversationSelection && <div className="execution-assistant__model-effort" role="group" aria-label="推理强度">
            <strong>{resolvedReasoning?.kind === 'toggle' ? '思考模式' : '推理强度'}</strong>
            {resolvedReasoning?.kind !== 'budget' && resolvedReasoning?.kind !== 'fixed' && <div>
              <button type="button" aria-pressed={selectedEffort === undefined} disabled={busy} onClick={() => chooseEffort()}>默认</button>
              {effortOptions.map(choice => <button type="button" key={choice.effort}
                aria-pressed={selectedEffort === choice.effort} disabled={busy} title={'description' in choice && typeof choice.description === 'string' ? choice.description : undefined}
                onClick={() => chooseEffort(choice.effort)}>{choice.label ?? effortLabels[choice.effort]}</button>)}
            </div>}
            {resolvedReasoning?.kind === 'fixed' && <small>该模型固定启用思考，没有可调档位。</small>}
            {resolvedReasoning?.format === 'anthropic-budget' && <ModelThinkingBudgetControl
              key={`${conversationSelection.model}:${conversationSelection.capabilityModel ?? ''}`}
              parameters={conversationSelection.parameters ?? {}} resolved={resolvedReasoning} disabled={busy}
              onChange={parameters => void switchConversationModel({ ...conversationSelection, parameters }, true)} />}
            {resolvedReasoning?.kind === 'budget' && resolvedReasoning.format !== 'anthropic-budget'
              && <small>该型号使用数值控制思考；当前连接的参数格式尚未识别。</small>}
            {effortSource === 'documented' && <small>模型文档补充；当前连接目录未声明，实际支持尚未验证。</small>}
            {effortSource === 'models.dev' && <small>根据型号资料提供选项；当前连接的实际执行以服务商为准。</small>}
            {effortSource === 'directory' && effortOptions.length === 0 && <small>此连接目录未提供可选强度，使用模型默认值。</small>}
            {reasoningToolsNeedResponses && <small>该模型上游的工具调用在此模式下要求 Responses；当前使用 Chat 兼容连接，中转兼容性需以实际服务为准。</small>}
            {effortSource === 'unknown' && <small>尚未识别这个型号。若供应商使用别名，可选择对应参考型号后直接设置思考。</small>}
            {(effortSource === 'unknown' || conversationSelection.capabilityModel) && <div className="execution-assistant__model-reference">
              <ModelReferencePicker models={modelKnowledge} value={referenceModel ? knowledgeKey(referenceModel) : conversationSelection.capabilityModel ?? ''}
                disabled={busy} onChange={chooseReferenceModel} />
              <small>只用于识别能力；仍请求 {conversationSelection.model}，使用当前连接。</small>
            </div>}
            <DismissibleError message={knowledgeError} onDismiss={() => setKnowledgeError('')} />
          </div>}
        </div>, document.body)}
      </div>}
    <div className="execution-assistant__permission">
      <button type="button" ref={permissionButton} className="execution-assistant__permission-button"
        aria-label={acpExternal ? nativeLabel + '：' + nativeSummary : '权限：' + permissionLabels[permission]}
        aria-haspopup="menu" aria-expanded={permissionOpen}
        title={acpExternal ? nativeName + ' · ' + nativeSummary : permissionLabels[permission] + '：' + permissionDescriptions[permission]}
        onClick={event => togglePopup('permission', event.currentTarget)}>
        {panelControls ? <><Shield size={16}/>{acpExternal ? nativeLabel : '工具权限'}<span>{acpExternal ? nativeSummary : permissionShortLabels[permission]}</span><ChevronRight size={14}/></>
          : acpExternal ? <><span>{nativeSummary}</span><ChevronDown size={11} /></> : <><span aria-hidden="true">{permission === 'read-only' ? '👁' : permission === 'ask' ? '✋' : '✓'}</span>{permissionShortLabels[permission]}</>}
      </button>
      {permissionOpen && createPortal(<div ref={popupRef} className="execution-assistant__popup execution-assistant__popup--permission"
        role="menu" aria-label="权限模式" style={popupPosition}>
        {nativeMode && <div className="execution-assistant__native-mode" role="group" aria-label={nativePermissionMode ? '原生权限模式' : 'Agent 工作模式'}>
          <strong>{nativeName} · {nativeLabel}</strong>
          {(nativeMode.type === 'select' ? nativeMode.options : [{ value: true, name: '开启', description: '' }, { value: false, name: '关闭', description: '' }]).map(option =>
            <button type="button" key={String(option.value)} role="menuitemradio" aria-checked={nativeMode.currentValue === option.value}
              disabled={busy || acpState?.phase !== 'ready'} title={option.description} onClick={() => { void chooseNativeMode(option.value) }}>
              <span>{option.name}</span>{option.description && <small>{option.description}</small>}
            </button>)}
        </div>}
        {acpExternal ? <>
          {!nativeMode && <p>{nativeName} 自行管理原生权限，当前连接没有提供模式切换。</p>}
          {nativeReadOnly ? <p>当前模式下，果铃也只提供读取。</p>
            : <details className="execution-assistant__bridge-access" key={bridge}>
              <summary>果铃代办范围 · {permissionShortLabels[toolGrant]}</summary>
              <p>仅限 {nativeName} 调用果铃工具时使用。{permissionDescriptions[toolGrant]}。</p>
              <select aria-label="允许果铃代办的操作" value={toolGrant} disabled={!bridge || busy || acpState?.phase !== 'ready'}
                onChange={event => choosePermission(event.target.value as ExecutionPermissionMode)}>
                <option value="read-only">只读取</option>
                <option value="ask">修改前询问</option>
                <option value="workspace">修改工作空间内的文件</option>
                <option value="full">读写任意文件并运行本地命令</option>
              </select>
            </details>}
        </> : <>
          {executionPermissionModes.map(mode => <button type="button" role="menuitemradio" aria-checked={mode === permission} key={mode} onClick={() => choosePermission(mode)}>
            <span>{permissionLabels[mode]}</span><small>{permissionDescriptions[mode]}</small></button>)}
          <p>只影响之后发送的任务。正在运行的任务保持发送时的权限。</p>
        </>}
      </div>, document.body)}
    </div>
    {panelControls && <>
      {surface.setAssistantDock && <button type="button" className="execution-assistant__dock-choice" aria-haspopup="menu"
        onClick={event => togglePopup('dock', event.currentTarget)}><MessageSquare size={16}/>对话位置<span>{rightDock ? '右侧固定' : '底部悬浮'}</span><ChevronRight size={14}/></button>}
      {popup === 'dock' && createPortal(<div ref={popupRef} className="execution-assistant__popup" role="menu" aria-label="对话位置" style={popupPosition}>
        {(['bottom', 'right'] as const).map(dock => <button key={dock} type="button" role="menuitemradio" aria-checked={dock === surface.assistantDock}
          onClick={() => { closePopup(); surface.setAssistantDock?.(dock) }}><span>{dock === 'bottom' ? '底部悬浮' : '右侧固定'}</span></button>)}
      </div>, document.body)}
      {externalAPI && <button type="button" onClick={() => { closePopup(); setExternalOpen(true) }}><Plug size={16}/>外部工具（MCP）<ChevronRight size={14}/></button>}
      <button type="button" onClick={() => { closePopup(); setSettingsEntry('default'); setSettingsOpen(true) }}><Settings size={16}/>全部设置<ChevronRight size={14}/></button>
    </>}
  </>
  return <section className={`execution-assistant${sessionDock.inWorkspace ? ' execution-assistant--docked' : ''}`} aria-label="创作助手">
    {workspaceId && api && <StudioClock workspaceId={workspaceId} api={api} settingsAPI={settingsAPI} onCreated={appendNewConversations} />}
    {picker && workspaceId && createPortal(<Suspense fallback={<span role="status">正在读取流程库…</span>}>
      <div className="studio workflow-picker" onKeyDown={e => { if (e.key === 'Escape') setPicker(false); e.stopPropagation() }}>
        <div className="studio-overlay" onClick={e => { if (e.target === e.currentTarget) setPicker(false) }}>
          <section className="studio-review" role="dialog" aria-label="选择工作流">
            <WorkflowShelf workspaceId={workspaceId} plan={{ name: '', brief: '', nodes: [] }} selection={[]} save={false}
              close={() => setPicker(false)} onDesign={() => openWorkflowBoard()} onNew={openWorkflowBoard}
              onUse={item => {
                if (!workflows || !active) { setError('请先打开内置会话。'); setPicker(false); return }
                const command = parseExecutionCommand(draftRef.current)
                if (command.orchestration) updateText(command.instruction)
                workflows.select(item)
              }}/>
          </section>
        </div>
      </div>
    </Suspense>, document.body)}
    {studio && (surface ? surface.studioHost && createPortal(studio, surface.studioHost) : <div className="workspace-studio-standalone">{studio}</div>)}
    {sessionDock.inWorkspace ? sessionDock.target && createPortal(sessionList, sessionDock.target) : sessionList}
    <div className="execution-assistant__main" data-welcome={homeWelcome || undefined}>
      <header className="execution-assistant__header">
        <div className="execution-assistant__heading">
          <div className="execution-assistant__title">
            {surface ? <button type="button" className="execution-assistant__session-switch" disabled={!workspaceId || busy}
              aria-label={'切换会话 · ' + (active?.title || '新会话')} title={'切换会话 · ' + (active?.title || '新会话')}
              aria-haspopup="dialog" aria-expanded={popup === 'sessions'} onClick={event => togglePopup('sessions', event.currentTarget)}>
              <strong>{active?.title || '新会话'}</strong><ChevronDown size={15}/>
            </button> : <strong title={active?.title || '新会话'}>{active?.title || '新会话'}</strong>}
            {surface && popup === 'sessions' && createPortal(<div ref={popupRef} role="dialog" aria-label="切换会话"
              className="execution-assistant__popup execution-assistant__sessions" style={popupPosition}>{renderSessions(true)}</div>, document.body)}
          </div>
          {!surface && <button type="button" className="execution-assistant__header-action" aria-label="打开工作流画布" disabled={!workspaceId} onClick={() => openStudio('board')}><Workflow size={16}/></button>}
          <button type="button" className="execution-assistant__header-action" aria-label="新建果铃AI会话" title="新建会话" disabled={busy || !workspaceId} onClick={() => void create()}><Plus size={16} /></button>
          {panelControls && <button type="button" className="execution-assistant__header-action" aria-label="搜索历史" title="搜索历史" aria-pressed={historySearchOpen}
            onClick={() => setHistorySearchOpen(value => !value)} disabled={!active || !api}><History size={16}/></button>}
          {panelControls && surface.setAssistantDock && <button type="button" className="execution-assistant__header-action" aria-label={dockLabel} title={dockLabel}
            onClick={() => surface.setAssistantDock?.(rightDock ? 'bottom' : 'right')}>{rightDock ? <PanelBottom size={16}/> : <PanelRight size={16}/>}</button>}
          {!panelControls && !api?.acp && <button type="button" className="execution-assistant__header-action" aria-label="模型与连接设置" title="模型与连接设置" onClick={() => { setSettingsEntry('default'); setSettingsOpen(true) }}><Settings size={16} /></button>}
          <details className="execution-assistant__more" ref={moreRef}>
            <summary aria-label="会话更多操作" title="会话更多操作"><MoreHorizontal size={18} /></summary>
            <div className="execution-assistant__more-menu" aria-label="会话次级操作">
              {!panelControls && <button type="button" onClick={() => { moreRef.current!.open = false; setHistorySearchOpen(value => !value) }} disabled={!active || !api}>搜索历史</button>}
              <button type="button" onClick={() => { moreRef.current!.open = false; setReviewRunId(value => value ? null : active?.runIndex.builtinRunIds.at(-1) ?? null) }}
                disabled={!active?.runIndex.builtinRunIds.length || !reviewLoader || !reviewRollback}>审阅本次变更</button>
              <button type="button" onClick={() => { moreRef.current!.open = false; setExternalOpen(true) }} disabled={!externalAPI}>外部AI客户端接入（MCP）</button>
            </div>
          </details>
        </div>
        {runningSummary && <small className="execution-assistant__run-route"
          title={`本次任务使用发送时的模型 ${runningSummary}`}>当前任务：{runningSummary}</small>}
        {usingModel && chatGPTAccount?.hasCredential && !chatGPTAccount.revoked && settingsAPI?.chatGPTUsage &&
          <ChatGPTQuota key={`${chatGPTAccount.connection.id}:${chatGPTAccount.connection.revision}`}
            account={chatGPTAccount} query={settingsAPI.chatGPTUsage} lastEndedRun={lastEndedRun} />}
      </header>
      {forkAdvisory && forkAdvisory.conversationId === active?.conversationId && <section aria-label="新会话继续提示" className="execution-assistant__submission-note">
        <p>已从检查点创建新会话。先检查并修改下方目标草稿；发送时会重新读取当前文件，原任务操作不会自动重做。</p>
        {forkAdvisory.remaining.length > 0 && <><strong>原计划提示（请核对）</strong><ul>{forkAdvisory.remaining.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      </section>}
      <DismissibleError className={needsModel ? 'execution-assistant__error execution-assistant__connect' : 'execution-assistant__error'}
        message={notice} onDismiss={() => setError('')}>
        {needsModel && <button type="button" onClick={() => {
          composerRef.current?.focus({ preventScroll: true })
          setError('')
          setSettingsEntry('default')
          setSettingsOpen(true)
        }}>打开模型设置</button>}
      </DismissibleError>
      <div className="execution-assistant__history">
        {showWelcome ? <section className="execution-assistant__welcome" aria-label="开始创作">
          {!homeWelcome && <span className="execution-assistant__welcome-mark" aria-hidden="true"><Sparkles size={32} /></span>}
          <h2>{homeWelcome && <NutChimeMark size={45} />}今天想做点什么？</h2>
          {!homeWelcome && <p>说说你的想法，或打开文件继续创作。</p>}
          {!configured && !acpExternal && !needsModel && <div className="execution-assistant__welcome-connect"><p>{homeWelcome ? '编辑文件无需连接模型' : '连接模型后即可开始对话。'}</p>
            <button type="button" className="primary-button" onClick={() => { setSettingsEntry('default'); setSettingsOpen(true) }}>连接模型</button></div>}
          {surface?.mode !== 'home' && <div className="execution-assistant__welcome-examples" aria-label="试试这些任务">
            {['帮我整理材料，提炼重点并给出清晰的结构。', '帮我制作一份演示，先和我确认主题与内容。'].map((text, index) => <button type="button" key={text} disabled={!active || busy}
              onClick={() => { setDraft(text); draftRef.current = text; composerRef.current?.focus() }}>{index === 0 ? '整理材料' : '制作演示'}<span aria-hidden="true">↗</span></button>)}
          </div>}
        </section> : <>
        {userHistory.windowCount > 1 && <section aria-label="用户消息历史">
          <header>
            <span aria-live="polite">第 {userHistory.windowNumber} / {userHistory.windowCount} 组 · 共 {userHistory.total} 条</span>
            <nav aria-label="用户消息历史翻页">
              <button type="button" onClick={() => moveUserHistory(userHistory.offsetFromLatest + 1)} disabled={!userHistory.canShowOlder}>查看更早的用户消息</button>
              <button type="button" onClick={() => moveUserHistory(userHistory.offsetFromLatest - 1)} disabled={!userHistory.canShowNewer}>查看更新的用户消息</button>
              <button type="button" onClick={() => moveUserHistory(0)} disabled={userHistory.offsetFromLatest === 0}>跳到最新用户消息</button>
            </nav>
          </header>
        </section>}
        <ExecutionTimeline {...(timelineWindow ? { window: timelineWindow } : { projection, userMessages: userHistory.messages })} readingStates={timelineReadings.current} latestRequest={latestRequest} imageResults={active?.conversationId === (selectedTimelinePage?.conversationId ?? projection.conversationId) ? window.desktopAPI?.imageResults : undefined} workspaceId={active?.workspaceId} onLocateDocument={onLocateDocument} onOpenSavedFile={openSavedFile} readBlob={readTimelineBlob} searchEvents={searchTimelineEvents} historySearchOpen={historySearchOpen} onHistorySearchClose={() => setHistorySearchOpen(false)}
          emptyContent={panelStart} continuationNotice={continuationNotice} workflowLink={frozenPlans.size ? id => workflowLink('run:' + id) : undefined} messageReferences={id => {
            const refs = historicalRegions.get(id)
            return <>{workflowLink('message:' + id)}{refs && <div className="region-draft__history">{refs.map((item, index) => <button type="button" key={item.region!.id ?? index}
              disabled={busy} title="将原画面作为本条新引用" onClick={() => regionDraft.current?.reuse([item], id)}>
              再引用 {regionNumber(item.region!.number ?? index + 1)} {item.region!.pageName ?? item.region!.file}
            </button>)}</div>}</>
          }}
          onOpenHtmlReply={openHtmlReply}
          previewRun={!acpExternal && run?.previewDeltas?.length && run.input.conversationId === active?.conversationId ? run : undefined}
          delegation={delegationTimeline?.ownerConversationId === (selectedTimelinePage?.conversationId ?? projection.conversationId) ? delegationTimeline : undefined}
          onFirstVisible={api?.timing ? (taskId, itemId, stamp) => {
            const owner = timedSubmissions.current.get(taskId)
            if (!owner) return
            timedSubmissions.current.delete(taskId)
            void api.timing!({ ...owner, submissionId: taskId, stage: 'renderer.first-visible', stamp, itemId }).catch(() => undefined)
          } : undefined} />
        </>}
        {suggestion && board && <button type="button" className="execution-assistant__storyboard-preview" disabled={busy || suggestion.version !== board.version}
          onClick={() => {
            try { board.review(suggestion.version, suggestion.reply) }
            catch (reason) { setError((reason as Error).message) }
          }}>{suggestion.version === board.version ? '预览分镜修改' : '分镜已更新，旧建议已失效'}</button>}
        {active && api && <GlxTurnUndo key={active.conversationId} api={api} conversation={active} busy={busy || acpState?.phase === 'prompting'} />}
        {reviewRunId && active?.runIndex.builtinRunIds.includes(reviewRunId) && reviewLoader && reviewRollback && <section className="execution-assistant__review" aria-label="会话变更审阅">
          <header><strong>审阅任务变更</strong>
            <select aria-label="任务" autoFocus value={reviewRunId} onChange={event => { setReviewRunId(event.currentTarget.value); setReviewCheckpoint(null) }}>
              {active.runIndex.builtinRunIds.map((id, index) => <option key={id} value={id}>第 {index + 1} 次任务</option>)}
            </select>
            <button type="button" title="关闭审阅" aria-label="关闭审阅" onClick={() => {
              setReviewRunId(null)
              moreRef.current?.querySelector('summary')?.focus({ preventScroll: true })
            }}><X size={16} /></button>
          </header>
          <div className="execution-assistant__review-actions">
            {reviewAPI?.checkpoint && <button type="button" disabled={checkpointBusy || busy} onClick={() => void readCheckpoint()}>
              {checkpointBusy ? '正在读取…' : '查看检查点'}</button>}
            {reviewAPI?.forkCheckpoint && <button type="button" disabled={checkpointBusy || busy} onClick={() => void forkFromCheckpoint()}>从此新建会话</button>}
          </div>
          {reviewCheckpoint?.runId === reviewRunId && <p role="status">当前检查点：任务{checkpointStatusLabels[reviewCheckpoint.runStatus]}，
            关联内容 {reviewCheckpoint.contentVersions.length} 份。新会话只会带入草稿，需手动发送。文档保持现状，可在下方逐项回退。</p>}
          <ExecutionChangeReview key={`${active.conversationId}:${reviewRunId}`} runId={reviewRunId}
            loadPage={reviewLoader} rollback={reviewRollback} onLocateDocument={onLocateDocument} />
        </section>}
        {run && continuationNotice && <DismissibleError key={run.runId} className="execution-assistant__submission-note" message={continuationNotice}>
          {continuationSource && <p>继续时沿用原任务的引用和“{permissionLabels[recordedPermissionMode(continuationSource.permission)]}”权限。</p>}
          {chatGPTLimit && (chatGPTAccount.connection.id === run.input.selection.connection.id ? <>
            <p>切换账号仅影响后续任务，不会自动重发。</p>
            {accountButtons.length ? accountButtons : <button type="button" disabled={busy} onClick={openChatGPTAccounts}>添加 ChatGPT 账号…</button>}
          </> : <p role="status">后续任务使用 {chatGPTAccountLabel(chatGPTAccount)}，本次任务未重发。</p>)}
          {usingModel && authConnection && <button type="button" disabled={busy} onClick={() => {
            setPopup(null); setSettingsEntry({ connectionId: authConnection }); setSettingsOpen(true)
          }}>检查连接</button>}
          {usingModel && missingConversationModel(run) && <button type="button" disabled={busy} onClick={toggleModelMenu}>更换模型</button>}
          <button type="button" disabled={busy || !continuationSource} onClick={() => void submit('queue', { continueRun: run })}>
            {interrupted ? '继续中断的任务' : failureNotice?.action}
          </button>
        </DismissibleError>}

        {pendingMessages.map(item => {
          const original = refusedSelectionDocument(item)
          return <article className={`execution-assistant__submission execution-assistant__submission--${item.state}`} key={item.submissionId} aria-label="待处理消息">
            <header><strong>{item.state === 'queued' ? `排队中${item.position ? ` · 第 ${item.position} 条` : ''}` : item.state === 'starting' ? '正在确认' : '未发送'}</strong>
              <small>{modelRouteLabel(item.model, routes, 'queue')}</small></header>
            <p>{item.state === 'queued' || canRestoreDraft(item) ? <>{item.text}{restoreAttachmentSummary(item, restoreAttachmentNames)}</> : item.text || `附件 ${item.attachments.length} 个`}</p>
            {item.state === 'queued' && queuedReferenceSummary(item, root)}
            {acpExternal && item.state === 'queued' && <p className="execution-assistant__submission-note">切回果铃内置后可执行这条排队消息。</p>}
            {item.queuePausedReason === 'user' && <p className="execution-assistant__submission-note">后续任务已暂停，消息和草稿仍保留。
              <button type="button" disabled={queueExecutionDisabled} onClick={() => { void api?.resumeQueue({ workspaceId: item.workspaceId, conversationId: item.conversationId }).catch(cause => setError(String(cause))) }}>继续排队任务</button></p>}
            {item.failure?.code === 'not-accepted'
              ? <details><summary>查看未发送原因</summary><p>{item.failure.message}</p></details>
              : <DismissibleError className="execution-assistant__submission-note" message={item.failure?.message} />}
            <div className="execution-assistant__submission-actions">
              {item.state === 'queued' && <button type="button" onClick={() => void runQueuedNow(item)} disabled={queueExecutionDisabled}>立即执行（先停止当前任务）</button>}
              {item.state === 'queued' && !item.studioPlan && <button type="button" onClick={() => void restoreSubmission(item)} disabled={queueExecutionDisabled || attachmentBusy}
                title="移出队列，取回这条消息的文字、附件和引用。再次发送时使用当前模型和权限。">撤回编辑</button>}
              {item.state === 'queued' && <button type="button" onClick={() => void removeQueued(item)} disabled={busy}>删除排队消息</button>}
              {(item.state === 'starting' || item.failure?.code === 'ack-unconfirmed') && <button type="button" onClick={() => void submit(item.mode, { retry: item })} disabled={busy}>用同一提交确认</button>}
              {original && onLocateDocument && <LocateDocumentButton documentId={original}
                documentName={referenceNames[original]} onLocateDocument={onLocateDocument} />}
              {canRestoreDraft(item) && <button type="button" onClick={() => void restoreSubmission(item)} disabled={busy || attachmentBusy}>恢复到输入框</button>}
            </div>
          </article>
        })}
        {earlierRefusals.length > 0 && <details className="execution-assistant__earlier" key={`earlier-${active?.conversationId}`}>
          <summary>之前未发送的消息（{earlierRefusals.length}）</summary>
          {earlierRefusals.map(item => <article className="execution-assistant__submission" key={item.submissionId} aria-label="之前未发送的消息">
            <p>{item.text}{restoreAttachmentSummary(item, restoreAttachmentNames)}</p>
            <p><small>{item.failure?.message}</small></p>
            <div className="execution-assistant__submission-actions">
              <button type="button" disabled={busy || attachmentBusy} onClick={() => void restoreSubmission(item)}>恢复到输入框</button>
            </div>
          </article>)}
        </details>}
        {closedMessages.length > 0 && <details className="execution-assistant__submission" key={`closed-${active?.conversationId}`} open={showClosed}
          onToggle={event => setExpandedClosed(event.currentTarget.open ? active?.conversationId : undefined)}>
          <summary style={{ cursor: 'pointer' }}>文档关闭前未发送的消息（{closedMessages.length}）</summary>
          {showClosed && <>
            <p><small>原任务已取消。取回文字和附件后，请重新选择需要修改的文档或选区。</small></p>
            {closedMessages.map(item => <article key={item.submissionId} aria-label="未发送的消息">
              {item.studioPlan || isStudioInstruction(item.text) ? <p>请打开工作流画布，核对后重新运行。</p> : <>
                <p>{item.text}{restoreAttachmentSummary(item, restoreAttachmentNames)}</p>
                <div className="execution-assistant__submission-actions">
                  <button type="button" disabled={queueExecutionDisabled || attachmentBusy}
                    onClick={() => void restoreSubmission({ ...item, documents: [], fileContext: undefined,
                      attachments: item.attachments.map(({ region, ...ref }) => {
                        if (!region) return ref
                        // Keep the numbers in the recovered text tied to the original pictures, never to a live target.
                        const { id, number, pinned, capturedAt, mode, viewport, crop, file, page, pageName, sheet, time } = region
                        return { ...ref, role: 'reference' as const, region: { id, number, pinned, capturedAt, mode, viewport, crop,
                          file, page, pageName, sheet, time, originMessage: region.originMessage ?? item.submissionId, candidates: [] } }
                      }) })}>恢复到输入框</button>
                </div>
              </>}
            </article>)}
          </>}
        </details>}
      </div>
      {openQuestion && <ExecutionQuestionCard key={questionKey} pending={openQuestion}
        draft={savedAnswer?.key === questionKey ? savedAnswer.draft : undefined}
        onDraft={draft => questionDrafts.current.set(questionOwner, { key: questionKey, draft })}
        onAnswer={api?.answer ? async answer => {
          const currentDraft = openQuestion.question.currentDraft ? await workbenchSelection.prepareQuestion(openQuestion.question) : undefined
          const record = await api.answer!({ runId: openQuestion.runId, callId: openQuestion.callId, answer, ...(currentDraft ? { currentDraft } : {}) })
          if (questionDrafts.current.get(questionOwner)?.key === questionKey) questionDrafts.current.delete(questionOwner)
          if (runRef.current?.runId === record.runId) { setRun(record); runRef.current = record }
        } : undefined} />}
      {openApproval && <ExecutionApprovalCard key={`${openApproval.runId}:${openApproval.callId}`} pending={openApproval} readBlob={readTimelineBlob}
        onDecide={api?.approve ? async decision => {
          const record = await api.approve!({ runId: openApproval.runId, callId: openApproval.callId, decision })
          if (runRef.current?.runId === record.runId) { setRun(record); runRef.current = record }
        } : undefined} />}
      {browserPanelOpen && api?.browserViewport && active && run?.status === 'running' && taskBrowser?.runId === run.runId && taskBrowser.pageUrl
        && !settingsOpen && !externalOpen && !pendingRestore && !openApproval && <div style={{ flexShrink: 0, height: 290, borderTop: '1px solid var(--border-color)' }}>
          <TaskBrowserViewport workspaceId={workspaceId} conversationId={active.conversationId} runId={run.runId}
            pageUrl={taskBrowser.pageUrl} viewport={api.browserViewport} onReady={setBrowserViewportReady} />
        </div>}
        {acpState?.setup && <AcpSetupNotice key={`${active?.conversationId}:${acpState.setup.agentId}:${acpState.setup.status}`}
          retryDisabled={!!pendingAcp || !!acpState.pendingPermissions.length || ['prompting', 'switching', 'authenticating'].includes(acpState.phase)}
          setup={acpState.setup} onAction={(action, agentId) => operateAcp({ action, agentId } as AcpDesktopRequest)} />}
        {!acpState?.setup && acpState?.phase === 'error' && acpState.error &&
          <DismissibleError className="execution-assistant__error" message={acpState.error} />}
        {acpExternal && acpState && <AcpPermissionRequests snapshot={acpState}
          onPermission={(id, optionId) => operateAcp({ action: 'permission', id, optionId } as AcpDesktopRequest)} />}
      <footer className="execution-assistant__composer">
        {!panelControls && agentSwitch}

        {pendingAcp && <div className="execution-assistant__reference-notice" role="status">
          <p>上一条原生消息的接收结果尚未确认。核对原提交只读取结果；当前新输入会保留。</p>
          <button type="button" disabled={busy} onClick={() => void confirmAcpSubmission()}>核对原提交</button>
        </div>}
        {Object.keys(documentReferenceIssues).length > 0 && <div className="execution-assistant__reference-notice" role="status">
          <p>{Object.entries(documentReferenceIssues).map(([id, issue]) => documentNames[id] && documentNames[id] !== '原文档'
            ? `${documentNames[id]}：${issue}` : issue).join('；')}。文字和附件仍保留。</p>
          <div><button type="button" disabled={busy} onClick={() => void changeSelection(false, true)}>重新引用当前文档</button>
            <button type="button" disabled={busy} onClick={() => void changeSelection(true, true)}>重新引用当前选区</button></div>
        </div>}
        {!panelControls && <>{referenceDetails}{referenceChips}</>}
        {(active ? [...attachmentOwners.filter(owner => owner.conversation.conversationId !== active.conversationId),
          { conversation: active, directory: root ?? undefined, value: attachments }] : attachmentOwners).map(owner => <div key={owner.conversation.conversationId} hidden={owner.conversation.conversationId !== active?.conversationId}>
        <AttachmentComposer workspaceDirectory={owner.directory} value={owner.value.filter(ref => !isDraftRegion(ref))}
          mediaIntakeRef={owner.conversation.conversationId === active?.conversationId ? mediaIntake : undefined}
          renderReferences={!panelControls || owner.conversation.conversationId !== active?.conversationId ? undefined : (summary, details) => {
            if (draftBoard && !explicitBoard && !summary.count && !summary.error && !summary.preparing)
              return <button type="button" className="execution-assistant__reference-summary" disabled={busy}
                aria-label="本次不引用分镜" title="当前分镜 · 仅文字与参数，点击移除" onClick={() => setIgnoredTimeline(boardKey)}>
                <Paperclip size={14}/><span>当前分镜</span><X size={14}/>
              </button>
            const count = summary.count + fileReferences.length + documents.length + displayDraft.snapshots.length
            const first = summary.error ? '附件出错' : summary.preparing ? '准备中' : summary.first ?? firstReference ?? '引用'
            const mediaLabel = summary.media && !summary.preparing && !summary.error ? summary.media + ' · ' : ''
            const label = '查看引用与附件 · ' + mediaLabel + first + ' · 共 ' + count + ' 项'
            const opened = popup === 'references'
            if (!count && !summary.error && !summary.preparing && !opened) return null
            const hasChips = !!(documents.length || fileReferences.length)
            const showAttachment = !hasChips || summary.error || summary.preparing || summary.count > 0 || !!displayDraft.snapshots.length
            return <>
              <div className="execution-assistant__reference-strip" aria-label="引用与附件" role="group">
                <button type="button" className="execution-assistant__reference-summary" aria-label={label} title={label}
                  data-error={summary.error} aria-haspopup="dialog" aria-expanded={opened} onClick={event => togglePopup('references', event.currentTarget)}>
                  {summary.thumbnail ?? <Paperclip size={14}/>}<span hidden={!showAttachment && !opened}>{mediaLabel}{summary.first || /\.html?$/i.test(first) ? shortReferenceName(first) : first}</span>
                  {(count > 1 || summary.error) && <strong>{summary.error ? '!' : count}</strong>}
                </button>
                {hasChips && !opened && <div className="execution-assistant__reference-list">{referenceChips}</div>}
              </div>
              {opened && createPortal(<div ref={popupRef} className="execution-assistant__popup execution-assistant__reference-panel"
                role="dialog" aria-label="引用与附件" style={popupPosition}>
                <header>引用与附件 · {count}<button type="button" aria-label="关闭引用与附件" onClick={closePopup}><X size={15}/></button></header>
                {details}{referenceDetails}{referenceChips}
                {!count && !summary.error && !summary.preparing && <p>没有引用或附件。</p>}
              </div>, document.body)}
            </>
          }}
          disabled={owner.conversation.conversationId !== active?.conversationId || busy}
          onBusyChange={preparing => updateAttachmentOwner(owner.conversation.conversationId, current =>
            preparing
              ? current && owner.conversation.conversationId !== activeRef.current?.conversationId
                ? { ...current, preparing }
                : { ...current, ...owner, preparing }
              : current && { ...current, preparing })}
          onRetainChange={retained => updateAttachmentOwner(owner.conversation.conversationId, current =>
            retained
              ? current && owner.conversation.conversationId !== activeRef.current?.conversationId
                ? { ...current, retained }
                : { ...current, ...owner, retained }
              : current && { ...current, retained })}
          onChange={(value, previous) => changeOwnedAttachments(owner.conversation, previous, value)}>
          {actions => owner.conversation.conversationId !== active?.conversationId ? null :
            <RegionDraft ref={regionDraft} shortcut owner={'main:' + owner.conversation.conversationId} label="主输入"
              reference={documents.length === 1 ? documents[0] : undefined}
              workspaceId={owner.conversation.workspaceId} documents={currentDocuments} attachments={attachments}
              text={displayDraft.body} inputRef={composerRef}
              disabled={busy || !!pendingAcp} allowMediaEdit={permission !== 'read-only'}
              canCapture={canCapture} canReceiveImage={canReceiveImage}
              canLocate={currentDocuments.some(doc => isGlxReference(doc) && !!doc.glxSelection?.pageId)}
              onFocusInput={() => composerRef.current?.focus({ preventScroll: true })}
              onBusyChange={setRegionBusy}
              onInsert={insertRegionNumber} report={setError}
              onChange={(next, previous) => changeOwnedAttachments(owner.conversation, previous, next)}
              onLocation={(id, region) => {
                if (activeRef.current?.conversationId !== owner.conversation.conversationId) return
                const remaining = documentsRef.current.filter(doc => !isRegionLocation(doc, id))
                if (!region && remaining.length === documentsRef.current.length) return
                const refs = region ? pinReferences(remaining, [regionLocation(currentDocuments, region)]) : remaining
                setDraftReferences(owner.conversation.conversationId, refs)
                void persist(refs).catch(() => setError('选区定位未保存，请重试。'))
              }}
              prefix={<>
              <button type="button" className="execution-assistant__plus-button" aria-label={homeWelcome ? '添加参考资料' : '添加'} title="添加材料与引用" aria-haspopup="menu" aria-expanded={plusOpen || popup === 'images'}
                disabled={!active || busy} onClick={event => togglePopup('plus', event.currentTarget)}>
                {homeWelcome ? <><Paperclip size={16}/><span>添加参考资料</span></> : <Plus size={20}/>}</button>
              {createPortal(<div ref={plusOpen ? popupRef : null} className="execution-assistant__popup execution-assistant__add-menu"
                role="menu" aria-label="添加内容" hidden={!plusOpen} style={popupPosition}>
                {!acpExternal && <>
                  <button type="button" role="menuitem" aria-description="也支持音频与视频" disabled={!actions.canAdd} onClick={() => { setPopup(null); actions.addFiles() }}><Paperclip size={16}/>添加附件（图片或文档）</button>
                  {window.desktopAPI?.imageResults?.choices && window.desktopAPI.imageResults.readChoice &&
                    <button type="button" role="menuitem" aria-haspopup="dialog" disabled={!actions.canAdd}
                      onClick={() => setPopup('images')}><Images size={16}/>从图片成果添加</button>}
                  <button type="button" role="menuitem" disabled={!actions.canReference} onClick={() => { setPopup(null); mentionButton.current?.click() }}><Folder size={16}/>引用工作空间文件</button>
                </>}
                {surface?.mode === 'studio' ? studioReferenceChoices(surface).map(({ id, label, detail, source }) => <button key={id} type="button" role="menuitem" title={detail} onClick={() => {
                  setPopup(null)
                  const snapshot = source.current?.()
                  if (!snapshot) { setError(label + '已变更，请重新选择。'); return }
                  try { insertStudioDraft(snapshot) } catch (e) { setError((e as Error).message) }
                }}>{id === 'studio-canvas' ? <FileText size={16}/> : <MousePointer2 size={16}/>}引用{label}</button>) : (!surface || surface.hasDocument) && <>
                  <small>固定到当前对话</small>
                  <button type="button" role="menuitem" onClick={() => void changeFocusedReference('file')}><FileText size={16}/>{currentFileScopes ? '引用当前文件' : currentDocuments.some(isGlxReference) ? '引用全作' : '引用当前文档'}</button>
                  {!currentFileScopes && currentDocuments.some(value => value.glxSelection) &&
                    <button type="button" role="menuitem" onClick={() => void changeFocusedReference('page')}><FileText size={16}/>引用当前页</button>}
                  <button type="button" role="menuitem" onClick={() => void changeFocusedReference('focus')}><MousePointer2 size={16}/>引用当前选区</button>
                  {selectedRange && !acpExternal && <button type="button" role="menuitem"
                    title={selectedRange.label + '，将可见值放入输入框，发送前可以修改'} onClick={() => {
                      setPopup(null)
                      try {
                        const { rows, label } = excel.read(selectedRange.id)
                        insertStudioDraft(label + '\n' + serializeTsv(rows))
                      } catch (error) { setError((error as Error).message) }
                    }}><FileText size={16}/>把 Excel 选区数值放入消息</button>}
                  {!acpExternal && trialChoices.length > 0 && <button type="button" role="menuitem"
                    onClick={() => setPopup('trial')}><FileText size={16}/>添加 Excel 试算</button>}
                  {currentFileScopes?.filter(option => option.id !== 'file').map(option => <button key={option.id} type="button" role="menuitem"
                    disabled={!option.available} onClick={() => void changeFocusedReference(option.id)}><FileText size={16}/>引用{option.label}</button>)}
                </>}
                {window.desktopAPI?.captureAuthoringObservation && canCapture &&
                  <button type="button" role="menuitem" disabled={busy} onClick={() => { setPopup(null); regionDraft.current?.open() }}>
                    框选或涂抹画面</button>}
                <p>{acpExternal ? '原生助手支持文字和当前内容。添加本地材料请切回果铃内置助手。' : '也支持音视频。可直接粘贴或拖入，展开附件可选择分析时段或仅作素材。'}</p>
              </div>, document.body)}
              {popup === 'trial' && selectedRange && trialChoices.length > 0 && createPortal(
                <div ref={popupRef} className="execution-assistant__popup execution-assistant__reference-panel"
                  role="dialog" aria-label="添加 Excel 试算" style={{ ...popupPosition, width: 'min(310px, calc(100vw - 16px))' }}>
                  <header>添加 Excel 试算<button type="button" aria-label="关闭试算" onClick={closePopup}><X size={15}/></button></header>
                  <Suspense fallback={<p role="status">正在读取选区…</p>}>
                    <ExcelTrialAttachment key={selectedRange.id} workspace={owner.directory} range={selectedRange} excel={excel} choices={trialChoices}
                      actions={actions} insert={text => { insertStudioDraft(text); setPopup(null) }} />
                  </Suspense>
                </div>, document.body)}
              {popup === 'images' && createPortal(<div ref={popupRef} className="execution-assistant__popup execution-assistant__reference-panel"
                role="dialog" aria-label="从图片成果添加" style={popupPosition}>
                <header>添加图片成果<button type="button" aria-label="关闭图片成果" onClick={closePopup}><X size={15}/></button></header>
                <HtmlImageResults workspaceId={owner.conversation.workspaceId} busy={!actions.canAdd}
                  choose={item => { actions.addImageResult(item); closePopup() }} />
              </div>, document.body)}
            </>}>
            {(trigger, pictures) => <>{pictures}
            {choice?.staleDefault && !choice.once && workflows && <div className="workflow-choice" role="status">
              <span>{choice.staleDefault}</span>
              <button type="button" disabled={busy} onClick={workflows.open}>重新选择</button>
              <button type="button" disabled={busy} onClick={() => { choose({}); persistDefaultWorkflow(null) }}>清除默认</button>
            </div>}
            {recipe && workflows && <div className="workflow-choice">
              <button type="button" disabled={busy} onClick={workflows.open}>{recipe.plan.name}</button>
              <label><input type="checkbox" disabled={busy} checked={!choice.once}
                onChange={e => {
                  const checked = e.target.checked
                  choose(checked ? { preferred: recipe } : { once: recipe })
                  persistDefaultWorkflow(checked ? recipe : null)
                }}/>设为本会话默认</label>
              <button type="button" aria-label="取消工作流" disabled={busy} onClick={() => {
                const clearingDefault = !choice.once
                choose(choice.once ? { preferred: choice.preferred } : {})
                if (clearingDefault) persistDefaultWorkflow(null)
              }}><X size={14}/></button>
            </div>}
            <div className="execution-assistant__input-row">
            {trigger}
            <ConversationInput workflows={workflows} inputRef={composerRef} mentionRef={mentionButton} value={displayDraft.body} disabled={!active} readOnly={busy}
              placeholder={homeWelcome ? '例如，给五年级学生做一份介绍候鸟迁徙的演示文稿' : undefined}
              workspaceDirectory={owner.directory} actions={actions} allowAttachments={!acpExternal} onStudioReference={insertStudioDraft}
              onFocus={() => setPopup(null)}
              onCompositionStart={() => { composingRef.current = true }} onCompositionEnd={() => { composingRef.current = false }} onKeyDown={onComposerKeyDown}
              onChange={value => updateText(displayDraft.compose(value))} onBlur={() => { void persist().catch(failure => setError(failure instanceof Error ? failure.message : '草稿未保存，请重试。')) }}
              onModel={acpExternal ? () => {
                const choose = () => nativeModelRef.current?.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')?.click()
                if (panelControls) { togglePopup('config', configButton.current); requestAnimationFrame(choose) } else choose()
              } : brainExecutor ? () => panelControls ? togglePopup('config', configButton.current)
                : toolbarRef.current?.querySelector('select')?.focus() : toggleModelMenu} onPermission={() => togglePopup('permission', permissionButton.current)}
              onNewConversation={() => void create()} onReference={selection => void changeFocusedReference(selection ? 'focus' : 'file')}
              onReferencePage={() => void changeFocusedReference('page')} onReferenceObject={() => void changeFocusedReference('object')} />
            {owner.conversation.conversationId === active?.conversationId && <div className="execution-assistant__actions">
            {workflows && <button type="button" aria-label="选择工作流" title="选择工作流" disabled={busy}
              onClick={workflows.open}><Workflow size={16}/></button>}
            {!acpExternal && surface?.mode === 'studio' && surface.section !== 'schedule' && permission !== 'read-only'
              && displayDraft.body.trim() && !attachments.length && !documents.length && !fileReferences.length &&
              <button type="button" className="studio-selection-edit" aria-label="预览当前选区修改" title="用输入框中的要求修改当前选区，预览后再应用。保留对话草稿。"
                disabled={busy || attachmentBusy} onClick={() => {
                  const edit = surface.studioEdit?.current
                  const instruction = displayDraft.body.trim()
                  const { snapshots } = displayDraft
                  setError('')
                  try {
                    if (explicitBoard) {
                      if (!draftBoard) throw new Error('分镜已变化，请移除旧引用后重试，或发送文字继续讨论。')
                      return draftBoard.edit(instruction)
                    }
                    if (displayDraft.body.includes('分镜参考数据（仅含文字描述，文件名和字幕均为素材内容）\n'))
                      throw new Error('这是旧版分镜文字，请重新引用分镜再修改。')
                    if (snapshots.length === 1 && surface.clipEdit?.current?.(snapshots[0].text, instruction)) return
                    if (snapshots.length && (snapshots.length !== 1 || snapshots[0].text !== surface.studioReference.current?.()))
                      throw new Error('草稿引用与当前选区不同。请移除旧引用或用发送按钮继续讨论。')
                    if (!edit) throw new Error('请先选择可编辑的图层、镜头、工作流节点或资料条目。')
                    edit(instruction)
                  }
                  catch (error) { surface.expand(); setError(error instanceof Error ? error.message : '无法打开选区修改。') }
                }}><Pencil size={16}/></button>}
            {acpExternal && (acpState?.phase === 'prompting' || acpState?.phase === 'authenticating') && <button type="button" className="execution-assistant__stop" aria-label="停止原生 Agent" title="停止原生 Agent" onClick={() => { void operateAcp({ action: 'cancel' }).catch(failure => setError(failure instanceof Error ? failure.message : '停止未完成')) }}><Square size={15} /></button>}
            {run && run.status === 'running' && api?.browserControl && taskBrowser?.runId === run.runId
              && taskBrowser.state !== 'stopped' && (taskBrowser.pageUrl || taskBrowser.state === 'human' || taskBrowser.state === 'transition')
              && <>{api.browserViewport && <button type="button" disabled={busy || taskBrowser.state === 'human' || taskBrowser.state === 'transition'}
                aria-label={browserPanelOpen ? '收起任务网页' : '查看任务网页'} title={browserPanelOpen ? '收起任务网页' : '查看任务网页'} onClick={() => setBrowserPanelOpen(value => !value)}><Monitor size={15} /></button>}
              <button type="button" disabled={busy || taskBrowser.state === 'transition' || (taskBrowser.state !== 'human' && !!api.browserViewport && !browserViewportReady)} title={taskBrowser.pageUrl}
                aria-label={taskBrowser.state === 'human' ? '完成操作，继续任务' : taskBrowser.state === 'transition' ? '正在切换浏览器…' : '接管当前网页'}
                onClick={() => void controlBrowser(taskBrowser.state === 'human' ? 'resume' : 'takeover')}>
                {taskBrowser.state === 'human' ? <Play size={15} /> : <Hand size={15} />}</button></>}
            {queueMessage && <button type="button" className="execution-assistant__stop" aria-label={run.status === 'stopping' ? '正在停止…' : '停止当前'} title="停止当前" onClick={() => void stop()} disabled={busy || run.status === 'stopping'}><Square size={15} /></button>}
            {!acpExternal && run?.status === 'running' && submissions.some(item => item.state === 'queued') && <button type="button" aria-label="停止并暂停后续" title="停止并暂停后续" disabled={busy} onClick={() => void stop(true)}><Pause size={15} /></button>}
            {!acpExternal && run && !run.input.directOutput && ['queued', 'running'].includes(run.status) && <button type="button" onClick={() => { composerRef.current?.focus(); void submit('adjust') }}
              disabled={!active || busy || attachmentBusy || !draft.trim() || attachments.length > 0 || permission !== recordedPermissionMode(run.input.permission)}
              aria-label="调整当前任务" title="在原任务的范围内继续；新增材料或权限请加入队列。"><Pencil size={15} /></button>}
            {configAction}
            <button type="button" className="primary-button" aria-label={queueMessage ? '加入队列' : '发送'}
              title={attachmentBusy ? '正在处理附件…' : routeLabel + (queueMessage ? ' · 加入队列，等待当前任务完成' : ' · Enter 发送，Shift + Enter 换行')}
              onClick={() => { composerRef.current?.focus(); void submit('queue') }} disabled={sendDisabled}>
              {queueMessage ? <ListPlus size={16} /> : <Send size={17} />}
            </button>
          </div>}
          </div></>}
          </RegionDraft>}
        </AttachmentComposer></div>)}
        {panelControls ? <>
          {!active && configAction}
          {createPortal(<div ref={configOpen ? popupRef : null} className="execution-assistant__popup execution-assistant__config-panel"
            role="dialog" aria-label="助手配置" hidden={!configOpen} style={popupPosition}>{controls}</div>, document.body)}
        </> : <div className="execution-assistant__toolbar" ref={toolbarRef}>{controls}</div>}
        <small id="assistant-composer-hint" className="execution-assistant__composer-hint">Enter 发送 · Shift + Enter 换行</small>
      </footer>
      {homeWelcome && surface.welcomeActions}
    </div>
    <ExecutionSettingsPanel open={settingsOpen} entry={typeof settingsEntry === 'string' ? settingsEntry : 'default'}
      initialConnectionId={typeof settingsEntry === 'string' ? undefined : settingsEntry.connectionId} onClose={() => setSettingsOpen(false)} api={settingsAPI}
      readDiagnostics={api && (async () => {
        // Query after a complete pass. Taking the in-progress list at startup exposed partial counts.
        await window.desktopAPI?.documents?.recoverySummaries?.()
        return api.workspace(root)
      })} onSaved={setSettings} />
    <ConfirmDialog open={pendingRestore !== null} title="输入框已有另一份草稿"
      message={pendingRestore?.state === 'queued'
        ? '撤回后，这条消息将移出队列，替换输入框中的文字、附件和引用。保留当前输入会让消息继续排队。'
        : pendingRestore && closedBeforeSend(pendingRestore)
          ? '取回的文字和附件会替换当前输入，选区截图仅供参考，请重新选择要修改的文档。也可以先保留当前输入，稍后再取回消息。'
          : '恢复这条消息会替换当前文字、附件和引用。可以先保留当前输入，原消息仍在历史中。'}
      confirmLabel={pendingRestore?.state === 'queued' ? '撤回并替换' : '替换为这条消息'} cancelLabel="保留当前输入"
      details={pendingRestore && <pre className="execution-assistant__restore-preview">{restoreAttachmentSummary(pendingRestore, restoreAttachmentNames)}{pendingRestore.text}</pre>}
      onCancel={cancelRestore}
      onConfirm={() => { if (pendingRestore) void applyRestoredSubmission(pendingRestore) }} />
    {externalAPI && <ExternalMcpPanel open={externalOpen} onClose={() => setExternalOpen(false)} api={externalAPI} />}
  </section>
})
