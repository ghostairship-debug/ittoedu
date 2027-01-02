import { freezeStudioSubmission, studioRequiresWrite } from '../../../shared/workbench/studioPlan'
import { WorkflowLibraryStore } from '../WorkflowLibraryStore'
import { AcpExecutionController } from '../external/acp/AcpExecutionController'
import { receiveAcpImage } from '../external/acp/AcpImageResult'
import type { AcpSnapshotEvent } from '../../../shared/workbench/acpDesktop'
import { isAcpExternalAgentId } from '../../../shared/workbench/acp'
import type { AcpSessionSegment } from '../../../shared/workbench/acp'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { executionDesktopRequestSchema, executionDocumentReferenceSchema, executionContentOutputSchema, executionSelectionTargetSchema, glxFocusLabel, matchesDisclosedSelection, acpOfficeOnlyIssue, officeOnlyIssue, restoreOfficeOnly, type ConversationHomeInput, type ExecutionDocumentReference, type ExecutionSendInput, type ExecutionSendResult, type ExecutionSubmissionRecord, type RendererTimingStamp } from '../../../shared/workbench/executionDesktop'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { originalMessageTarget, type ConversationMessage, type ConversationRecord } from '../../../shared/workbench/conversations'
import { userMessageWindow } from '../../../shared/workbench/executionUserMessageWindow'
import type { ExecutionTimelineViewInput } from '../../../shared/workbench/executionDesktop'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionEvent, ExecutionEventInput } from '../../../shared/workbench/executionEvents'
import type { EditEvent } from '../../../shared/workbench/editSession'
import { modelAcceptsImages, needsVisionRole, type ModelChatMessage, type ModelSelection } from '../../../shared/workbench/modelProvider'
import { originalMedia, type InputContext } from '../../../shared/workbench/attachments'
import { videoInputRoute } from '../../../shared/workbench/executionSettings'
import { isRegionLocation } from '../../../shared/workbench/visualRegion'
import { directOutputIssue, parseExecutionCommand, type ExecutionRunRecord, type ExecutionStart } from '../../../shared/workbench/execution'
import { directHtmlRepresentation } from './directHtml'
import { conversationHistoryIndex } from './ConversationHistoryIndex'
import { selectedHtmlField } from './ordinaryReply'
import { messageAttachments, regionAttachmentCount, retainedAttachments, PayloadCompiler } from '../../../core/execution/PayloadCompiler'
import { AttachmentError, AttachmentService, type AttachmentLiveConversation } from '../attachments/AttachmentService'
import { ExecutionSettingsError, type ExecutionSettingsStore } from '../providers/ExecutionSettingsStore'
import type { DocumentHostService } from '../DocumentHostService'
import { ConversationStore, ConversationStoreError } from '../conversations/ConversationStore'
import { ThinExecutionEngine, type ThinExecutionEngineOptions, type PageReply, trustedRunDocumentIds } from './thin/ThinExecutionEngine'
import { ChatGPTImageProvider } from '../images/ChatGPTImageProvider'
import { OpenAIImagesApiProvider } from '../images/OpenAIImagesApiProvider'
import { imageRoute } from '../images/imageRoute'
import { ExecutionRunStore } from './ExecutionRunStore'
import { captureMainTiming, ExecutionEventStore, type ExecutionTimingMark, type ExecutionTimingStage } from './ExecutionEventStore'
import { ExecutionDelegationProjection } from './ExecutionDelegationProjection'
import { ExecutionSubmissionStore, referencesOfficeDraft, type StoredExecutionSubmission } from './ExecutionSubmissionStore'
import { findOfficeDraft, officeDraftSession } from '../office/OfficeDrafts'
import { EditSessionService } from './EditSessionService'
import { OpenAIChatProvider } from '../providers/OpenAIChatProvider'
import { ChatGPTResponsesProvider, OpenAIResponsesProvider, type ChatGPTResponsesProviderOptions } from '../providers/ChatGPTResponsesProvider'
import { AnthropicMessagesProvider } from '../providers/AnthropicMessagesProvider'
import { routeModelProviders, serializeModelPayload } from '../providers/ModelProviderRouter'
import { DesktopOperationError } from '../../errors'
import { DEFAULT_PERMISSION_MODE, recordedPermissionMode, isInsideRoot } from '../../../shared/workbench/executionPermission'
import { executionInputError } from './executionInputErrors'
import { ExecutionChangeReviewService } from '../review/ExecutionChangeReviewService'
import type { HostArtifactDeliveryService } from './HostArtifactDeliveryService'
import { forkDraftFromCheckpoint, indexUserCheckpoint } from './CheckpointForkService'
import { deliveryReply, executionFinalReply, terminalModelFailure } from './executionOutcome'
import { continueDocumentTargets } from './continuationTargets'
import { ElementChangeTracker } from './ElementChangeTracker'
import { diagnosticLog } from '../../diagnosticLog'
import { containsTarget, readTarget } from '../../../core/tools/ToolTargets'
import { matchesSavedDocument } from './savedDocumentBinding'
import { isSourceDocumentModel } from '../../../shared/workbench/document'
import type { ElementChangeView, ElementRevertResult } from '../../../shared/workbench/executionDesktop'
import { snapshotSelectedLessonMaterials } from './MaterialReadTools'
import type { DelegationJobService, DelegationJobSnapshot } from '../delegation/DelegationJobService'
import type { ExecutionDelegationChildIdentity, ExecutionDelegationChildView } from '../../../shared/workbench/delegation'
import { emptyExecutionProjection, HTML_DRAFT_COMMIT_ITEM_ID } from '../../../shared/workbench/executionEvents'
import { taskTargetDeclaration } from '../../../shared/workbench/taskTargetContext'
import { freezeSpeechSelection } from '../speechSelection'
import { freezeImageSelections } from '../images/frozenImageRoles'
import { freezeSearchSelection } from '../network/SearchRouter'
import { defaultSearchSettings } from '../../../shared/workbench/searchSettings'

export interface ExecutionDesktopServiceOptions {
  brainExecutors?: ThinExecutionEngineOptions['brainExecutors']
  subscribePreview?: ThinExecutionEngineOptions['subscribePreview']
  samplePageFrames?: ThinExecutionEngineOptions['samplePageFrames']
  delivery?: ThinExecutionEngineOptions['delivery']
  media?: ThinExecutionEngineOptions['media']
  oauthCredentialResolver?: ChatGPTResponsesProviderOptions['credentialResolver']
  directory: string
  documents: DocumentHostService
  settings: ExecutionSettingsStore
  authorizeWorkspaceRoot(root: string): Promise<{ resolvedPath: string }>
  /** A separate transport can be supplied by deterministic real-host fixtures. Production uses fetch. */
  fetch?: typeof fetch
  attachments?: AttachmentService
  /** Same durable job owner; injectable for deterministic desktop behavior checks. */
  delegation?: DelegationJobService
}
interface TimelineView {
  conversationId: string; owner: string
  history?: { workspaceId: string; requestedRevision: number; requestedOffset: number; revision: number; offset: number; messages: ConversationMessage[] }
}
function conversationAttachmentIds(record: ConversationRecord): string[] {
  return [...new Set([...record.attachmentIds, ...retainedAttachments(record.inputAttachments),
    ...record.messages.flatMap(message => message.attachmentIds)])]
}
/** A refusal Main words itself: its fixed text is the reason the teacher sees. */
const refused = (message: string) => new DesktopOperationError('execution-operation-refused', '会话操作未完成', message, '当前输入、附件和已应用的修改已保留。')
/** Fixed reasons for the conversation record's own refusals. */
const conversationStoreReasons: Record<ConversationStoreError['code'], readonly [message: string, suggestion: string]> = {
  'revision-conflict': ['会话刚被另一项操作更新（例如任务结束时写入的回复），这次操作没有生效。', '请再操作一次，会按最新记录处理；当前输入和已应用的修改已保留。'],
  'conversation-not-found': ['会话已不存在。', '请选择现有会话或新建会话；文件与已应用的修改没有删除。'],
  'workspace-not-found': ['会话所在的工作空间记录已不存在。', '请重新打开工作空间；文件与已应用的修改没有删除。'],
  'home-conflict': ['已有内容或已设定所属位置的会话不会改变归属。', '可以新建会话，再为它选择所属位置。'],
  'store-corrupt': ['会话记录无法读取或不符合当前格式，本次没有写入。', '请查看诊断记录；文件与已应用的修改没有改变。'],
  'identity-conflict': ['会话或工作空间身份与已有记录冲突，本次没有写入。', '请重试；若仍失败，请查看诊断记录。'],
}
const operationTitles: Partial<Record<string, string>> = { draft: '草稿未保存', 'rename-conversation': '会话名称未保存' }
/** Every operation failure leaves with one fixed, specific reason; other exception text (paths, provider payloads) never crosses IPC. */
function operationFailure(error: unknown, type: unknown): DesktopOperationError {
  const title = typeof type === 'string' ? operationTitles[type] : undefined
  if (error instanceof DesktopOperationError)
    return title ? new DesktopOperationError(error.code, title, error.message, error.suggestion, { cause: error.cause }) : error
  if (error instanceof ConversationStoreError) {
    const [message, suggestion] = conversationStoreReasons[error.code]
    return new DesktopOperationError(`execution-store-${error.code}`, title ?? '会话操作未完成', message, suggestion, { cause: error })
  }
  return new DesktopOperationError('execution-operation-failed', title ?? '会话操作未完成', '会话服务暂时无法完成操作。',
    '请重试；若仍失败，请查看诊断记录。当前输入、附件和已应用的修改已保留。', { cause: error })
}
/** The space's session list leaves out the conversations behind element AI cards (M15). */
function listed(records: ConversationRecord[]): ConversationRecord[] { return records.filter(record => !record.element) }
// A quoted HTML view can be reattached to its own journal just like a file pin.
// Editable ranges still need their original selection and are not restored here.
const restorableSourcePin = (reference: ExecutionDocumentReference) => reference.pinned === true
  && !reference.selection?.length && !reference.glxSelection && !reference.canvasPoint
  && reference.writable.every(target => target.kind === 'document')
