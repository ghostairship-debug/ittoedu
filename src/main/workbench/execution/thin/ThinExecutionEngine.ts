import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { DocumentToolGateway } from '../../../../core/tools/DocumentToolGateway'
import { exportFact, saveFact } from '../../../../core/tools/modelToolResult'
import { executionDisplay } from '../../../../core/tools/executionDisplay'
import { messageAttachments, type PayloadCompiler } from '../../../../core/execution/PayloadCompiler'
import type { DocumentSnapshot, DocumentResources } from '../../../../shared/workbench/document'
import type { SavedCourseIdentity } from '../../../../shared/workbench/documentSave'
import type { NativeDelegationMessage, NativeRunIdentity } from '../../../../shared/workbench/delegation'
import type { ExecutionAdvancementMode } from '../../../../shared/workbench/conversations'
import { directOutputIssue, type ExecutionDocumentBinding, type ExecutionRunRecord, type ExecutionStart } from '../../../../shared/workbench/execution'
import type { ExecutionEvent } from '../../../../shared/workbench/executionEvents'
import { normalizeWorkspacePath } from '../../../../shared/workspaceIdentity'
import { isInsideRoot, recordedPermissionMode, type ApprovalDecision } from '../../../../shared/workbench/executionPermission'
import type { UserAnswer } from '../../../../shared/workbench/userQuestion'
import { modelAcceptsImages, type ModelProvider } from '../../../../shared/workbench/modelProvider'
import type { NativeExecutionEnginePort, NativeExecutionStartOptions } from '../../delegation/NativeTaskRunner'
import type { WebMaterialResult } from '../../network/WebResearchService'
import type { AttachmentService } from '../../attachments/AttachmentService'
import type { DocumentHostService } from '../../DocumentHostService'
import type { WorkspaceMutationAction } from '../../WorkspaceFiles'
import { relocatedDocumentPath } from '../../DocumentFileCoordinator'
import { desktopDelivery } from '../../desktopDelivery'
import { reboundSavedDocumentBinding, type ReboundDocumentIdentity } from '../savedDocumentBinding'
import { collectPageFiles, pageImageReader } from '../directHtml'
import { contextSourceIndex } from '../ExecutionContextProjection'
import { isolatedWorkflowHandoff, workflowNeedsReview, workflowUnfinished } from '../workflowExecution'
import { trustedRunDocumentIds, delegationJobProducer } from '../executionOutcome'
import type { ExecutionEventStore } from '../ExecutionEventStore'
import type { ExecutionRunStore } from '../ExecutionRunStore'
import { CodexAppServerExecutor } from '../executors/CodexAppServerExecutor'
import { errorMessage, isObject, type BrainExecutorKind, type BrainExecutor } from '../executors/types'
import { mediaKey } from './HostNodeTools'
import { AuthorSessionStore } from './AuthorSessionStore'
import { ThinExecutionGraph } from './ThinExecutionGraph'
import { RunAttachments } from './RunAttachments'
import { runStudioWorkflow } from './StudioWorkflow'
import { prepareNativeAuthor } from './NativeAuthor'
import { DesktopInput } from './DesktopInput'
import { officeCardAuxiliaryAllowed, officeSelectionLocked } from '../officeCardScope'
import { TurnJournal } from './TurnJournal'
import type { DeliveryOperation, RecordedClip, ThinHost, ThinRun } from './types'

export { trustedRunDocumentIds }
export interface ThinExecutionEngineOptions {
  documents: DocumentHostService
  gateway: DocumentToolGateway
  provider: ModelProvider
  authorModel?: import('./types').ModelChannel
  runs: ExecutionRunStore
  events: ExecutionEventStore
  workflowLibrary?: Pick<import('../../WorkflowLibraryStore').WorkflowLibraryStore, 'enabled' | 'list'>
  initialCompiler?: PayloadCompiler
  materials?: AttachmentService
  delivery?: ThinHost['delivery']
  media?: ThinHost['media']
  imageFor?(input: ExecutionStart, op: 'generate' | 'edit'): ThinHost['image']
  samplePageFrames?: ThinHost['samplePageFrames']
  brainExecutors?: Partial<Record<BrainExecutorKind, BrainExecutor>>
  questionAutoSelectMs?: number
  subscribePreview?: (runId: string, receive: (event: import('../../../../shared/workbench/toolPorts').PreviewDelta) => void) => () => void
  setAdvancementMode?(conversationId: string, mode: ExecutionAdvancementMode, isCurrent?: () => boolean): Promise<void>
  onPageReply?(conversationId: string): void
  onRunSettled?(conversationId: string, runId: string, taskId: string): void
}
export interface PageReply {
  snapshot: ExecutionRunRecord
  settled: Promise<ExecutionRunRecord>
}
type Continuation = { runId: string; facts: string; sameTask?: boolean; unresolvedToolNames?: readonly string[]
  unresolvedEffects?: import('../executionEffectScope').UnresolvedEffect[] }
type Active = {
  record: ExecutionRunRecord
  controller: AbortController
  signal: AbortSignal
  completion: Promise<void>
  log: TurnJournal
  input: DesktopInput
  graph?: ThinExecutionGraph
  replying?: boolean
  preparing: boolean
  browser?: { wait: Promise<void>; release(): void }
  notes: string[]
}
const terminal = (status: string) => !['queued', 'running', 'stopping'].includes(status)

export class ThinExecutionEngine implements NativeExecutionEnginePort {
  readonly recoveryIssues = new Map<string, string>()
  private readonly active = new Map<string, Active>()
  private readonly savedBindings = new Map<string, SavedCourseIdentity>()
  private saveBindingTail = Promise.resolve()
  private readonly authors: AuthorSessionStore
  private readonly codex: BrainExecutor
  private readonly delivery: ThinHost['delivery']
  private readonly disconnect: Array<() => void> = []
  private closing = false

