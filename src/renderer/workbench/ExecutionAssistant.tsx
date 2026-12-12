import { focusPathKey, officeFocus } from './officeFocus'
import { captureFileContext, refreshFileContextVersions, fileFocusReference, fileReferenceIdentity, fileReferenceLabel, fileReferenceLocation, fileScopeOptions, type FileReferenceChoice } from './composerFileReferences'
import type { ExecutionFileReference } from '../../shared/workbench/fileContext'
import { AcpAgentSelector, AcpConfigurationPicker, AcpPermissionRequests, findAcpConfigurationControl } from '../components/AcpAgentSelector'
import type { AcpHostSnapshot } from '../../shared/workbench/acp'
import type { AcpDesktopRequest, AcpDesktopResult } from '../../shared/workbench/acpDesktop'
import { selectionReference, workbenchSelection, type ContextualEditRequest } from './SelectionContextController'
import { elementCards } from './elementCards/elementCardController'
import './selectionContext.css'
import { lazy, Suspense, forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Workflow, File, Folder, Plus, MoreHorizontal, Sparkles, Pin, PinOff, X, Send, Square, ListPlus, Pencil, Pause, Monitor, Hand, Play, Settings, ChevronDown } from 'lucide-react'
import { ConversationInput } from './ConversationInput'
import { dispatchRevealInExplorer } from './revealInExplorer'
import { useDismissableDetails } from '../ui/useDismissableDetails'
import { type ConversationRecord } from '../../shared/workbench/conversations'
import { parseExecutionCommand, type ExecutionRunRecord, type ExecutionContentOutput } from '../../shared/workbench/execution'
import { captureRendererTiming, disclosedExecutionSettings, executionSelectionTargetSchema, type ExecutionDesktopAPI, type ExecutionDocumentReference, type ExecutionSendInput, type ExecutionSubmissionMode, type ExecutionSubmissionRecord } from '../../shared/workbench/executionDesktop'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent, type ExecutionProjection } from '../../shared/workbench/executionEvents'
import type { ExecutionTimelineEntryPage, ExecutionTimelinePageRequest, ExecutionTimelineWindowControl } from '../../shared/workbench/executionTimelineWindow'
import type { InputAttachmentReference } from '../../shared/workbench/attachments'
import type { ExecutionConnectionView, ExecutionRoleSelection, ExecutionSettingsView } from '../../shared/workbench/executionSettings'
import type { DiscoveredModel, DiscoveredModels, DiscoveredReasoningEffort, ExecutionSettingsAPI } from '../../shared/workbench/executionSettingsDesktop'
import { readModelReasoningEffort, resolveModelReasoning, withModelReasoning, withoutManagedModelReasoning } from '../../shared/workbench/modelReasoning'
import { ModelThinkingBudgetControl } from './ModelThinkingBudgetControl'
import { ModelReferencePicker } from './ModelReferencePicker'
import { findModelKnowledgeReference, type ModelKnowledgeEntry } from '../../shared/workbench/modelKnowledge'
import { effectiveModelProtocol } from '../../shared/workbench/modelRouting'
import { modelCapabilitySelection } from '../../shared/workbench/modelCapabilities'
import type { ExternalMcpAPI } from '../../shared/workbench/external'
import { ExecutionSettingsPanel } from './ExecutionSettingsPanel'
import { ExternalMcpPanel } from './ExternalMcpPanel'
import { useExternalUiStateProvider } from './useExternalUiState'
import { ExecutionTimeline, type ExecutionTimelineProps, type ExecutionTimelineReadingState } from './ExecutionTimeline'
import { createExecutionDelegationInteraction, type ExecutionDelegationInteraction, type ExecutionDelegationTimeline } from './ExecutionDelegationChildren'
import { ExecutionChangeReview, type ExecutionChangeReviewProps } from './ExecutionChangeReview'
import type { UserCheckpointIndex } from '../../shared/workbench/executionReview'
import { ExecutionQuestionCard } from './ExecutionQuestionCard'
import { ExecutionApprovalCard } from './ExecutionApprovalCard'
import { pendingApproval, pendingQuestion } from './executionTimelineModel'
import { DEFAULT_PERMISSION_MODE, recordedPermissionMode, executionPermissionModes, permissionDescriptions, permissionLabels, permissionShortLabels, type ExecutionPermissionMode } from '../../shared/workbench/executionPermission'
import { VisualRegionButton } from './regions/VisualRegionButton'
import { AttachmentComposer } from './attachments/AttachmentComposer'
import { attachmentDraftChange } from './attachments/attachmentDraftChange'
import { userMessageWindow } from './userMessageWindow'
import { isExecutionInputError } from '../../shared/workbench/executionInputMessages'
import './executionAssistant.css'
import { bodyStreamingLabel, bodyStreamingRecord, configuredBodyStreamingAlternatives } from '../../shared/workbench/bodyStreaming'
import { useWorkbenchSessionDock } from './WorkbenchSessionPortal'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { TaskBrowserViewport } from './browserEmbedded/TaskBrowserViewport'
import type { LessonMaterialTarget } from '../../shared/materialExtraction'
import type { LessonAuthoringMaterialSelection } from '../../shared/lessonAuthoring'
import { currentSave, saveFact } from '../../core/tools/modelToolResult'
import { documentReferenceLocation, documentScopeOptions, mergeAutomaticReferences, pinReferences, referenceIdentity, splitComposerReferences } from './composerReferences'
import { ReferenceFilename, ReferenceScopePicker } from './ReferenceScopePicker'

import { isStudioInstruction, studioInstruction, type StudioPlan } from '../../shared/workbench/studioPlan'
import { StudioClock, StudioSchedule } from './studio/StudioSchedule'
const WorkflowStudio = lazy(() => import('./studio/WorkflowStudio'))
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
  onLocateDocument?(documentId: string): void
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
const accountLabel = (entry: ExecutionSettingsView['connections'][number]) => {
  const id = entry.connection.accountId
  if (entry.connection.auth.kind !== 'oauth') return id
  if (id.includes('@')) return id
  const compact = id.replace(/[^a-zA-Z0-9]/g, '')
  return compact.length > 12 ? `ChatGPT 账号 · 尾号 ${compact.slice(-4)}` : `ChatGPT 账号 · ${id}`
}
const updateConversation = (list: ConversationRecord[], next: ConversationRecord) => list.map(value => value.conversationId === next.conversationId ? next : value)
const restoredDocuments = (conversation: ConversationRecord): ExecutionDocumentReference[] => conversation.frozenContextRefs.map(value => ({
  documentId: value.documentId, epoch: value.epoch, revision: value.revision,
  ...(value.selection?.length ? { selection: value.selection as ExecutionDocumentReference['selection'] } : {}),
  writable: (value.writeScope ?? []).flatMap<ExecutionDocumentReference['writable'][number]>(scope => {
    if (scope.kind === 'document') return [{ kind: 'document' as const }]
    const restored = executionSelectionTargetSchema.safeParse(scope)
    return restored.success ? [restored.data] : []
  }),
  referenceId: value.referenceId ?? value.contextRefId, pinned: value.pinned ?? true,
  ...(value.displayLabel ? { displayLabel: value.displayLabel } : {}),
}))
// Structural equality: Main returns schema-ordered keys while the composer builds its own
// order, so object keys are sorted; array order (documents, ranges) stays significant.
const canonicalJSON = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
const sameDocuments = (a: readonly ExecutionDocumentReference[], b: readonly ExecutionDocumentReference[]) => canonicalJSON(a) === canonicalJSON(b)
const sameExecutionReferences = (a: readonly ExecutionDocumentReference[], b: readonly ExecutionDocumentReference[]) => sameDocuments(
  a.map(({ referenceId: _id, pinned: _pin, displayLabel: _label, ...reference }) => reference),
  b.map(({ referenceId: _id, pinned: _pin, displayLabel: _label, ...reference }) => reference))