/** An object or document block that still exists is the same target after other edits; a text range never is. */
function targetStillExists(snapshot: DocumentSnapshot, target: ExecutionDocumentReference['writable'][number]): boolean {
  if (target.kind !== 'course-instance' && target.kind !== 'course-surface' && target.kind !== 'html-author-field' && target.kind !== 'source-asset') return false
  if (target.kind === 'html-author-field' && target.source) return false
  try { readTarget(snapshot.model, target); return true } catch { return false }
}
/** A mapped field keeps its original selected slot and grant; only its source location follows. */
function mappedContentOutput(input: ExecutionSendInput, documents: ExecutionDocumentReference[]): ExecutionSendInput['contentOutput'] {
  const output = input.contentOutput
  if (!output) return output
  const referenceIndex = input.documents.findIndex(document => document.documentId === output.documentId
    && document.selection?.some(target => JSON.stringify(target) === JSON.stringify(output.target)))
  const original = input.documents[referenceIndex]
  const index = original?.selection?.findIndex(target => JSON.stringify(target) === JSON.stringify(output.target)) ?? -1
  const target = index >= 0 ? documents[referenceIndex]?.selection?.[index] : undefined
  return target ? executionContentOutputSchema.parse({ ...output, target }) : output
}
/** Main owns spaces, task freezes and runs. Mounting a view only reads/subscribes. */
export class ExecutionDesktopService {
  readonly conversations: ConversationStore
  readonly workflowLibrary: WorkflowLibraryStore
  readonly engine: ThinExecutionEngine
  readonly runs: ExecutionRunStore
  readonly events: ExecutionEventStore
  readonly submissions: ExecutionSubmissionStore
  readonly edits: EditSessionService
  readonly attachments: AttachmentService
  readonly changeReview: ExecutionChangeReviewService
  readonly artifacts: HostArtifactDeliveryService
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly stoppingConversations = new Set<string>()
  private readonly submitting = new Set<ExecutionSendInput>()
  private readonly timelineViews = new Map<string, Map<string, TimelineView>>()
  private readonly acpControllers = new Map<string, Promise<AcpExecutionController>>()
  private acpSink?: (event: AcpSnapshotEvent) => void
  private closing = false
  private shutdownPromise?: Promise<void>
  private readonly elementChanges = new Map<string, ElementChangeTracker>()
  private eventSink?: (event: ExecutionEvent) => void
  private readonly delegationProjection: ExecutionDelegationProjection
  private unsubscribeChildJobs?: () => void
  private editSink?: (event: EditEvent) => void
  private elementDraftRecovered?: (workspaceId: string) => void
  private externalRevoker?: (input: { workspaceId: string; conversationId: string; portIds: string[] }) => Promise<void>
  private imageRetention?: {
    prepare(input: { workspaceId: string; conversationId: string; runIds: readonly string[] }): Promise<void>
    abort(input: { workspaceId: string; conversationId: string }): void
    collect(): void
  }
  private initialization?: Promise<void>
  private recoveryAndRebindPromise?: Promise<void>
  private readonly recoveryIssues = new Map<string, string>()
  constructor(private readonly options: ExecutionDesktopServiceOptions) {
    this.conversations = new ConversationStore({ directory: path.join(options.directory, 'conversations') })
    this.workflowLibrary = new WorkflowLibraryStore(options.directory)
    this.runs = new ExecutionRunStore(path.join(options.directory, 'runs'))
    this.events = new ExecutionEventStore({ directory: path.join(options.directory, 'events') })
    this.delegationProjection = new ExecutionDelegationProjection({ readRun: runId => this.engine.read(runId),
      readBlob: (conversation, ref) => this.events.readBlob(conversation, ref),
      jobAnchor: (runId, operationId) => this.engine.delegationTimelineAnchor(runId, operationId),
      readJob: async (runId, jobId) => (await this.delegationOwner()).status(runId, jobId),
      publishedJob: async jobId => (await this.delegationOwner()).publishedChildJob(jobId),
      viewJob: job => this.delegationView(job),
      append: event => this.events.append(event), onError: error => {
        void diagnosticLog.append({ source: 'main', message: '子任务时间线更新失败', details: {
          error: error instanceof Error ? error.message : String(error),
        } })
      } })
    this.events.subscribe(event => {
      this.delegationProjection.enqueue(event)
      // Display follows the existing ordered event owner without blocking an external business receipt.
      if (event.type === 'document.save' && (event.data.saveStatus === 'saved' || event.data.saveStatus === 'failed'))
        this.timing(event.conversationId, event.taskId, `${event.eventId}:save-fact`, 'save.fact-observed', {
          sourceWallTimeMs: event.time, detail: { documentId: event.data.documentId, saveStatus: event.data.saveStatus },
        })
      this.eventSink?.(event)
    })
    this.submissions = new ExecutionSubmissionStore(path.join(options.directory, 'submissions'))
    options.documents.setTaskReferenceReader(documentId => this.hasDocumentTaskReferences(documentId))
    this.edits = new EditSessionService(options.documents.registry, options.documents.tools)
    this.changeReview = new ExecutionChangeReviewService(options.documents, path.join(options.directory, 'change-review'))
    this.artifacts = options.documents.artifactDeliveries
    this.attachments = options.attachments ?? new AttachmentService({ directory: path.join(options.directory, 'attachments') })
    const chat = new OpenAIChatProvider({ credentialResolver: connection => options.settings.resolveCredential(connection), fetch: options.fetch,
      onTransportDiagnostic: diagnostic => diagnosticLog.append({ source: 'main', message: 'OpenAI Chat transport failure', details: {
        chatTransportPhase: diagnostic.phase, chatTransportClass: diagnostic.errorClass,
        chatHttpResponseReceived: diagnostic.httpResponseReceived,
        ...(diagnostic.errorCode ? { code: diagnostic.errorCode } : {}),
        ...(diagnostic.httpStatus !== undefined ? { httpStatus: diagnostic.httpStatus } : {}),
      } }),
      onProtocolShape: shape => diagnosticLog.append({ source: 'main', message: 'OpenAI Chat tool fragment protocol', details: {
        chatToolCode: shape.code, chatToolType: shape.type, chatToolIndex: shape.index, chatToolHasFunction: shape.hasFunction } }) })
    const oauthCredentialResolver: ChatGPTResponsesProviderOptions['credentialResolver'] = options.oauthCredentialResolver ?? (async (connection, resolveOptions) =>
      (await import('../providers/executionSettingsService.js')).resolveOAuthCredential(connection, resolveOptions))
    const oauth = new ChatGPTResponsesProvider({ credentialResolver: oauthCredentialResolver, fetch: options.fetch })
    const responses = new OpenAIResponsesProvider({ credentialResolver: connection => options.settings.resolveCredential(connection), oauthCredentialResolver, fetch: options.fetch })
    const anthropic = new AnthropicMessagesProvider({ credentialResolver: connection => options.settings.resolveCredential(connection), fetch: options.fetch })
    const provider = routeModelProviders({ 'openai-chat': chat, 'chatgpt-responses': oauth, 'openai-responses': responses, 'anthropic-messages': anthropic })
    const serializePayload = serializeModelPayload
    const oauthImages = new ChatGPTImageProvider({ credentialResolver: oauthCredentialResolver, fetch: options.fetch })
    const apiImages = new OpenAIImagesApiProvider({ credentialResolver: connection => options.settings.resolveCredential(connection), fetch: options.fetch })
    this.engine = new ThinExecutionEngine({
      workflowLibrary: this.workflowLibrary,
      documents: options.documents, gateway: options.documents.tools, runs: this.runs, events: this.events,
      provider, brainExecutors: options.brainExecutors, delivery: options.delivery, media: options.media,
      samplePageFrames: options.samplePageFrames, subscribePreview: options.subscribePreview,
      materials: this.attachments, initialCompiler: new PayloadCompiler({ attachments: this.attachments, serializePayload }),
      imageFor: (input, operation) => {
        const role = input.toolSelections?.images[operation === 'generate' ? 'imageGenerate' : 'imageEdit']
        if (!role) return
        return { selection: { connection: role.connection, imageModel: role.model },
          provider: { generate: (request, references, control) =>
            (imageRoute(request) === 'chatgpt-oauth' ? oauthImages : apiImages).generate(request, references, control) } }
      },
      setAdvancementMode: (conversationId, advancementMode, isCurrent) => this.serial(conversationId, async () => {
        if (isCurrent && !isCurrent()) throw new Error('推进方式已有更新的用户决定，旧选择未接受')
        for (const space of await this.conversations.listWorkspaces()) {
          const conversation = await this.conversations.readConversation({ workspaceId: space.workspaceId, conversationId })
          if (!conversation) continue
          if (isCurrent && !isCurrent()) throw new Error('推进方式已有更新的用户决定，旧选择未接受')
          await this.conversations.setAdvancementMode({ workspaceId: space.workspaceId, conversationId, advancementMode })
          return
        }
        throw new Error('会话已不存在，推进偏好未写入')
      }),
      onPageReply: conversationId => {
        if (this.submissions.hasPendingInput(conversationId))
          void this.serial(conversationId, () => this.startNext(conversationId)).catch(() => undefined)
      },
      onRunSettled: (conversationId, runId, taskId) => {
        // Enqueue synchronously before a view can read the conversation. Never
        // block Engine.stop on the serial owner that requested the stop.
        void this.serial(conversationId, () => this.afterRunEnd(runId))
          .catch(() => this.recoveryIssues.set(runId, '任务已经结束，回复或队列未能同步，原记录已保留。'))
        this.recordElementResult(taskId)
      } })
    this.edits.subscribe(event => this.editSink?.(event))
  }
  setSinks(events?: (event: ExecutionEvent) => void, edits?: (event: EditEvent) => void,
    acp?: (event: AcpSnapshotEvent) => void, elementDraftRecovered?: (workspaceId: string) => void) {
    this.eventSink = events; this.editSink = edits; this.acpSink = acp; this.elementDraftRecovered = elementDraftRecovered
  }
  private bindChildJobs(owner: DelegationJobService): void {
    if (!this.unsubscribeChildJobs) this.unsubscribeChildJobs = owner.subscribeChildren?.(job => this.delegationProjection.enqueueJob(job))
  }
  async releaseTimelineClient(clientId: string): Promise<void> {
    const views = this.timelineViews.get(clientId)
    this.timelineViews.delete(clientId)
    if (views) await Promise.all([...views.values()].map(view => this.events.release(view.conversationId, view.owner)))
  }
  private async releaseTimeline(clientId: string, consumerId: string, conversationId: string): Promise<void> {
    const views = this.timelineViews.get(clientId), view = views?.get(consumerId)
    if (!view || view.conversationId !== conversationId) return
    views!.delete(consumerId)
    if (!views!.size) this.timelineViews.delete(clientId)
    await this.events.release(view.conversationId, view.owner)
  }
  private retainTimeline(clientId: string, consumerId: string, conversationId: string): TimelineView {
    let views = this.timelineViews.get(clientId)
    const previous = views?.get(consumerId)
    if (previous?.conversationId === conversationId) return previous
    if (previous) void this.events.release(previous.conversationId, previous.owner)
    if (!views) { views = new Map(); this.timelineViews.set(clientId, views) }
    const owner = `view:${JSON.stringify([clientId, consumerId])}`
    const view = { conversationId, owner }
    views.set(consumerId, view)
    this.events.retain(conversationId, owner)
    return view
  }
  private async readTimelineView<T>(input: ExecutionTimelineViewInput, client: { id: string; isCurrent(): boolean } | undefined,
    read: (view: TimelineView, messages: readonly ConversationMessage[], revision: number, offset: number) => Promise<T>): Promise<T> {
    if (!client?.isCurrent()) throw refused('任务过程视图已关闭')
    const view = this.retainTimeline(client.id, input.consumerId, input.conversationId)
    const current = () => client.isCurrent() && this.timelineViews.get(client.id)?.get(input.consumerId) === view
    try {
      const requestedOffset = input.userHistoryOffset ?? 0
      let history = view.history
      if (!history || history.workspaceId !== input.workspaceId || history.requestedRevision !== input.userHistoryRevision || history.requestedOffset !== requestedOffset) {
        const conversation = await this.serial(input.conversationId, () => this.required(input.workspaceId, input.conversationId))
        if (!current()) throw refused('任务过程视图已关闭')
        const selected = userMessageWindow(conversation.messages, requestedOffset)
        history = { workspaceId: input.workspaceId, requestedRevision: input.userHistoryRevision, requestedOffset,
          revision: conversation.revision, offset: selected.offsetFromLatest, messages: selected.messages }
        view.history = history
      }
      const result = await read(view, history.messages, history.revision, history.offset)
      if (!current()) throw refused('任务过程视图已关闭')
      return result
    } finally {
      if (!client.isCurrent() && this.timelineViews.get(client.id)?.get(input.consumerId) === view)
        await this.releaseTimeline(client.id, input.consumerId, input.conversationId)
    }
  }
  /** Preserve queued input, stop live runs, then drain their ordinary result/conversation writes. */
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.closing = true
    const stopping = Promise.all([this.engine.shutdown(), ...[...this.acpControllers.values()].map(async controller => (await controller).dispose())])
    this.shutdownPromise = (async () => {
      await Promise.all([this.initialization?.then(() => this.recoveryAndRebindPromise?.catch(() => undefined)), stopping])
      this.unsubscribeChildJobs?.()
      // Terminal runs can enqueue their replies while another conversation is draining.
      do {
        while (this.queues.size) await Promise.allSettled([...this.queues.values()])
        await this.engine.settleDocumentBindings()
        await this.events.flushPending()
        await this.delegationProjection.flush()
        await this.events.flushPending()
      } while (this.queues.size)
      await Promise.all([...this.timelineViews.keys()].map(clientId => this.releaseTimelineClient(clientId)))
      this.releaseElementChanges()
    })()
    return this.shutdownPromise
  }
  /** Actual service-owned references; live cards retain their inverse while still open. */
  runtimeCounts() {
    return { queues: this.queues.size, elementChanges: this.elementChanges.size, recoveryIssues: this.recoveryIssues.size,
      engine: this.engine.runtimeCounts() }
  }
  private timing(conversationId: string, taskId: string, markId: string, stage: ExecutionTimingStage,
    extra: Pick<ExecutionTimingMark, 'sourceWallTimeMs' | 'detail'> = {},
    stamp = captureMainTiming()): void {
    void this.events.recordTiming({ conversationId, taskId, markId, stage, ...stamp, ...extra }).catch(() => undefined)
  }
  private rendererTiming(conversationId: string, taskId: string, markId: string,
    stage: Extract<ExecutionTimingStage, `renderer.${string}`>, stamp: RendererTimingStamp,
    detail?: ExecutionTimingMark['detail']): void {
    void this.events.recordTiming({ conversationId, taskId, markId, stage, process: 'renderer', clock: 'performance.now',
      ...stamp, ...(detail ? { detail } : {}) }).catch(() => undefined)
  }
  async appendExternalEvent(input: ExecutionEventInput): Promise<void> {
    this.events.enqueue(input)
  }
  setExternalRevoker(revoker?: (input: { workspaceId: string; conversationId: string; portIds: string[] }) => Promise<void>) { this.externalRevoker = revoker }
  setImageRetention(retention?: ExecutionDesktopService['imageRetention']) { this.imageRetention = retention }
  private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const operation = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(action)
    this.queues.set(id, operation)
    void operation.finally(() => { if (this.queues.get(id) === operation) this.queues.delete(id) }).catch(() => undefined)
    return operation
  }
  private ready(): Promise<void> {
    if (this.initialization) return this.initialization
    const initialization = (async () => {
      // Fast segment: restore the durable identity any operation may reference by id.
      // The slow segment below (engine.recover + submission rebind + queue drain) must not block the UI or
      // a first create-conversation; it is still awaited by every submit path through recoveryAndRebindPromise.
      const runs = await this.runs.list()
      const inFlight = runs.filter(run => ['queued', 'running', 'stopping'].includes(run.status))
      for (const record of inFlight) {
        for (const reference of record.input.documents) {
          if (!this.options.documents.registry.has(reference.documentId)) {
            // Preserve the durable identity needed for receipt lookup. A conflicting open binding remains an explicit gap.
            const restored = await this.options.documents.internalAPI.restore(reference.documentId).catch(() => undefined)
            if (restored) await this.engine.observeDocumentSnapshot(restored)
          }
        }
      }
      // Reading the submissions records unreadable files, so the first workspace read reports them with the runs.
      await this.submissions.list().catch(() => undefined)
      // Cards are transient; unsubmitted input survives as an ordinary recoverable conversation draft. This
      // changes which conversations exist, so the fast conversation list must already see it.
      await this.clearElementCards().catch(() => undefined)
      void this.awaitRecoveryAndRebind(inFlight)
    })()
    this.initialization = initialization
    // A real initialization failure is retryable on the next explicit operation, not cached forever.
    void initialization.catch(() => { if (this.initialization === initialization) this.initialization = undefined })
    return initialization
  }
  /** A failed background pass is retryable by the next operation that needs recovered state.
   * Startup-only card and pause cleanup must not run again against live conversations. */
  private awaitRecoveryAndRebind(inFlight?: ExecutionRunRecord[]): Promise<void> {
    if (this.recoveryAndRebindPromise) return this.recoveryAndRebindPromise
    const recovery = (async () => {
      // Older Agent switches left a pause even with no work to resume. The
      // UI only offers pause for an existing queue, never for future sends.
      if (inFlight && !this.runs.recoveryIssues.length)
        await this.submissions.clearEmptyPauses(new Set(inFlight.map(run => run.input.conversationId)))
          .catch(() => this.recoveryIssues.set('queue-pauses', '队列暂停记录未能恢复，原记录保留。'))
      await this.engine.recover()
      const refreshed = await this.runs.list()
      const submissions = await this.submissions.list()
      for (const record of submissions.filter(value => ['queued', 'starting', 'accepted'].includes(value.state))) {
        try {
          const run = refreshed.find(value => record.steeringRunId
            ? value.runId === record.steeringRunId && value.steering?.some(adjustment => adjustment.submissionId === record.submissionId)
            : value.input.taskId === record.submissionId)
          const conversation = await this.conversations.readConversation(record)
          if (!conversation) { await this.retireOrphanedSubmission(record, run); continue }
          if (run) {
            await this.bindRun(record, run)
            if (!['queued', 'running', 'stopping'].includes(run.status)) await this.collectReply(run)
          }
          else if (record.steeringRunId) {
            await this.submissions.update(record.submissionId, { state: 'failed', updatedAt: Date.now(), failure: { code: 'steering-unconfirmed', message: '原任务没有确认这份调整；输入已保留，未作为新任务自动发送。' } })
            await this.restoreFailedDraft(record)
          } else if (record.state === 'starting') await this.submissions.update(record.submissionId, { state: 'failed', updatedAt: Date.now(),
            failure: { code: 'submission-outcome-unknown', message: '应用中断时启动结果未知；未自动重发，请核对后重试新消息。' } })
        } catch { this.recoveryIssues.set(record.submissionId, '一项旧提交无法恢复，已保留；其他会话仍可使用。') }
      }
      const queuedConversations = [...new Set(submissions.filter(value => value.state === 'queued').map(value => value.conversationId))]
      for (const conversationId of queuedConversations) await this.serial(conversationId, () => this.startNext(conversationId))
        .catch(() => { this.recoveryIssues.set(conversationId, '一项旧会话队列未恢复，已保留且未重新发出。') })
      // A release intent written before a prior crash is reconciled only after run and
      // submission recovery has rebuilt the current conversation references.
      await this.collectAttachmentReleases().catch(() => undefined)
    })()
    this.recoveryAndRebindPromise = recovery
    void recovery.catch(() => {
      if (this.recoveryAndRebindPromise === recovery) this.recoveryAndRebindPromise = undefined
    })
    return recovery
  }
  private async retireOrphanedSubmission(record: StoredExecutionSubmission, run?: ExecutionRunRecord): Promise<void> {
    // Deleting a conversation retires its dispatch, not its durable receipts or unknown outcomes.
    if (run && ['queued', 'running', 'stopping'].includes(run.status)) await this.engine.stop(run.runId)
    if (record.failure?.code === 'conversation-deleted' && record.state === 'accepted') return
    const failure = { code: 'conversation-deleted', message: '原会话已删除；此提交仅保留历史和回执，不会恢复会话或重新执行。未确认的请求结果仍为未知。' }
    if (record.state === 'queued' && !run) {
      await this.cancelQueued(record.submissionId, failure)
      return
    }
    await this.submissions.update(record.submissionId, {
      state: run || record.runId ? 'accepted' : 'failed',
      ...(run ? { runId: run.runId } : {}), updatedAt: Date.now(),
      failure,
    })
  }
  private async collectAttachmentReleases(): Promise<void> {
    const live: AttachmentLiveConversation[] = []
    for (const workspace of await this.conversations.listWorkspaces())
      for (const conversation of await this.conversations.listConversations(workspace.workspaceId)) {
        live.push({ workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
          attachmentIds: await this.ownedConversationAttachments(conversation) })
      }
    await this.attachments.collectConversationReleases(live)
  }
  private async builtinAgentSelected(conversationId: string): Promise<boolean> {
    const controller = this.acpControllers.get(conversationId)
    if (!controller) return true
    const state = (await controller).host.snapshot
    return state.selectedAgentId === 'builtin' && state.phase === 'idle'
  }
  private acpController(input: { workspaceId: string; conversationId: string }): Promise<AcpExecutionController> {
    const existing = this.acpControllers.get(input.conversationId)
    if (existing) return existing
    const pending = (async () => {
      const conversation = await this.required(input.workspaceId, input.conversationId)
      if (conversation.element) throw refused('元素编辑卡继续使用果铃内置 Agent；请在主会话中选择原生 Agent')
      const workspace = await this.conversations.readWorkspace(input.workspaceId)
      if (!workspace) throw refused('工作空间已不存在')
      const cwd = (await this.options.authorizeWorkspaceRoot(workspace.rootPath)).resolvedPath
      const controller = new AcpExecutionController({ ...input, cwd, runs: this.runs,
        htmlDocuments: this.options.documents,
        runtimeDirectory: path.join(this.options.directory, 'acp'),
        receiveImage: async (runId, image, assertActive) => receiveAcpImage(image, { cwd, root: workspace.rootPath, assertActive,
          images: (await import('../workbenchToolServices.js')).workbenchImageService(),
          readFile: filename => this.options.documents.agentFiles.readAuthorizedFile({ runId, workspaceRoot: cwd, permission: 'read-only', assertActive }, filename),
        }),
        read: () => this.required(input.workspaceId, input.conversationId),
        readSegments: () => this.readAcpSegments(input.conversationId),
        readExecution: async () => { await this.events.flushPending(); return this.events.snapshot(input.conversationId) },
        readExecutionBlob: ref => this.events.readBlob(input.conversationId, ref),
        canReplaceUnpersistedSession: (segment, acceptedRunIds) => this.externalRunsPrecedeAcpSession(input.conversationId, acceptedRunIds, segment),
        prepareDocuments: request => this.serial(request.conversationId, () => this.prepareDocuments(request)),
        committedGlxTurn: (submissionId, runId, document) => {
          try {
            const session = this.options.documents.registry.get(document.documentId)
            const base = session.readRevision(document.revision)
            if (!session.glx || base?.epoch !== document.epoch) return
            const change = new ElementChangeTracker(input.conversationId, document.documentId, [], session, base)
            change.bindRun(runId)
            change.finish()
            this.releaseElementChanges(input.conversationId)
            this.elementChanges.set(submissionId, change)
          } catch { /* An unavailable inverse cannot turn an accepted external commit into a failed task. */ }
        },
        update: change => this.serial(input.conversationId, async () => {
          const current = await this.required(input.workspaceId, input.conversationId), patch = change(current)
          return patch ? this.conversations.updateConversation({ ...input, expectedRevision: current.revision, patch }) : current
        }),
        stopBuiltin: async () => {
          // Switching also runs on the way back to builtin. Protect any waiting
          // work without turning an empty queue into a permanent user pause.
          await this.serial(input.conversationId, async () => {
            if (this.submissions.hasPendingInput(input.conversationId)) await this.submissions.pause(input.conversationId)
          })
          const current = await this.required(input.workspaceId, input.conversationId)
          for (const id of this.engine.pendingTurnIds(current.conversationId).reverse()) {
            const stopped = await this.engine.stop(id)
            if (!stopped || ['queued', 'running', 'stopping'].includes(stopped.status)) throw refused('内置任务尚未停止，Agent 尚未切换')
          }
          await this.options.documents.settleSaveObservations(); await this.engine.settleDocumentBindings()
          await this.serial(input.conversationId, async () => undefined)
        },
        append: event => this.appendExternalEvent(event), flush: () => this.events.flushPending(),
        onSnapshot: snapshot => this.acpSink?.({ ...input, snapshot }),
        openDocumentation: async url => { await (await import('electron')).shell.openExternal(url) },
        artifactFacts: () => this.options.documents.registry.listIdentities().flatMap(snapshot => snapshot.binding.kind === 'file' && isInsideRoot(cwd, snapshot.binding.path)
          ? [{ path: snapshot.binding.path, documentId: snapshot.documentId, revision: `${snapshot.epoch}:${snapshot.revision}`,
            dirty: snapshot.dirty, ...this.options.documents.registry.get(snapshot.documentId).readUndoHead() }] : []),
        createBinding: async binding => (await import('../external/externalDesktopService.js')).createAcpDomainBinding({ ...input, ...binding }),
      })
      return controller
    })()
    this.acpControllers.set(input.conversationId, pending)
    void pending.catch(() => { if (this.acpControllers.get(input.conversationId) === pending) this.acpControllers.delete(input.conversationId) })
    return pending
  }
  private async readAcpSegments(conversationId: string): Promise<AcpSessionSegment[]> {
    await this.events.flushPending()
    const segments = new Map<string, AcpSessionSegment>()
    let after = 0
    for (;;) {
      const page = await this.events.readPage({ conversationId, after, limit: 500 })
      for (const event of page.events) {
        const segment = await this.acpSegmentFromEvent(event)
        if (segment) segments.set(segment.id, segment)
      }
      if (!page.hasMore) break
      if (page.cursor <= after) throw new Error('ACP 历史读取未能前进，未重新创建原生会话')
      after = page.cursor
    }
    return [...segments.values()]
  }
  private async acpSegmentFromEvent(event: ExecutionEvent): Promise<AcpSessionSegment | undefined> {
    if (event.source !== 'external-mcp' || event.type !== 'run.state' || event.itemId !== 'native-session') return
    const output = event.data.outputRef
      ? Buffer.from(await this.events.readBlob(event.conversationId, event.data.outputRef)).toString('utf8') : event.data.output
    if (!output) return
    let value: Record<string, unknown>
    try { value = JSON.parse(output) as Record<string, unknown> } catch { return }
    if (!value || value.kind !== 'acp-session-segment' || typeof value.id !== 'string' || !value.id
      || !isAcpExternalAgentId(value.agentId)
      || typeof value.nativeSessionId !== 'string' || !value.nativeSessionId
      || typeof value.startedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt))) return
    return { id: value.id, agentId: value.agentId as AcpSessionSegment['agentId'], nativeSessionId: value.nativeSessionId, startedAt: value.startedAt,
      ...(value.protocolVersion === 1 || value.protocolVersion === 2 ? { protocolVersion: value.protocolVersion } : {}),
      ...(typeof value.nativeCommand === 'string' ? { nativeCommand: value.nativeCommand } : {}),
      ...(typeof value.nativeVersion === 'string' ? { nativeVersion: value.nativeVersion } : {}),
      ...(typeof value.adapterVersion === 'string' ? { adapterVersion: value.adapterVersion } : {}),
      ...(typeof value.updateWarning === 'string' ? { updateWarning: value.updateWarning } : {}),
      ...(typeof value.recoveryFailure === 'string' ? { recoveryFailure: value.recoveryFailure } : {}),
      ...(typeof value.endedAt === 'string' ? { endedAt: value.endedAt } : {}),
      ...(typeof value.modelId === 'string' ? { modelId: value.modelId } : {}),
      ...(typeof value.effort === 'string' ? { effort: value.effort } : {}),
      ...(value.configurationChoices && typeof value.configurationChoices === 'object' && !Array.isArray(value.configurationChoices)
        && Object.values(value.configurationChoices).every(choice => typeof choice === 'string' || typeof choice === 'boolean')
        ? { configurationChoices: value.configurationChoices as Record<string, string | boolean> } : {}) }
  }
  private async externalRunsPrecedeAcpSession(conversationId: string, acceptedRunIds: readonly string[], recovery: AcpSessionSegment): Promise<boolean> {
    await this.events.flushPending()
    const earlierRuns = new Set<string>()
    let after = 0
    for (;;) {
      const page = await this.events.readPage({ conversationId, after, limit: 500 })
      for (const event of page.events) {
        const segment = await this.acpSegmentFromEvent(event)
        // The first segment of the same native history is the boundary, including earlier resumptions.
        if (segment?.agentId === recovery.agentId && segment.nativeSessionId === recovery.nativeSessionId) {
          return acceptedRunIds.every(runId => earlierRuns.has(runId))
        }
        if (!segment && event.source === 'external-mcp' && event.type === 'run.state' && event.itemId === 'native-session') return false
        if (event.source === 'external-mcp') earlierRuns.add(event.runId)
      }
      if (!page.hasMore || page.cursor <= after) return false
      after = page.cursor
    }
  }
  private async required(workspaceId: string, conversationId: string): Promise<ConversationRecord> {
    const record = await this.conversations.readConversation({ workspaceId, conversationId })
    if (!record) throw new DesktopOperationError('conversation-deleted', '会话已不存在', '原会话已删除或无法找到。', '请选择现有会话或新建会话；文件与已应用的修改没有删除。')
    return record
  }
  private async installedDelegation() {
    const owner = this.options.delegation ?? (await import('../workbenchToolServices.js')).installedWorkbenchDelegation()
    if (owner && !this.closing) this.bindChildJobs(owner)
    return owner
  }
  private async delegationOwner(): Promise<DelegationJobService> {
    const owner = await this.installedDelegation()
    if (!owner) throw new Error('子任务服务尚未安装')
    return owner
  }
  private delegationView(job: DelegationJobSnapshot): ExecutionDelegationChildView {
    const target = taskTargetDeclaration(job.targetContext) ?? job.target
    const executionKind = job.executionKind === 'readonly' || job.executionKind === 'acp' ? job.executionKind : undefined
    return { parentRunId: job.runId, jobId: job.jobId, ...(job.childRunId ? { childRunId: job.childRunId } : {}),
      ...(executionKind ? { executionKind } : {}),
      goal: job.goal ?? (executionKind === 'readonly' ? '只读分析' : executionKind === 'acp' ? 'ACP 子任务' : '原生子任务'),
      status: job.status, terminal: job.terminal, stopped: job.stopped, updatedAt: job.updatedAt,
      ...(target ? { target } : {}),
      ...(job.delivery ? { delivery: job.delivery } : {}), ...(job.resumedFrom ? { resumedFrom: job.resumedFrom } : {}),
      ...(job.documentDelivery ? { documentDelivery: { documentId: job.documentDelivery.documentId, status: job.documentDelivery.status } } : {}),
      ...(job.role ? { role: job.role } : {}), ...(job.reason ? { reason: job.reason } : {}),
      artifacts: job.artifacts.map(({ name, byteLength }) => ({ name, byteLength })) }
  }
  /** Walking host-owned lineage grants inspection/control of this tree, never document authority. */
  private async delegationSource(input: ExecutionDelegationChildIdentity & { type: string }) {
    const conversation = await this.required(input.workspaceId, input.conversationId)
    const visited = new Set<string>()
    let parentId = input.parentRunId
    while (!conversation.runIndex.builtinRunIds.includes(parentId)) {
      if (visited.has(parentId)) throw refused('子任务关系无法核实')
      visited.add(parentId)
      const parent = await this.engine.read(parentId)
      if (!parent?.delegatedBy) throw refused('子任务不属于当前会话')
      parentId = parent.delegatedBy.runId
    }
    const parent = await this.engine.read(input.parentRunId)
    if (!parent) throw refused('父任务记录不存在')
    const owner = await this.delegationOwner(), job = await owner.status(input.parentRunId, input.jobId)
    const nativeOnly = input.type === 'delegation-message' || input.type === 'delegation-resume'
    const acpControl = job.executionKind === 'acp' && (input.type === 'delegation-child' || input.type === 'delegation-stop')
    if (job.executionKind !== 'native' && !acpControl && (nativeOnly || job.executionKind !== 'readonly'))
      throw refused(nativeOnly ? '该作业不支持补充消息或续接' : '该作业不是可查看的子任务')
    const child = !acpControl && job.childRunId ? await this.engine.read(job.childRunId) : null
    if (child && (child.delegatedBy?.runId !== input.parentRunId || child.delegatedBy.jobId !== input.jobId))
      throw refused('子任务运行关系与作业回执不一致')
    return { owner, job, child, parent }
  }
  private async changeReviewSource(input: { workspaceId: string; conversationId: string; runId: string }): Promise<{ run: ExecutionRunRecord; workspaceRoot: string }> {
    const run = await this.engine.read(input.runId)
    if (!run) throw refused('本次运行记录不存在')
    if (run.input.conversationId !== input.conversationId) throw refused('运行不属于当前会话')
    const conversation = await this.required(input.workspaceId, input.conversationId)
    if (!conversation.runIndex.builtinRunIds.includes(input.runId)) throw refused('运行不属于当前工作空间会话')
    const workspace = await this.conversations.readWorkspace(input.workspaceId)
    if (!workspace) throw refused('当前工作空间不存在')
    const root = (await this.options.authorizeWorkspaceRoot(workspace.rootPath)).resolvedPath
    return { run, workspaceRoot: root }
  }
  private async checkpointSource(input: { workspaceId: string; conversationId: string; runId: string }) {
    const { run } = await this.changeReviewSource(input)
    const conversation = await this.required(input.workspaceId, input.conversationId)
    const ids = [...new Set([...run.input.documents.map(document => document.documentId), ...Object.keys(run.documentPaths ?? {})])]
    const contentVersions = await Promise.all(ids.map(async documentId => {
      try { return { documentId, revision: (await this.options.documents.registry.get(documentId).drain()).revision } }
      catch { return { documentId, revision: null } }
    }))
    return { run, conversation, checkpoint: indexUserCheckpoint({ run, conversation, contentVersions }) }
  }
  private async workspace(root: string | null) {
    const rootPath = root ? (await this.options.authorizeWorkspaceRoot(root)).resolvedPath : path.join(this.options.directory, 'space')
    if (!root) await fs.mkdir(rootPath, { recursive: true })
    const canonical = await fs.realpath(rootPath), key = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
    const existing = (await this.conversations.listWorkspaces()).find(space => key(space.rootPath) === key(canonical))
    const workspace = existing ?? await this.conversations.registerWorkspace({ workspaceId: randomUUID(), rootPath: canonical, managed: root === null, authorization: root === null ? 'managed' : 'user-selected' })
    return { workspace, conversations: listed(await this.conversations.listConversations(workspace.workspaceId)),
      archivedDrafts: this.options.documents.archivedDrafts,
      recoveryIssues: [...this.runs.recoveryIssues, ...this.submissions.recoveryIssues, ...this.engine.recoveryIssues.values(), ...this.recoveryIssues.values(), ...this.options.documents.recoveryIssues] }
  }
  private async validateHome(workspaceId: string, home: ConversationHomeInput): Promise<ConversationHomeInput> {
    const space = await this.conversations.readWorkspace(workspaceId)
    if (!space) throw refused('会话工作空间不存在')
    const root = await fs.realpath(space.rootPath)
    const candidate = await fs.realpath(path.join(root, ...home.path.split('/')))
    const relative = path.relative(root, candidate)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw refused('会话所属位置不在工作空间内')
    const stat = await fs.stat(candidate)
    if (home.kind === 'file' ? !stat.isFile() : !stat.isDirectory()) throw refused('会话所属位置类型已改变')
    return { kind: home.kind, path: relative.split(path.sep).join('/') }
  }
  private refs(documents: ExecutionDocumentReference[]) {
    const { registry } = this.options.documents
    return documents.map(document => {
      const session = restorableSourcePin(document) && registry.has(document.documentId) ? registry.get(document.documentId) : undefined
      const binding = session && !session.glx ? session.readIdentity().binding : undefined
      return { contextRefId: document.referenceId ?? document.documentId, documentId: document.documentId,
        ...(binding?.kind === 'file' && { pinnedPath: binding.path }),
        ...(document.htmlFocus && { htmlFocus: document.htmlFocus }),
        ...(document.glxSelection && { glxSelection: document.glxSelection }),
        ...(document.officeOnly && { officeOnly: document.officeOnly }),
        ...(document.canvasPoint && { canvasPoint: document.canvasPoint }),
        ...(document.referenceId ? { referenceId: document.referenceId } : {}), ...(document.pinned !== undefined ? { pinned: document.pinned } : {}),
        ...(document.displayLabel ? { displayLabel: document.displayLabel } : {}), epoch: document.epoch, revision: document.revision, writeScope: document.writable, ...(document.selection?.length ? { selection: document.selection } : {}) }
    })
  }
  private samePinnedDraftReferences(current: ConversationRecord, documents: ExecutionDocumentReference[]): boolean {
    // Automatic references follow the current view; continuing still uses the original task's freeze.
    // Only changed explicit references represent another draft, as in the composer's continuation check.
    const pinned = (refs: ConversationRecord['frozenContextRefs']) => refs.filter(ref => ref.pinned === true).map(ref => ({
      documentId: ref.documentId, epoch: ref.epoch, revision: ref.revision, writable: ref.writeScope ?? [],
      ...(ref.htmlFocus && { htmlFocus: ref.htmlFocus }),
      ...(ref.officeOnly && { officeOnly: ref.officeOnly }),
      ...(ref.selection?.length ? { selection: ref.selection } : {}),
    }))
    const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
    return canonical(pinned(current.frozenContextRefs)) === canonical(pinned(this.refs(documents)))
  }
  private digest(input: ExecutionSendInput): string {
    return createHash('sha256').update(JSON.stringify({ workspaceId: input.workspaceId, conversationId: input.conversationId,
      text: input.text, advancementMode: input.advancementMode ?? null, documents: input.documents, attachments: input.attachments ?? [], mode: input.mode ?? 'queue',
      brainExecutor: input.brainExecutor,
      retryOfRunId: input.retryOfRunId ?? null, permission: input.permission ?? DEFAULT_PERMISSION_MODE,
      ...(input.steeringRunId ? { steeringRunId: input.steeringRunId } : {}),
      ...(input.studioPlan ? { studioPlan: input.studioPlan } : {}),
      ...(input.orchestration ? { orchestration: input.orchestration } : {}),
      ...(input.directOutput ? { directOutput: input.directOutput } : {}),
      ...(input.editPageId ? { editPageId: input.editPageId } : {}),
      ...(input.contentOutput ? { contentOutput: input.contentOutput } : {}),
      ...(input.materials ? { materials: input.materials } : {}),
      ...(input.fileContext ? { fileContext: input.fileContext } : {}),
      ...(input.webAuthorization ? { webAuthorization: input.webAuthorization } : {}) })).digest('hex')
  }
  private async publicSubmission(record: StoredExecutionSubmission,
    queue?: Pick<ExecutionSubmissionRecord, 'position' | 'queuePausedReason'>): Promise<ExecutionSubmissionRecord> {
    const { schemaVersion: _schemaVersion, digest: _digest, start: _start, attachmentIds: _attachmentIds,
      conversationRevision: _conversationRevision, continuation: _continuation, officeDraftBases: _officeDraftBases, ...value } = structuredClone(record)
    if (record.state === 'queued') {
      if (queue) return { ...value, ...queue }
      const queued = (await this.submissions.list()).filter(item => item.conversationId === record.conversationId && item.state === 'queued')
      value.position = queued.findIndex(item => item.submissionId === record.submissionId) + 1
      value.queuePausedReason = await this.submissions.pausedReason(record.conversationId)
    }
    return value
  }
  private async submissionResult(record: StoredExecutionSubmission): Promise<ExecutionSendResult> {
    const conversation = await this.required(record.workspaceId, record.conversationId)
    const run = record.runId ? await this.engine.read(record.runId) ?? undefined : undefined
    return { submission: await this.publicSubmission(record), conversation, ...(run ? { run } : {}) }
  }
  private async activeRun(conversation: ConversationRecord): Promise<ExecutionRunRecord | null> {
    for (const runId of [...conversation.runIndex.builtinRunIds].reverse()) {
      const run = await this.engine.read(runId)
      if (run && ['queued', 'running', 'stopping'].includes(run.status)) return run
    }
    return null
  }
  private continuation(runId: string): { runId: string; facts: string } {
    // The predecessor may still be running. Engine.start rebuilds the facts and
    // unresolved effects from its journal after settlement.
    return { runId, facts: '' }
  }
  private async prepareDocuments(input: Pick<ExecutionSendInput, 'workspaceId' | 'conversationId' | 'documents' | 'permission'> & { restorePins?: boolean }) {
    const conversation = await this.required(input.workspaceId, input.conversationId)
    if (input.restorePins) {
      const workspace = await this.conversations.readWorkspace(input.workspaceId)
      if (!workspace || conversation.element) return input.documents
      return Promise.all(input.documents.map(async reference => {
        if (!restorableSourcePin(reference)) return reference
        const pin = conversation.frozenContextRefs.find(item => item.pinned && item.documentId === reference.documentId
          && item.epoch === reference.epoch && !item.selection?.length && !item.selectionId
          && !!item.htmlFocus === !!reference.htmlFocus && (!item.htmlFocus || item.referenceId === reference.referenceId)
          && item.writeScope?.every(scope => scope.kind === 'document'))
        if (!pin) return reference
        // Preserve unresolved pins for the existing removal/reselection UI. A broken
        // reference cannot prevent a second, valid pin from being restored.
        const restored = await this.options.documents.restorePinnedSource(pin.documentId, workspace.rootPath, pin.pinnedPath)
          .catch(() => undefined)
        return restored ? { ...reference, epoch: restored.epoch, revision: restored.revision } : reference
      }))
    }
    return Promise.all(input.documents.map(async reference => {
      try {
        return await continueDocumentTargets(this.options.documents.registry.get(reference.documentId), reference, new Set(),
          { followCurrent: reference.pinned === true })
      } catch (error) { throw executionInputError('document-range-changed', error) }
    }))
  }

  private officeDraftBases(context: ExecutionSendInput['fileContext']) {
    if (!context || context.officeCard) return
    const bases: Record<string, string> = {}
    for (const reference of context.references) {
      const session = officeDraftSession(reference.fileVersion)
      if (!session) continue
      const draft = findOfficeDraft(this.options.documents.artifacts, reference.path)
      if (draft?.sessionId === session) bases[session] = draft.baseVersion
    }
    return Object.keys(bases).length ? bases : undefined
  }

  // Only explicit, validated retries can follow an Office draft across a restart.
  // Keep the submitted focus. A newly selected cell is not the original question.
  private continuationFiles(source: StoredExecutionSubmission) {
    const context = structuredClone(source.start.fileContext)
    if (!context || context.officeCard) return context
    for (const reference of context.references) {
      const session = officeDraftSession(reference.fileVersion)
      if (!session) continue
      const draft = findOfficeDraft(this.options.documents.artifacts, reference.path)
      if (!draft) throw refused(`请打开原任务的「${path.basename(reference.path)}」后继续，避免读到磁盘旧稿。`)
      if (draft.sessionId !== session && (draft.baseVersion !== source.officeDraftBases?.[session]
        || draft.base.fileVersion !== draft.baseVersion))
        throw refused(`无法确认「${path.basename(reference.path)}」是原任务的保存版本，请核对当前文件后重新选择。`)
      const { fileVersion, bindingVersion } = draft.binding
      Object.assign(reference, { fileVersion, bindingVersion })
      for (const file of context.openFiles) if (file.path === reference.path)
        Object.assign(file, { fileVersion, bindingVersion })
    }
    return context
  }

  private async prepareSubmission(input: ExecutionSendInput, current: ConversationRecord, digest: string,
    frozenContext?: InputContext['context']): Promise<StoredExecutionSubmission> {
    // A verified continuation can carry an older submission's original card.
    const issue = officeOnlyIssue(input.retryOfRunId ? restoreOfficeOnly(input.documents, input.fileContext) : input.documents, input.fileContext)
    if (issue) throw refused(issue)
    const studioProposal = current.element?.documentId.startsWith('studio:') && !input.documents.length && !input.fileContext
    if (studioProposal && (input.permission !== 'read-only' || input.orchestration || input.studioPlan))
      throw refused('请在画布中核对修改建议，运行流程需从工作流画布发起。')
    const studio = input.studioPlan && freezeStudioSubmission(input.studioPlan, input.text, input.mode)
    const instruction = input.orchestration === 'workflow' ? parseExecutionCommand(input.text).instruction : input.text
    const attachments = [...input.attachments ?? []]
    // Main owns the permission level: read-only tasks receive no writable scope whatever the renderer sent.
    const permission = input.permission ?? DEFAULT_PERMISSION_MODE
    const space = await this.conversations.readWorkspace(current.workspaceId)
    if (!space) throw refused('会话工作空间不存在')
    if (permission === 'read-only') input = { ...input, documents: input.documents.map(document => ({ ...document, writable: [] })) }
    if (!input.text.trim() && !attachments.length && !input.materials?.selections.length) throw executionInputError('empty-input')
    let explicitImages = false, inlineVideo = false, imageCount = 0, representationBytes = 0
    this.timing(input.conversationId, input.submissionId, `${input.submissionId}:attachments:start`, 'submission.attachments.started',
      { detail: { attachmentCount: regionAttachmentCount(attachments) } })
    try {
      const snapshots = new Map<string, ReturnType<AttachmentService['readSnapshot']>>()
      for (const reference of messageAttachments(attachments)) {
        if (!snapshots.has(reference.attachmentId)) snapshots.set(reference.attachmentId, this.attachments.readSnapshot(reference.attachmentId))
        const source = await snapshots.get(reference.attachmentId)!.catch(error => {
          if (error instanceof AttachmentError && ['corrupt-snapshot', 'corrupt-blob'].includes(error.code)
            || (error as NodeJS.ErrnoException)?.code === 'ENOENT') throw executionInputError('attachment-unavailable', error)
          throw error
        })
        if (input.directOutput === 'html' && !directHtmlRepresentation(source, reference))
          throw refused('新建网页支持直接附上的原图和以参考文件保留的 UTF-8 网页（.html 或 .htm）。其他材料请贴入说明或作为普通任务发送。')
        if (reference.delivery === 'source') {
          if (!source.representations.some(rep => rep.id === reference.representationId)) throw executionInputError('attachment-unavailable')
          continue
        }
        // The compiler reads and verifies the original once when preparing the payload.
        const media = originalMedia(source)
        if (media?.id === reference.representationId) {
          representationBytes += media.blobRef.byteLength
          if (reference.delivery === 'inline' && media.mediaType.startsWith('video/')) inlineVideo = true
          continue
        }
        const read = await this.attachments.readRepresentation(reference.attachmentId, reference.representationId, source).catch(error => {
          if (error instanceof AttachmentError && ['representation-unavailable', 'corrupt-snapshot', 'corrupt-blob'].includes(error.code)
            || (error as NodeJS.ErrnoException)?.code === 'ENOENT') throw executionInputError('attachment-unavailable', error)
          throw error
        })
        representationBytes += read.bytes.byteLength
        if (read.representation.kind === 'image') { explicitImages = true; imageCount++ }
      }
      this.timing(input.conversationId, input.submissionId, `${input.submissionId}:attachments:end`, 'submission.attachments.finished',
        { detail: { outcome: 'completed', attachmentCount: regionAttachmentCount(attachments), imageCount, representationBytes } })
    } catch (error) {
      this.timing(input.conversationId, input.submissionId, `${input.submissionId}:attachments:failed`, 'submission.attachments.finished',
        { detail: { outcome: 'failed', attachmentCount: regionAttachmentCount(attachments), imageCount, representationBytes } })
      throw error
    }
    const documents: ExecutionStart['documents'][number][] = []
    const preparedReferences: ExecutionDocumentReference[] = []
    const boundReadPaths: string[] = []
    for (const original of input.documents) {
      let reference = original
      let snapshot: DocumentSnapshot
      try { snapshot = await this.options.documents.registry.get(reference.documentId).drain() }
      catch (error) { throw executionInputError('document-session-changed', error) }
      if (input.directOutput === 'text') {
        if (snapshot.model.kind !== 'text' || snapshot.model.resources.glx
          || !/\.html?$/i.test(snapshot.binding.kind === 'file' ? snapshot.binding.path : snapshot.binding.suggestedName))
          throw refused('请在网页中重新选择需要改写的文字。')
      }
      if (snapshot.epoch !== reference.epoch && !reference.pinned) throw executionInputError('document-session-changed')
      if (reference.htmlFocus && !isHtmlDocument(snapshot)) throw executionInputError('document-range-changed')
      if (!snapshot.model.resources.glx && reference.selection?.some(target => target.kind === 'source-asset'))
        throw executionInputError('document-range-changed')
      if (snapshot.binding.kind === 'file') boundReadPaths.push(snapshot.binding.path)
      if (reference.pinned || snapshot.revision !== reference.revision) {
        try { reference = await continueDocumentTargets(this.options.documents.registry.get(reference.documentId), reference, new Set(), { followCurrent: reference.pinned === true }) }
        catch (error) { throw executionInputError('document-range-changed', error) }
      }
      // M15: an object or a document block stays the same target while it exists; a text range only while nothing changed.
      if (snapshot.revision !== reference.revision && [...(reference.selection ?? []), ...reference.writable.filter(target => target.kind !== 'document')]
        .some(target => !targetStillExists(snapshot, target))) throw executionInputError('document-range-changed')
      const duplicate = documents.find(document => document.documentId === reference.documentId)
      const label = snapshot.model.resources.glx && glxFocusLabel(reference)
      const uniqueTargets = (targets: readonly ToolTarget[]) => [...new Map(targets.map(target => [JSON.stringify(target), target])).values()]
      if (duplicate) {
        if (duplicate.epoch !== reference.epoch || duplicate.revision !== reference.revision) throw executionInputError('document-session-changed')
        duplicate.writable = uniqueTargets([...duplicate.writable, ...reference.writable])
        if (label) duplicate.glxReferences = [...new Set([...(duplicate.glxReferences ?? []), label])]
        if (reference.htmlFocus) duplicate.htmlReferences = [...duplicate.htmlReferences ?? [], reference.htmlFocus]
        if (!reference.pinned) delete duplicate.pinned
        if (reference.canvasPoint) duplicate.canvasPoint = reference.canvasPoint
        const selected = [...duplicate.selection ?? [], ...reference.selection ?? []]
        const current = duplicate.glxSelection, next = reference.glxSelection
        if (current && next && current.pageId !== next.pageId) {
          // A single focus cannot represent pins on separate pages. Carry
          // each as a read target without adding any writable scopes.
          for (const { pageId, blockIds } of [current, next]) {
            if (!blockIds.length) selected.push({ kind: 'course-surface', surfaceId: pageId })
            for (const id of blockIds) selected.push({ kind: 'course-instance', surfaceId: pageId, instanceId: id })
          }
          delete duplicate.glxSelection
        } else if (next) duplicate.glxSelection = { pageId: next.pageId,
          blockIds: [...new Set([...current?.blockIds ?? [], ...next.blockIds])] }
        if (selected.length) duplicate.selection = uniqueTargets(selected)
      } else documents.push({ documentId: reference.documentId, epoch: reference.epoch, revision: reference.revision,
        ...(reference.pinned && { pinned: true }),
        ...(reference.canvasPoint && { canvasPoint: reference.canvasPoint }),
        ...(reference.htmlFocus && { htmlReferences: [reference.htmlFocus] }),
        ...(label && { glxReferences: [label] }),
        ...(reference.glxSelection && { glxSelection: reference.glxSelection }),
        writable: reference.writable, ...(reference.selection?.length ? { selection: reference.selection } : {}) })
      preparedReferences.push(reference)
    }
    const contentOutput = mappedContentOutput(input, preparedReferences)
    if (contentOutput) {
      const output = contentOutput
      if (!documents.some(document => document.documentId === output.documentId
        && document.selection?.some(target => JSON.stringify(target) === JSON.stringify(output.target))))
        throw refused('正文改写目标与本次固定选区不一致，请重新选择。')
      if (input.directOutput === 'text' && !documents[0]!.writable.some(target => containsTarget(target, output.target)))
        throw refused('本次选区没有修改权限，请重新选择可写的文字。')
    }
    const selectedMaterials = !frozenContext && input.materials ? await snapshotSelectedLessonMaterials(input.materials,
      { workspaceRoot: space.rootPath, boundPaths: boundReadPaths, permission,
        onBoundPath: filename => { if (!boundReadPaths.includes(filename)) boundReadPaths.push(filename) } }) : []
    // The dedicated text replacement uses the immediately preceding
    // suggestion. Ordinary discussion keeps the submitted conversation,
    // including earlier user material, even on the same selection.
    const field = input.directOutput === 'text' && selectedHtmlField(documents)
    const pinned = field && input.documents.some(reference => reference.pinned)
    const prior = current.messages.at(-1)
    const previous = !frozenContext && field && !pinned && prior?.role === 'assistant' && prior.runId
      ? await this.engine.read(prior.runId) : undefined
    const previousField = previous && !previous.tools.length && selectedHtmlField(previous.input.documents)
    const context: InputContext['context'] = frozenContext ? structuredClone(frozenContext)
      : prior && field && previousField && field.documentId === previousField.documentId && field.epoch === previousField.epoch
        && field.authorKey === previousField.authorKey ? [
        { message: { role: 'assistant', content: prior.text }, provenance: { kind: 'history', id: prior.messageId, documentId: field.documentId } },
      ] : input.directOutput ? [] : [
      ...(await conversationHistoryIndex(current, runId => this.engine.read(runId))).context,
      ...selectedMaterials.map((message, index) => ({ message,
        provenance: { kind: 'selection' as const, id: `${input.submissionId}:material:${index}` } })),
    ]
    // Selected material images are actual current request input, unlike the history index.
    for (const entry of context) if (entry.provenance.kind !== 'history' && Array.isArray(entry.message.content))
      for (const part of entry.message.content) if (part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url') {
        explicitImages = true; imageCount++
      }
    // History is an index of sources that may be reread later. It contributes no
    // image bytes to this first request and must not select the vision role for
    // an otherwise text-only submission. The separately frozen visionSelection
    // below remains available if a tool explicitly rereads a historical image.
    const select = async (role: 'conversation' | 'vision') => this.options.settings.snapshot(role).catch(error => {
      if (error instanceof ExecutionSettingsError && error.code === 'role-unconfigured') throw executionInputError(role === 'vision' ? 'vision-unconfigured' : 'conversation-unconfigured', error)
      if (error instanceof ExecutionSettingsError && error.code === 'credential-unavailable') throw executionInputError('model-connection-unavailable', error)
      throw error
    })
    const settings = await this.options.settings.read()
    const cli = input.brainExecutor && input.brainExecutor.kind !== 'raw-model' ? input.brainExecutor : undefined
    if (cli && !this.engine.hasBrainExecutor(cli.kind)) throw executionInputError('executor-unavailable')
    // The compiler needs a frozen model identity and capabilities even for a
    // local CLI. This descriptor is never sent to a provider or credential store.
    const hostOnly = typeof input.directOutput === 'object'
    const local = cli ?? (hostOnly ? { kind: 'host-deliver', model: 'host-deliver' } : undefined)
    let selection: Awaited<ReturnType<typeof select>> = local ? {
      role: 'conversation', profileRevision: settings.profile.revision, profileUpdatedAt: settings.profile.updatedAt,
      nativeConcurrencyLimit: settings.profile.nativeConcurrencyLimit, model: local.model ?? local.kind,
      connection: { id: local.kind, provider: local.kind, revision: 1, protocol: 'openai-chat', baseURL: 'https://local.invalid',
        accountId: local.kind, auth: { kind: 'api-key', credentialRef: local.kind }, billing: { kind: 'unknown' },
        capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unknown',
          vision: local.kind === 'codex-cli' ? 'supported' : 'unsupported' } },
    } : await select('conversation')
    const speechSelection = input.directOutput ? undefined : freezeSpeechSelection(settings)
    const nativeConcurrencyLimit = selection.nativeConcurrencyLimit
    if (!local && input.disclosedSettings && (settings.profile.revision !== input.disclosedSettings.profileRevision
      || !matchesDisclosedSelection(input.disclosedSettings, selection))) throw executionInputError('disclosed-settings-changed')
    let selectionReason = hostOnly ? '宿主直接交付' : cli ? '本次指定 ' + cli.kind : '使用接受提交时配置的会话角色'
    if (explicitImages && needsVisionRole(selection.connection.capabilities.vision)) {
      // A separately configured vision role remains the explicit override. Without it,
      // an unknown capability stays on the selected conversation model; the provider
      // can then report its real support instead of forcing another role to be set up.
      if (!cli && settings.profile.roles.vision) {
        selection = await select('vision')
        if (input.disclosedSettings && !matchesDisclosedSelection(input.disclosedSettings, selection)) throw executionInputError('disclosed-settings-changed')
        selectionReason = '当前输入含图片，使用接受提交时配置的视觉角色'
      } else if (selection.connection.capabilities.vision === 'unknown') {
        selectionReason = '当前输入含图片，未单独配置视觉角色；沿用接受提交时选择的会话模型，其图片能力尚待实际请求确认'
      }
      if (selection.connection.capabilities.vision === 'unsupported') throw executionInputError('vision-unsupported')
    }
    let visionSelection: Awaited<ReturnType<typeof select>> | undefined
    let visionUnavailableReason: string | undefined
    if (!input.directOutput) {
      if (selection.role === 'vision') visionSelection = selection
      else if (!cli && settings.profile.roles.vision) {
        try { visionSelection = await select('vision') }
        catch (error) { visionUnavailableReason = error instanceof Error ? error.message : '视觉模型连接不可用' }
        if (visionSelection && input.disclosedSettings && !matchesDisclosedSelection(input.disclosedSettings, visionSelection))
          throw executionInputError('disclosed-settings-changed')
      } else visionUnavailableReason = '任务接受时未配置视觉模型角色'
      // Sampling can use the already frozen visual route. A missing visual role
      // must not block audio or turn a native video request into still images.
      if (inlineVideo && !explicitImages && visionSelection && needsVisionRole(selection.connection.capabilities.vision)
        && videoInputRoute(selection) === 'sample' && modelAcceptsImages(visionSelection.connection.capabilities.vision)) {
        selection = visionSelection
        selectionReason = '当前视频需要采样画面，使用接受提交时配置的视觉角色'
      }
    }
    let compressionSelection: ModelSelection | undefined, compressionUnavailableReason: string | undefined
    if (!cli && !input.directOutput && settings.profile.roles.compression) {
      try {
        compressionSelection = await this.options.settings.snapshot('compression')
      } catch (error) { compressionUnavailableReason = error instanceof Error ? error.message : '压缩模型连接不可用' }
      if (compressionSelection && input.disclosedSettings
        && !matchesDisclosedSelection(input.disclosedSettings, compressionSelection as Awaited<ReturnType<ExecutionSettingsStore['snapshot']>>))
        throw executionInputError('disclosed-settings-changed')
    }
    // Resolve paid tool routes now. A later composer change must neither
    // invalidate a queued turn nor redirect it to a different account.
    const toolSelections: ExecutionStart['toolSelections'] = input.directOutput ? {
      search: { settings: { ...defaultSearchSettings(), mode: 'off' }, profileRevision: settings.profile.revision, openai: null, deepseek: null },
      images: { imageGenerate: null, imageEdit: null },
    } : {
      search: freezeSearchSelection(settings, selection),
      images: await freezeImageSelections(role => settings.profile.roles[role]
        ? this.options.settings.snapshot(role) : Promise.resolve(null), input.disclosedSettings)
        .catch(error => { throw executionInputError('disclosed-settings-changed', error) }),
    }
    const now = Date.now(), attachmentIds = [...new Set(retainedAttachments(attachments))]
    const officeDraftBases = this.officeDraftBases(input.fileContext)
    return { schemaVersion: 1, submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
      ...(officeDraftBases && { officeDraftBases }),
      state: 'queued', mode: input.mode ?? 'queue', text: input.text, advancementMode: input.advancementMode, documents: structuredClone(input.documents), attachments: structuredClone(attachments), permission,
      ...(input.orchestration ? { orchestration: input.orchestration } : {}),
      ...(input.directOutput ? { directOutput: input.directOutput } : {}),
      ...(input.editPageId ? { editPageId: input.editPageId } : {}),
      ...(input.studioPlan ? { studioPlan: structuredClone(input.studioPlan) } : {}),
      ...(input.contentOutput ? { contentOutput: structuredClone(input.contentOutput) } : {}),
      ...(input.materials ? { materials: structuredClone(input.materials) } : {}),
      ...(input.fileContext ? { fileContext: structuredClone(input.fileContext) } : {}),
      ...(input.webAuthorization ? { webAuthorization: structuredClone(input.webAuthorization) } : {}),
      model: { provider: selection.connection.provider, model: selection.model, accountId: selection.connection.accountId, billing: selection.connection.billing.kind },
      createdAt: now, updatedAt: now, digest, attachmentIds,
      start: { conversationId: current.conversationId, taskId: input.submissionId, brainExecutor: input.brainExecutor, instruction, advancementMode: input.advancementMode, selection, documents,
        ...(pinned ? { capabilityProfile: 'general' as const } : {}),
        ...(input.orchestration ? { orchestration: input.orchestration, originalInstruction: input.text } : {}),
        ...(input.directOutput ? { directOutput: input.directOutput } : {}),
        ...(input.editPageId ? { editPageId: input.editPageId } : {}),
        ...studio,
        nativeConcurrencyLimit, speechSelection, toolSelections,
        ...(compressionSelection ? { compressionSelection } : {}), ...(compressionUnavailableReason ? { compressionUnavailableReason } : {}),
        ...(contentOutput ? { contentOutput: structuredClone(contentOutput) } : {}),
        ...(input.materials ? { materials: structuredClone(input.materials) } : {}),
        ...(input.fileContext ? { fileContext: structuredClone(input.fileContext) } : {}),
        ...(input.webAuthorization ? { webAuthorization: structuredClone(input.webAuthorization) } : {}),
        ...(visionSelection ? { visionSelection } : {}), ...(visionUnavailableReason ? { visionUnavailableReason } : {}),
        permission, ...(studioProposal ? { studioProposal: true as const } : { workspaceRoot: space.rootPath, workspaceId: space.workspaceId,
          boundReadPaths: [...new Set(boundReadPaths)] }),
        ...(input.disclosedSettings ? { disclosedSettings: input.disclosedSettings } : {}),
        selectionSource: { role: selection.role as 'conversation' | 'vision', reason: selectionReason, profileRevision: selection.profileRevision },
        inputContext: { id: `${input.submissionId}:input`, capturedAt: now, instruction, attachments,
          context } } }
  }
  private async acceptSubmission(record: StoredExecutionSubmission, current: ConversationRecord): Promise<StoredExecutionSubmission> {
    if (record.advancementMode) await this.conversations.setAdvancementMode({ workspaceId: current.workspaceId, conversationId: current.conversationId, advancementMode: record.advancementMode })
    const conversation = await this.conversations.updateConversation({ workspaceId: record.workspaceId, conversationId: record.conversationId, expectedRevision: current.revision,
      patch: { inputDraft: '', inputAttachments: [], frozenContextRefs: this.refs(record.documents.filter(ref => !isRegionLocation(ref))),
        title: current.title || record.text.slice(0, 30) || '附件会话', attachmentIds: [...new Set([...current.attachmentIds, ...record.attachmentIds])] } })
    return this.submissions.update(record.submissionId, { conversationRevision: conversation.revision, updatedAt: Date.now() })
  }
  private async bindRun(record: StoredExecutionSubmission, run: ExecutionRunRecord): Promise<ConversationRecord> {
    this.elementChanges.get(record.submissionId)?.bindRun(run.runId)
    let current = await this.required(record.workspaceId, record.conversationId)
    const prior = current.messages.find(message => message.messageId === record.submissionId)
    if (prior && prior.runId !== run.runId) throw new Error('执行提交已绑定到不同运行')
    const indexed = current.runIndex.builtinRunIds.includes(run.runId)
    if (!prior || !indexed) current = await this.conversations.updateConversation({ workspaceId: record.workspaceId, conversationId: record.conversationId, expectedRevision: current.revision,
      patch: { messages: prior || record.retryOfRunId ? current.messages : [...current.messages, { messageId: record.submissionId, role: 'user', text: record.text,
          createdAt: record.createdAt, attachmentIds: record.attachmentIds, runId: run.runId }],
        runIndex: indexed ? current.runIndex : { ...current.runIndex, builtinRunIds: [...current.runIndex.builtinRunIds, run.runId] } } })
    await this.submissions.update(record.submissionId, { state: 'accepted', runId: run.runId, conversationRevision: current.revision, updatedAt: Date.now(), failure: undefined })
    return current
  }
  private async restoreFailedDraft(record: StoredExecutionSubmission): Promise<void> {
    const current = await this.required(record.workspaceId, record.conversationId)
    if (record.runId && current.runIndex.builtinRunIds.at(-1) !== record.runId) return
    if (current.inputDraft || current.inputAttachments.length) return
    await this.conversations.updateConversation({ workspaceId: record.workspaceId, conversationId: record.conversationId, expectedRevision: current.revision,
      patch: { inputDraft: record.text, inputAttachments: record.attachments,
        frozenContextRefs: this.refs(restoreOfficeOnly(record.documents, record.fileContext)),
        draftTarget: originalMessageTarget(record.fileContext) } })
  }
  private async startSubmission(record: StoredExecutionSubmission, continuation = record.continuation, pageReply?: PageReply): Promise<StoredExecutionSubmission> {
    if (!await this.builtinAgentSelected(record.conversationId)) throw refused('当前已选择原生 Agent；内置排队消息保留，切回后可继续')
    if (this.closing) throw refused('应用正在关闭；排队输入已保留，未启动新任务')
    record = await this.submissions.update(record.submissionId, { state: 'starting', continuation, updatedAt: Date.now(), failure: undefined })
    try {
      await this.recordElementBaseline(record)
      const run = await this.engine.start({ ...record.start, permission: recordedPermissionMode(record.start.permission) }, continuation, prepared => this.bindRun(record, prepared).then(() => undefined), { pageReply })
      return (await this.submissions.read(record.submissionId)) ?? { ...record, state: 'accepted', runId: run.runId }
    } catch (error) {
      const checkpoint = (await this.runs.list()).find(run => run.input.taskId === record.submissionId)
      if (checkpoint) {
        await this.engine.recover()
        const recovered = await this.engine.read(checkpoint.runId) ?? checkpoint
        await this.bindRun(record, recovered)
        return (await this.submissions.read(record.submissionId))!
      }
      record = await this.submissions.update(record.submissionId, { state: 'failed', updatedAt: Date.now(),
        failure: { code: 'submission-start-failed', message: error instanceof Error ? error.message : '执行提交未启动' } })
      await this.restoreFailedDraft(record).catch(() => undefined)
      return record
    }
  }
  private async startQueued(record: StoredExecutionSubmission, current: ConversationRecord, previous?: ExecutionRunRecord) {
    if (record.directOutput || record.editPageId || record.continuation?.sameTask) return this.startSubmission(record)
    let predecessor = record.continuation?.runId
    if (!predecessor) predecessor = previous?.runId
    else {
      // Several messages can queue behind A. If B was launched separately
      // while paused, C must see B's receipts too. Follow actual successors
      // of A only, skipping independent turns in this conversation.
      const ids = current.runIndex.builtinRunIds, index = ids.indexOf(predecessor)
      if (index >= 0) for (const id of ids.slice(index + 1)) {
        const run = previous?.runId === id ? previous : await this.engine.read(id)
        if (run?.continuedFrom === predecessor && !run.input.directOutput) predecessor = id
      }
    }
    return this.startSubmission(record, predecessor ? this.continuation(predecessor) : undefined)
  }
  private async startNext(conversationId: string, previous?: ExecutionRunRecord, explicit = false): Promise<void> {
    if (!explicit && !this.submissions.hasPendingInput(conversationId)) return
    if (this.closing || this.stoppingConversations.has(conversationId) || !await this.builtinAgentSelected(conversationId)) return
    if (await this.submissions.pausedReason(conversationId)) return
    const records = (await this.submissions.list()).filter(record => record.conversationId === conversationId)
    if (records.some(record => record.state === 'starting')) return
    const current = records[0] ? await this.conversations.readConversation({ workspaceId: records[0].workspaceId, conversationId }) : null
    if (!current) {
      for (const record of records.filter(item => item.state === 'queued')) await this.retireOrphanedSubmission(record)
      return
    }
    const active = await this.activeRun(current)
    if (active) {
      const next = records.find(record => record.state === 'queued')
      if (!next || next.continuation?.sameTask || next.continuation?.runId !== active.runId) return
      const reply = this.engine.pageReply(active.runId, next.start)
      if (reply) await this.startSubmission(next, next.continuation, reply)
      return
    }
    if (!explicit) {
      const latestRunId = current.runIndex.builtinRunIds.at(-1)
      const latest = latestRunId ? await this.engine.read(latestRunId) : null
      if (latest && terminalModelFailure(latest)) return
    }
    for (const next of records.filter(record => record.state === 'queued')) {
      const started = await this.startQueued(next, current, previous)
      // A local failure before any run exists cannot leave another independent input waiting for run.end.
      if (started.state !== 'failed' || started.runId) return
    }
  }
  private async continuationLineage(previous: ExecutionRunRecord): Promise<ExecutionRunRecord[]> {
    const lineage: ExecutionRunRecord[] = [], seen = new Set<string>()
    let cursor: ExecutionRunRecord | null = previous
    while (cursor) {
      if (seen.has(cursor.runId)) throw new Error('运行接续链存在循环')
      seen.add(cursor.runId); lineage.unshift(cursor)
      cursor = cursor.continuedFrom ? await this.engine.read(cursor.continuedFrom) : null
      if (lineage[0]!.continuedFrom && !cursor) throw refused('先前运行记录缺失，不能安全继续')
    }
    return lineage
  }
  /** Restore the same dirty session before preparation or a new file.open can bind its old disk image. */
  private async restoreContinuationDocuments(lineage: readonly ExecutionRunRecord[]): Promise<void> {
    const trusted = new Set(lineage.flatMap(trustedRunDocumentIds))
    const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
    const conflict = () => new DesktopOperationError('execution-recovery-binding-conflict', '恢复稿与已打开文件冲突',
      '上次任务的未保存修改仍在恢复稿中，但同一文件已被另一个文档会话打开。',
      '请先处理已打开文件和恢复稿，再继续原任务；未保存修改未被覆盖。')
    const recoverable = await this.options.documents.internalAPI.recoverySummaries!()
    for (const recovery of recoverable.filter(snapshot => trusted.has(snapshot.documentId))) {
      const live = this.options.documents.registry.listIdentities()
      const recoveryPath = recovery.binding.kind === 'file' ? recovery.binding.path : null
      if (recoveryPath && live.some(snapshot => snapshot.documentId !== recovery.documentId
        && snapshot.binding.kind === 'file' && pathKey(snapshot.binding.path) === pathKey(recoveryPath))) throw conflict()
      if (!live.some(snapshot => snapshot.documentId === recovery.documentId)) {
        try { await this.engine.observeDocumentSnapshot(await this.options.documents.internalAPI.restore(recovery.documentId)) }
        catch (error) { throw new DesktopOperationError('execution-recovery-failed', '恢复稿无法打开',
          '上次任务的未保存修改尚未恢复，原任务不能安全继续。', '请先处理文档恢复问题，再继续原任务。', { cause: error }) }
      }
    }
  }
  private async continuationDocuments(lineage: readonly ExecutionRunRecord[], documents: ExecutionDocumentReference[]): Promise<ExecutionDocumentReference[]> {
    const byId = new Map(lineage.map(run => [run.runId, run]))
    const ownRuns = new Set<string>()
    let source = lineage.at(-1)
    while (source && !ownRuns.has(source.runId)) { ownRuns.add(source.runId); source = source.taskContinuedFrom ? byId.get(source.taskContinuedFrom) : undefined }
    try {
      return await Promise.all(documents.map(async reference => {
        if (this.options.documents.registry.has(reference.documentId)) return continueDocumentTargets(this.options.documents.registry.get(reference.documentId), reference, ownRuns)
        const binding = [...lineage].reverse().map(run => run.documentBindings?.[reference.documentId]).find(Boolean)
        if (!binding) throw refused('原任务没有可用的正式保存关联。请对当前打开的文件重新授权续作。')
        const reopened = await this.options.documents.open(binding.path)
        if (!matchesSavedDocument(binding, reopened)) throw refused('保存位置现在不是原课件。请核对文件并重新授权续作。')
        const ranges = [...reference.writable, ...(reference.selection ?? [])]
          .some(target => target.kind === 'markdown-range' || target.kind === 'html-author-field' && target.source)
        if (ranges && (reference.epoch !== binding.epoch || reference.revision !== binding.savedRevision
          || reopened.binding.kind !== 'file' || reopened.binding.version !== binding.fileVersion))
          throw refused('原文字范围与重开的保存版本无法对应。请在当前课件重新选择该范围。')
        return continueDocumentTargets(this.options.documents.registry.get(reopened.documentId),
          { ...reference, documentId: reopened.documentId, epoch: reopened.epoch }, ownRuns)
      }))
    } catch (error) {
      if (error instanceof DesktopOperationError) throw error
      throw executionInputError('document-range-changed', error)
    }
  }

  /** Explicit resume of a user-paused queue; runs inside the conversation's serial barrier. */
  private async resumeBuiltinQueue(conversationId: string): Promise<void> {
    await this.awaitRecoveryAndRebind()
    await this.submissions.resume(conversationId)
    await this.startNext(conversationId, undefined, true)
  }
  private async cancelQueued(submissionId: string, failure: NonNullable<StoredExecutionSubmission['failure']>) {
    const cancelled = await this.submissions.update(submissionId, { state: 'cancelled', updatedAt: Date.now(), failure })
    for (const { documentId } of cancelled.start.documents) this.options.documents.reapDetachedTab(documentId)
    if (!this.submissions.hasPendingInput(cancelled.conversationId)) await this.submissions.resume(cancelled.conversationId)
    return cancelled
  }
  private async send(input: ExecutionSendInput): Promise<ExecutionSendResult> {
    // Capture at serial admission, before any await. A preceding turn can finish
    // during input preparation and its reply will then be waiting behind this send.
    const pending = this.engine.pendingTurnIds(input.conversationId)
    if (!await this.builtinAgentSelected(input.conversationId)) throw refused('当前已选择原生 Agent；请使用其发送入口，或明确切回果铃内置')
    // Submit paths consult durable run state and the engine; they must see the recovery of any prior run.
    await this.awaitRecoveryAndRebind()
    if (input.retryOfRunId) {
      await this.options.documents.settleSaveObservations()
      await this.engine.settleDocumentBindings()
    }
    if (input.studioPlan) {
      try { freezeStudioSubmission(input.studioPlan, input.text, input.mode) }
      catch { throw refused('工作流画布与提交不一致，请检查节点和连线后从画布重新运行。') }
    }
    const existing = await this.submissions.read(input.submissionId)
    // Confirmation uses the already accepted intent, including historical ordinary messages.
    if (existing?.orchestration && input.orchestration === undefined) input = { ...input, orchestration: existing.orchestration }
    if (existing?.directOutput && input.directOutput === undefined) input = { ...input, directOutput: existing.directOutput }
    let digest = this.digest(existing && input.permission === undefined
      ? { ...input, permission: recordedPermissionMode(existing.permission) } : input)
    if (existing) {
      if (existing.digest !== digest || existing.workspaceId !== input.workspaceId || existing.conversationId !== input.conversationId) throw executionInputError('submission-conflict')
      if (existing.steeringRunId && existing.state === 'starting') {
        const original = await this.runs.read(existing.steeringRunId)
        if (original?.steering?.some(value => value.submissionId === existing.submissionId)) await this.bindRun(existing, original)
        return this.submissionResult((await this.submissions.read(existing.submissionId))!)
      }
      return this.submissionResult(existing)
    }
    let previous: ExecutionRunRecord | null = null
    let retrySource: StoredExecutionSubmission | undefined
    if (input.retryOfRunId) {
      previous = await this.engine.read(input.retryOfRunId)
      const source = previous ? await this.submissions.read(previous.input.taskId) : null
      if (!previous || !source || source.runId !== previous.runId || source.workspaceId !== input.workspaceId
        || source.conversationId !== input.conversationId || !['failed', 'partial', 'interrupted'].includes(previous.status))
        throw refused('原任务尚不可继续，请先核对运行状态')
      if (input.text !== source.text || JSON.stringify(input.documents) !== JSON.stringify(source.documents)
        || input.orchestration !== undefined && input.orchestration !== source.orchestration
        || input.directOutput !== undefined && JSON.stringify(input.directOutput) !== JSON.stringify(source.directOutput)
        || JSON.stringify(input.studioPlan ?? null) !== JSON.stringify(source.studioPlan ?? null)
        || JSON.stringify(input.contentOutput ?? null) !== JSON.stringify(source.contentOutput ?? null)
        || JSON.stringify(input.materials ?? null) !== JSON.stringify(source.start.materials ?? null)
        || JSON.stringify(input.fileContext ?? null) !== JSON.stringify(source.start.fileContext ?? null)
        || JSON.stringify(input.webAuthorization ?? null) !== JSON.stringify(source.start.webAuthorization ?? null)
        || JSON.stringify(input.attachments ?? []) !== JSON.stringify(source.attachments)
        || (input.permission ?? recordedPermissionMode(source.permission)) !== recordedPermissionMode(source.permission))
        throw refused('继续运行必须使用原任务冻结的文字、目标和附件')
      input = { ...input, permission: recordedPermissionMode(source.permission), orchestration: source.orchestration, directOutput: source.directOutput }
      digest = this.digest(input)
      const child = (await this.submissions.list()).find(record => record.retryOfRunId === previous!.runId
        && (record.state !== 'failed' || Boolean(record.runId)))
      if (child) return this.submissionResult(child)
      retrySource = source
    } else {
      const command = parseExecutionCommand(input.text)
      if (input.orchestration !== undefined && input.orchestration !== command.orchestration)
        throw refused('Workflow 意图与原始命令不一致，请保留 /workflow 前缀后重新发送。')
      if (command.orchestration) {
        if (!command.instruction) throw refused('请在 /workflow 后填写任务目标。')
        if (input.mode === 'adjust') throw refused('/workflow 用于新任务；请使用“加入队列”提交，当前草稿已保留。')
        input = { ...input, orchestration: command.orchestration }
        digest = this.digest(input)
      }
    }
    // Check the entire graph before accepting the draft or dispatching a read-only prefix.
    // Continuations have already recovered the original task's permission at this point.
    if (input.studioPlan && input.permission === 'read-only' && studioRequiresWrite(input.studioPlan))
      throw refused('只读模式下画布只能执行网页检索和查找文件。请调整节点或权限后再运行。')
    const issue = directOutputIssue(input)
    if (issue) throw refused(issue)
    if (input.editPageId && (input.permission === 'read-only' || input.mode === 'adjust' || previous
      || input.directOutput || input.contentOutput || input.orchestration || input.studioPlan
      || !input.documents.some(d => d.documentId === input.editPageId && d.writable.some(w => w.kind === 'document')
        && (d.htmlFocus || d.selection?.length))))
      throw refused('请重新点选要修改的可写网页，或使用普通发送。')
    const current = await this.required(input.workspaceId, input.conversationId)
    if (current.revision !== input.expectedRevision) throw executionInputError('conversation-draft-changed')
    if (input.directOutput && current.element && (current.element.documentId.startsWith('studio:')
      || current.element.documentId !== input.contentOutput?.documentId))
      throw refused('当前编辑卡与目标不一致，请从原选区改写正文，或从会话新建网页。')
    if (input.mode === 'adjust') {
      // A revision retry may land after the next queued task has taken over.
      const original = await this.activeRun(current)
      if (!original || original.runId !== input.steeringRunId || original.status === 'stopping')
        throw refused('原任务已结束或切换，补充输入已保留。请核对当前任务后再发送。')
      if (original.input.directOutput) throw refused('网页正在生成或改写，请将新要求加入队列。')
      return this.steerSubmission(input, current, digest, original)
    }
    if (previous && await this.activeRun(current)) throw refused('当前会话仍有运行中的任务，请等待结束后继续原任务')
    if (previous && (current.inputDraft && current.inputDraft !== input.text
      || current.inputAttachments.length && JSON.stringify(current.inputAttachments) !== JSON.stringify(input.attachments ?? [])
      || !this.samePinnedDraftReferences(current, current.frozenContextRefs.some(ref => ref.pinned && ref.officeOnly)
        ? restoreOfficeOnly(input.documents, input.fileContext) : input.documents)))
      throw refused('输入框已有另一份草稿，请先处理后再继续原任务')
    const queuedBehindRun = !previous
      ? current.runIndex.builtinRunIds.findLast(id => pending.includes(id)) : undefined
    this.timing(input.conversationId, input.submissionId, `${input.submissionId}:prepare:start`, 'submission.prepare.started')
    let record: StoredExecutionSubmission
    try {
      const lineage = previous ? await this.continuationLineage(previous) : null
      if (lineage) await this.restoreContinuationDocuments(lineage)
      const preparedInput = lineage ? { ...input, documents: await this.continuationDocuments(lineage, input.documents) } : input
      if (retrySource?.start.fileContext) preparedInput.fileContext = this.continuationFiles(retrySource)
      if (lineage && input.contentOutput) {
        const output = input.contentOutput
        const documentIndex = input.documents.findIndex(document => document.documentId === output.documentId)
        const original = input.documents[documentIndex]
        const index = original?.selection?.findIndex(target => JSON.stringify(target) === JSON.stringify(output.target)) ?? -1
        const preparedDocument = preparedInput.documents[documentIndex]
        const target = preparedDocument?.selection?.[index]
        if (!target || target.kind !== 'markdown-range' && target.kind !== 'html-author-field' && target.kind !== 'text-selection') throw refused('原正文改写范围无法继续，请重新选择。')
        preparedInput.contentOutput = { ...output, documentId: preparedDocument!.documentId, target: structuredClone(target) }
      }
      record = await this.prepareSubmission(preparedInput, current, digest, previous?.input.inputContext?.context)
      if (previous) {
        // A previous selector value is historical metadata; only an explicit current input supplies it.
        record.advancementMode = input.advancementMode
        record.start.advancementMode = record.advancementMode
        // The public submission remains the user's original frozen payload so
        // lost ACK confirmation computes the same digest with the same ID.
        record.documents = structuredClone(input.documents)
        if (input.contentOutput) record.contentOutput = structuredClone(input.contentOutput)
        record.retryOfRunId = previous.runId
        record.continuation = { ...this.continuation(previous.runId), sameTask: true }
        record.start.workspaceRoot = previous.input.workspaceRoot
        record.start.speechSelection = structuredClone(previous.input.speechSelection ?? { unavailableReason: '任务接受时未配置GPT语音' })
        record.start.boundReadPaths = [...new Set([...(record.start.boundReadPaths ?? []), ...(previous.input.boundReadPaths ?? [])])]
        record.start.conversationHome = previous.input.conversationHome
        record.start.conversationHomeRoot = previous.input.conversationHomeRoot
      }
      this.timing(input.conversationId, input.submissionId, `${input.submissionId}:prepare:end`, 'submission.prepare.finished', { detail: { outcome: 'completed' } })
    } catch (error) {
      this.timing(input.conversationId, input.submissionId, `${input.submissionId}:prepare:failed`, 'submission.prepare.finished', { detail: { outcome: 'failed' } })
      throw error
    }
    // A paused queue can resume after the original run.end or a restart.
    // Keep only the run that this ordinary submission actually queued behind.
    if (queuedBehindRun && !record.directOutput && !record.editPageId) record.continuation = this.continuation(queuedBehindRun)
    record = (await this.submissions.create(record)).record
    try { record = await this.acceptSubmission(record, current) }
    catch (error) {
      record = await this.submissions.update(record.submissionId, { state: 'failed', updatedAt: Date.now(),
        failure: { code: 'submission-accept-failed', message: error instanceof Error ? error.message : '提交未接受' } })
      return this.submissionResult(record)
    }
    if (previous) {
      record = await this.startSubmission(record, record.continuation)
      return this.submissionResult(record)
    }
    if (queuedBehindRun) {
      await this.startNext(record.conversationId)
      return this.submissionResult((await this.submissions.read(record.submissionId))!)
    }
    await this.startNext(record.conversationId, undefined, true)
    return this.submissionResult((await this.submissions.read(record.submissionId))!)
  }
  private async steerSubmission(input: ExecutionSendInput, current: ConversationRecord, digest: string, original: ExecutionRunRecord): Promise<ExecutionSendResult> {
    if (!input.text.trim()) throw refused('调整当前任务需要补充文字')
    if (input.attachments?.length || input.materials || input.webAuthorization || input.fileContext
      || input.permission !== undefined && input.permission !== recordedPermissionMode(original.input.permission))
      throw refused('当前调整沿用原任务的材料、权限与范围；新增材料或权限请加入队列作为新任务。')
    const now = Date.now(), documents: ExecutionDocumentReference[] = original.input.documents.map(document => executionDocumentReferenceSchema.parse({
      documentId: document.documentId, epoch: document.epoch!, revision: document.revision!, writable: [...document.writable],
      ...(document.selection ? { selection: [...document.selection] } : {}),
    }))
    let record: StoredExecutionSubmission = { schemaVersion: 1, digest, submissionId: input.submissionId, workspaceId: input.workspaceId,
      conversationId: input.conversationId, state: 'starting', mode: 'adjust', steeringRunId: original.runId, text: input.text, ...(input.advancementMode ? { advancementMode: input.advancementMode } : {}),
      documents, attachments: [], attachmentIds: [], createdAt: now, updatedAt: now, permission: original.input.permission,
      model: { provider: original.input.selection.connection.provider, model: original.input.selection.model,
        accountId: original.input.selection.connection.accountId, billing: original.input.selection.connection.billing.kind },
      ...(original.input.contentOutput ? { contentOutput: structuredClone(original.input.contentOutput) } : {}),
      ...(original.input.fileContext ? { fileContext: structuredClone(original.input.fileContext) } : {}),
      start: { ...structuredClone(original.input), taskId: input.submissionId, instruction: input.text,
        orchestration: undefined, originalInstruction: undefined, workflow: undefined, editPageId: undefined } }
    record = (await this.submissions.create(record)).record
    try {
      record = await this.acceptSubmission(record, current)
      const acknowledged = await this.engine.steer(original.runId, input.submissionId, input.text, input.advancementMode)
      await this.bindRun(record, acknowledged)
    } catch (error) {
      // A lost acknowledgement is queried from the same run and submission ID.
      const acknowledged = await this.runs.read(original.runId)
      if (acknowledged?.steering?.some(value => value.submissionId === input.submissionId)) await this.bindRun(record, acknowledged)
      else {
        record = await this.submissions.update(record.submissionId, { state: 'failed', updatedAt: Date.now(),
          failure: { code: 'steering-not-accepted', message: error instanceof Error ? error.message : '任务调整未接受，输入已保留。' } })
        await this.restoreFailedDraft(record).catch(() => undefined)
      }
    }
    return this.submissionResult((await this.submissions.read(record.submissionId))!)
  }
  private async collectReply(run: ExecutionRunRecord) {
    const runId = run.runId, reply = deliveryReply(run)?.text ?? executionFinalReply(run)
    if (reply === null) return
    for (const workspace of await this.conversations.listWorkspaces()) {
      const current = await this.conversations.readConversation({ workspaceId: workspace.workspaceId, conversationId: run.input.conversationId })
      if (!current || current.messages.some(message => message.role === 'assistant' && message.runId === runId)) continue
      const messages = [...current.messages]
      const owner = messages.findLastIndex(m => m.runId === runId)
      messages.splice(owner < 0 ? messages.length : owner + 1, 0,
        { messageId: randomUUID(), role: 'assistant', text: reply, createdAt: Date.now(), attachmentIds: [], runId })
      await this.conversations.updateConversation({ workspaceId: workspace.workspaceId, conversationId: current.conversationId, expectedRevision: current.revision,
        patch: { messages } })
    }
  }
  private async ownedConversationAttachments(current: ConversationRecord): Promise<string[]> {
    const ids = new Set(conversationAttachmentIds(current))
    for (const runId of current.runIndex.builtinRunIds) {
      const run = await this.engine.read(runId).catch(() => null)
      if (run?.input.conversationId !== current.conversationId) continue
      for (const id of await this.engine.materialSourceIds(run)) ids.add(id)
    }
    return [...ids]
  }
  /**
   * Runs in the conversation's serial queue, entered when the end is published. Conversation reads wait in the same
   * queue, so a view reading the record after it saw run.end gets everything written here: the restored input, the
   * reply and the next queued request.
   */
  private async afterRunEnd(runId: string): Promise<void> {
    const run = await this.engine.read(runId)
    if (!run) return
    if (['failed', 'partial', 'interrupted'].includes(run.status)) {
      const record = await this.submissions.read(run.input.taskId)
      if (record?.runId === runId && record.state === 'accepted') await this.restoreFailedDraft(record)
    }
    await this.collectReply(run)
    const submission = await this.submissions.read(run.input.taskId)
    const current = submission ? await this.conversations.readConversation({ workspaceId: submission.workspaceId, conversationId: run.input.conversationId }) : null
    if (current) {
      const attachmentIds = [...new Set([...conversationAttachmentIds(current), ...await this.engine.materialSourceIds(run)])]
      if (attachmentIds.some(id => !current.attachmentIds.includes(id))) await this.conversations.updateConversation({ workspaceId: current.workspaceId,
        conversationId: current.conversationId, expectedRevision: current.revision, patch: { attachmentIds } })
    }
    await this.startNext(run.input.conversationId, run)
  }
  hasDocumentTaskReferences(documentId: string): boolean {
    return [...this.submitting].some(input => input.documents.some(document => document.documentId === documentId))
      || this.submissions.referencesDocument(documentId) || this.engine.preparingDocumentReference(documentId)
      || this.options.documents.tools.hasDocumentRunReference(documentId)
  }
  hasOfficeDraftTaskReferences(filename: string): boolean {
    return [...this.submitting].some(input => referencesOfficeDraft(input, filename))
      || this.submissions.referencesOfficeDraft(filename) || this.options.documents.agentFiles.hasOfficeDraftReference(filename)
  }
  async writableTasksForDocument(documentId: string): Promise<{ runIds: string[]; submissionIds: string[] }> {
    const submissions = await this.submissions.list()
    const submissionIds = submissions.filter(record => ['queued', 'starting'].includes(record.state)
      && record.documents.some(document => document.documentId === documentId && document.writable.length > 0)).map(record => record.submissionId)
    const runIds = new Set(this.options.documents.tools.writableRunIdsForDocument(documentId))
    for (const run of this.engine.activeDocumentWriters(new Set([documentId]), runIds)) runIds.add(run.runId)
    return { runIds: [...runIds], submissionIds }
  }
  stopTasksForDocument(documentId: string): Promise<{ runIds: string[]; submissionIds: string[] }> {
    return this.stopTasksForDocuments([documentId])
  }
  async stopTasksForDocuments(documentIds: readonly string[]): Promise<{ runIds: string[]; submissionIds: string[] }> {
    const cancelled: string[] = [], stopped: string[] = []
    if (!documentIds.length) return { runIds: stopped, submissionIds: cancelled }
    const ids = new Set(documentIds)
    const activeWriters = () => this.engine.activeDocumentWriters(ids,
      new Set([...ids].flatMap(id => this.options.documents.tools.writableRunIdsForDocument(id))))
    const pending = (await this.submissions.list()).filter(record => ['queued', 'starting'].includes(record.state)
      && record.documents.some(document => ids.has(document.documentId) && document.writable.length > 0))
    const conversationIds = new Set([...pending, ...activeWriters()].map(record => record.conversationId))
    for (const conversationId of conversationIds) {
      const cancelPending = async () => {
        for (const record of pending) {
          if (record.conversationId !== conversationId) continue
          const current = await this.submissions.read(record.submissionId)
          if (current?.state !== 'queued') continue
          await this.cancelQueued(current.submissionId, { code: 'document-close-cancelled', message: '已取消：关联文档正在关闭。' })
          cancelled.push(current.submissionId)
        }
      }
      const writers = await this.serial(conversationId, async () => {
        await cancelPending()
        return activeWriters().filter(run => run.conversationId === conversationId)
      })
      await Promise.all(writers.map(run => this.engine.stop(run.runId)))
      if (writers.length) await this.serial(conversationId, cancelPending)
      stopped.push(...writers.map(run => run.runId))
    }
    return { runIds: stopped, submissionIds: cancelled }
  }
  /** A stopping run may itself need the conversation queue to reject a pending mode change.
   * Hold automatic advancement only, then re-read the target under the same queue. */
  private withStoppedRuns<T>(conversationId: string, select: () => Promise<string[]>,
    finish: (stopped: Map<string, ExecutionRunRecord | null>) => Promise<T>): Promise<T> {
    return this.serial(`stop-runs:${conversationId}`, async () => {
      const ids = await this.serial(conversationId, async () => {
        const ids = await select()
        if (ids.length) this.stoppingConversations.add(conversationId)
        return ids
      })
      const stopped = await Promise.allSettled(ids.map(id => this.engine.stop(id)))
      return this.serial(conversationId, () => {
        this.stoppingConversations.delete(conversationId)
        return finish(new Map(stopped.map((result, index) => {
          if (result.status === 'rejected') throw result.reason
          return [ids[index]!, result.value] as const
        })))
      })
    })
  }
  /** Deletes a conversation with everything it holds (runs stopped, external grants revoked, resources released). */
  private async removeConversation(input: { workspaceId: string; conversationId: string; expectedRevision: number }, stopped: ReadonlyMap<string, ExecutionRunRecord | null>): Promise<void> {
    let prepared = false
    try {
      const record = await this.required(input.workspaceId, input.conversationId)
      await this.conversations.deleteConversation({ ...input, ports: {
        stopBuiltinRuns: async ({ runIds }) => {
          if (runIds.some(id => !stopped.has(id))) throw refused('会话已有新任务，未删除会话')
        },
        // Resident external sessions only log into the conversation; without the service there is nothing live to release.
        revokeExternalPorts: async ({ workspaceId, conversationId, portIds }) => {
          if (portIds.length) await this.externalRevoker?.({ workspaceId, conversationId, portIds: [...portIds] })
        },
        prepareResourceRelease: async owner => {
          await this.imageRetention?.prepare(owner); prepared = !!this.imageRetention
          await this.attachments.prepareConversationRelease({ version: 1, workspaceId: owner.workspaceId, conversationId: owner.conversationId,
            attachmentIds: await this.ownedConversationAttachments(record) })
        },
      } })
      this.imageRetention?.collect()
      this.releaseElementChanges(input.conversationId)
      // Only a durable deletion retires the queue. A failed deletion must leave the user's messages intact.
      for (const id of this.submissions.pendingInputIds(input.conversationId)) {
        try {
          const pending = await this.submissions.read(id)
          if (pending?.state === 'queued') await this.retireOrphanedSubmission(pending)
        } catch { this.recoveryIssues.set(id, '会话已删除，一项排队消息未能清退，将在下次启动时处理。') }
      }
      // Deletion is already durable. A failed sweep keeps its intent for startup retry.
      await this.collectAttachmentReleases().catch(() => undefined)
    } catch (error) {
      if (prepared) this.imageRetention?.abort(input)
      throw error
    }
  }
  private releaseElementChanges(conversationId?: string): void {
    for (const [submissionId, change] of this.elementChanges) if (conversationId === undefined || change.conversationId === conversationId) {
      change.dispose(); this.elementChanges.delete(submissionId)
    }
  }
  /**
   * M15: element AI cards live only while their document is open. Clears the cards of one document (all of them
   * without an id, at startup); their queued requests are cancelled first so nothing starts afterwards.
   */
  async clearElementConversations(documentId?: string): Promise<void> {
    await this.ready()
    await this.recoveryAndRebindPromise?.catch(() => undefined)
    await this.clearElementCards(documentId)
  }
  private async clearElementCards(documentId?: string): Promise<void> {
    if (documentId) for (const [submissionId, change] of this.elementChanges) if (change.documentId === documentId) {
      change.dispose(); this.elementChanges.delete(submissionId)
    }
    for (const workspace of await this.conversations.listWorkspaces())
      for (const record of await this.conversations.listConversations(workspace.workspaceId)) {
        if (!record.element || (documentId !== undefined && record.element.documentId !== documentId)) continue
        await this.serial('attachment-lifecycle', () => this.withStoppedRuns(record.conversationId, async () => {
          for (const submission of await this.submissions.list())
            if (submission.conversationId === record.conversationId && submission.state === 'queued')
              await this.cancelQueued(submission.submissionId, { code: 'element-card-closed', message: '已取消：元素 AI 卡已随文件关闭。' })
          return (await this.conversations.readConversation(record))?.runIndex.builtinRunIds ?? []
        }, async stopped => {
          const current = await this.conversations.readConversation(record)
          if (!current?.element) return
          if (current.inputDraft.trim() || current.inputAttachments.length) {
            await this.conversations.recoverElementDraft({ workspaceId: current.workspaceId,
              conversationId: current.conversationId, expectedRevision: current.revision })
            this.releaseElementChanges(current.conversationId)
            // A document close event precedes this write. Only now can a live
            // assistant list the draft as an ordinary conversation.
            if (documentId && !this.closing) {
              try { this.elementDraftRecovered?.(current.workspaceId) } catch { /* The draft is already durable. */ }
            }
          } else await this.removeConversation({ workspaceId: current.workspaceId, conversationId: current.conversationId, expectedRevision: current.revision }, stopped)
        }))
      }
  }
  /** Subscribe before the run starts; only durable commits with that run identity count. */
  private async recordElementBaseline(record: StoredExecutionSubmission): Promise<void> {
    this.elementChanges.get(record.submissionId)?.dispose()
    this.elementChanges.delete(record.submissionId)
    try {
      const conversation = await this.conversations.readConversation({ workspaceId: record.workspaceId, conversationId: record.conversationId })
      if (conversation && !conversation.element) {
        // Bottom assistant: one live inverse for the latest task in the
        // conversation. Older operations remain in the ordinary change review.
        const glx = record.start.documents.filter(reference => this.options.documents.registry.has(reference.documentId)
          && this.options.documents.registry.get(reference.documentId).glx)
        if (!glx.length || new Set(glx.map(reference => reference.documentId)).size !== 1) return
        const session = this.options.documents.registry.get(glx[0]!.documentId), snapshot = await session.drain()
        if (glx.some(reference => reference.epoch !== snapshot.epoch)) return
        this.releaseElementChanges(record.conversationId)
        this.elementChanges.set(record.submissionId, new ElementChangeTracker(record.conversationId, snapshot.documentId, [], session, snapshot))
        return
      }
      const reference = conversation?.element && record.start.documents.find(value => value.documentId === conversation.element!.documentId)
      if (!reference) return
      const session = this.options.documents.registry.get(reference.documentId)
      if (session.glx) {
        const snapshot = await session.drain()
        const selection = executionSelectionTargetSchema.array().safeParse(reference.selection ?? reference.writable)
        if (snapshot.epoch !== reference.epoch || !selection.success || !selection.data.length
          || selection.data.some(target => target.kind !== 'course-instance' && target.kind !== 'course-surface')) return
        this.elementChanges.set(record.submissionId, new ElementChangeTracker(record.conversationId, reference.documentId, selection.data, session, snapshot))
        return
      }
      // Markdown visual selections keep their source fragments even when the
      // card permits edits elsewhere. The document grant is not a selection.
      const output = record.start.contentOutput
      const target = (output?.target.kind === 'markdown-range' || output?.target.kind === 'text-selection')
        && output.documentId === reference?.documentId
        ? output.target : reference?.writable.length === 1 ? reference.writable[0] : undefined
      if (!target || target.kind === 'document') return
      let focus = target
      let snapshot = await session.drain()
      if (target.kind === 'markdown-range' || target.kind === 'text-selection') {
        if (snapshot.epoch !== reference.epoch || reference.revision === undefined) return
        if (snapshot.revision !== reference.revision) {
          // A queued card can start after edits elsewhere. Follow only the
          // original selection through this session's acknowledged changes.
          const mapped = await continueDocumentTargets(session, { documentId: reference.documentId, epoch: reference.epoch,
            revision: reference.revision, writable: [], selection: [target] }, new Set())
          snapshot = await session.drain()
          if (snapshot.epoch !== mapped.epoch || snapshot.revision !== mapped.revision) return
          focus = mapped.selection[0]!
        }
      }
      const selected = executionSelectionTargetSchema.safeParse(focus)
      if (!selected.success) return
      this.elementChanges.set(record.submissionId, new ElementChangeTracker(record.conversationId, reference.documentId, selected.data, session, snapshot))
    } catch { /* A card's optional inverse never blocks the actual task. */ }
  }
  private recordElementResult(submissionId: string): void { this.elementChanges.get(submissionId)?.finish() }
  private elementChangeView(submissionId: string): ElementChangeView {
    return this.elementChanges.get(submissionId)?.view(submissionId) ?? { submissionId, state: 'none', fields: [] }
  }
  private async revertElement(input: { submissionId: string; direction: 'undo' | 'redo'; force?: boolean }): Promise<ElementRevertResult> {
    return this.elementChanges.get(input.submissionId)?.revert(input.submissionId, input.direction, input.force)
      ?? { status: 'unavailable', message: '没有可定位的卡片修改，请查看文档历史。' }
  }
  async operate(raw: unknown, timelineClient?: { id: string; isCurrent(): boolean }): Promise<unknown> {
    const received = captureMainTiming()
    let submitting: ExecutionSendInput | undefined
    try {
      if (this.closing) throw refused('应用正在关闭；当前输入与已应用修改已保留')
      const input = executionDesktopRequestSchema.parse(raw)
      if (input.type === 'send') { submitting = input; this.submitting.add(input) }
      await this.ready()
      // Stop can consult the original run even if unrelated submission recovery failed.
      if (input.type === 'stop') {
        await this.recoveryAndRebindPromise?.catch(() => undefined)
        return await this.engine.stop(input.runId)
      }
      // Fast bootstrap cases do not consult recovered state.
      if (!['workspace', 'conversations', 'create-conversation'].includes(input.type)) await this.awaitRecoveryAndRebind()
      switch (input.type) {
        case 'acp': {
          await this.required(input.request.workspaceId, input.request.conversationId)
          try { return await (await this.acpController(input.request)).operate(input.request) }
          catch (error) { throw refused(error instanceof Error ? error.message : 'ACP 操作未完成') }
        }
        case 'acp-send': {
          const issue = acpOfficeOnlyIssue(input.documents)
          if (issue) throw refused(issue)
          if (parseExecutionCommand(input.text).orchestration)
            throw refused('/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。')
          try { return await (await this.acpController(input)).send(input) }
          catch (error) { throw refused(error instanceof Error ? error.message : '原生 Agent 消息未发送') }
        }
        case 'workspace': return await this.serial('workspace', () => this.workspace(input.root))
        case 'workflow-library': {
          const { workspaceId, request } = input
          if (!await this.conversations.readWorkspace(workspaceId)) throw refused('工作空间不存在')
          if (request.action === 'list') return await this.workflowLibrary.list(workspaceId, request.includeBuiltins)
          if (request.action === 'remove') return await this.workflowLibrary.remove(workspaceId, request.previous)
          return await this.workflowLibrary.save(workspaceId, request.draft, request.previous)
        }
        case 'conversations': return listed(await this.conversations.listConversations(input.workspaceId))
        case 'create-conversation': return await this.conversations.createConversation({ ...input,
          ...(input.home ? { home: await this.validateHome(input.workspaceId, input.home) } : {}),
          ...(input.element ? { element: input.element } : {}) })
        case 'set-conversation-home': return await this.serial(input.conversationId, async () => this.conversations.setConversationHome({ ...input,
          home: input.home ? await this.validateHome(input.workspaceId, input.home) : null }))
        // Behind Main's own writes queued on this conversation (a task's end, a send), so the record read is final.
        case 'set-advancement-mode': return await this.serial(input.conversationId, async () => {
          const current = await this.required(input.workspaceId, input.conversationId)
          const active = await this.activeRun(current)
          if (active && !active.input.directOutput) await this.engine.steer(active.runId, randomUUID(), `用户在输入区选择推进方式：${input.advancementMode}。`, input.advancementMode)
          return this.conversations.setAdvancementMode(input)
        })
        case 'set-default-workflow': return await this.serial(input.conversationId, async () => {
          await this.required(input.workspaceId, input.conversationId)
          return this.conversations.setDefaultWorkflow(input)
        })
        case 'conversation': return await this.serial(input.conversationId, () => this.conversations.readConversation(input))
        case 'open-reply-html': return await this.serial(input.conversationId, async () => {
          const conversation = await this.required(input.workspaceId, input.conversationId)
          if (!conversation.runIndex.builtinRunIds.includes(input.runId)) throw refused('请在回复所属的会话中打开网页。')
          const run = await this.engine.read(input.runId)
          if (!run || run.input.conversationId !== input.conversationId || run.status !== 'completed')
            throw refused('这条回复已不可用或尚未完成。')
          // A paged timeline may still show the old action without the
          // adjacent draft card. Reuse the current revision, including edits.
          const received = await this.events.findEvent(input.conversationId, `${run.runId}:${HTML_DRAFT_COMMIT_ITEM_ID}`)
          const documentId = received?.data.documentId
          if (documentId && this.options.documents.registry.has(documentId)) return { documentId, missing: [] }
          // Only a creation of this exact source owns the open action.
          for (const tool of run.tools) {
            const creation = tool.call.input as { mode?: string; content?: string } | null
            if (tool.call.name !== 'file.create' && !(tool.call.name === 'file.write' && creation?.mode === 'create')) continue
            if (creation?.content !== input.source) continue
            const event = await this.events.findEvent(input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID + ':' + tool.callId)
            const id = event?.data.documentId
            if (id && this.options.documents.registry.has(id)) return { documentId: id, missing: [] }
          }
          const page = await this.engine.collectReplyPage(run.input, input.source, true, executionFinalReply(run, 'text') ?? undefined)
          const draft = await this.options.documents.createHtmlDraft(page.source, page.resources, undefined,
            () => !this.closing && (timelineClient?.isCurrent() ?? true))
          return { documentId: draft.documentId, missing: page.missing }
        })
        case 'prepare-documents': return await this.serial(input.conversationId, () => this.prepareDocuments(input))
        case 'draft': return await this.serial('attachment-lifecycle', () => this.serial(input.conversationId, async () => {
          const snapshots = new Map<string, ReturnType<AttachmentService['readSnapshot']>>()
          for (const ref of messageAttachments(input.attachments)) {
            if (!snapshots.has(ref.attachmentId)) snapshots.set(ref.attachmentId, this.attachments.readSnapshot(ref.attachmentId))
            const snapshot = await snapshots.get(ref.attachmentId)!
            if (ref.delivery === 'source' || originalMedia(snapshot)?.id === ref.representationId) {
              if (!snapshot.representations.some(rep => rep.id === ref.representationId)) throw executionInputError('attachment-unavailable')
            } else await this.attachments.readRepresentation(ref.attachmentId, ref.representationId, snapshot)
          }
          // An older revision is the same refusal as at send time; its fixed reason lets the composer re-read and save again.
          return this.conversations.updateConversation({ ...input, patch: { inputDraft: input.text, inputAttachments: input.attachments,
            frozenContextRefs: this.refs(input.documents), draftTarget: input.draftTarget } })
            .catch(error => { throw error instanceof ConversationStoreError && error.code === 'revision-conflict' ? executionInputError('conversation-draft-changed', error) : error })
        }))
        case 'rename-conversation': return await this.serial(input.conversationId, () => this.conversations.updateConversation({ ...input, patch: { title: input.title } }))
        case 'delete-conversation': {
          const controller = this.acpControllers.get(input.conversationId)
          if (controller) { await (await controller).dispose(); this.acpControllers.delete(input.conversationId) }
          return await this.serial('attachment-lifecycle', () => this.withStoppedRuns(input.conversationId, async () => {
            const current = await this.required(input.workspaceId, input.conversationId)
            if (current.revision !== input.expectedRevision) throw new ConversationStoreError('revision-conflict', '会话已被较新的草稿或操作更新')
            return current.runIndex.builtinRunIds
          }, stopped => this.removeConversation(input, stopped)))
        }
        case 'send': {
          if (input.clientTiming) {
            this.rendererTiming(input.conversationId, input.submissionId, `${input.submissionId}:renderer:click`,
              'renderer.submit.clicked', input.clientTiming.click)
            this.rendererTiming(input.conversationId, input.submissionId, `${input.submissionId}:renderer:invoke`,
              'renderer.send.invoked', input.clientTiming.invoke)
          }
          // Each process keeps its own monotonic axis. timeOrigin only estimates their zero-point offset;
          // never subtract raw renderer/Main performance.now values as an exact latency.
          this.timing(input.conversationId, input.submissionId, `${input.submissionId}:received`, 'submit.received',
            input.clientTiming ? { detail: { clockOffsetEstimateMs: performance.timeOrigin - input.clientTiming.invoke.timeOriginMs,
              clockOffsetMethod: 'timeOrigin' } } : {}, received)
          return await this.serial('attachment-lifecycle', () => this.serial(input.conversationId, () => this.send(input)))
        }
        case 'timing': {
          const record = await this.submissions.read(input.submissionId)
          if (record?.workspaceId === input.workspaceId && record.conversationId === input.conversationId && record.runId)
            this.rendererTiming(input.conversationId, input.submissionId, `${input.submissionId}:renderer:first-visible`,
              input.stage, input.stamp, { itemId: input.itemId })
          return
        }
        case 'submission': {
          const record = await this.submissions.read(input.submissionId)
          return record && record.workspaceId === input.workspaceId && record.conversationId === input.conversationId ? await this.publicSubmission(record) : null
        }
        // A queued start can fail without a new run. The list read triggered by
        // run.end must observe afterRunEnd's result, just like the conversation.
        case 'submissions': return await this.serial(input.conversationId, async () => {
          const records = (await this.submissions.list())
            .filter(record => record.workspaceId === input.workspaceId && record.conversationId === input.conversationId)
          const queuePausedReason = records.some(record => record.state === 'queued')
            ? await this.submissions.pausedReason(input.conversationId) : undefined
          let position = 0
          return Promise.all(records.map(record => this.publicSubmission(record,
            record.state === 'queued' ? { position: ++position, queuePausedReason } : undefined)))
        })
        case 'run-queued': {
          const submission = async () => {
            const record = await this.submissions.read(input.submissionId)
            if (!record || record.workspaceId !== input.workspaceId || record.conversationId !== input.conversationId) throw refused('排队消息不属于当前会话')
            return record
          }
          let predecessor: string | undefined
          return await this.withStoppedRuns(input.conversationId, async () => {
            if ((await submission()).state !== 'queued') return []
            const current = await this.required(input.workspaceId, input.conversationId)
            predecessor = (await this.activeRun(current))?.runId
            const ids = this.engine.pendingTurnIds(input.conversationId).reverse()
            return predecessor && !ids.includes(predecessor) ? [predecessor, ...ids] : ids
          }, async stopped => {
            const record = await submission()
            const previous = predecessor ? stopped.get(predecessor) ?? undefined : undefined
            if (record.state === 'cancelled' && stopped.size) await this.startNext(input.conversationId, previous)
            if (record.state !== 'queued') return this.submissionResult(record)
            const current = await this.required(input.workspaceId, input.conversationId)
            if ([...stopped.values()].some(run => !run || ['queued', 'running', 'stopping'].includes(run.status)) || await this.activeRun(current))
              throw refused('当前任务尚未停止，排队消息仍保留')
            // The accepted payload and identity are reused. The user's newer composer draft is not touched.
            const started = await this.startQueued(record, current, previous)
            if (!this.submissions.hasPendingInput(input.conversationId)) await this.submissions.resume(input.conversationId)
            // The stopped run's advance was held, and a local start failure produces no new run.end.
            else if (started.state === 'failed' && !started.runId) await this.startNext(input.conversationId, previous)
            return this.submissionResult(started)
          })
        }
        case 'delete-submission': return await this.serial(input.conversationId, async () => {
          const record = await this.submissions.read(input.submissionId)
          if (!record || record.workspaceId !== input.workspaceId || record.conversationId !== input.conversationId) throw refused('排队消息不存在')
          if (record.state !== 'queued') throw refused('只有尚未启动的排队消息可以删除')
          const cancelled = await this.cancelQueued(record.submissionId, { code: 'cancelled-by-user', message: '已从队列移除。' })
          return this.publicSubmission(cancelled)
        })
        case 'pause-queue': return await this.serial(input.conversationId, async () => {
          await this.required(input.workspaceId, input.conversationId)
          // Stop-and-pause can arrive after the last waiting turn has started. Explicit pre-pauses still apply.
          if (input.onlyIfPending && !this.submissions.hasPendingInput(input.conversationId)) return
          await this.submissions.pause(input.conversationId)
        })
        case 'resume-queue': return await this.serial(input.conversationId, async () => {
          await this.required(input.workspaceId, input.conversationId)
          await this.resumeBuiltinQueue(input.conversationId)
        })
        case 'browser-viewport': {
          const owner = await this.required(input.workspaceId, input.conversationId)
          const record = await this.engine.readDisplay(input.runId)
          if (!owner.runIndex.builtinRunIds.includes(input.runId) || record?.input.conversationId !== owner.conversationId)
            throw refused('浏览器不属于当前会话')
          const { viewportWorkbenchBrowser } = await import('../workbenchToolServices.js')
          return await viewportWorkbenchBrowser(input.runId, { visible: input.visible, ...(input.bounds ? { bounds: input.bounds } : {}) })
        }
        case 'browser-control': {
          const owner = await this.required(input.workspaceId, input.conversationId)
          const record = await this.engine.readDisplay(input.runId)
          if (!owner.runIndex.builtinRunIds.includes(input.runId) || record?.input.conversationId !== owner.conversationId)
            throw refused('浏览器不属于当前会话')
          const { controlWorkbenchBrowser } = await import('../workbenchToolServices.js')
          try {
            if (input.action === 'status') return await controlWorkbenchBrowser(input.runId, 'status')
            const state = await controlWorkbenchBrowser(input.runId, 'status')
            if (input.action === 'takeover' && state.state === 'agent' && !state.pageUrl)
              throw new Error('本任务尚未打开可接管的网页。')
            await this.engine.pauseForBrowser(input.runId, true)
            const result = await controlWorkbenchBrowser(input.runId, input.action)
            if (input.action === 'resume') await this.engine.pauseForBrowser(input.runId, false)
            return result
          } catch (cause) {
            if (input.action === 'takeover') {
              const state = await controlWorkbenchBrowser(input.runId, 'status').catch(() => null)
              if (state?.state === 'agent') await this.engine.pauseForBrowser(input.runId, false)
            }
            throw new DesktopOperationError('browser-control-failed', '浏览器控制未完成',
              input.action === 'resume' ? '浏览器暂未返回助手控制。' : '受管浏览器暂时无法接管或读取。',
              '任务和输入已保留，可重试接管或继续任务，也可停止任务。', { cause })
          }
        }
        case 'run': return input.display ? await this.engine.readDisplay(input.runId) : await this.engine.read(input.runId)
        case 'delegation-child': {
          const { owner, job, child } = await this.delegationSource(input)
          // Engine's terminal event precedes candidate sealing. Read the same owner settlement before showing controls.
          const settled = child && !['queued', 'running', 'stopping'].includes(child.status) && !job.terminal
            ? await owner.settleNativeChild(input.parentRunId, input.jobId) : job
          const projection = child ? await this.events.snapshot(child.input.conversationId) : emptyExecutionProjection('pending-child')
          return { view: this.delegationView(settled), run: child ? { status: child.status, steering: child.steering } : null,
          projection: { ...projection, items: projection.items.filter(item => item.type !== 'usage') } }
        }
        case 'delegation-artifact': {
          const { owner } = await this.delegationSource(input)
          const { artifact, bytes } = await owner.readArtifact(input.parentRunId, input.jobId, input.name)
          let text: string | null = null
          try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* Binary candidates retain their original bytes. */ }
          return { name: artifact.name, byteLength: artifact.byteLength, text }
        }
        case 'delegation-stop': {
          const { owner } = await this.delegationSource(input)
          return this.delegationView(await owner.cancel(input.parentRunId, input.jobId))
        }
        case 'delegation-message': {
          const { owner } = await this.delegationSource(input)
          return this.delegationView(await owner.messageFromUser(input.parentRunId, input.jobId, input.submissionId, input.text))
        }
        case 'delegation-resume': {
          const { owner, parent, job } = await this.delegationSource(input)
          const permission = recordedPermissionMode(parent.input.permission)
          if (permission !== 'workspace' && permission !== 'full') throw refused('原任务未授权独立候选写入')
          const formalPage = job.delivery === 'document'
          if (formalPage && (!['queued', 'running'].includes(parent.status) || !job.documentDelivery))
            throw refused('父任务已结束或原页面交付身份不完整，请在当前页面由父任务重新委派；未恢复旧子任务写权')
          const documentGrant = formalPage
            ? await this.options.documents.tools.prepareNativeDocumentResume(parent.runId, job.documentDelivery!) : undefined
          return this.delegationView(await owner.resumeFromUser({ runId: input.parentRunId, jobId: input.jobId,
            submissionId: input.submissionId, text: input.text, permission, documentGrant }))
        }
        case 'change-review': {
          const { run } = await this.changeReviewSource(input)
          return await this.changeReview.inspect(run, { offset: input.offset, limit: input.limit })
        }
        case 'change-rollback': return await this.serial(`change-review:${input.runId}`, async () => {
          const { run, workspaceRoot } = await this.changeReviewSource(input)
          if (!['completed', 'partial', 'failed', 'stopped'].includes(run.status))
            throw refused('任务仍在运行，请先等待结束或停止后再回退')
          return this.changeReview.rollback(run, input.entryId, { workspaceRoot, permission: recordedPermissionMode(run.input.permission) })
        })
        case 'checkpoint': return (await this.checkpointSource(input)).checkpoint
        case 'fork-checkpoint': return await this.serial(input.conversationId, async () => {
          const { run, checkpoint } = await this.checkpointSource(input)
          const fork = forkDraftFromCheckpoint({ source: checkpoint, run, instruction: input.instruction })
          const conversation = await this.conversations.createConversation({ workspaceId: input.workspaceId,
            title: fork.title, inputDraft: fork.inputDraft })
          return { conversation, fork }
        })
        case 'approve': try { return await this.engine.decide(input) }
          catch (error) { throw new DesktopOperationError('execution-approval-rejected', '决定没有提交', error instanceof Error ? error.message : '这次修改暂时不能处理。', '修改仍在等待时可以重新选择；任务已停止或结束时，需要重新发送任务。', { cause: error }) }
        case 'answer': try { return await this.engine.answer(input) }
          catch (error) { throw new DesktopOperationError('execution-answer-rejected', '回答没有提交', error instanceof Error ? error.message : '这个问题暂时不能回答。', '问题仍在等待时可以重新选择；任务已停止或结束时，需要重新发送任务。', { cause: error }) }
        case 'events': return await this.events.readPage(input)
        case 'search-events': return await this.events.search(input)
        case 'timeline': {
          if (!input.consumerId || !timelineClient) return await this.events.snapshot(input.conversationId)
          if (!timelineClient.isCurrent()) throw refused('任务过程视图已关闭')
          this.retainTimeline(timelineClient.id, input.consumerId, input.conversationId)
          try {
            const projection = await this.events.snapshot(input.conversationId)
            if (!timelineClient.isCurrent()) {
              await this.releaseTimeline(timelineClient.id, input.consumerId, input.conversationId)
              throw refused('任务过程视图已关闭')
            }
            return projection
          } catch (error) {
            await this.releaseTimeline(timelineClient.id, input.consumerId, input.conversationId)
            throw error
          }
        }
        case 'timeline-window': return await this.readTimelineView(input, timelineClient, async (view, messages, revision, offset) => ({
          ...await this.events.timelinePage(input.conversationId, view.owner, messages, input), userHistoryRevision: revision, userHistoryOffset: offset,
        }))
        case 'timeline-group': return await this.readTimelineView(input, timelineClient,
          (view, messages) => this.events.timelineGroup(input.conversationId, view.owner, messages, input))
        case 'timeline-body': return await this.readTimelineView(input, timelineClient,
          (view, messages) => this.events.timelineBody(input.conversationId, view.owner, messages, input))
        case 'release-timeline':
          if (timelineClient) await this.releaseTimeline(timelineClient.id, input.consumerId, input.conversationId)
          return undefined
        case 'blob': return Buffer.from(await this.events.readBlob(input.conversationId, input.ref)).toString('utf8')
        case 'edits': return await this.edits.list(input.documentId)
        case 'element-change': return this.elementChangeView(input.submissionId)
        case 'element-revert': return await this.revertElement(input)
      }
    } catch (error) {
      // Each branch above awaits its result (most settle later in a serial queue), so every failure reaches this mapping.
      throw operationFailure(error, raw && typeof raw === 'object' ? (raw as { type?: unknown }).type : undefined)
    } finally {
      if (submitting) {
        this.submitting.delete(submitting)
        for (const { documentId } of submitting.documents) this.options.documents.reapDetachedTab(documentId)
      }
    }
  }
}