  constructor(private readonly options: ThinExecutionEngineOptions) {
    const { documents, gateway, runs } = options
    this.codex = options.brainExecutors?.['codex-cli'] ?? new CodexAppServerExecutor()
    this.authors = new AuthorSessionStore(path.join(runs.directory, 'author-sessions'))
    this.delivery = options.delivery ?? desktopDelivery(documents, path.dirname(runs.directory),
      id => this.active.get(id)?.signal, runId => {
        const scope = gateway.runFileAccess(runId)
        if (scope?.workspaceRoot) return { runId, workspaceRoot: scope.workspaceRoot, permission: scope.permission,
          boundPaths: Object.values(scope.boundPaths ?? {}), assertActive: () => this.active.get(runId)?.signal.throwIfAborted() }
      })
    this.disconnect.push(documents.subscribeSaves(fact => {
      if (fact.status !== 'saved' || !fact.savedBinding) return Promise.resolve()
      return this.queueDocumentBinding(async () => {
        this.savedBindings.set(fact.documentId, fact.savedBinding!)
        for (const record of (await this.bindingRecords(fact.documentId)).values())
          await this.recordDocumentBinding(record.runId, fact.documentId, fact.savedBinding!)
      })
    }), documents.subscribeEvents(event => {
      if (event.type === 'closed' || event.operationId) return
      const head = event.head
      if (head?.projectId) void this.observeDocumentSnapshot({ documentId: head.documentId,
        binding: head.binding, model: { kind: head.kind, project: { id: head.projectId } } }).catch(() => {})
      else if (event.type === 'changed' && !head) void this.observeDocumentSnapshot(event.snapshot).catch(() => {})
    }), documents.fileCoordinator.subscribeRelocations(action => this.observeFileRelocation(action)))
  }

  hasBrainExecutor(kind: BrainExecutorKind) { return kind === 'raw-model' || kind === 'codex-cli' }
  subscribe(listener: (event: ExecutionEvent) => void) {
    return this.options.events.subscribe(event => { if (event.source === 'builtin') listener(event) })
  }
  preparingDocumentReference(id: string) {
    return [...this.active.values()].some(run => run.preparing && run.record.input.documents.some(d => d.documentId === id))
  }
  activeDocumentWriters(ids: ReadonlySet<string>, granted: ReadonlySet<string>) {
    return [...this.active.values()].flatMap(({ record }) => !terminal(record.status) && (
      granted.has(record.runId) || record.input.documents.some(d => ids.has(d.documentId) && d.writable.length)
      || Object.keys(record.documentPaths ?? {}).some(id => ids.has(id)))
      ? [{ runId: record.runId, conversationId: record.input.conversationId }] : [])
  }
  runtimeCounts(runId?: string) {
    const runs = [...this.active.values()].filter(run => !runId || run.record.runId === runId)
    return { activeRuns: runs.length, preparingRecords: runs.filter(r => r.preparing).length, displayBuffers: 0,
      browserPauses: runs.filter(r => r.browser).length, streamingCalls: runs.reduce((count, r) => count + r.record.requests.filter(request => request.state === 'sending').length, 0),
      contextMessages: runs.reduce((sum, r) => sum + r.record.messages.length, 0),
      questions: runs.filter(r => r.input.question).length, approvals: runs.reduce((sum, r) => sum + r.input.approvals.size, 0),
      recoveryIssues: this.recoveryIssues.size, savedDocumentBindings: this.savedBindings.size }
  }

  pageReply(runId: string, input: ExecutionStart): PageReply | undefined {
    const run = this.active.get(runId)
    if (!run?.replying || run.signal.aborted || input.conversationId !== run.record.input.conversationId
      || input.workspaceRoot !== run.record.input.workspaceRoot || input.documents.length !== 1 || input.directOutput
      || input.contentOutput || input.orchestration || !run.record.documentPaths?.[input.documents[0].documentId]) return
    return { snapshot: structuredClone(run.record), settled: run.completion.then(() => structuredClone(run.record)) }
  }

  private async bindingRecords(documentId?: string): Promise<Map<string, ExecutionRunRecord>> {
    const records = new Map((await (documentId ? this.options.runs.forDocument(documentId) : this.options.runs.list())).map(record => [record.runId, record]))
    for (const active of this.active.values()) if (!documentId || trustedRunDocumentIds(active.record).includes(documentId)) records.set(active.record.runId, active.record)
    return records
  }
  private queueDocumentBinding(work: () => Promise<void>): Promise<void> {
    const pending = this.saveBindingTail.catch(() => undefined).then(work)
    this.saveBindingTail = pending
    return pending
  }
  private observeFileRelocation(action: WorkspaceMutationAction): Promise<void> {
    return this.queueDocumentBinding(async () => {
      const records = await this.bindingRecords()
      const bindings = new Map<string, SavedCourseIdentity>()
      for (const record of records.values()) for (const documentId of trustedRunDocumentIds(record)) {
        const stored = record.documentBindings?.[documentId]
        if (!stored || bindings.has(documentId)) continue
        const binding = this.savedBindings.get(documentId) ?? stored
        const destination = relocatedDocumentPath(action, binding.path)
        if (destination) bindings.set(documentId, { ...binding, path: destination })
      }
      // persistRecord projects this same cache into the existing run owner.
      for (const [documentId, binding] of bindings) this.savedBindings.set(documentId, binding)
      for (const record of records.values()) for (const [documentId, binding] of bindings) {
        if (record.documentBindings?.[documentId] && trustedRunDocumentIds(record).includes(documentId))
          await this.recordDocumentBinding(record.runId, documentId, binding)
      }
    })
  }
  /** Restore/open return formal snapshots without necessarily publishing a changed event. */
  observeDocumentSnapshot(observed: ReboundDocumentIdentity & Pick<DocumentSnapshot, 'documentId'>): Promise<void> {
    const model = observed.model
    const projectId = model.project?.id ?? (model.kind === 'text' && 'resources' in model && 'source' in model && typeof model.source === 'string'
      && (model.resources as DocumentSnapshot['model']['resources']).glx ? JSON.parse(model.source).projectId : undefined)
    if (observed.binding.kind !== 'file' || model.kind !== 'text' || !projectId) return Promise.resolve()
    const snapshot: ReboundDocumentIdentity & Pick<DocumentSnapshot, 'documentId'> = { documentId: observed.documentId, binding: { ...observed.binding },
      model: { kind: observed.model.kind, project: { id: projectId } } }
    return this.queueDocumentBinding(async () => {
      const known = this.savedBindings.get(snapshot.documentId)
      const observedBinding = known && reboundSavedDocumentBinding(snapshot, known)
      if (known && (!observedBinding || JSON.stringify(observedBinding) === JSON.stringify(known))) return
      const records = await this.bindingRecords(snapshot.documentId)
      const prior = known ?? [...records.values()].sort((a, b) => b.updatedAt - a.updatedAt)
        .map(record => record.documentBindings?.[snapshot.documentId]).find(Boolean)
      if (!prior) return // A path alone never creates a saved identity or additional targets.
      const binding = reboundSavedDocumentBinding(snapshot, prior)
      if (!binding || JSON.stringify(binding) === JSON.stringify(prior)) return
      this.savedBindings.set(snapshot.documentId, binding)
      for (const record of records.values()) if (trustedRunDocumentIds(record).includes(snapshot.documentId))
        await this.recordDocumentBinding(record.runId, snapshot.documentId, binding)
    })
  }
  /** Continuation consumes persisted file facts before reading its old run lineage. */
  async settleDocumentBindings(): Promise<void> { await this.saveBindingTail }
  /** Includes a terminal checkpoint whose reply has not yet entered the conversation queue. */
  pendingTurnIds(conversationId: string): string[] {
    return [...this.active.values()].filter(({ record }) => record.input.conversationId === conversationId).map(({ record }) => record.runId)
  }
  activeRunCount(): number {
    const ids = new Set(this.options.runs.activeRunIds())
    for (const [id, active] of this.active) {
      if (terminal(active.record.status)) ids.delete(id)
      else ids.add(id)
    }
    return ids.size
  }
  async workflowHandoff(runId: string, selector?: { callId: string; nodeId?: string }): Promise<unknown> {
    const record = await this.read(runId)
    if (!record?.workflow) return undefined
    if (!selector) return undefined
    const calls = record.tools.filter(tool => tool.callId === selector.callId
      || this.options.gateway.operationIdentity(runId, tool.callId) === selector.callId)
    const call = calls.length === 1 ? calls[0] : undefined
    if (!call || call.state !== 'executing' || call.notInvokedReason
      || !delegationJobProducer(call) || !['delegate.agent', 'delegate.resume', 'delegate.acp', 'delegate.start'].includes(call.call.name))
      throw new Error('委派调用身份不在当前执行回执中，未复制父任务上下文')
    const definition = record.workflow.definition.nodes.find(node => record.workflow!.nodes[node.id].callId === call.callId
      && record.workflow!.nodes[node.id].runId === runId)
    if (selector.nodeId && definition?.id !== selector.nodeId)
      throw new Error('独立节点交接身份已失效，未复制父任务上下文')
    if (definition) {
      if (record.workflow.nodes[definition.id].status !== 'running' || workflowNeedsReview(record))
        throw new Error('独立节点交接身份已失效，未复制父任务上下文')
      if (definition.kind === 'worker')
        return structuredClone(isolatedWorkflowHandoff(record, definition, await this.workflowSources(record)))
      // A declared tool node keeps the existing explicit delegate semantics.
      if (definition.kind === 'tool' && definition.call.name === call.call.name) return undefined
    }
    // An ordinary model call, including its programmatic children, belongs to
    // a real conversation request. An orphaned workflow:* receipt does not.
    if (!selector.nodeId && record.requests.some(request => request.requestId === call.requestId && request.kind === undefined))
      return undefined
    throw new Error('独立节点交接身份已失效，未复制父任务上下文')
  }