const sameAttachments = (a: readonly InputAttachmentReference[], b: readonly InputAttachmentReference[]) => canonicalJSON(a) === canonicalJSON(b)
const connectionFailure = (run: ExecutionRunRecord | null): string | null => {
  if (!run || !['failed', 'partial', 'interrupted'].includes(run.status)) return null
  const failure = run.requests.at(-1)?.failure
  if (!failure) return null
  const status = failure.httpStatus ? `（HTTP ${failure.httpStatus}）` : ''
  if (failure.code === 'context_length_exceeded') return '本次输入超过模型实际上下文窗口。已有成果保留，请缩小当前输入或调整必要材料后继续。'
  if (failure.kind === 'auth') return `模型连接认证失败${status}。请重新登录或检查密钥，连接恢复后可继续此任务。`
  if (failure.kind === 'quota') return `模型服务拒绝本次额度或付款${status}。请检查额度与计费设置，恢复后可继续此任务。`
  if (failure.kind === 'rate-limit') return `模型服务暂时限制请求${status}。请按连接提示稍后继续此任务。`
  if (failure.kind === 'transport' || failure.kind === 'timeout') return '模型连接中断，生成重试未能恢复。已有成果和工具回执保留，请检查网络后继续此任务。'
  if (failure.kind === 'server') return `模型服务异常${status}，本轮已中断。已有成果保留，服务恢复后可继续此任务。`
  if (failure.kind === 'protocol') return `模型服务返回了无法继续处理的响应${status}。已有成果保留，请检查连接配置后继续此任务。`
  return null
}
function createdCourseDocumentId(output: string): string | null {
  const result = JSON.parse(output)
  const data = result?.kind === 'read' ? result.data : null
  // The new-course receipt controls first display. Later file.open receipts keep a locate action.
  return data && data.writable === true && typeof data.target === 'string' && typeof data.documentId === 'string'
    && data.course && typeof data.course === 'object'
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
/** Owner 2026-09-24: the level decides writes at send time. A selection is also a writable target, so a local
 * edit can go straight to the selected words; an inline "edit here" keeps exactly its selection. Main re-checks. */
export function documentsForPermission(documents: readonly ExecutionDocumentReference[], permission: ExecutionPermissionMode): ExecutionDocumentReference[] {
  return documents.map(document => {
    if (permission === 'read-only') return { ...structuredClone(document), writable: [] }
    if (!document.writable.length || document.writable.some(scope => scope.kind !== 'document')) return structuredClone(document)
    return { ...structuredClone(document), writable: [{ kind: 'document' as const }, ...structuredClone(document.selection ?? [])] }
  })
}

function defaultExecutionAPI(): ExecutionDesktopAPI | undefined {
  return (window.desktopAPI as typeof window.desktopAPI & { execution?: ExecutionDesktopAPI }).execution
}

export const ExecutionAssistant = forwardRef<ExecutionAssistantHandle, ExecutionAssistantProps>(function ExecutionAssistant({ root, captureDocuments, captureMaterials, prepareSend, api: suppliedAPI, settingsAPI: suppliedSettingsAPI, externalAPI: suppliedExternalAPI, onLocateDocument }, ref) {
  const sessionDock = useWorkbenchSessionDock()
  const sessionScope = sessionDock.scope
  const selectionVersion = useSyncExternalStore(workbenchSelection.subscribe, workbenchSelection.readVersion)
  const fileFocusVersion = useSyncExternalStore(officeFocus.subscribe, officeFocus.readVersion)
  const api = suppliedAPI ?? defaultExecutionAPI()
  const timelineConsumerId = useId(), timelineGeneration = useRef(0)
  const settingsAPI = suppliedSettingsAPI ?? window.desktopAPI?.executionSettings
  const externalAPI = suppliedExternalAPI ?? window.desktopAPI?.externalMcp
  const [workspaceId, setWorkspaceId] = useState('')
  useExternalUiStateProvider(externalAPI, workspaceId, captureDocuments)
  const [conversations, setConversations] = useState<ConversationRecord[]>([])
  const [active, setActive] = useState<ConversationRecord | null>(null)
  const [acpState, setAcpState] = useState<AcpHostSnapshot | null>(null)
  const acpExternal = Boolean(acpState && acpState.selectedAgentId !== 'builtin')
  const nativeMode = acpExternal && acpState ? findAcpConfigurationControl(acpState, 'mode') : undefined
  const nativePermissionMode = acpState?.selectedAgentId === 'codex' || acpState?.selectedAgentId === 'claude'
  const nativeModeLabel = nativeMode?.type === 'select' ? nativeMode.options.find(option => option.value === nativeMode.currentValue)?.name ?? nativeMode.currentValue : undefined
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
    window.sessionStorage.setItem(key, JSON.stringify(value))
    pendingAcpSubmissions.current.set(key, value); refreshPendingAcp(version => version + 1)
  }
  const forgetPendingAcp = (value: PendingAcpSubmission) => {
    const key = pendingAcpKey(value)
    if (readPendingAcp(value)?.submissionId !== value.submissionId) return
    window.sessionStorage.removeItem(key); pendingAcpSubmissions.current.delete(key)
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
  const filePinsRef = useRef<ExecutionFileReference[]>([]), filePinsByConversation = useRef(new Map<string, ExecutionFileReference[]>())
  const [referenceTurn, setReferenceTurn] = useState(0)
  const removedFileAutomatic = useRef(new Set<string>())
  const [attachments, setAttachments] = useState<InputAttachmentReference[]>([])
  const [permission, setPermissionState] = useState<ExecutionPermissionMode>(DEFAULT_PERMISSION_MODE)
  const [permissionOpen, setPermissionOpen] = useState(false), [plusOpen, setPlusOpen] = useState(false)
  const [contextFrozen, setContextFrozen] = useState(false)
  const [projection, setProjection] = useState<ExecutionProjection>(() => emptyExecutionProjection(''))
  const [timelinePage, setTimelinePage] = useState<ExecutionTimelineEntryPage | null>(null)
  const timelinePageRef = useRef<ExecutionTimelineEntryPage | null>(null)
  const timelineReaders = useRef<Omit<ExecutionTimelineWindowControl, 'page' | 'busy'> | null>(null)
  const refreshTimeline = useRef<(() => void) | null>(null)
  const timelineContext = useRef('')
  const timelineReadings = useRef(new Map<string, ExecutionTimelineReadingState>())
  const [run, setRun] = useState<ExecutionRunRecord | null>(null)
  const [settings, setSettings] = useState<ExecutionSettingsView | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState<false | 'board' | 'design' | 'storyboard'>(false)
  useEffect(() => {
    const show = (event: Event) => {
      const section = (event as CustomEvent<unknown>).detail
      setStudioOpen(section === 'design' || section === 'storyboard' ? section : 'board')
    }
    window.addEventListener('guoling:open-studio', show)
    return () => window.removeEventListener('guoling:open-studio', show)
  }, [])
  const refreshScheduledConversations = () => {
    const ticket = generation.current
    void api?.conversations(workspaceId).then(records => {
      if (ticket === generation.current) setConversations(current => {
        const known = new Set(current.map(item => item.conversationId))
        return [...current, ...records.filter(item => !known.has(item.conversationId))]
      })
    }).catch(() => setError('定时任务会话列表暂未刷新。'))
  }
  const [settingsEntry, setSettingsEntry] = useState<'default' | 'chatgpt-oauth'>('default')
  const [externalOpen, setExternalOpen] = useState(false)
  const [historySearchOpen, setHistorySearchOpen] = useState(false)
  const [reviewRunId, setReviewRunId] = useState<string | null>(null)
  const [reviewCheckpoint, setReviewCheckpoint] = useState<UserCheckpointIndex | null>(null)
  const [checkpointBusy, setCheckpointBusy] = useState(false)
  const [forkAdvisory, setForkAdvisory] = useState<{ conversationId: string; remaining: string[] } | null>(null)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [effortMenuOpen, setEffortMenuOpen] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [favoriteError, setFavoriteError] = useState('')
  const [modelCatalogs, setModelCatalogs] = useState<Record<string, DiscoveredModels>>({})
  const [modelCatalogErrors, setModelCatalogErrors] = useState<Record<string, string>>({})
  const [modelKnowledge, setModelKnowledge] = useState<ModelKnowledgeEntry[]>([])
  const [knowledgeError, setKnowledgeError] = useState('')
  const catalogRequested = useRef(new Set<string>())
  const [modelMenuPosition, setModelMenuPosition] = useState({ left: 0, bottom: 0, width: 320 })
  const moreRef = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(moreRef)
  const plusRef = useRef<HTMLDivElement>(null), permissionRef = useRef<HTMLDivElement>(null), popupRef = useRef<HTMLDivElement>(null)
  const [popupPosition, setPopupPosition] = useState({ left: 8, bottom: 8 })
  const modelButtonRef = useRef<HTMLButtonElement>(null), modelSummaryId = useId()
  const effortButtonRef = useRef<HTMLButtonElement>(null), nativeModelRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const [submissions, setSubmissions] = useState<ExecutionSubmissionRecord[]>([])
  const [userHistoryOffsets, setUserHistoryOffsets] = useState<Record<string, number>>({})
  const userHistoryOffset = active ? userHistoryOffsets[active.conversationId] ?? 0 : 0
  const userHistoryOffsetRef = useRef(userHistoryOffset); userHistoryOffsetRef.current = userHistoryOffset
  const [latestRequest, setLatestRequest] = useState<ExecutionTimelineProps['latestRequest']>()
  const [sessionSearch, setSessionSearch] = useState('')
  const [sessionMenuId, setSessionMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [documentNames, setDocumentNames] = useState<Record<string, string>>({})
  const [documentReferenceDetails, setDocumentReferenceDetails] = useState<Record<string, { path?: string; location?: string }>>({})
  const [currentDocuments, setCurrentDocuments] = useState<ExecutionDocumentReference[]>([])
  const [documentReferenceIssues, setDocumentReferenceIssues] = useState<Record<string, string>>({})
  const [pendingRestore, setPendingRestore] = useState<ExecutionSubmissionRecord | null>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [recoveryIssues, setRecoveryIssues] = useState<string[]>([])
  const [taskBrowser, setTaskBrowser] = useState<({ runId: string } & BrowserControlState) | null>(null)
  const [browserPanelOpen, setBrowserPanelOpen] = useState(false)
  const [browserViewportReady, setBrowserViewportReady] = useState(false)
  const browserObservation = useRef(0)
  const [busy, setBusy] = useState(false), [attachmentBusy, setAttachmentBusy] = useState(false), [error, setError] = useState('')
  const generation = useRef(0), capturePromise = useRef<Promise<ExecutionDocumentReference[]> | null>(null)
  const fileOpenTicket = useRef(0)
  const locateDocumentRef = useRef(onLocateDocument); locateDocumentRef.current = onLocateDocument
  const observedCourseOpens = useRef(new Set<string>())
  const documentsByConversation = useRef(new Map<string, ExecutionDocumentReference[]>())
  const frozenByConversation = useRef(new Map<string, boolean>())
  const activeRef = useRef<ConversationRecord | null>(null), draftRef = useRef('')
  const timedSubmissions = useRef(new Map<string, { workspaceId: string; conversationId: string }>())
  const runRef = useRef<ExecutionRunRecord | null>(null)
  const documentsRef = useRef<ExecutionDocumentReference[]>([])
  const attachmentsRef = useRef<InputAttachmentReference[]>([])
  const [attachmentOwners, setAttachmentOwners] = useState<{ conversation: ConversationRecord; directory?: string; value: InputAttachmentReference[] }[]>([])
  const [attachmentBusyOwners, setAttachmentBusyOwners] = useState<ReadonlySet<string>>(new Set())
  const contextFrozenRef = useRef(false)
  const persistQueue = useRef<Promise<unknown>>(Promise.resolve())
  const submittingRef = useRef(false), composingRef = useRef(false)
  const referenceCapture = useRef(0), removedAutomatic = useRef(new Set<string>()), automaticFocus = useRef('')

  const captureFiles = () => captureFileContext(officeFocus.capture(), filePinsRef.current, removedFileAutomatic.current)
  const openFiles = officeFocus.capture()
  const currentFile = openFiles.find(file => file.active)
  const currentFileScopes = currentFile && !currentFile.documentId ? fileScopeOptions(currentFile.path, currentFile) : undefined
  const fileReferences = captureFileContext(openFiles, filePins, removedFileAutomatic.current).references
  const beginNextInput = () => { removedAutomatic.current.clear(); removedFileAutomatic.current.clear(); setReferenceTurn(value => value + 1) }
  const updateFilePins = (next: ExecutionFileReference[]) => {
    filePinsRef.current = next; setFilePins(next)
    const id = activeRef.current?.conversationId
    if (id) filePinsByConversation.current.set(id, next)
  }

  useEffect(() => { activeRef.current = active }, [active])
  useEffect(() => { runRef.current = run }, [run])
  useEffect(() => { setReviewRunId(null); setReviewCheckpoint(null) }, [active?.conversationId])
  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => { documentsRef.current = documents; workbenchSelection.setPinned(documents) }, [documents])
  useEffect(() => () => workbenchSelection.setPinned([]), [])
  useEffect(() => { attachmentsRef.current = attachments }, [attachments])
  useEffect(() => {
    if (!active) return
    setAttachmentOwners(owners => owners.some(owner => owner.conversation.conversationId === active.conversationId)
      ? owners.map(owner => owner.conversation.conversationId === active.conversationId ? { conversation: active, directory: root ?? undefined, value: attachments } : owner)
      : [...owners, { conversation: active, directory: root ?? undefined, value: attachments }])
    setAttachmentBusy(attachmentBusyOwners.has(active.conversationId))
  }, [active, attachments, root, attachmentBusyOwners])
  useEffect(() => {
    if (!modelMenuOpen && !effortMenuOpen) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node
      if (!modelButtonRef.current?.contains(target) && !effortButtonRef.current?.contains(target) && !modelMenuRef.current?.contains(target)) { setModelMenuOpen(false); setEffortMenuOpen(false) }
    }
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setModelMenuOpen(false); setEffortMenuOpen(false); (effortMenuOpen ? effortButtonRef : modelButtonRef).current?.focus() } }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape) }
  }, [modelMenuOpen, effortMenuOpen])
  useEffect(() => {
    if (!plusOpen && !permissionOpen) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node
      if (!plusRef.current?.contains(target)) setPlusOpen(false)
      if (!permissionRef.current?.contains(target)) setPermissionOpen(false)
    }
    const close = () => { setPlusOpen(false); setPermissionOpen(false) }
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); const trigger = plusOpen ? plusRef.current?.querySelector<HTMLButtonElement>('button') : permissionRef.current?.querySelector<HTMLButtonElement>('button'); close(); trigger?.focus() } }
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape); window.addEventListener('resize', close)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); window.removeEventListener('resize', close) }
  }, [plusOpen, permissionOpen])
  useLayoutEffect(() => {
    if (plusOpen || permissionOpen) popupRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [plusOpen, permissionOpen])
  useLayoutEffect(() => {
    if (modelMenuOpen || effortMenuOpen) modelMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [modelMenuOpen, effortMenuOpen])
  // The composer scrolls, so its popups are fixed above their button; keep an open popup inside the window.
  useLayoutEffect(() => {
    const node = popupRef.current
    if (!node) return
    const left = Math.max(8, Math.min(popupPosition.left, window.innerWidth - node.offsetWidth - 8))
    if (left !== popupPosition.left) setPopupPosition(value => ({ ...value, left }))
  }, [plusOpen, permissionOpen, popupPosition.left])
  const togglePopup = (kind: 'plus' | 'permission', anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect()
    setPopupPosition({ left: rect.left, bottom: Math.max(8, window.innerHeight - rect.top + 6) })
    setModelMenuOpen(false); setEffortMenuOpen(false)
    setPlusOpen(value => kind === 'plus' && !value); setPermissionOpen(value => kind === 'permission' && !value)
  }
  const toggleModelMenu = () => {
    setEffortMenuOpen(false)
    setPlusOpen(false); setPermissionOpen(false)
    if (!modelMenuOpen) {
      setModelQuery('')
      setFavoriteError('')
      const rect = modelButtonRef.current?.getBoundingClientRect()
      if (rect) {
        const width = Math.min(340, window.innerWidth - 16)
        setModelMenuPosition({ left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
          bottom: Math.max(8, window.innerHeight - rect.top + 6), width })
      }
    }
    setModelMenuOpen(value => !value)
  }

  const toggleEffortMenu = () => {
    setPlusOpen(false); setPermissionOpen(false); setModelMenuOpen(false)
    const rect = effortButtonRef.current?.getBoundingClientRect()
    if (rect) {
      const width = Math.min(320, window.innerWidth - 16)
      setModelMenuPosition({ left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        bottom: Math.max(8, window.innerHeight - rect.top + 6), width })
    }
    setEffortMenuOpen(value => !value)
  }

  const applyConversation = (conversation: ConversationRecord) => {
    setLatestRequest(undefined)
    setHistorySearchOpen(false)
    setPendingRestore(null)
    setModelMenuOpen(false)
    if (moreRef.current) moreRef.current.open = false
    setActive(conversation); activeRef.current = conversation
    updateFilePins(filePinsByConversation.current.get(conversation.conversationId) ?? [])
    beginNextInput()
    setDraft(conversation.inputDraft); draftRef.current = conversation.inputDraft
    setAttachments(conversation.inputAttachments); attachmentsRef.current = conversation.inputAttachments
    setRun(null); setSubmissions([]); setProjection(emptyExecutionProjection(conversation.conversationId)); setTimelinePage(null); timelinePageRef.current = null; setError('')
    const remembered = documentsByConversation.current.get(conversation.conversationId)
    const restored = remembered ?? restoredDocuments(conversation)
    documentsByConversation.current.set(conversation.conversationId, restored)
    const frozen = restored.some(reference => reference.pinned)
    frozenByConversation.current.set(conversation.conversationId, frozen)
    setDocuments(restored); documentsRef.current = restored
    setContextFrozen(frozen); contextFrozenRef.current = frozen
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
    documentsByConversation.current.clear(); frozenByConversation.current.clear()
    activeRef.current = null; draftRef.current = ''; documentsRef.current = []; attachmentsRef.current = []; contextFrozenRef.current = false
    setWorkspaceId(''); setConversations([]); setActive(null); setDraft(''); setDocuments([]); setCurrentDocuments([]); setAttachments([]); setSubmissions([]); setUserHistoryOffsets({})
    setLatestRequest(undefined)
    setContextFrozen(false); setRun(null); setError('')
    if (!api) { setError('当前环境没有统一执行服务。'); return }
    setBusy(true)
    void api.workspace(root).then(async value => {
      if (ticket !== generation.current) return
      setWorkspaceId(value.workspace.workspaceId); setConversations(value.conversations); setRecoveryIssues(value.recoveryIssues ?? [])
      let selected = value.conversations[0]
      if (!selected) selected = await api.createConversation(value.workspace.workspaceId)
      if (ticket !== generation.current) return
      setConversations(list => list.some(item => item.conversationId === selected!.conversationId) ? list : [...list, selected!])
      applyConversation(selected)
    }).catch(() => { if (ticket === generation.current) setError('会话空间暂不可读取，请稍后重试。') })
      .finally(() => { if (ticket === generation.current) setBusy(false) })
    return () => { ++generation.current }
  }, [api, root])

  // Homes organize the list only. Navigation changes the next draft's automatic references,
  // including while typing and while the previous task is running; submitted tasks stay frozen.
  useEffect(() => {
    const selected = activeRef.current
    if (!selected) return
    const ticket = ++referenceCapture.current
    // Display-only observation must not drain inputs: drain publishes a new
    // document view, which renders the host and recaptures these references.
    const pending = captureDocuments(true, false).then(captured => {
      if (ticket !== referenceCapture.current || activeRef.current?.conversationId !== selected.conversationId) return documentsRef.current
      setCurrentDocuments(previous => sameDocuments(previous, captured) ? previous : captured)
      const automatic = splitComposerReferences(captured)
      const focus = automatic.filter(reference => reference.displayLabel === '当前页面' || reference.displayLabel === '文档').map(referenceIdentity).join('|')
      if (focus !== automaticFocus.current) { automaticFocus.current = focus; removedAutomatic.current.clear() }
      const refs = mergeAutomaticReferences(documentsRef.current, automatic, removedAutomatic.current)
      elementCards.setFocus(automatic[0]?.documentId ?? null, automatic[0]?.selection?.find(target => target.kind === 'course-surface')?.surfaceId ?? null)
      if (!sameDocuments(refs, documentsRef.current)) { setDocuments(refs); documentsRef.current = refs; documentsByConversation.current.set(selected.conversationId, refs) }
      return refs
    }).catch(() => documentsRef.current).finally(() => { if (capturePromise.current === pending) capturePromise.current = null })
    capturePromise.current = pending
    return () => { if (referenceCapture.current === ticket) ++referenceCapture.current }
  }, [captureDocuments, active?.conversationId, selectionVersion, referenceTurn, fileFocusVersion, filePins])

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
      if (!live || !latest || activeRef.current?.conversationId !== latest.conversationId || activeRef.current.revision > latest.revision) return
      setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest
      // Background receipts update history/revisions without replacing a newer human draft.
      if (!draftRef.current && latest.inputDraft) { setDraft(latest.inputDraft); draftRef.current = latest.inputDraft }
    }).catch(() => undefined) }
    void api.acp({ action: 'status', ...identity }).then(result => { if (live) setAcpState(result.snapshot) })
      .catch(failure => { if (live) setError(failure instanceof Error ? failure.message : 'Agent 状态暂不可读取') })
    const unsubscribe = api.subscribeAcp?.(event => {
      if (!live || event.workspaceId !== identity.workspaceId || event.conversationId !== identity.conversationId) return
      setAcpState(event.snapshot)
      if (!['prompting', 'switching', 'authenticating'].includes(event.snapshot.phase)) refreshConversation()
    })
    return () => { live = false; unsubscribe?.() }
  }, [api, active?.workspaceId, active?.conversationId])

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
      setAcpState(result.snapshot); setConversations(value => updateConversation(value, result.conversation))
      if (activeRef.current.revision <= result.conversation.revision) { setActive(result.conversation); activeRef.current = result.conversation }
      setModelMenuOpen(false)
    }
    return result
  }
  const chooseNativeMode = async (value: string) => {
    if (!nativeMode || nativeModeChange.current) return
    nativeModeChange.current = true; setBusy(true)
    try { await operateAcp({ action: 'configure', values: { [nativeMode.id]: value } } as AcpDesktopRequest); setPermissionOpen(false) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '原生设置未保存') }
    finally { nativeModeChange.current = false; setBusy(false) }
  }

  useEffect(() => {
    if (!settingsAPI) { setSettings(null); return }
    let disposed = false
    void settingsAPI.read().then(value => { if (!disposed) setSettings(value) }).catch(() => { if (!disposed) setSettings(null) })
    return () => { disposed = true }
  }, [settingsAPI])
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
  useEffect(() => {
    if (!settings || acpExternal) return
    const { conversation, imageGenerate, imageEdit } = settings.profile.roles
    const managedImageConnections = new Set([imageGenerate, imageEdit]
      .filter(role => role?.followOAuthDefault).map(role => role?.connectionId))
    const refresh = () => {
      for (const entry of settings.connections) {
        const { id, auth } = entry.connection
        const activeOAuth = auth.kind === 'oauth' && (id === conversation?.connectionId || managedImageConnections.has(id))
        if (modelMenuOpen || activeOAuth || effortMenuOpen && id === conversation?.connectionId)
          refreshModelCatalog(entry, 'auto')
      }
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [acpExternal, effortMenuOpen, modelMenuOpen, refreshModelCatalog, settings])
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
    const selected = active
    if (!api || !selected) { setSubmissions([]); return }
    let disposed = false
    void api.submissions({ workspaceId: selected.workspaceId, conversationId: selected.conversationId })
      .then(value => { if (!disposed) setSubmissions(value) })
      .catch(() => { if (!disposed) setError('排队消息暂不可读取，已保留输入。') })
    return () => { disposed = true }
  }, [api, active?.conversationId])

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
      if (event.type === 'run.state' || event.type === 'tool' && event.data.toolName === 'mcp.invoke') void refresh()
    })
    return () => { disposed = true; unsubscribe() }
  }, [api, workspaceId, active?.conversationId, run?.runId, run?.status])

  useEffect(() => { setBrowserPanelOpen(false); setBrowserViewportReady(false) }, [active?.conversationId, run?.runId])

  useEffect(() => {
    const documentsAPI = window.desktopAPI?.documents
    let disposed = false
    if (!documentsAPI || documents.length === 0) { setDocumentNames({}); setDocumentReferenceDetails({}); setDocumentReferenceIssues({}); return }
    const latestMetadata = new Map<string, { id: string; name: string; issue: string; path?: string }>()
    void Promise.all(documents.map(async reference => {
      try {
        const snapshot = await documentsAPI.read(reference.documentId)
        const name = snapshot.binding.kind === 'file' ? snapshot.binding.path.split(/[\\/]/).at(-1) || '已绑定文档' : snapshot.binding.suggestedName
        const path = snapshot.binding.kind === 'file' ? snapshot.binding.path : undefined
        return { id: reference.documentId, name, path, identity: referenceIdentity(reference), details: { path, location: documentReferenceLocation(reference, snapshot) },
          issue: snapshot.epoch !== reference.epoch ? '原引用需要重新选择' : '' }
      } catch { return { id: reference.documentId, name: documentNames[reference.documentId] ?? '原文档', identity: referenceIdentity(reference), issue: '原文档尚未打开' } }
    })).then(entries => { if (!disposed) {
      for (const entry of entries) if (!latestMetadata.has(entry.id)) latestMetadata.set(entry.id, entry)
      const current = entries.map(value => latestMetadata.get(value.id) ?? value)
      setDocumentNames(Object.fromEntries(current.map(value => [value.id, value.name])))
      setDocumentReferenceDetails(previous => Object.fromEntries(entries.map(value => {
        const details = value.details ?? previous[value.identity]
        const path = latestMetadata.get(value.id)?.path ?? details?.path
        return [value.identity, { ...details, path }]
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
      latestMetadata.set(id, { id, name, issue, path })
      if (path) setDocumentReferenceDetails(previous => {
        const next = { ...previous }
        for (const value of documents) if (value.documentId === id) {
          const identity = referenceIdentity(value)
          next[identity] = { ...previous[identity], path }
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
              const hasLocalDraft = draftRef.current !== activeNow.inputDraft || !sameAttachments(attachmentsRef.current, activeNow.inputAttachments)
                || !sameDocuments(documentsRef.current.filter(value => value.pinned !== false), restoredDocuments(activeNow).filter(value => value.pinned !== false))
              setActive(latest); activeRef.current = latest
              setConversations(value => updateConversation(value, latest))
              if (!hasLocalDraft) {
                setDraft(latest.inputDraft); draftRef.current = latest.inputDraft
                setAttachments(latest.inputAttachments); attachmentsRef.current = latest.inputAttachments
                if (latest.inputDraft || latest.inputAttachments.length) {
                  const restored = restoredDocuments(latest)
                  setDocuments(restored); documentsRef.current = restored
                  setContextFrozen(true); contextFrozenRef.current = true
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
    let openedCourseSequence = 0
    const focusOpenedCourse = async (event: ExecutionEvent) => {
      if (event.source !== 'builtin' || event.type !== 'tool' || !['completed', 'written'].includes(event.data.status ?? '')
        || event.data.toolName !== 'file.create' || !locateDocumentRef.current) return
      const key = JSON.stringify([event.runId, event.itemId])
      if (observedCourseOpens.current.has(key)) return
      observedCourseOpens.current.add(key)
      try {
        const output = event.data.output ?? (event.data.outputRef ? await api.blob(conversationId, event.data.outputRef) : undefined)
        if (disposed || activeRef.current?.conversationId !== conversationId || event.sequence <= openedCourseSequence || output === undefined) return
        const documentId = createdCourseDocumentId(output)
        if (!documentId) return
        openedCourseSequence = event.sequence
        await locateDocumentRef.current?.(documentId)
      } catch {
        if (!disposed && activeRef.current?.conversationId === conversationId) setError('工程已打开，但暂时无法显示。请在项目文件中打开。')
      }
    }
    let submissionsTicket = 0
    const refreshRun = (runId: string, changed = false) => {
      if (runReads.has(runId)) { if (changed) runReads.set(runId, true); return }
      runReads.set(runId, false)
      void api.run(runId).then(value => {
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
        if (!disposed && ticket === submissionsTicket) setSubmissions(value)
      }).catch(() => { if (!disposed) setError('排队消息暂不可读取，已保留输入。') })
    }
    const unsubscribe = api.subscribe(event => {
      if (event.conversationId !== conversationId) return
      if (event.data.delegationChild || event.data.delegationPublishedFiles) { catchUp(false); return }
      // Only new results received by the selected built-in conversation navigate.
      // Loading a timeline or catching up history must never reopen an old course.
      void focusOpenedCourse(event)
      if (windowed && event.type === 'run.end') observeEndedRun(event.runId)
      catchUp()
      if (event.type === 'run.end' || event.type === 'run.state' || runRef.current?.runId !== event.runId) {
        if (event.type === 'run.end') void settingsAPI?.read().then(setSettings).catch(() => undefined)
        refreshRun(event.runId, event.type === 'run.end' || event.type === 'run.state')
        if (event.type === 'run.end' || event.type === 'run.state') refreshSubmissions()
      }
    })
    refreshTimeline.current = catchUp
    catchUp()
    const latestRunId = active.runIndex.builtinRunIds.at(-1)
    if (latestRunId) refreshRun(latestRunId)
    return () => {
      disposed = true; unsubscribe(); refreshTimeline.current = null; timelineReaders.current = null
      void api.releaseTimeline?.(conversationId, consumerId).catch(() => undefined)
    }
  }, [api, active?.conversationId, timelineConsumerId])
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
      applyConversation(result.conversation)
      setForkAdvisory({ conversationId: result.conversation.conversationId, remaining: result.fork.advisoryRemaining })
    } catch (reason) { setError(reason instanceof Error ? reason.message : '无法从检查点新建会话') }
    finally { setBusy(false) }
  }
  useEffect(() => { if (workspaceId) setPermissionState(readPermission(workspaceId)) }, [workspaceId])
  // Element AI cards (M15) belong to this space and use the permission level shown here.
  useEffect(() => { elementCards.setWorkspace(workspaceId || null); return () => elementCards.setWorkspace(null) }, [workspaceId])
  useEffect(() => { elementCards.setPermission(permission) }, [permission])
  const choosePermission = (value: ExecutionPermissionMode) => {
    setPermissionState(value); setPermissionOpen(false)
    permissionRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    try { if (workspaceId) window.localStorage.setItem(permissionKey(workspaceId), value) } catch { /* This session keeps the choice. */ }
  }
  const conversationSelection = settings?.profile.roles.conversation
  const connection = settings?.connections.find(value => value.connection.id === conversationSelection?.connectionId)
  const configured = Boolean(conversationSelection && connection?.hasCredential && !connection.revoked)
  const selectedModel = conversationSelection && connection ? { connection: connection.connection, model: conversationSelection.model,
    parameters: conversationSelection.parameters, capabilityModel: conversationSelection.capabilityModel } : undefined
  const bodyStreaming = selectedModel ? bodyStreamingRecord(settings?.bodyStreamingObservations ?? [], selectedModel) : undefined
  const streamingAlternatives = settings ? configuredBodyStreamingAlternatives(settings, selectedModel) : []
  const modelDescription = useMemo(() => {
    if (!conversationSelection) return '未配置对话模型'
    if (!connection) return `模型 ${conversationSelection.model} · 连接不可用`
    return `对话与规划 · ${connection.connection.provider} · ${conversationSelection.model} · ${accountLabel(connection)} · ${billingLabels[connection.connection.billing.kind]}`
  }, [connection, conversationSelection])
  const modelSummary = conversationSelection
    ? conversationSelection.model
    : '未配置对话模型'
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
    if (!row) return
    let live = true
    const fit = () => {
      if (!live || row.clientWidth === 0) return
      row.style.setProperty('--composer-option-font', '11px')
      if (row.scrollWidth <= row.clientWidth) return
      let low = 1, high = 11
      for (let step = 0; step < 9; step++) {
        const size = (low + high) / 2
        row.style.setProperty('--composer-option-font', size + 'px')
        if (row.scrollWidth > row.clientWidth) high = size
        else low = size
      }
      row.style.setProperty('--composer-option-font', low + 'px')
    }
    fit()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    resize?.observe(row)
    void document.fonts?.ready.then(fit)
    return () => { live = false; resize?.disconnect() }
  }, [modelSummary, selectedEffort, nativeModeLabel, acpState?.configuration])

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
  const switchConversationModel = async (choice: ExecutionRoleSelection, keepMenuOpen = false) => {
    if (!settingsAPI || !settings || busy) return
    const selected = settings.profile.roles.conversation
    if (selected && selected.connectionId === choice.connectionId && selected.model === choice.model
      && selected.capabilityModel === choice.capabilityModel
      && selected.followOAuthDefault === choice.followOAuthDefault
      && JSON.stringify(selected.parameters ?? {}) === JSON.stringify(choice.parameters ?? {})) {
      if (!keepMenuOpen) { setModelMenuOpen(false); setEffortMenuOpen(false); (effortMenuOpen ? effortButtonRef : modelButtonRef).current?.focus() }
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
      } else if (!keepMenuOpen) { setModelMenuOpen(false); setEffortMenuOpen(false); (effortMenuOpen ? effortButtonRef : modelButtonRef).current?.focus() }
    } catch {
      const refreshed = await settingsAPI.read().catch(() => null)
      if (refreshed) setSettings(refreshed)
      setError('模型切换未保存；原配置保留，请检查连接或重试。')
    } finally { setBusy(false) }
  }

  const persist = (documentOverride?: ExecutionDocumentReference[]) => {
    const ticket = generation.current
    const selected = activeRef.current
    const localDraft = draftRef.current
    const inputAttachments = [...attachmentsRef.current]
    const fallbackReferences = [...documentsRef.current]
    const capture = capturePromise.current
    const task = persistQueue.current.then(async () => {
      if (!api || !selected) return selected
      const captured = await (capture ?? Promise.resolve(fallbackReferences))
      const refs = documentOverride ?? (ticket === generation.current && captured.length > 0 ? captured : fallbackReferences)
      const base = await api.conversation(selected.workspaceId, selected.conversationId) ?? selected
      // A blur during an unknown ACP ACK must not put the accepted input back into the composer record.
      const pending = readPendingAcp(selected)
      if (pending?.text === localDraft && inputAttachments.length === 0) return base
      if (localDraft === base.inputDraft && sameAttachments(inputAttachments, base.inputAttachments) && sameDocuments(refs, restoredDocuments(base))) return base
      const write = (base: ConversationRecord) => api.draft({ workspaceId: base.workspaceId, conversationId: base.conversationId,
        expectedRevision: base.revision, text: localDraft, documents: refs, attachments: inputAttachments })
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
    setAttachmentOwners(owners => owners.map(item => item.conversation.conversationId === owner.conversationId
      ? { ...item, value: attachmentDraftChange(item.value, previous, next) } : item))
    // Use the same draft queue and Main CAS as ordinary text saves; the completion carries its original owner.
    const task = persistQueue.current.then(async () => {
      if (!api) return
      const latest = await api.conversation(owner.workspaceId, owner.conversationId)
      if (!latest) return // Deleted conversations are never recreated or redirected.
      const write = (base: ConversationRecord) => api.draft({ workspaceId: owner.workspaceId, conversationId: owner.conversationId,
        expectedRevision: base.revision, text: ownerDraft?.text ?? base.inputDraft,
        documents: ownerDraft?.documents ?? restoredDocuments(base),
        attachments: ownerDraft?.attachments ?? attachmentDraftChange(base.inputAttachments, previous, next) })
      const saved = await write(latest).catch(async failure => {
        if (!isExecutionInputError(failure, 'conversation-draft-changed')) throw failure
        const refreshed = await api.conversation(owner.workspaceId, owner.conversationId)
        if (!refreshed) return null
        return write(refreshed)
      })
      if (!saved) return
      setConversations(value => updateConversation(value, saved))
      if (isActive()) { setActive(saved); activeRef.current = saved }
    })
    persistQueue.current = task.catch(() => { setError('原会话的附件草稿未保存，请返回该会话重试。') })
  }

  const select = async (conversation: ConversationRecord) => {
    if (!active || conversation.workspaceId !== workspaceId || conversation.conversationId === active.conversationId || busy) return
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      await persist()
      if (ticket !== generation.current) return
      const latest = await api?.conversation(conversation.workspaceId, conversation.conversationId)
      if (ticket !== generation.current) return
      applyConversation(latest ?? conversation)
    } catch { if (ticket === generation.current) setError('草稿未保存，已留在当前会话，请重试。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const create = async () => {
    if (!api || !workspaceId || busy) return
    const ticket = generation.current
    setBusy(true); setError('')
    try {
      await persist()
      if (ticket !== generation.current) return
      const created = await api.createConversation(workspaceId)
      if (ticket !== generation.current) return
      setConversations(value => [...value, created]); setSessionSearch(''); applyConversation(created)
    } catch { if (ticket === generation.current) setError('新会话暂未创建。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const renameConversationItem = async (conversation: ConversationRecord, title: string) => {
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
      setRenamingId(null); setSessionMenuId(null)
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
      frozenByConversation.current.delete(conversation.conversationId)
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
      if (activeRef.current?.conversationId === conversation.conversationId) applyConversation(remaining[0]!)
      setRenamingId(null); setSessionMenuId(null)
    } catch { if (ticket === generation.current) setError('会话未删除；关联文件没有改变。') }
    finally { if (ticket === generation.current) setBusy(false) }
  }

  const replaceSubmission = (next: ExecutionSubmissionRecord) => setSubmissions(value => {
    const index = value.findIndex(item => item.submissionId === next.submissionId)
    return index < 0 ? [...value, next] : value.map(item => item.submissionId === next.submissionId ? next : item)
  })
  const revealSubmission = (submission: ExecutionSubmissionRecord) => {
    if (submission.state !== 'queued' && submission.state !== 'accepted') return
    setUserHistoryOffsets(value => ({ ...value, [submission.conversationId]: 0 }))
    setLatestRequest({ conversationId: submission.conversationId, submissionId: submission.submissionId })
  }
  const applySendResult = (result: Awaited<ReturnType<ExecutionDesktopAPI['send']>>) => {
    replaceSubmission(result.submission)
    setConversations(value => updateConversation(value, result.conversation)); setActive(result.conversation); activeRef.current = result.conversation
    setDraft(result.conversation.inputDraft); draftRef.current = result.conversation.inputDraft
    setAttachments(result.conversation.inputAttachments); attachmentsRef.current = result.conversation.inputAttachments
    if (result.submission.state === 'queued' || result.submission.state === 'accepted') {
      beginNextInput()
      documentsByConversation.current.set(result.conversation.conversationId, documentsRef.current)
      const frozen = documentsRef.current.some(reference => reference.pinned)
      setContextFrozen(frozen); contextFrozenRef.current = frozen
    }
    if (result.run) setRun(result.run)
    revealSubmission(result.submission)
  }
  const applyAcpAcknowledgement = (pending: PendingAcpSubmission, result: AcpDesktopResult) => {
    const accepted = result.conversation.messages.find(message => message.messageId === pending.submissionId)
    if (accepted && (accepted.role !== 'user' || accepted.text !== pending.text)) throw new Error('原提交身份与会话记录不符，请保留输入并查看原记录。')
    if (activeRef.current?.conversationId === pending.conversationId) {
      setAcpState(result.snapshot)
      if (activeRef.current.revision <= result.conversation.revision) {
        setConversations(value => updateConversation(value, result.conversation))
        setActive(result.conversation); activeRef.current = result.conversation
      }
      if (accepted && draftRef.current === pending.text && !attachmentsRef.current.length) {
        setDraft(result.conversation.inputDraft); draftRef.current = result.conversation.inputDraft
      }
      if (accepted) { beginNextInput(); setUserHistoryOffsets(value => ({ ...value, [pending.conversationId]: 0 })); setLatestRequest(undefined) }
    }
    forgetPendingAcp(pending)
    return Boolean(accepted)
  }
  const confirmAcpSubmission = async () => {
    const current = activeRef.current, pending = current && readPendingAcp(current)
    if (!pending || !api?.acp || submittingRef.current) return
    submittingRef.current = true; setBusy(true); setError('')
    try {
      // Waits for the original Main acceptance attempt, without preparing documents or sending a prompt.
      const result = await api.acp({ action: 'confirm', workspaceId: pending.workspaceId,
        conversationId: pending.conversationId, submissionId: pending.submissionId })
      const accepted = applyAcpAcknowledgement(pending, result)
      if (!accepted && activeRef.current?.conversationId === pending.conversationId) setError('原提交未被接收，输入已保留；核对后可以发送。')
    } catch (failure) { setError(failure instanceof Error ? failure.message : '原提交仍无法确认，请稍后继续核对。') }
    finally { submittingRef.current = false; setBusy(false) }
  }
  const submitAcp = async () => {
    const current = activeRef.current
    if (!current || !api?.sendAcp || submittingRef.current) return
    if (readPendingAcp(current)) { setError('请先核对原提交，避免重复执行。'); return }
    if (acpState?.phase !== 'ready') { setError('所选 Agent 尚未就绪，请先连接或完成原生认证。'); return }
    if (attachmentsRef.current.length) { setError('当前原生 Agent 接入先支持文字与果铃文档引用；附件已保留，可切回果铃内置发送。'); return }
    submittingRef.current = true; setBusy(true); setError('')
    try {
      const fileCapture = captureFiles()
      const references = structuredClone(documentsRef.current)
      if (!await prepareSend(references, fileCapture.references.map(file => file.path))) throw new Error('引用文档的输入尚未同步，请处理后再发送。')
      const persisted = await persist()
      if (!persisted || activeRef.current?.conversationId !== current.conversationId) throw new Error('会话已切换，消息没有发送。')
      const pending = { workspaceId: current.workspaceId, conversationId: current.conversationId,
        submissionId: crypto.randomUUID(), text: draftRef.current }
      if (parseExecutionCommand(pending.text).orchestration) throw new Error('/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。')
      rememberPendingAcp(pending)
      const result = await api.sendAcp({ ...pending, expectedRevision: persisted.revision,
        documents: documentsForPermission(references, permission), permission, fileContext: refreshFileContextVersions(fileCapture, officeFocus.capture()) })
      applyAcpAcknowledgement(pending, result)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '原生 Agent 消息未确认，请核对原提交；当前输入保留。') }
    finally { submittingRef.current = false; setBusy(false) }
  }
  const submit = async (mode: ExecutionSubmissionMode = 'queue', retry?: ExecutionSubmissionRecord, continueRun?: ExecutionRunRecord, permissionOverride?: ExecutionPermissionMode, contentOutput?: ExecutionContentOutput, studioPlan?: StudioPlan) => {
    const clicked = !retry ? captureRendererTiming() : undefined
    const selected = activeRef.current
    if (!api || !selected || submittingRef.current || attachmentBusy || !retry && !continueRun && !studioPlan && !draftRef.current.trim() && attachmentsRef.current.length === 0) return
    const beforeSend = draftRef.current
    const submittedText = studioPlan ? studioInstruction(studioPlan) : beforeSend
    if (!retry && !continueRun && isStudioInstruction(submittedText)) {
      if (submissions.some(item => item.conversationId === selected.conversationId && item.text === submittedText
        && (item.state === 'starting' || item.failure?.code === 'ack-unconfirmed'))) {
        setError('此工作流还没有回执，请点击“用同一提交确认”，避免重复运行。')
        return
      }
      if (!studioPlan) { setError('该草稿来自工作流画布，请打开画布核对并重新运行。'); return }
    }
    const command = !retry && !continueRun ? parseExecutionCommand(submittedText) : undefined
    if (command?.orchestration) {
      const reason = !command.instruction ? '请在 /workflow 后填写任务目标。'
        : mode === 'adjust' ? '/workflow 用于新任务；请使用“加入队列”提交，当前草稿已保留。'
          : acpExternal ? '/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。' : undefined
      if (reason) { await persist().catch(() => undefined); setError(reason); return }
    }
    if (readPendingAcp(selected)) { setError('上一条原生消息尚未确认，请先核对原提交；新输入已保留。'); return }
    if (acpExternal) {
      if (mode === 'adjust' || retry || continueRun || contentOutput) { setError('这些操作属于原内置任务；请先切回果铃内置。'); return }
      await submitAcp(); return
    }
    if (api.acp && !acpState) { setError('正在确认所选 Agent，请稍后再发送。'); return }
    if (!configured && mode !== 'adjust') { setError('尚未配置可用的对话模型。请先在模型设置中选择连接、模型和账号。'); return }
    submittingRef.current = true; setBusy(true); setError('')
    let request: ExecutionSendInput | undefined, sendInvoked = false
    const fileCapture = captureFiles()
    const capturedReferences = structuredClone(documentsRef.current)
    try {
      if (retry) request = { workspaceId: retry.workspaceId, conversationId: retry.conversationId, submissionId: retry.submissionId,
        expectedRevision: selected.revision, text: retry.text, documents: structuredClone(retry.documents), attachments: structuredClone(retry.attachments),
        mode: retry.mode, ...(retry.retryOfRunId ? { retryOfRunId: retry.retryOfRunId } : {}), ...(retry.permission ? { permission: retry.permission } : {}), ...(retry.contentOutput ? { contentOutput: retry.contentOutput } : {}),
        ...(retry.advancementMode ? { advancementMode: retry.advancementMode } : {}),
        ...(retry.studioPlan ? { studioPlan: retry.studioPlan } : {}),
        ...(retry.orchestration ? { orchestration: retry.orchestration } : {}),
        ...(retry.materials ? { materials: structuredClone(retry.materials) } : {}), ...(retry.fileContext ? { fileContext: structuredClone(retry.fileContext) } : {}) }
      else if (continueRun) {
        const source = submissions.find(item => item.runId === continueRun.runId)
        if (!source) throw new Error('原任务提交记录不可读取，尚未重试。')
        // Blur may already be saving a newer teacher draft. Settle that queue
        // before deciding whether the old frozen task may consume the composer.
        const persisted = await persist()
        if (!persisted || persisted.conversationId !== selected.conversationId || activeRef.current?.conversationId !== selected.conversationId)
          throw new Error('会话已切换；新草稿已保留，原任务尚未继续。')
        // Same rule as Main: an empty composer or the restored original may be consumed;
        // any other text or attachment is a newer teacher draft and must stay untouched.
        const consumable = (text: string, attachments: readonly InputAttachmentReference[]) =>
          (!text || text === source.text) && (attachments.length === 0 || sameAttachments(attachments, source.attachments))
        if (!consumable(draftRef.current, attachmentsRef.current) || !consumable(persisted.inputDraft, persisted.inputAttachments)
          || !sameExecutionReferences(restoredDocuments(persisted).filter(reference => reference.pinned), source.documents.filter(reference => reference.pinned !== false))
          || JSON.stringify(filePinsRef.current.map(fileReferenceIdentity)) !== JSON.stringify((source.fileContext?.references ?? []).filter(reference => reference.pinned).map(fileReferenceIdentity)))
          throw new Error('输入框已有新的文字、附件或文档引用；新草稿已保留。请先处理新草稿，再继续原任务。')
        request = { workspaceId: source.workspaceId, conversationId: source.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: persisted.revision, text: source.text, documents: structuredClone(source.documents),
          attachments: structuredClone(source.attachments), mode: 'queue', retryOfRunId: continueRun.runId,
          ...(source.studioPlan ? { studioPlan: source.studioPlan } : {}),
          ...(source.orchestration ? { orchestration: source.orchestration } : {}),
          permission: recordedPermissionMode(source.permission), ...(source.contentOutput ? { contentOutput: source.contentOutput } : {}),
          ...(source.materials ? { materials: structuredClone(source.materials) } : {}), ...(source.fileContext ? { fileContext: structuredClone(source.fileContext) } : {}) }
      }
      else if (mode === 'adjust') {
        const original = runRef.current
        if (!original || !['queued', 'running'].includes(original.status)) throw new Error('当前任务已结束，补充输入已保留，请作为新任务发送')
        if (attachmentsRef.current.length || permission !== recordedPermissionMode(original.input.permission))
          throw new Error('新增材料或权限请加入队列作为新任务。')
        const persisted = await persist()
        const current = activeRef.current
        if (!current || !persisted || current.conversationId !== selected.conversationId || persisted.conversationId !== selected.conversationId) throw new Error('会话已切换，消息没有发送。')
        // Main owns the original run's documents, provider and authority. A text adjustment captures none anew.
        request = { workspaceId: current.workspaceId, conversationId: current.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: current.revision, text: draftRef.current, documents: [], attachments: [], mode: 'adjust', permission }
      }
      else {
        const materials = await captureMaterials?.()
        const ready = await prepareSend(capturedReferences, fileCapture.references.map(file => file.path))
        if (!ready) { setError('引用文档的输入尚未同步；请处理对应文档后重试。'); return }
        const preparedDocuments = api.prepareDocuments ? await api.prepareDocuments({ workspaceId: selected.workspaceId,
          conversationId: selected.conversationId, documents: capturedReferences, permission: permissionOverride ?? permission }) : capturedReferences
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
        const level = permissionOverride ?? permission
        request = { workspaceId: current.workspaceId, conversationId: current.conversationId, submissionId: crypto.randomUUID(),
          expectedRevision: current.revision, text: draftRef.current, documents: documentsForPermission(captured, level), attachments: structuredClone(attachmentsRef.current), mode, permission: level, ...(contentOutput ? { contentOutput } : {}),
          ...(studioPlan ? { studioPlan } : {}),
          ...(parseExecutionCommand(draftRef.current).orchestration ? { orchestration: 'workflow' as const } : {}),
          ...(materials ? { materials: structuredClone(materials) } : {}), fileContext: refreshFileContextVersions(fileCapture, officeFocus.capture()) }
      }
      // Owner 2026-09-24: no service notice. The route shown in the model menu is frozen with the task.
      if (mode !== 'adjust') {
        const shownSettings: ExecutionSettingsView | null = settingsAPI ? await settingsAPI.read() : settings
        if (!shownSettings) return
        request.disclosedSettings = disclosedExecutionSettings(shownSettings)
        setSettings(shownSettings)
      }
      if (activeRef.current?.conversationId !== selected.conversationId || activeRef.current.workspaceId !== selected.workspaceId) {
        setError('会话已切换，消息没有发送；原草稿仍保留。'); return
      }
      if (!retry) {
        const now = Date.now()
        replaceSubmission({ submissionId: request.submissionId, workspaceId: request.workspaceId, conversationId: request.conversationId,
          state: 'starting', mode, text: request.text, documents: request.documents, attachments: request.attachments ?? [],
          ...(request.studioPlan ? { studioPlan: request.studioPlan } : {}),
          ...(request.orchestration ? { orchestration: request.orchestration } : {}),
          ...(request.contentOutput ? { contentOutput: request.contentOutput } : {}),
          ...(request.advancementMode ? { advancementMode: request.advancementMode } : {}),
          ...(request.materials ? { materials: structuredClone(request.materials) } : {}),
          ...(request.fileContext ? { fileContext: structuredClone(request.fileContext) } : {}),
          ...(request.retryOfRunId ? { retryOfRunId: request.retryOfRunId } : {}), ...(request.permission ? { permission: request.permission } : {}),
          model: { provider: connection?.connection.provider ?? '当前连接', model: conversationSelection?.model ?? '当前模型',
            accountId: connection?.connection.accountId ?? '', billing: connection?.connection.billing.kind ?? 'unknown' }, createdAt: now, updatedAt: now })
      }
      if (clicked) {
        request.clientTiming = { click: clicked, invoke: captureRendererTiming() }
        timedSubmissions.current.set(request.submissionId, { workspaceId: request.workspaceId, conversationId: request.conversationId })
      }
      const sent = request
      sendInvoked = true
      const result = await api.send(sent).catch(async failure => {
        // Refused before acceptance: Main wrote this conversation after this view last read it (a reply, the next queued run).
        // The same payload is sent once more on that revision only when the stored draft is exactly this payload; any other
        // stored draft stays for the teacher to check, and the next send starts from the latest record.
        if (!isExecutionInputError(failure, 'conversation-draft-changed')) throw failure
        const latest = await api.conversation(sent.workspaceId, sent.conversationId).catch(() => null)
        if (!latest || latest.revision === sent.expectedRevision) throw failure
        if (activeRef.current?.conversationId === latest.conversationId) {
          setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest
        }
        if (latest.inputDraft !== sent.text || !sameAttachments(latest.inputAttachments, sent.attachments ?? [])) throw failure
        const { clientTiming: _clientTiming, ...again } = sent
        return api.send({ ...again, expectedRevision: latest.revision })
      })
      applySendResult(result)
      if (result.submission.state === 'failed') setError(result.submission.failure?.message ?? '消息未启动，输入和附件已恢复。')
    } catch (failure) {
      let known: ExecutionSubmissionRecord | null = null, lookedUp = false
      if (request) try { known = await api.submission({ workspaceId: request.workspaceId, conversationId: request.conversationId, submissionId: request.submissionId }); lookedUp = true } catch { /* keep the exact local pending card */ }
      if (known) {
        replaceSubmission(known)
        const latest = await api.conversation(known.workspaceId, known.conversationId).catch(() => null)
        if (latest) { setConversations(value => updateConversation(value, latest)); setActive(latest); activeRef.current = latest }
        if (known.state === 'accepted' || known.state === 'queued') {
          setDraft(''); draftRef.current = ''; setAttachments([]); attachmentsRef.current = []
          beginNextInput()
          revealSubmission(known)
        }
        setError(known.state === 'starting' ? '提交状态尚在确认中；再次确认会复用同一提交，不会创建第二次运行。' : known.failure?.message ?? '')
      } else if (request) {
        const closedDocument = isExecutionInputError(failure, 'document-session-changed')
        // Main records a submission before anything runs: holding no record after the send settled, it refused this one
        // and nothing ran. Only a send whose record cannot be read leaves the outcome unknown.
        const reason = failure instanceof Error ? failure.message : '消息没有发送。'
        replaceSubmission({ submissionId: request.submissionId, workspaceId: request.workspaceId, conversationId: request.conversationId,
          state: 'failed', mode: request.mode ?? 'queue', text: request.text, documents: request.documents, attachments: request.attachments ?? [],
          ...(request.permission ? { permission: request.permission } : {}),
          ...(request.studioPlan ? { studioPlan: request.studioPlan } : {}),
          ...(request.orchestration ? { orchestration: request.orchestration } : {}),
          ...(request.contentOutput ? { contentOutput: request.contentOutput } : {}),
          ...(request.advancementMode ? { advancementMode: request.advancementMode } : {}),
          ...(request.materials ? { materials: structuredClone(request.materials) } : {}),
          ...(request.fileContext ? { fileContext: structuredClone(request.fileContext) } : {}),
          ...(request.retryOfRunId ? { retryOfRunId: request.retryOfRunId } : {}),
          model: { provider: connection?.connection.provider ?? '当前连接', model: conversationSelection?.model ?? '当前模型', accountId: connection?.connection.accountId ?? '', billing: connection?.connection.billing.kind ?? 'unknown' },
          createdAt: Date.now(), updatedAt: Date.now(), failure: closedDocument
            ? { code: 'document-session-changed', message: '目标文档已关闭或重新打开；本次未发送。可移除文档引用，核对草稿后重新发送。' }
            : !sendInvoked ? { code: 'not-sent', message: `未发送：${reason}` }
            : lookedUp ? { code: 'not-accepted', message: `已拒绝，未执行：${reason}` }
            : { code: 'ack-unconfirmed', message: '未确认执行器是否收到；输入和附件仍保留，可用同一提交再次确认。' } })
        setError(failure instanceof Error ? failure.message : '消息状态未确认；输入和附件仍保留。')
      } else setError(failure instanceof Error ? failure.message : '消息尚未发送；草稿已保留。')
    } finally { submittingRef.current = false; setBusy(false) }
  }
  const contextualHandler = useRef<(request: ContextualEditRequest) => void>(() => {})
  contextualHandler.current = request => {
    if (!activeRef.current || busy || submittingRef.current) throw new Error('助手尚未就绪，请稍后再发送。')
    if (draftRef.current.trim() || attachmentsRef.current.length || contextFrozenRef.current) throw new Error('主输入框已有草稿或固定引用，请先发送或取消该草稿后再提交局部修改。')
    const refs = [selectionReference(request.selection, true)]
    documentsRef.current = refs; setDocuments(refs); workbenchSelection.setPinned(refs)
    capturePromise.current = null
    documentsByConversation.current.set(activeRef.current.conversationId, refs)
    frozenByConversation.current.set(activeRef.current.conversationId, true)
    contextFrozenRef.current = true; setContextFrozen(true)
    draftRef.current = request.instruction; setDraft(request.instruction)
    void submit('queue', undefined, undefined, undefined, request.contentOutput)
  }
  useEffect(() => workbenchSelection.onRequest(request => contextualHandler.current(request)), [])
  /** "+" menu: reference the current document, or its current selection, for this message. */
  const changeSelection = async (requireSelection = true, replaceStale = false, wholeDocument = false) => {
    const owner = activeRef.current, ticket = generation.current
    if (!owner) return
    const stillOwned = () => ticket === generation.current && activeRef.current?.workspaceId === owner.workspaceId && activeRef.current?.conversationId === owner.conversationId
    setPlusOpen(false)
    try {
      const captured = await captureDocuments(true, false)
      if (!stillOwned()) return
      if (!captured.length) throw new Error('当前没有打开的文档，原引用仍保留。')
      if (requireSelection && !captured.some(value => value.selection?.length)) throw new Error('当前没有有效选区，原引用仍保留。')
      const split = splitComposerReferences(captured)
      const added = wholeDocument ? captured.map(reference => ({ ...reference, selection: undefined, referenceId: `${reference.documentId}:file`, displayLabel: '文档' }))
        : requireSelection ? split.filter(reference => reference.selection?.some(target => target.kind !== 'course-surface'))
        : split.filter(reference => reference.displayLabel === '当前页面' || reference.displayLabel === '文档')
      if (!added.length) throw new Error('当前没有有效选区，原引用仍保留。')
      const base = documentsRef.current.filter(reference => !captured.some(value => value.documentId === reference.documentId
        && (replaceStale && value.epoch !== reference.epoch || wholeDocument && !reference.pinned)))
      const refs = pinReferences(base, added)
      setDocuments(refs); documentsRef.current = refs; contextFrozenRef.current = true; setContextFrozen(true)
      documentsByConversation.current.set(owner.conversationId, refs); frozenByConversation.current.set(owner.conversationId, true)
      await persist(refs)
    } catch (failure) { if (stillOwned()) setError(failure instanceof Error ? failure.message : '选区未改变。') }
  }
  const changeFocusedReference = async (choice: FileReferenceChoice) => {
    const current = officeFocus.current()
    if (!current || current.documentId) { await changeSelection(choice === 'focus' || choice === 'object' || choice === 'range', false, choice === 'file'); return }
    setPlusOpen(false)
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
    const focused = officeFocus.current()
    const current = focused && focusPathKey(focused.path) === focusPathKey(reference.path) ? focused : undefined
    const next = choice === 'file'
      ? { ...reference, scope: 'file' as const, focus: undefined, pinned: true }
      : fileFocusReference(current, choice, true)
    if (!next) { setError('请先在该文件中选择要引用的位置。'); return }
    const oldIdentity = fileReferenceIdentity(reference), newIdentity = fileReferenceIdentity(next)
    updateFilePins([...filePinsRef.current.filter(value => {
      const identity = fileReferenceIdentity(value)
      return identity !== oldIdentity && identity !== newIdentity
    }), next])
    removedFileAutomatic.current.delete(newIdentity)
  }
  const switchDocumentScope = (reference: ExecutionDocumentReference, target: ExecutionDocumentReference) => {
    const owner = activeRef.current
    if (busy || !owner) return
    const next = pinReferences(documentsRef.current.filter(value => referenceIdentity(value) !== referenceIdentity(reference)
      && (value.pinned || value.documentId !== reference.documentId)), [target])
    documentsRef.current = next; setDocuments(next)
    contextFrozenRef.current = true; setContextFrozen(true)
    documentsByConversation.current.set(owner.conversationId, next)
    frozenByConversation.current.set(owner.conversationId, true)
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
      const removesPage = clicked?.pinned === false && (!clicked.selection?.length || clicked.selection.every(target => target.kind === 'course-surface'))
      const removed = referenceId ? documentsRef.current.filter(value => referenceIdentity(value) === referenceId
        || removesPage && value.pinned === false && value.documentId === clicked.documentId) : documentsRef.current
      for (const reference of removed) {
        removedAutomatic.current.add(referenceIdentity(reference))
        // Removing a composer chip does not deselect the editor or disable later automatic focus.
      }
      const removedIds = new Set(removed.map(referenceIdentity))
      const remaining = documentsRef.current.filter(value => !removedIds.has(referenceIdentity(value)))
      await persist(remaining)
      documentsByConversation.current.set(selected.conversationId, remaining)
      frozenByConversation.current.set(selected.conversationId, true)
      setDocuments(remaining); documentsRef.current = remaining
      const frozen = remaining.some(reference => reference.pinned)
      setContextFrozen(frozen); contextFrozenRef.current = frozen
      workbenchSelection.setPinned(remaining)
      setSubmissions(value => value.filter(item => item.conversationId !== selected.conversationId || item.failure?.code !== 'document-session-changed'))
    } catch { setError('文档引用未移除；草稿和原引用已保留，请重试。') }
    finally { setBusy(false) }
  }
  const removeQueued = async (submission: ExecutionSubmissionRecord) => {
    if (!api || busy) return
    setBusy(true); setError('')
    try { replaceSubmission(await api.deleteSubmission({ workspaceId: submission.workspaceId, conversationId: submission.conversationId, submissionId: submission.submissionId })) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '排队消息未删除。') }
    finally { setBusy(false) }
  }
  const applyRestoredSubmission = (submission: ExecutionSubmissionRecord) => {
    setDraft(submission.text); draftRef.current = submission.text
    setAttachments(submission.attachments); attachmentsRef.current = submission.attachments
    setDocuments(submission.documents); documentsRef.current = submission.documents
    updateFilePins((submission.fileContext?.references ?? []).filter(reference => reference.pinned))
    beginNextInput()
    setContextFrozen(true); contextFrozenRef.current = true
    if (activeRef.current) {
      documentsByConversation.current.set(activeRef.current.conversationId, submission.documents)
      frozenByConversation.current.set(activeRef.current.conversationId, true)
    }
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
    if (hasInput && (draftRef.current !== submission.text || !sameAttachments(attachmentsRef.current, submission.attachments)
      || !sameDocuments(documentsRef.current, submission.documents))) { setPendingRestore(submission); return }
    applyRestoredSubmission(submission)
  }
  /** A queued message runs now: stop the current task and continue with it ("立即执行"). */
  const runQueuedNow = async (submission: ExecutionSubmissionRecord) => {
    if (!api || busy) return
    setBusy(true); setError('')
    try {
      if (!api.runQueued) throw new Error('当前执行服务需要更新，排队消息和输入均保留。')
      const result = await api.runQueued({ workspaceId: submission.workspaceId, conversationId: submission.conversationId, submissionId: submission.submissionId })
      replaceSubmission(result.submission)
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
    setBusy(true); setError('')
    try {
      if (pauseFollowing && active) await api.pauseQueue({ workspaceId, conversationId: active.conversationId, reason: 'user' })
      setRun(await api.stop(run.runId))
    }
    catch { setError('停止请求没有到达执行器，请重试。') }
    finally { setBusy(false) }
  }

  const userHistory = useMemo(() => userMessageWindow(active?.messages ?? [], userHistoryOffset), [active?.messages, userHistoryOffset])
  const readTimelineBlob = useMemo<ExecutionTimelineProps['readBlob']>(() => api && active
    ? ref => api.blob(active.conversationId, ref) : undefined, [api, active?.conversationId])
  const searchTimelineEvents = useMemo<ExecutionTimelineProps['searchEvents']>(() => api && active
    ? input => api.searchEvents({ conversationId: active.conversationId, ...input }) : undefined, [api, active?.conversationId])
  const openSavedFile = useMemo<ExecutionTimelineProps['onOpenSavedFile']>(() => api && active ? (runId, itemId) => {
    const conversationId = active.conversationId, ticket = generation.current, openTicket = ++fileOpenTicket.current
    void api.run(runId).then(record => {
      if (ticket !== generation.current || openTicket !== fileOpenTicket.current || activeRef.current?.conversationId !== conversationId) return
      const tool = record?.input.conversationId === conversationId ? record.tools.find(value => value.callId === itemId) : undefined
      const receipt = tool?.state === 'returned' && tool.result?.kind === 'read' && tool.result.data && typeof tool.result.data === 'object'
        ? tool.result.data as { path?: unknown; saved?: unknown; status?: unknown; dirty?: unknown } : null
      const saved = tool?.call.name === 'file.write' && receipt?.saved === true
        || !!tool && currentSave(saveFact(tool.call.name, tool.result))
      if (!saved || typeof receipt?.path !== 'string') throw new Error('这份文件的保存位置暂不可读取。')
      dispatchRevealInExplorer({ path: receipt.path, kind: 'file', open: true })
    }).catch(() => {
      if (ticket === generation.current && openTicket === fileOpenTicket.current && activeRef.current?.conversationId === conversationId) setError('保存结果暂不可打开，请在项目文件中查找。')
    })
  } : undefined, [api, active?.conversationId])
  const moveUserHistory = (offsetFromLatest: number) => {
    if (!active) return
    setUserHistoryOffsets(value => ({ ...value, [active.conversationId]: offsetFromLatest }))
  }

  const filteredConversations = conversations.filter(conversation => (conversation.title || '新会话').toLocaleLowerCase().includes(sessionSearch.trim().toLocaleLowerCase()))
  const sessionList = <aside className="execution-assistant__sessions" aria-label="会话列表">
    <header><strong>会话列表</strong><button type="button" aria-label="新建会话" title="新建会话" onClick={() => void create()} disabled={busy || !workspaceId}><Plus size={16} /></button></header>
    <input aria-label="搜索会话" value={sessionSearch} onChange={event => { setSessionSearch(event.target.value); setSessionMenuId(null) }} placeholder="搜索会话" />
    <nav aria-label="工作空间会话">
      {filteredConversations.length === 0 && <div className="execution-assistant__session-empty">
        <p>{sessionSearch.trim() ? '没有匹配的会话。' : '还没有会话，点击“新建会话”开始。'}</p>
        {sessionSearch.trim() && <button type="button" onClick={() => setSessionSearch('')}>清除搜索</button>}
      </div>}
      {filteredConversations.map(conversation => <div className="execution-assistant__session-row" key={conversation.conversationId}>
      {renamingId === conversation.conversationId ? <form onSubmit={event => { event.preventDefault(); void renameConversationItem(conversation, renameDraft) }}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setRenamingId(null) } }}>
        <input aria-label={`重命名 ${conversation.title || '新会话'}`} autoFocus value={renameDraft} onChange={event => setRenameDraft(event.target.value)} />
        <button type="submit" disabled={busy || !renameDraft.trim()}>保存</button>
        <button type="button" onClick={() => setRenamingId(null)}>取消</button>
      </form> : <button type="button" className={conversation.conversationId === active?.conversationId ? 'is-active' : ''}
        aria-current={conversation.conversationId === active?.conversationId ? 'page' : undefined}
        onClick={() => void select(conversation)} disabled={busy} aria-label={conversation.title || '新会话'} title={conversation.title || '新会话'}><span className="execution-assistant__session-title">{conversation.title || '新会话'}</span></button>}
      <div className="execution-assistant__session-menu">
        <button type="button" aria-label={`管理会话 ${conversation.title || '新会话'}`} aria-expanded={sessionMenuId === conversation.conversationId}
          onClick={() => setSessionMenuId(value => value === conversation.conversationId ? null : conversation.conversationId)} disabled={busy}>⋯</button>
        {sessionMenuId === conversation.conversationId && <div role="menu" aria-label={`会话操作 ${conversation.title || '新会话'}`}>
          <button type="button" role="menuitem" onClick={() => { setRenameDraft(conversation.title || '新会话'); setRenamingId(conversation.conversationId); setSessionMenuId(null) }}>重命名</button>
          <button type="button" role="menuitem" onClick={() => void removeConversationItem(conversation)}>删除会话</button>
        </div>}
      </div>
    </div>)}</nav>
  </aside>

  const insertStudioDraft = (text: string) => {
    if (!active || activeRef.current?.conversationId !== active.conversationId || submittingRef.current)
      throw new Error('当前会话暂时无法插入，请等待会话就绪。')
    const next = [draftRef.current, text].filter(Boolean).join('\n\n')
    setDraft(next); draftRef.current = next; setStudioOpen(false)
    requestAnimationFrame(() => composerRef.current?.focus())
  }
  const isEmptySession = Boolean(
    active &&
    active.messages.length === 0 &&
    !draft &&
    !active.inputDraft &&
    attachments.length === 0 &&
    active.inputAttachments.length === 0 &&
    (active.attachmentIds?.length ?? 0) === 0 &&
    active.frozenContextRefs.length === 0 &&
    active.runIndex.builtinRunIds.length === 0 &&
    active.runIndex.externalRunIds.length === 0
  )
  return <section className={`execution-assistant${sessionDock.inWorkspace ? ' execution-assistant--docked' : ''}`} aria-label="创作助手">
    {workspaceId && api && <StudioClock workspaceId={workspaceId} api={api} settingsAPI={settingsAPI} onCreated={refreshScheduledConversations} />}
    {studioOpen && workspaceId && api && <Suspense fallback={<span role="status">正在打开工作流…</span>}>
      <WorkflowStudio initialSection={studioOpen} key={workspaceId} workspaceId={workspaceId} route={[(conversationSelection?.model ?? '尚未连接模型'), permissionLabels[permission]].join(' · ')}
        disabledReason={!active ? '请先新建会话。' : acpExternal ? '请切回果铃内置助手后运行。' : !configured ? '请先连接对话模型。'
          : busy || pendingAcp || attachmentBusy || api.acp && !acpState ? '正在同步会话，请稍后再运行。' : undefined}
        readOnly={permission === 'read-only'} runningPlan={run ? submissions.find(item => item.runId === run.runId)?.studioPlan : undefined}
        draft={draft} workflow={run?.workflow} onClose={() => setStudioOpen(false)}
        onRun={plan => {
          if (!active || activeRef.current?.conversationId !== active.conversationId || draft !== draftRef.current || submittingRef.current) return
          setStudioOpen(false)
          void submit('queue', undefined, undefined, undefined, undefined, plan)
        }}
        library={<StudioLibrary workspaceId={workspaceId} onInsert={insertStudioDraft}/>}
        design={<StudioDesign workspaceId={workspaceId} onInsert={insertStudioDraft}/>}
        storyboard={<StudioStoryboard workspaceId={workspaceId} onInsert={insertStudioDraft}/>}
        schedule={<StudioSchedule workspaceId={workspaceId} api={api} settingsAPI={settingsAPI} onCreated={refreshScheduledConversations}/>} />
    </Suspense>}
    {recoveryIssues.length > 0 && <details className="execution-assistant__notice"><summary>{recoveryIssues.length} 项历史恢复需处理；其他会话可继续使用</summary>{recoveryIssues.map((message, index) => <p key={index}>{message}</p>)}</details>}
    {sessionDock.inWorkspace ? sessionDock.target && createPortal(sessionList, sessionDock.target) : sessionList}
    <div className="execution-assistant__main">
      <header className="execution-assistant__header">
        <div className="execution-assistant__heading">
          <div className="execution-assistant__title"><strong title={active?.title || '新会话'}>{active?.title || '新会话'}</strong></div>
          <button type="button" className="execution-assistant__header-action" aria-label="打开工作流画布" title="工作流、设计画布、分镜剪辑、定时任务与项目资料" disabled={!workspaceId} onClick={() => setStudioOpen('board')}><Workflow size={16}/></button>
          <button type="button" className="execution-assistant__header-action" aria-label="新建果铃AI会话" title="新建会话" disabled={busy || !workspaceId} onClick={() => void create()}><Plus size={16} /></button>
          {!api?.acp && <button type="button" className="execution-assistant__header-action" aria-label="模型与连接设置" title="模型与连接设置" onClick={() => { setSettingsEntry('default'); setSettingsOpen(true) }}><Settings size={16} /></button>}
          <details className="execution-assistant__more" ref={moreRef}>
            <summary aria-label="会话更多操作" title="会话更多操作"><MoreHorizontal size={18} /></summary>
            <div className="execution-assistant__more-menu" aria-label="会话次级操作">
              <button type="button" onClick={() => { moreRef.current!.open = false; setHistorySearchOpen(value => !value) }} disabled={!active || !api}>搜索历史</button>
              <button type="button" onClick={() => { moreRef.current!.open = false; setReviewRunId(value => value ? null : active?.runIndex.builtinRunIds.at(-1) ?? null) }}
                disabled={!active?.runIndex.builtinRunIds.length || !reviewLoader || !reviewRollback}>审阅本次变更</button>
              <button type="button" onClick={() => { moreRef.current!.open = false; setExternalOpen(true) }} disabled={!externalAPI}>外部AI客户端接入（MCP）</button>
            </div>
          </details>
        </div>
        {run && ['queued', 'running', 'stopping'].includes(run.status) && <small className="execution-assistant__run-route" title="本次任务保持发送时的模型。">当前任务：{run.input.selection.model}</small>}
      </header>
      {forkAdvisory && forkAdvisory.conversationId === active?.conversationId && <section aria-label="新会话继续提示" className="execution-assistant__submission-note">
        <p>已从检查点创建新会话。先检查并修改下方目标草稿；发送时会重新读取当前文件，原任务操作不会自动重做。</p>
        {forkAdvisory.remaining.length > 0 && <><strong>原计划提示（请核对）</strong><ul>{forkAdvisory.remaining.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      </section>}
      {error && <p className="execution-assistant__error" role="alert">{error}</p>}
      <div className="execution-assistant__history">
        {isEmptySession && (selectedTimelinePage?.total ?? projection.items.length) === 0 && submissions.length === 0 && !historySearchOpen ? <section className="execution-assistant__welcome" aria-label="开始创作">
          <span className="execution-assistant__welcome-mark" aria-hidden="true">✦</span>
          <h2>告诉我想做什么</h2>
          <p>描述目标，或拖入材料，我们一起完善内容。</p>
          {!configured && !acpExternal && <div className="execution-assistant__welcome-connect"><p>连接模型后即可开始对话。</p>
            <button type="button" className="primary-button" onClick={() => { setSettingsEntry('default'); setSettingsOpen(true) }}>连接模型</button></div>}
          <div className="execution-assistant__welcome-examples" aria-label="试试这些任务">
            {['帮我整理材料，提炼重点并给出清晰的结构。', '帮我制作一份演示，先和我确认主题与内容。'].map((text, index) => <button type="button" key={text} disabled={!active || busy}
              onClick={() => { setDraft(text); draftRef.current = text; composerRef.current?.focus() }}>{index === 0 ? '整理材料' : '制作演示'}<span aria-hidden="true">↗</span></button>)}
          </div>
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
          delegation={delegationTimeline?.ownerConversationId === (selectedTimelinePage?.conversationId ?? projection.conversationId) ? delegationTimeline : undefined}
          onFirstVisible={api?.timing ? (taskId, itemId, stamp) => {
            const owner = timedSubmissions.current.get(taskId)
            if (!owner) return
            timedSubmissions.current.delete(taskId)
            void api.timing!({ ...owner, submissionId: taskId, stage: 'renderer.first-visible', stamp, itemId }).catch(() => undefined)
          } : undefined} />
        </>}
        {reviewRunId && active?.runIndex.builtinRunIds.includes(reviewRunId) && reviewLoader && reviewRollback && <section aria-label="会话变更审阅">
          <header><strong>审阅任务变更</strong>
            <label>任务 <select value={reviewRunId} onChange={event => { setReviewRunId(event.currentTarget.value); setReviewCheckpoint(null) }}>
              {active.runIndex.builtinRunIds.map((id, index) => <option key={id} value={id}>第 {index + 1} 次任务</option>)}
            </select></label>
            {reviewAPI?.checkpoint && <button type="button" disabled={checkpointBusy || busy} onClick={() => void readCheckpoint()}>
              {checkpointBusy ? '正在读取…' : '查看检查点'}</button>}
            {reviewAPI?.forkCheckpoint && <button type="button" disabled={checkpointBusy || busy} onClick={() => void forkFromCheckpoint()}>从此新建会话</button>}
            <button type="button" onClick={() => setReviewRunId(null)}>关闭审阅</button>
          </header>
          {reviewCheckpoint?.runId === reviewRunId && <p role="status">当前检查点：任务{checkpointStatusLabels[reviewCheckpoint.runStatus]}，
            关联内容 {reviewCheckpoint.contentVersions.length} 份。从此继续会创建新会话；文档内容需在变更审阅中另行选择回退。</p>}
          <ExecutionChangeReview key={`${active.conversationId}:${reviewRunId}`} runId={reviewRunId}
            loadPage={reviewLoader} rollback={reviewRollback} onLocateDocument={onLocateDocument} />
        </section>}
        {connectionFailure(run) && <div className="execution-assistant__submission-note" role="alert">
          <p>{connectionFailure(run)}</p>
          <button type="button" disabled={busy || !submissions.some(item => item.runId === run!.runId)} onClick={() => void submit('queue', undefined, run!)}>连接恢复后继续此任务</button>
        </div>}

        {submissions.filter(item => item.state !== 'accepted' && item.state !== 'cancelled').map(item => <article className={`execution-assistant__submission execution-assistant__submission--${item.state}`} key={item.submissionId} aria-label="待处理消息">
          <header><strong>{item.state === 'queued' ? `排队中${item.position ? ` · 第 ${item.position} 条` : ''}` : item.state === 'starting' ? '正在确认' : '未发送'}</strong>
            <small>{item.model.provider} · {item.model.model}</small></header>
          <p>{item.text || `附件 ${item.attachments.length} 个`}</p>
          {item.queuePausedReason === 'user' && <p className="execution-assistant__submission-note">后续任务已暂停，消息和草稿仍保留。
            <button type="button" disabled={busy} onClick={() => { void api?.resumeQueue({ workspaceId: item.workspaceId, conversationId: item.conversationId }).catch(cause => setError(String(cause))) }}>继续排队任务</button></p>}
          {item.failure && <p className="execution-assistant__submission-note">{item.failure.message}</p>}
          <div className="execution-assistant__submission-actions">
            {item.state === 'queued' && <button type="button" onClick={() => void runQueuedNow(item)} disabled={busy}>立即执行（先停止当前任务）</button>}
            {item.state === 'queued' && <button type="button" onClick={() => void removeQueued(item)} disabled={busy}>删除排队消息</button>}
            {(item.state === 'starting' || item.failure?.code === 'ack-unconfirmed') && <button type="button" onClick={() => void submit(item.mode, item)} disabled={busy}>用同一提交确认</button>}
            {(item.state === 'failed' || item.state === 'starting' && item.failure) && <button type="button" onClick={() => restoreSubmission(item)} disabled={busy}>恢复到输入框</button>}
          </div>
        </article>)}
      </div>
      {openQuestion && <ExecutionQuestionCard key={`${openQuestion.runId}:${openQuestion.callId}`} pending={openQuestion}
        onAnswer={api?.answer ? async answer => {
          const currentDraft = openQuestion.question.currentDraft ? await workbenchSelection.prepareQuestion(openQuestion.question) : undefined
          const record = await api.answer!({ runId: openQuestion.runId, callId: openQuestion.callId, answer, ...(currentDraft ? { currentDraft } : {}) })
          if (runRef.current?.runId === record.runId) { setRun(record); runRef.current = record }
        } : undefined} />}
      {openApproval && <ExecutionApprovalCard key={`${openApproval.runId}:${openApproval.callId}`} pending={openApproval}
        onDecide={api?.approve ? async decision => {
          const record = await api.approve!({ runId: openApproval.runId, callId: openApproval.callId, decision })
          if (runRef.current?.runId === record.runId) { setRun(record); runRef.current = record }
        } : undefined} />}
      {browserPanelOpen && api?.browserViewport && active && run?.status === 'running' && taskBrowser?.runId === run.runId && taskBrowser.pageUrl
        && !settingsOpen && !externalOpen && !pendingRestore && !openApproval && <div style={{ flexShrink: 0, height: 290, borderTop: '1px solid var(--border-color)' }}>
          <TaskBrowserViewport workspaceId={workspaceId} conversationId={active.conversationId} runId={run.runId}
            pageUrl={taskBrowser.pageUrl} viewport={api.browserViewport} onReady={setBrowserViewportReady} />
        </div>}
        {acpExternal && acpState && <AcpPermissionRequests snapshot={acpState}
          onPermission={(id, optionId) => operateAcp({ action: 'permission', id, optionId } as AcpDesktopRequest)} />}
      {api?.acp && acpState && <div className="execution-assistant__agent-switch"><AcpAgentSelector snapshot={acpState}
            onSelect={agentId => operateAcp({ action: 'select', agentId } as AcpDesktopRequest)}
            onInstall={agentId => operateAcp({ action: 'install', agentId } as AcpDesktopRequest)}
            onAuthenticate={methodId => operateAcp({ action: 'authenticate', methodId } as AcpDesktopRequest)} /></div>}
      <footer className="execution-assistant__composer">

        {pendingAcp && <div className="execution-assistant__reference-notice" role="status">
          <p>上一条原生消息的接收结果尚未确认。核对原提交只读取结果；当前新输入会保留。</p>
          <button type="button" disabled={busy} onClick={() => void confirmAcpSubmission()}>核对原提交</button>
        </div>}
        {Object.keys(documentReferenceIssues).length > 0 && <div className="execution-assistant__reference-notice" role="status">
          <p>{Object.entries(documentReferenceIssues).map(([id, issue]) => `${documentNames[id] ?? '原文档'}：${issue}`).join('；')}。文字和附件仍保留。</p>
          <div><button type="button" disabled={busy} onClick={() => void changeSelection(false, true)}>重新引用当前文档</button>
            <button type="button" disabled={busy} onClick={() => void changeSelection(true, true)}>重新引用当前选区</button></div>
        </div>}
        {fileReferences.length > 0 && <div className="execution-assistant__references" aria-label="本条消息的文件引用">
          {fileReferences.map(value => {
            const identity = fileReferenceIdentity(value), name = value.path.split(/[\\/]/).at(-1) ?? value.path
            const focused = currentFile && focusPathKey(currentFile.path) === focusPathKey(value.path) ? currentFile : undefined
            return <div className="execution-assistant__chip" key={identity}>
              <ReferenceFilename name={name} path={value.path} />
              <ReferenceScopePicker name={name} path={value.path} label={fileReferenceLabel(value)} location={fileReferenceLocation(value)}
                options={fileScopeOptions(value.path, focused)} disabled={busy} onSelect={choice => switchFileScope(value, choice)} />
              <button type="button" aria-label={`${value.pinned ? '取消固定' : '固定'} ${name}`} disabled={busy} title={value.pinned ? '取消固定' : '固定引用'}
                onClick={() => updateFilePins(value.pinned ? filePinsRef.current.filter(item => fileReferenceIdentity(item) !== identity)
                  : [...filePinsRef.current, { ...value, pinned: true }])}>{value.pinned ? <Pin size={13} /> : <PinOff size={13} />}</button>
              <button type="button" aria-label={`移除文件引用 ${name}`} title="仅移除本次输入的引用" disabled={busy} onClick={() => {
                removedFileAutomatic.current.add(identity)
                updateFilePins(filePinsRef.current.filter(item => fileReferenceIdentity(item) !== identity))
                setReferenceTurn(turn => turn + 1)
              }}><X size={13} /></button>
            </div>
          })}
        </div>}
        {(documents.length > 0 || contextFrozen) && <div className="execution-assistant__references" aria-label="本条消息的引用">
          {documents.map(value => {
            const identity = referenceIdentity(value), name = documentNames[value.documentId] ?? '已绑定文档'
            const file = openFiles.find(file => file.documentId === value.documentId)
            const details = documentReferenceDetails[identity]
            const path = file?.path ?? details?.path
            const choices = documentScopeOptions(value, currentDocuments.find(current => current.documentId === value.documentId),
              file?.format === 'glx' || file?.format === 'flow' || Boolean(value.selection?.some(target => 'surfaceId' in target || target.kind === 'course-object')))
            return <div className="execution-assistant__chip" key={identity}>
              <ReferenceFilename name={name} path={path} />
              <ReferenceScopePicker name={name} path={path} label={value.selection?.length ? value.displayLabel ?? '所选内容' : '整个文档'}
                location={details?.location ?? documentReferenceLocation(value)}
                options={choices.map(option => ({ ...option, available: Boolean(option.target) }))} disabled={busy}
                onSelect={choice => { const target = choices.find(option => option.id === choice)?.target; if (target) switchDocumentScope(value, target) }} />
              <button type="button" aria-label={`${value.pinned ? '取消固定' : '固定'} ${name} ${value.displayLabel ?? ''}`} disabled={busy} onClick={() => {
                const toggled = documentsRef.current.map(reference => referenceIdentity(reference) === referenceIdentity(value) ? { ...reference, pinned: !reference.pinned } : reference)
                const refs = mergeAutomaticReferences(toggled, splitComposerReferences(currentDocuments), removedAutomatic.current)
                documentsRef.current = refs; setDocuments(refs); const frozen = refs.some(reference => reference.pinned); contextFrozenRef.current = frozen; setContextFrozen(frozen)
                void persist(refs).catch(() => setError('引用草稿未保存，请重试。'))
              }} title={value.pinned ? '取消固定' : '固定引用'}>{value.pinned ? <Pin size={13} /> : <PinOff size={13} />}</button>
              <button type="button" aria-label={`移除引用 ${name}${value.displayLabel ? ` ${value.displayLabel}` : ''}`} title="移除引用" disabled={busy} onClick={() => void removeDocumentReferences(referenceIdentity(value))}><X size={13} /></button>
            </div>
          })}
          {contextFrozen && documents.length === 0 && <span className="execution-assistant__chip is-muted">本条消息不引用文档</span>}
        </div>}
        {(active && !attachmentOwners.some(owner => owner.conversation.conversationId === active.conversationId)
          ? [...attachmentOwners, { conversation: active, directory: root ?? undefined, value: attachments }] : attachmentOwners).map(owner => <div key={owner.conversation.conversationId} hidden={owner.conversation.conversationId !== active?.conversationId}>
        <AttachmentComposer workspaceDirectory={owner.directory} value={owner.conversation.conversationId === active?.conversationId ? attachments : owner.value}
          disabled={owner.conversation.conversationId !== active?.conversationId || busy}
          onBusyChange={value => setAttachmentBusyOwners(current => {
            if (current.has(owner.conversation.conversationId) === value) return current
            const next = new Set(current); if (value) next.add(owner.conversation.conversationId); else next.delete(owner.conversation.conversationId); return next
          })} onChange={(value, previous) => changeOwnedAttachments(owner.conversation, previous, value)}>
          {actions => owner.conversation.conversationId !== active?.conversationId ? null : <div className="execution-assistant__input-row">
            <div className="execution-assistant__plus" ref={plusRef}>
              <button type="button" className="execution-assistant__plus-button" aria-label="添加" aria-haspopup="menu" aria-expanded={plusOpen}
                disabled={!active || busy} onClick={event => togglePopup('plus', event.currentTarget)}>+</button>
              {plusOpen && <div ref={popupRef} className="execution-assistant__popup" role="menu" aria-label="添加内容" style={{ left: popupPosition.left, bottom: popupPosition.bottom }}>
                <button type="button" role="menuitem" disabled={!actions.canAdd} onClick={() => { setPlusOpen(false); actions.addFiles() }}>添加附件（图片或文档）</button>
                <button type="button" role="menuitem" disabled={!actions.canReference} onClick={() => { setPlusOpen(false); actions.referenceWorkspace() }}>引用工作空间文件</button>
                <button type="button" role="menuitem" onClick={() => void changeFocusedReference('file')}>{currentFileScopes ? '引用当前文件' : '引用当前文档'}</button>
                <button type="button" role="menuitem" onClick={() => void changeFocusedReference('focus')}>引用当前选区</button>
                {currentFileScopes?.filter(option => option.id !== 'file').map(option => <button key={option.id} type="button" role="menuitem"
                  disabled={!option.available} onClick={() => void changeFocusedReference(option.id)}>引用{option.label}</button>)}
                <p>也可以直接粘贴或拖入图片、文档。</p>
              </div>}
            </div>
            <ConversationInput inputRef={composerRef} value={draft} disabled={!active} readOnly={busy} workspaceDirectory={owner.directory} actions={actions}
              onFocus={() => { setPlusOpen(false); setPermissionOpen(false) }}
              onCompositionStart={() => { composingRef.current = true }} onCompositionEnd={() => { composingRef.current = false }} onKeyDown={onComposerKeyDown}
              onChange={value => { setDraft(value); draftRef.current = value }} onBlur={() => { void persist().catch(failure => setError(failure instanceof Error ? failure.message : '草稿未保存，请重试。')) }}
              onModel={acpExternal ? () => nativeModelRef.current?.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')?.click() : toggleModelMenu} onPermission={() => { const anchor = permissionRef.current?.querySelector<HTMLButtonElement>('button'); if (anchor) togglePopup('permission', anchor) }}
              onNewConversation={() => void create()} onReference={selection => void changeFocusedReference(selection ? 'focus' : 'file')}
              onReferencePage={() => void changeFocusedReference('page')} onReferenceObject={() => void changeFocusedReference('object')} />
            {owner.conversation.conversationId === active?.conversationId && <div className="execution-assistant__actions">
            {!acpExternal && window.desktopAPI?.captureAuthoringObservation && <VisualRegionButton
              documents={currentDocuments} disabled={!actions.canAdd || busy || attachmentBusy} report={setError}
              add={(bytes, region) => { actions.addRegion(bytes, region); requestAnimationFrame(() => composerRef.current?.focus()) }} />}
            {acpExternal && (acpState?.phase === 'prompting' || acpState?.phase === 'authenticating') && <button type="button" aria-label="停止原生 Agent" title="停止原生 Agent" onClick={() => { void operateAcp({ action: 'cancel' }).catch(failure => setError(failure instanceof Error ? failure.message : '停止未完成')) }}><Square size={15} /></button>}
            {run && run.status === 'running' && api?.browserControl && taskBrowser?.runId === run.runId
              && taskBrowser.state !== 'stopped' && (taskBrowser.pageUrl || taskBrowser.state === 'human' || taskBrowser.state === 'transition')
              && <>{api.browserViewport && <button type="button" disabled={busy || taskBrowser.state === 'human' || taskBrowser.state === 'transition'}
                aria-label={browserPanelOpen ? '收起任务网页' : '查看任务网页'} title={browserPanelOpen ? '收起任务网页' : '查看任务网页'} onClick={() => setBrowserPanelOpen(value => !value)}><Monitor size={15} /></button>}
              <button type="button" disabled={busy || taskBrowser.state === 'transition' || (taskBrowser.state !== 'human' && !!api.browserViewport && !browserViewportReady)} title={taskBrowser.pageUrl}
                aria-label={taskBrowser.state === 'human' ? '完成操作，继续任务' : taskBrowser.state === 'transition' ? '正在切换浏览器…' : '接管当前网页'}
                onClick={() => void controlBrowser(taskBrowser.state === 'human' ? 'resume' : 'takeover')}>
                {taskBrowser.state === 'human' ? <Play size={15} /> : <Hand size={15} />}</button></>}
            {!acpExternal && run && ['queued', 'running', 'stopping'].includes(run.status) && <button type="button" aria-label={run.status === 'stopping' ? '正在停止…' : '停止当前'} title="停止当前" onClick={() => void stop()} disabled={busy || run.status === 'stopping'}><Square size={15} /></button>}
            {!acpExternal && run?.status === 'running' && submissions.some(item => item.state === 'queued') && <button type="button" aria-label="停止并暂停后续" title="停止并暂停后续" disabled={busy} onClick={() => void stop(true)}><Pause size={15} /></button>}
            {!acpExternal && run && ['queued', 'running'].includes(run.status) && <button type="button" onClick={() => { composerRef.current?.focus(); void submit('adjust') }}
              disabled={!active || busy || attachmentBusy || !draft.trim() || attachments.length > 0 || permission !== recordedPermissionMode(run.input.permission)}
              aria-label="调整当前任务" title="在原任务的范围内继续；新增材料或权限请加入队列。"><Pencil size={15} /></button>}
            <button type="button" className="primary-button" aria-label={!acpExternal && run && ['queued', 'running', 'stopping'].includes(run.status) ? '加入队列' : '发送'} title={!acpExternal && run && ['queued', 'running', 'stopping'].includes(run.status) ? '加入队列' : '发送'} onClick={() => { composerRef.current?.focus(); void submit('queue') }} disabled={!active || busy || Boolean(acpState && ['installing', 'switching', 'authenticating'].includes(acpState.phase)) || Boolean(pendingAcp) || attachmentBusy || Boolean(api?.acp && !acpState) || acpExternal && acpState?.phase !== 'ready' || (!draft.trim() && attachments.length === 0)}>{!acpExternal && run && ['queued', 'running', 'stopping'].includes(run.status) ? <ListPlus size={16} /> : <Send size={16} />}</button>
          </div>}
          </div>}
        </AttachmentComposer></div>)}
        <div className="execution-assistant__toolbar" ref={toolbarRef}>
          <div className="execution-assistant__permission" ref={permissionRef}>
            <button type="button" className="execution-assistant__permission-button" aria-label={nativeModeLabel ? `${nativePermissionMode ? '原生权限' : 'Agent 工作模式'}：${nativeModeLabel}` : `${acpExternal ? '果铃工具' : ''}权限：${permissionLabels[permission]}`} aria-haspopup="menu" aria-expanded={permissionOpen}
              title={nativeModeLabel ? `${nativeMode!.name}：${nativeModeLabel}` : `${permissionLabels[permission]}：${permissionDescriptions[permission]}`} onClick={event => togglePopup('permission', event.currentTarget)}>
              {nativeModeLabel ? <><span>{nativeModeLabel}</span><ChevronDown size={11} /></> : <><span aria-hidden="true">{permission === 'read-only' ? '👁' : permission === 'ask' ? '✋' : '✓'}</span>{permissionShortLabels[permission]}</>}</button>
            {permissionOpen && <div ref={popupRef} className="execution-assistant__popup execution-assistant__popup--permission" role="menu" aria-label="权限模式"
              style={{ left: popupPosition.left, bottom: popupPosition.bottom }}>
              {nativeMode?.type === 'select' && <div className="execution-assistant__native-mode" role="group" aria-label={nativePermissionMode ? '原生权限模式' : 'Agent 工作模式'}>
                <strong>{nativePermissionMode ? '原生权限' : '工作模式'}</strong>
                {nativeMode.options.map(option => <button type="button" key={option.value} role="menuitemradio" aria-checked={nativeMode.currentValue === option.value}
                  disabled={busy || acpState?.phase !== 'ready'} title={option.description} onClick={() => { void chooseNativeMode(option.value) }}>
                  <span>{option.name}</span>{option.description && <small>{option.description}</small>}
                </button>)}
              </div>}
              {acpExternal && <strong className="execution-assistant__tool-permission-label">果铃工具访问</strong>}
              {executionPermissionModes.map(mode => <button type="button" role="menuitemradio" aria-checked={mode === permission} key={mode} onClick={() => choosePermission(mode)}>
                <span>{permissionLabels[mode]}</span><small>{permissionDescriptions[mode]}</small></button>)}
              <p>{acpExternal ? '工具访问仅控制果铃工具；原生 Agent 按自己的权限运行。' : '只影响之后发送的任务；正在运行的任务保持发送时的权限。'}</p>
            </div>}
          </div>
          {acpExternal && acpState && <div className="execution-assistant__native-controls" ref={nativeModelRef}>
            <AcpConfigurationPicker snapshot={acpState} kind="model" onConfigure={values => operateAcp({ action: 'configure', values } as AcpDesktopRequest)} />
            <AcpConfigurationPicker snapshot={acpState} kind="effort" onConfigure={values => operateAcp({ action: 'configure', values } as AcpDesktopRequest)} />
          </div>}
          {!acpExternal && <div className="execution-assistant__composer-model" aria-label="当前模型" title={modelDescription}>
            <span className={configured ? 'is-ready' : 'is-unavailable'} aria-hidden="true" />
            {/* Like common agents, the model summary itself opens the model menu. */}
            <button ref={modelButtonRef} type="button" aria-label="切换模型" aria-describedby={modelSummaryId} aria-expanded={modelMenuOpen} aria-controls="assistant-model-choices" onClick={toggleModelMenu}>
              <span id={modelSummaryId}>{modelSummary}{!configured && conversationSelection ? ' · 不可用' : ''}</span>
              <span aria-hidden="true">▾</span>
            </button>
            {modelMenuOpen && createPortal(<div ref={modelMenuRef} id="assistant-model-choices" className="execution-assistant__model-menu" role="group" aria-label="对话模型选择"
              style={{ left: modelMenuPosition.left, bottom: modelMenuPosition.bottom, width: modelMenuPosition.width }}>
              <strong>下次任务使用</strong>
              <div className="execution-assistant__model-list" role="group" aria-label="全部连接与模型">
                  <input aria-label="搜索模型" value={modelQuery} onChange={event => setModelQuery(event.target.value)} placeholder="搜索模型或连接" />
                  {matchingModelGroups.map(group => {
                    const key = group.entry ? `${group.id}:${group.entry.connection.revision}` : undefined
                    const available = group.entry?.hasCredential && !group.entry.revoked
                    return <div className="execution-assistant__model-group" key={group.id} role="group" aria-label={`连接 ${group.label}`}>
                      <strong>{group.label}</strong>
                      {!available && <small>连接不可用</small>}
                      {group.options.map(modelChoice)}
                      {group.options.length === 0 && <p>{!available ? '该连接当前不可用。'
                        : key && !modelCatalogs[key] && !modelCatalogErrors[key] ? '正在读取模型目录…' : '暂无匹配的模型。'}</p>}
                      {key && modelCatalogErrors[key] && <div className="execution-assistant__catalog-error"><p>{modelCatalogErrors[key]}</p>
                        <button type="button" onClick={() => { if (group.entry) refreshModelCatalog(group.entry) }}>重试目录</button></div>}
                    </div>
                  })}
                  {matchingModelGroups.length === 0 && <p>{query ? '没有匹配的模型或连接。' : '还没有连接。可以接入 API 或登录 ChatGPT。'}</p>}
              </div>
              {favoriteError && <p role="alert">{favoriteError}</p>}
              <p>{bodyStreamingLabel(bodyStreaming)}</p>
              <button type="button" className="execution-assistant__manage-models" onClick={() => { setModelMenuOpen(false); setSettingsEntry('chatgpt-oauth'); setSettingsOpen(true) }}>登录 ChatGPT（OAuth）…</button>
              <button type="button" className="execution-assistant__manage-models" onClick={() => { setModelMenuOpen(false); setSettingsEntry('default'); setSettingsOpen(true) }}>管理模型与连接…</button>
            </div>, document.body)}
          </div>}
          {!acpExternal && <div className="execution-assistant__composer-effort">
            <button ref={effortButtonRef} type="button" aria-label="切换思考强度" aria-expanded={effortMenuOpen}
              aria-controls="assistant-effort-choices" title="思考强度" onClick={toggleEffortMenu}>
              {selectedEffort ? effortLabels[selectedEffort] : '默认'}<ChevronDown size={11} />
            </button>
            {effortMenuOpen && createPortal(<div ref={modelMenuRef} id="assistant-effort-choices"
              className="execution-assistant__model-menu execution-assistant__effort-menu" role="group" aria-label="思考强度选择"
              style={{ left: modelMenuPosition.left, bottom: modelMenuPosition.bottom, width: modelMenuPosition.width,
                maxHeight: Math.max(0, window.innerHeight - modelMenuPosition.bottom - 8) }}>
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
                {knowledgeError && <small>{knowledgeError}</small>}
              </div>}
            </div>, document.body)}
          </div>}

        </div>
        <small id="assistant-composer-hint" className="execution-assistant__composer-hint">Enter 发送 · Shift + Enter 换行</small>
      </footer>
    </div>
    <ExecutionSettingsPanel open={settingsOpen} entry={settingsEntry} onClose={() => setSettingsOpen(false)} api={settingsAPI}
      onSaved={setSettings} />
    <ConfirmDialog open={pendingRestore !== null} title="输入框已有另一份草稿" message="恢复这条消息会替换当前文字、附件和引用。可以先保留当前输入，原消息仍在历史中。"
      confirmLabel="替换为这条消息" cancelLabel="保留当前输入"
      details={pendingRestore && <pre className="execution-assistant__restore-preview">{pendingRestore.text || `附件 ${pendingRestore.attachments.length} 个`}</pre>}
      onCancel={cancelRestore}
      onConfirm={() => { if (pendingRestore) applyRestoredSubmission(pendingRestore) }} />
    {externalAPI && <ExternalMcpPanel open={externalOpen} onClose={() => setExternalOpen(false)} api={externalAPI} />}
  </section>
})