let singleton: Promise<ExecutionDesktopService> | undefined
export function executionDesktopService(): Promise<ExecutionDesktopService> {
  return singleton ??= (async () => {
    const [{ app }, { documentHost }, { executionSettingsStore }, { operateWorkspaceFiles, authorizeWorkspaceFilesRoot }, { attachmentsDesktopService }] = await Promise.all([
      import('electron'), import('../documentHost.js'), import('../providers/executionSettingsService.js'), import('../workspaceFilesDesktopService.js'), import('../attachments/attachmentsDesktopService.js'),
    ])
    await app.whenReady()
    const directory = path.join(app.getPath('userData'), 'workbench-v2')
    const managedRoot = path.join(directory, 'space')
    await fs.mkdir(managedRoot, { recursive: true })
    await authorizeWorkspaceFilesRoot(managedRoot)
    const tools = await import('../workbenchToolServices.js')
    const service = new ExecutionDesktopService({ directory, ...tools.workbenchExecutionServices(), documents: documentHost(), settings: await executionSettingsStore(),
      subscribePreview: (runId, receive) => tools.workbenchHtmlActions().subscribePreview(runId, receive),
      attachments: (await attachmentsDesktopService()).attachments, authorizeWorkspaceRoot: root => operateWorkspaceFiles({ type: 'root', directory: root }) })
    tools.setWorkbenchNativeExecution(service.engine)
    return service
  })().catch(error => { singleton = undefined; throw error })
}