  private async workflowSources(record: ExecutionRunRecord): Promise<Map<string, ExecutionRunRecord>> {
    const sources = new Map([[record.runId, record]])
    const ids = [...new Set(Object.values(record.workflow?.nodes ?? {}).flatMap(node => [node.runId, node.resultRunId])
      .filter((id): id is string => !!id && id !== record.runId))]
    if (!ids.length) return sources
    const allowed = new Set(await this.options.runs.taskLineage(record.runId))
    for (const id of ids) {
      if (!allowed.has(id)) throw new Error('工作流输出不属于当前任务的接续链')
      const source = await this.read(id)
      if (!source) throw new Error('工作流原成果记录暂不可读；未用空结果替代')
      sources.set(id, source)
    }
    return sources
  }
  async read(runId: string): Promise<ExecutionRunRecord | null> {
    const live = this.active.get(runId)
    return live ? structuredClone(live.record) : this.options.runs.read(runId)
  }
  async readDisplay(runId: string) {
    const record = this.active.get(runId)?.record ?? await this.options.runs.read(runId)
    return record ? structuredClone(executionDisplay(record)) : null
  }
  /** Display lookup through the admitted host operation, without cloning the run. */
  async delegationTimelineAnchor(runId: string, operationId: string) {
    const record = this.active.get(runId)?.record ?? await this.options.runs.read(runId)
    const tool = record?.tools.find(item => delegationJobProducer(item) && item.call.name !== 'local.run'
      && this.options.gateway.operationIdentity(runId, item.callId) === operationId)
    if (record && tool) return { conversationId: record.input.conversationId, taskId: record.input.taskId,
      runId, itemId: tool.callId, toolName: tool.call.name }
  }
  /** Peer refreshes need a few identities, not a cloned conversation with pixels. */
  async delegationIdentity(runId: string): Promise<NativeRunIdentity | null> {
    const record = this.active.get(runId)?.record ?? await this.options.runs.read(runId)
    return record ? { runId: record.runId, ...(record.delegatedBy ? { delegatedBy: { ...record.delegatedBy } } : {}),
      ...(record.input.nativeConcurrencyLimit !== undefined ? { maxConcurrentNative: record.input.nativeConcurrencyLimit } : {}) } : null
  }
  /** Main's persistence fact updates the current record, never a stale externally read whole-run copy. */
  async recordDocumentBinding(runId: string, documentId: string, binding: ExecutionDocumentBinding): Promise<void> {
    const record = this.active.get(runId)?.record ?? await this.options.runs.read(runId)
    if (!record || !trustedRunDocumentIds(record).includes(documentId)) return
    if (JSON.stringify(record.documentBindings?.[documentId]) === JSON.stringify(binding)) return
    record.documentBindings = { ...record.documentBindings, [documentId]: structuredClone(binding) }
    await this.persistRecord(record)
  }
  async wait(runId: string): Promise<ExecutionRunRecord> {
    await this.active.get(runId)?.completion
    const record = await this.read(runId)
    if (!record) throw new Error('运行不存在')
    return record
  }
  private async persistRecord(record: ExecutionRunRecord): Promise<void> {
    // A save can finish before the tool receipt associates a newly created/opened document.
    for (const documentId of trustedRunDocumentIds(record)) {
      const binding = this.savedBindings.get(documentId)
      if (binding) (record.documentBindings ??= {})[documentId] = structuredClone(binding)
    }
    record.version += 1; record.updatedAt = Date.now()
    await this.options.runs.save(record)
  }
  private async continuationLineage(record: ExecutionRunRecord, goalSafetyFacts = false): Promise<ExecutionRunRecord[]> {
    const lineage = [record], seen = new Set([record.runId])
    let current = record
    for (;;) {
      const parent = (goalSafetyFacts ? current.goalContinuationRunId : undefined) ?? current.continuedFrom
      if (!parent) break
      if (seen.has(parent)) throw new Error('继续运行的恢复链存在循环')
      const previous = await this.options.runs.read(parent)
      if (!previous || previous.input.conversationId !== record.input.conversationId) throw new Error('继续运行的先前事实不可恢复')
      seen.add(previous.runId)
      lineage.unshift(previous)
      current = previous
    }
    return lineage
  }
  private async historyMaterials(input: ExecutionStart, sources: ExecutionRunRecord[] = []) {
    for (const entry of input.inputContext?.context ?? []) {
      if (entry.provenance.kind !== 'history') continue
      const identity = contextSourceIndex(entry.provenance.id)
      if (!identity || sources.some(source => source.runId === identity.runId)) continue
      const source = await this.options.runs.read(identity.runId)
      if (source?.input.conversationId === input.conversationId && source.messages[identity.index]?.role === 'user') sources.push(source)
    }
    return sources
  }
  collectReplyPage(input: ExecutionStart, html: string, includeResults = true, answer?: string, submitted?: DocumentResources) {
    return collectPageFiles(html, input.inputContext?.attachments ?? [], this.options.materials, true,
      includeResults ? pageImageReader(input) : undefined, async () => {
        const sources = await this.historyMaterials(input)
        return sources.flatMap(source => (source.input.inputContext?.attachments ?? []).filter(ref =>
          source.initialPayload?.explicitAttachments.some(sent => sent.attachmentId === ref.attachmentId
            && sent.representationId === ref.representationId)))
      }, answer, submitted)
  }
  async materialSourceIds(record: ExecutionRunRecord): Promise<Set<string>> {
    const sources = await this.historyMaterials(record.input, await this.continuationLineage(record))
    const original = new Set(sources.flatMap(source => source.initialPayload?.explicitAttachments.map(item => item.attachmentId) ?? []))
    const taskSources = new Set([record.runId])
    let taskParent = record.taskContinuedFrom
    while (taskParent && !taskSources.has(taskParent)) {
      taskSources.add(taskParent)
      taskParent = sources.find(source => source.runId === taskParent)?.taskContinuedFrom
    }
    // Only this task's verified file and web receipts carry immutable source
    // snapshots into a continuation. Neither carries a new file permission.
    if (this.options.materials) for (const source of sources) {
      if (!taskSources.has(source.runId)) continue
      for (const tool of source.tools) {
        if (tool.state !== 'returned' || tool.result?.kind !== 'read'
          || !tool.result.data || typeof tool.result.data !== 'object') continue
        if ((tool.call.name === 'material.read' || tool.call.name === 'material.list' || (tool.call.input as { source?: string })?.source === 'material')
          && (tool.call.input as { path?: string } | null)?.path) {
          const { attachmentId, originalDigest } = tool.result.data as { attachmentId?: string; originalDigest?: string }
          if (!attachmentId) continue
          const saved = await this.options.materials.readSnapshot(attachmentId).catch(() => null)
          if (saved?.source.kind === 'workspace' && saved.source.authorizationId === source.runId && saved.digest === originalDigest)
            original.add(saved.id)
          continue
        }
        if (tool.call.name !== 'web.open') continue
        const data = tool.result.data as WebMaterialResult
        if (data.status !== 'material' || !data.material || !Array.isArray(data.attachmentIds)) continue
        const captured = await this.options.materials.readSnapshot(data.material.originalAttachmentId).catch(() => null)
        if (!captured || captured.digest !== data.material.originalDigest) continue
        original.add(captured.id)
        for (const id of data.attachmentIds) {
          const derived = await this.options.materials.readSnapshot(id).catch(() => null)
          if (derived?.derivedFrom === captured.id && derived.digest === captured.digest && derived.byteLength === captured.byteLength)
            original.add(derived.id)
        }
      }
    }
    // A user may attach an extracted snapshot. Its immutable host manifest links
    // the same original bytes; later extraction receipts still name that source.
    if (this.options.materials) for (const id of [...original]) {
      const attached = await this.options.materials.readSnapshot(id).catch(() => null)
      if (!attached?.derivedFrom) continue
      const source = await this.options.materials.readSnapshot(attached.derivedFrom).catch(() => null)
      if (source?.id === attached.derivedFrom && source.digest === attached.digest && source.byteLength === attached.byteLength)
        original.add(source.id)
    }
    const allowed = new Set(original)
    // A derived snapshot becomes readable only after the host returned its extraction receipt.
    // Its ID in a model argument alone is never a source grant.
    for (const source of sources) for (const tool of source.tools) {
      const material = ['material.extract', 'material.read', 'material.find'].includes(tool.call.name)
        || (tool.call.name === 'file.read' || tool.call.name === 'file.grep') && (tool.call.input as { source?: string } | null)?.source === 'material'
      if (!material || tool.state !== 'returned' || tool.result?.kind !== 'read'
        || !tool.result.data || typeof tool.result.data !== 'object') continue
      const data = tool.result.data as { attachmentId?: unknown; derivedFrom?: unknown; admittedSourceIds?: unknown }
      if (typeof data.attachmentId === 'string' && typeof data.derivedFrom === 'string' && original.has(data.derivedFrom))
        allowed.add(data.attachmentId)
      if (this.options.materials && typeof data.attachmentId === 'string' && original.has(data.attachmentId)
        && Array.isArray(data.admittedSourceIds)) for (const id of data.admittedSourceIds) {
        if (typeof id !== 'string') continue
        const derived = await this.options.materials.readSnapshot(id).catch(() => null)
        const captured = await this.options.materials.readSnapshot(data.attachmentId).catch(() => null)
        if (derived && captured && (derived.id === captured.id || derived.derivedFrom === (captured.derivedFrom ?? captured.id))
          && derived.digest === captured.digest && derived.byteLength === captured.byteLength) allowed.add(id)
      }
    }
    return allowed
  }

  private ensureHostServices() {
    const { gateway, documents } = this.options
    // Standalone desktop owners do not install the Electron service bundle.
    if (!gateway.hasHostServices && documents.agentFiles) {
      const delivery = this.delivery
      gateway.configureHostServices({
        deliveries: delivery.lookup ? { save: delivery.save.bind(delivery), export: delivery.export.bind(delivery),
          lookup: delivery.lookup.bind(delivery) } : undefined,
        office: { captureInputs: (runId, jobId) => documents.agentFiles.captureOfficeInputs(runId, jobId),
          execute: async ({ grant, operationId, name, input, candidateBytes, readImage, approvedPaths, assertActive, signal }) => {
            const access = grant.fileAccess!
            const result = await documents.agentFiles.executeOffice({ ...access, runId: grant.runId, workspaceRoot: access.workspaceRoot!,
              boundPaths: Object.values(access.boundPaths ?? {}), approvedOutsidePaths: approvedPaths, assertActive, signal },
            name, input, operationId, candidateBytes, readImage)
            return { kind: 'read', data: result.data, proofImages: result.proofImages }
          } },
      })
    }
  }

  async start(source: ExecutionStart, continuation?: Continuation, onPrepared?: (record: ExecutionRunRecord) => Promise<void>,
    options: NativeExecutionStartOptions & { pageReply?: PageReply } = {}) {
    if (this.closing) throw new Error('执行服务已关闭')
    this.ensureHostServices()
    const input = structuredClone(source)
    const issue = directOutputIssue(input)
    if (issue) throw new Error(issue)
    if (input.brainExecutor && !this.hasBrainExecutor(input.brainExecutor.kind)) throw new Error('execution-executor-unavailable')
    if (input.permission === 'read-only') {
      delete input.contentOutput
      for (const ref of input.documents) ref.writable = []
    }
    const prior = continuation && (options.pageReply?.snapshot ?? await this.read(continuation.runId))
    if (continuation && (!prior || prior.input.conversationId !== input.conversationId)) throw new Error('原任务不属于当前会话')
    const runId = randomUUID(), createdAt = Date.now()
    const record: ExecutionRunRecord = { schemaVersion: 1, version: 0, createdAt, updatedAt: createdAt,
      status: 'queued', input, runId, delegatedBy: options.delegatedBy, brainExecutor: input.brainExecutor,
      continuedFrom: prior?.runId, taskContinuedFrom: continuation?.sameTask ? prior?.runId : undefined,
      messages: [], initialMessageCount: 0, tools: [], requests: [] }
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const log = new TurnJournal(record, this.options.events, () => this.persistRecord(record))
    const desktop = new DesktopInput(this.options, log, signal)
    let ready!: () => void, failed!: (error: unknown) => void
    const prepared = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject })
    const active: Active = { record, controller, signal, log, input: desktop,
      preparing: true, notes: [], completion: Promise.resolve() }
    this.active.set(runId, active)
    active.completion = (async () => {
      const { gateway, events } = this.options
      let begun = false, published = false
      const unsubscribe = this.options.subscribePreview?.(runId, delta => {
        (record.previewDeltas ??= []).push(delta)
      })
      events.retain(input.conversationId, runId)
      const stop = () => { if (begun) void gateway.stop(runId).catch(() => {}) }
      signal.addEventListener('abort', stop, { once: true })
      try {
        signal.throwIfAborted()
        const boundPaths: Record<string, string> = {}
        for (const { documentId } of input.documents) {
          const { binding } = await this.options.documents.internalAPI.read(documentId)
          if (binding.kind === 'file') boundPaths[documentId] = binding.path
        }
        record.documentPaths = { ...boundPaths }
        const card = input.fileContext?.officeCard
        if (card?.project) {
          const ref = input.documents.length === 1 && input.documents[0]
          if (!ref || ref.documentId !== card.project.documentId || ref.epoch !== card.project.epoch
            || !this.options.documents.registry.get(ref.documentId).glx)
            throw new Error('原件所属工程已改变，请在当前工程中重新选择。')
        } else if (card) boundPaths.officeCard = await this.options.documents.agentFiles.verifyOfficeDraftTarget(card)
        for (const [i, file] of (input.boundReadPaths ?? []).entries()) boundPaths['material:' + i] = file
        if (input.fileContext && (card || input.fileContext.references.length))
          this.options.documents.agentFiles.captureOfficeDraftTargets(runId, input.fileContext)
        const permission = recordedPermissionMode(input.permission)
        await gateway.beginRun({ runId, actor: 'agent', documents: input.documents, holdHumanEditing: false,
          searchSelection: input.selection, speechSelection: input.speechSelection, toolSelections: input.toolSelections,
          delegatedBy: options.delegatedBy, delegatedDocument: options.documentGrant, frozenReview: options.frozenReview,
          projectOfficeCard: card?.project ? card : undefined,
          userInitiatedCandidate: options.userInitiatedCandidate, contentOutput: input.contentOutput,
          webAuthorization: input.webAuthorization, disclosedSettings: input.disclosedSettings,
          materialIds: Array.from(messageAttachments(input.inputContext?.attachments ?? []), a => a.attachmentId),
          fileAccess: { permission, boundPaths, workspaceRoot: input.workspaceRoot ?? undefined,
            conversationHomeRoot: input.conversationHomeRoot, conversationHome: input.conversationHome } })
        begun = true
        if (continuation?.sameTask && prior?.workflow
          && prior.workflow.status !== 'completed' && prior.workflow.status !== 'exited') {
          record.workflow = structuredClone(prior.workflow)
          gateway.authorizeContinuationReads(runId, await this.options.runs.taskLineage(prior.runId))
        }
        const turn = await desktop.prepare(continuation?.facts, options.singlePass, options.pageReply?.snapshot)
        signal.throwIfAborted()
        record.status = 'running'
        await log.save()
        published = true
        await onPrepared?.(structuredClone(record))
        signal.throwIfAborted()
        active.preparing = false
        await log.event('run-state', 'run.state', { status: 'running', phase: 'waiting-response', label: '正在执行' })
        ready()
        await this.execute(active, turn)
        signal.throwIfAborted()
      } catch (error) {
        if (!published) { failed(error); return }
        if (signal.aborted) record.status = 'stopped'
        else {
          if (log.hasCommit) {
            record.status = 'partial'
            record.remainingGoal = [errorMessage(error)]
          } else {
            record.status = 'failed'
            record.failure = (error as { failure?: ExecutionRunRecord['failure'] })?.failure
              ?? { code: 'execution-failed', message: errorMessage(error) }
          }
        }
        ready()
      } finally {
        signal.removeEventListener('abort', stop)
        unsubscribe?.()
        await desktop.referenceMedia?.dispose()
        if (begun) await gateway.stop(runId).catch(error => this.recoveryIssues.set(runId, errorMessage(error)))
        this.options.documents.agentFiles?.releaseRun(runId)
        try {
          if (published) await this.settle(record, log)
        } finally {
          this.active.delete(runId)
          await events.release(input.conversationId, runId)
          if (published) this.options.onRunSettled?.(input.conversationId, runId, input.taskId)
        }
      }
    })()
    void active.completion.catch(error => { failed(error); this.recoveryIssues.set(runId, errorMessage(error)) })
    await prepared
    return structuredClone(record)
  }

  private async priorEffects(parent: string) {
    const operations: NonNullable<ThinHost['priorDeliveries']> = []
    const priorUnknownMedia = new Set<string>()
    const priorImages: NonNullable<ThinHost['priorImages']> = new Map()
    const priorAudio: NonNullable<ThinHost['priorAudio']> = new Map()
    // Older summaries did not bind the request or the published file version.
    const confirmedClip = (clip: unknown): clip is RecordedClip => isObject(clip) && typeof clip.path === 'string'
      && typeof clip.durationSeconds === 'number' && typeof clip.version === 'string' && typeof clip.requestDigest === 'string'
      && (clip.kind === 'speech' || clip.kind === 'music' || clip.kind === 'sfx')
    for (const runId of await this.options.runs.taskLineage(parent)) {
      const record = await this.options.runs.read(runId)
      if (!record) throw new Error('原交付记录不可读，未重放')
      for (const tool of record.tools.slice().reverse()) {
        const { name, input } = tool.call
        if (['speak', 'sound', 'image'].includes(name) && !tool.notInvokedReason) {
          const root = record.input.workspaceRoot
          const data = tool.result?.kind === 'error' && isObject(tool.result.data) ? tool.result.data : undefined
          if (root && name !== 'image' && tool.state === 'returned') {
            const published = tool.result?.kind === 'read' ? tool.result.data : data?.clips
            for (const clip of Array.isArray(published) ? published : [published]) {
              if (!confirmedClip(clip)) continue
              const key = mediaKey(root, name, clip.path)
              if (!priorAudio.has(key)) priorAudio.set(key, clip)
            }
          }
          const durableAudioReady = new Set<string>()
          if (root) for (const clip of tool.readyAudio ?? []) {
            const key = mediaKey(root, name, clip.path)
            if (this.options.media) {
              const readable = await this.options.media.readResource(runId, clip.resourceId, runId).then(r => r.bytes.byteLength > 0, () => false)
              if (readable) {
                durableAudioReady.add(key)
                if (!priorAudio.has(key)) priorAudio.set(key, { ...clip, runId })
              }
            } else if (!priorAudio.has(key)) {
              priorAudio.set(key, { ...clip, runId })
            }
          }
          let durableImageReady = false
          if (root && tool.readyImage) {
            const key = mediaKey(root, name, tool.readyImage.path)
            const readable = await this.options.runs.readImage(runId, tool.readyImage.resourceId).then(b => b.byteLength > 0, () => false)
            if (readable) {
              durableImageReady = true
              if (!priorImages.has(key)) priorImages.set(key, { ...tool.readyImage, runId })
            }
          }
          const unknown = tool.mediaJob?.status === 'in_progress' || tool.mediaJob?.status === 'unknown' || tool.state === 'executing' || tool.observationFailure?.outcome === 'unknown'
            || tool.result?.kind === 'error' && tool.result.code === 'tool-outcome-unknown'
          if (unknown && root) {
            const mark = (to: unknown) => {
              if (typeof to !== 'string' || !to) return
              const key = mediaKey(root, name, to)
              // Generated-and-readable durable assets only await publication, not unknown provider generation.
              if (name === 'image' && durableImageReady && priorImages.has(key)) return
              if (name !== 'image' && (durableAudioReady.has(key) || (priorAudio.has(key) && !('resourceId' in priorAudio.get(key)!)))) return
              priorUnknownMedia.add(key)
            }
            if (Array.isArray(data?.unknownTargets)) data.unknownTargets.forEach(mark)
            else if (name === 'speak' && isObject(input) && Array.isArray(input.lines)) {
              // Older batch receipts kept only the first failure. Only published clips are known to be complete.
              const ready = new Set<string>()
              if (Array.isArray(data?.clips)) for (const clip of data.clips)
                if (isObject(clip) && typeof clip.path === 'string') ready.add(mediaKey(root, name, clip.path))
              for (const item of input.lines)
                if (isObject(item) && typeof item.to === 'string' && !ready.has(mediaKey(root, name, item.to))) mark(item.to)
            } else mark(tool.mediaJob?.path ?? data?.failed ?? (isObject(input) ? input.to : undefined))
          }
          continue
        }
        const gatewaySave = (name === 'file.save' || name === 'task.delivery') && !!tool.hostExpectedDocument
        if (tool.notInvokedReason || !gatewaySave && name !== 'document.save' && name !== 'document.export') continue
        const args = input as Partial<DeliveryOperation> & { format?: string }
        let fact = saveFact(name, tool.result) ?? exportFact(name, tool.result) ?? undefined
        const unknown = tool.state === 'executing' || tool.observationFailure?.outcome === 'unknown'
          || tool.result?.kind === 'error' && tool.result.code === 'tool-outcome-unknown'
          || tool.result?.kind === 'read' && (tool.result.data as { status?: string })?.status === 'unknown'
        if (!fact && !unknown) continue
        if (gatewaySave && !fact) {
          const result = await this.options.gateway.lookup(runId, tool.callId, tool.call, tool.hostExpectedDocument)
          fact = saveFact(name, result ?? undefined) ?? undefined
        }
        const destination = args.destination ?? fact?.path ?? (tool.hostExpectedDocument && record.documentPaths?.[tool.hostExpectedDocument.documentId])
        const kind = name === 'document.export' ? args.format : 'source'
        if (!destination || kind !== 'source' && kind !== 'html-offline' && kind !== 'web-package' && kind !== 'mp4' && kind !== 'playback-html') continue
        const operationId = gatewaySave ? this.options.gateway.operationIdentity(runId, tool.callId) : tool.providerCallId
        operations.push({ runId, operationId, destination, kind, source: args.source, companion: args.companion, requestDigest: args.requestDigest ?? '',
          revision: args.revision ?? tool.hostExpectedDocument?.revision ?? fact?.currentRevision ?? 0, fact })
      }
    }
    return { priorDeliveries: operations, priorUnknownMedia, priorAudio, priorImages }
  }

  private async execute(active: Active, turn: ThinRun) {
    const { record, log, signal, input: desktop } = active
    const { input } = record
    const provider = log.provider(this.options.provider, this.options.initialCompiler)
    const codex = log.codex(this.codex)
    if (input.directOutput === 'text' || input.directOutput === 'html' || desktop.singlePass) {
      const requestId = randomUUID()
      await log.scope('main_session', 'direct', () => desktop.direct(provider, codex, requestId), requestId)
      return
    }
    let untitledDocument: ThinHost['untitledDocument']
    if (input.documents.length === 1) {
      const [ref] = input.documents
      if (!ref.selection?.length && ref.writable.some(t => t.kind === 'document')) {
        const doc = await this.options.documents.internalAPI.read(ref.documentId)
        if (doc.binding.kind === 'untitled' && doc.model.kind === 'text' && !doc.model.resources.glx)
          untitledDocument = { documentId: doc.documentId, suggestedName: doc.binding.suggestedName, epoch: doc.epoch, revision: doc.revision }
      }
    }
    const host: ThinHost = {
      attachments: this.options.materials ? new RunAttachments(this.options.materials,
        record.initialPayload?.explicitAttachments ?? await RunAttachments.indexInputs(this.options.materials,
          messageAttachments(input.inputContext?.attachments ?? [])), async () => {
          const sources = await this.historyMaterials(input, await this.continuationLineage(record))
          return sources.flatMap(s => s === record ? [] : s.initialPayload?.explicitAttachments ?? [])
        }) : undefined,
      workspaceRoot: input.workspaceRoot ?? '', documents: this.options.documents,
      delivery: this.delivery, media: this.options.media, samplePageFrames: this.options.samplePageFrames,
      nativeAuthor: (plan, kind) => prepareNativeAuthor(this.options, desktop, log, plan, kind, signal, host),
      imageFor: op => this.options.imageFor?.(input, op), mainTools: desktop.tools,
      projectReferences: desktop.projectReferences,
      mediaTools: () => desktop.referenceMedia?.tools() ?? [],
      missingToolError: name => {
        const card = input.fileContext?.officeCard
        if (card && officeSelectionLocked(card, record.tools) && !officeCardAuxiliaryAllowed(name))
          return { kind: 'error', code: 'office-selection', message: '仅修改选区，不能用其他写入工具绕过范围限制。' }
      },
      selectionOnly: desktop.selectionOnly, onCommit: commit => log.commit(commit),
      onUsableDraft: at => log.markUsable(at),
      lockedWorkflow: input.lockedWorkflow,
      untitledDocument,
      readOnly: input.permission === 'read-only',
      canObserve: !!turn.controlled || modelAcceptsImages(input.selection.connection.capabilities.vision),
      authorCanObserve: !!turn.controlled || modelAcceptsImages((this.options.authorModel?.selection ?? input.selection).connection.capabilities.vision),
      ...(record.taskContinuedFrom && await this.priorEffects(record.taskContinuedFrom)),
      saveImage: async (image, bytes) => {
        signal.throwIfAborted()
        await this.options.runs.saveImage(record.runId, image.resourceId, bytes)
        signal.throwIfAborted()
        log.currentTool.readyImage = image
        await log.save()
      },
      readImage: (id, resource) => this.options.runs.readImage(id, resource),
      onAudioReady: async clip => {
        signal.throwIfAborted()
        ;(log.currentTool.readyAudio ??= []).push(clip)
        await log.save()
      },
      onDeliveryStart: operation => log.beginDelivery(operation),
      onDelivery: target => log.delivered(target),
      authorizeImageReference: file => desktop.authorize(file, { name: 'image', external: true }),
      authorize: async (file, access) => {
        signal.throwIfAborted()
        if (!input.workspaceRoot || desktop.selectionOnly) {
          if (untitledDocument && file === untitledDocument.documentId) {
            if (access === 'write') await desktop.authorize(untitledDocument.documentId)
            return
          }
          throw new Error('没有工程文件授权')
        }
        if (access === 'write') await desktop.authorize(file)
      },
    }
    const graph = active.graph = new ThinExecutionGraph({
      host, store: this.options.runs, authors: this.authors, model: { provider, selection: input.selection },
      authorModel: this.options.authorModel && { ...this.options.authorModel,
        provider: log.provider(this.options.authorModel.provider, this.options.initialCompiler) },
      codex, controlled: turn.controlled, journal: log,
      allowOpenAgent: input.brainExecutor?.openAgentExecutor === 'codex-cli' && input.permission === 'full',
      onNode: async node => {
        await active.browser?.wait
        await log.enter(node)
        if (node === 'final_reply') {
          active.replying = true
          this.options.onPageReply?.(input.conversationId)
        }
      },
    })
    if (active.notes.length) {
      const field = turn.userParts ? 'context' : 'instruction'
      turn[field] = [turn[field], ...active.notes].filter(Boolean).join('\n')
    }
    // A submitted move card can address an existing author. Only the live
    // document grant supplies its path and write scope, never the screenshot.
    if (!turn.direct && turn.userParts && !host.readOnly && !desktop.selectionOnly && input.workspaceRoot) {
      const moves = input.inputContext?.attachments.flatMap(a => a.region?.moveTarget ? [a.region] : []) ?? []
      const doc = input.documents.find(d => d.documentId === moves[0]?.documentId)
      const file = doc && record.documentPaths?.[doc.documentId]
      if (doc && file && /\.html?$/i.test(file) && isInsideRoot(input.workspaceRoot, file)
          && doc.writable.some(target => target.kind === 'document')
          && moves.every(r => !r.originMessage && r.documentId === doc.documentId && r.revision === doc.revision
            && r.replayView?.epoch === doc.epoch)
          && await this.authors.has(input.conversationId, normalizeWorkspacePath(file))) {
        const lockedAuthor = input.lockedWorkflow?.nodes.length === 1 ? input.lockedWorkflow.nodes[0].author : undefined
        const wf = lockedAuthor
          ? (lockedAuthor.observation === 'none' ? 'create' : lockedAuthor.observation === 'single' ? 'create_review' : 'create_refine')
          : undefined
        turn.direct = { action: 'edit', to: path.relative(input.workspaceRoot, file), save: false,
          ...(wf && { workflow: wf }), ...(lockedAuthor?.rounds && { rounds: lockedAuthor.rounds }),
          ...(lockedAuthor?.reportOnly && { reportOnly: true }) }
      }
    }
    if (!turn.direct && (record.workflow || input.workflow || input.pendingStudioPlan || input.orchestration === 'workflow'))
      return log.scope('host_deliver', 'studio', async () =>
        runStudioWorkflow(this.options, graph, host, log, turn, signal, await this.workflowSources(record)))
    const files = input.fileContext
    const activeFile = files?.references.find(ref => ref.pinned)?.path ?? files?.openFiles.find(file => file.active)?.path
      ?? files?.references[0]?.path ?? (input.documents.length === 1 ? record.documentPaths?.[input.documents[0].documentId] : undefined)
    const result = await graph.run({ ...turn, activeFile })
    if (result.delivery) log.remaining(result.delivery)
    if (result.unresolved?.length) record.remainingGoal = [...record.remainingGoal ?? [], ...result.unresolved]
    record.status = result.status === 'paused' ? 'interrupted' : result.status
    if (result.delivery || result.unresolved?.length || turn.controlled && record.storyboardSuggestionIndex === undefined) {
      const receipts = result.delivery?.targets.filter(t => t.status === 'delivered').map(t => t.destination) ?? []
      const text = [result.reply || (receipts.length ? '已交付 ' + receipts.join('、') : ''),
        ...record.remainingGoal ?? []].filter(Boolean).join('\n')
      if (text) record.deliveryReplyIndex = record.messages.push({ role: 'assistant', content: text }) - 1
    }
  }

  private async settle(record: ExecutionRunRecord, log: TurnJournal) {
    for (const request of record.requests) if (request.state === 'sending') request.state = 'failed'
    for (const tool of record.tools) if (tool.state === 'executing') {
      if (tool.mediaJob?.status === 'in_progress') {
        tool.mediaJob.status = 'unknown'
        tool.result = { kind: 'error', code: 'tool-outcome-unknown', message: '媒体作业中断，须核对原请求', data: tool.mediaJob }
      }
      tool.observationFailure = { outcome: 'unknown', message: '中断时尚未收到操作回执，未重放' }
    }
    await log.save()
    await log.event('run', 'run.end', { phase: 'ended', status: record.status,
      error: record.failure?.message, remainingGoal: record.remainingGoal })
  }

  async resume(runId: string, input: ExecutionStart, onPrepared?: (record: ExecutionRunRecord) => Promise<void>,
    options?: NativeExecutionStartOptions) {
    const previous = await this.wait(runId)
    return this.start(input, { runId, facts: previous.remainingGoal?.join('\n') ?? '', sameTask: true }, onPrepared, options)
  }
  async recover(onlyRunId?: string) {
    const records = onlyRunId ? [await this.read(onlyRunId)] : await this.options.runs.list()
    const recovered: ExecutionRunRecord[] = []
    for (const record of records) {
      if (!record || terminal(record.status) || this.active.has(record.runId)) continue
      const { runId } = record
      try {
        record.status = record.status === 'stopping' ? 'stopped' : 'interrupted'
        await this.settle(record, new TurnJournal(record, this.options.events, () => this.persistRecord(record)))
        this.recoveryIssues.delete(runId)
        recovered.push(record)
      } catch (error) {
        this.recoveryIssues.set(runId, errorMessage(error))
        if (onlyRunId) throw error
      }
    }
    return recovered
  }

  async stop(runId: string) {
    const run = this.active.get(runId)
    if (run && !terminal(run.record.status)) {
      run.record.status = 'stopping'
      run.controller.abort()
      run.browser?.release()
    }
    if (run) await run.completion
    else await this.recover(runId)
    return this.read(runId)
  }
  async shutdown() {
    this.closing = true
    await Promise.all([...this.active.keys()].map(id => this.stop(id)))
    for (const detach of this.disconnect.splice(0)) detach()
    await this.settleDocumentBindings()
    await this.codex.dispose?.()
  }
  async pauseForBrowser(runId: string, paused: boolean) {
    const run = this.active.get(runId)
    if (!run) return
    if (paused && !run.browser) {
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      run.browser = { wait, release }
    } else if (!paused) { run.browser?.release(); delete run.browser }
    await run.log.event('run-state', 'run.state', { status: paused ? 'waiting' : 'running', phase: paused ? 'user' : 'generating', waitReason: paused ? 'browser' : undefined })
  }
  async answer(input: { runId: string; callId: string; answer: UserAnswer; currentDraft?: Array<{ documentId: string; epoch: string; revision: number }> }) {
    const run = this.active.get(input.runId)
    if (!run) throw new Error('此问题已结束')
    await run.input.answer(input.callId, input.answer, input.currentDraft)
    return structuredClone(run.record)
  }
  async decide(input: { runId: string; callId: string; decision: ApprovalDecision }) {
    const run = this.active.get(input.runId)
    if (!run) throw new Error('任务已停止或已结束')
    await run.input.decide(input.callId, input.decision)
    return structuredClone(run.record)
  }
  async steer(runId: string, submissionId: string, text: string, advancementMode?: ExecutionAdvancementMode) {
    return this.adjust(runId, submissionId, { text, advancementMode })
  }
  async message(runId: string, submissionId: string, input: NativeDelegationMessage) {
    if (!this.active.has(input.senderRunId) || input.senderRunId === runId) throw new Error('协作消息来源已失效')
    return this.adjust(runId, submissionId, input)
  }
  private async adjust(runId: string, submissionId: string, note: NativeDelegationMessage | { text: string; advancementMode?: ExecutionAdvancementMode }) {
    const run = this.active.get(runId)
    const prior = run?.record ?? await this.read(runId)
    const accepted = prior?.steering?.find(item => item.submissionId === submissionId)
    if (prior && accepted) {
      if (accepted.text !== note.text || accepted.senderRunId !== ('senderRunId' in note ? note.senderRunId : undefined))
        throw new Error('该调整编号已使用')
      return structuredClone(prior)
    }
    if (!run || run.input.singlePass || !note.text.trim() || run.signal.aborted || terminal(run.record.status) || run.record.input.directOutput
      || run.graph && !run.graph.steer(note.text))
      throw Object.assign(new Error('本轮已无法插话，请加入队列'), { code: 'steering-terminal' })
    if (!run.graph) run.notes.push(note.text)
    const index = run.record.messages.push({ role: 'user', content: note.text }) - 1
    ;(run.record.steering ??= []).push({ ...note, submissionId, acceptedAt: Date.now(), messageIndex: index })
    await run.log.save()
    return structuredClone(run.record)
  }
}
