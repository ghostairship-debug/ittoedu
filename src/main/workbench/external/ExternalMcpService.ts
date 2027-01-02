import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../../core/tools/modelDeliveryBudget'
import path from 'node:path'
import { z } from 'zod'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { agentFileReceipt, applicationEventFacts, committedFact, currentSave, modelToolResult,
  operationFact, saveFact, serviceToolOutcome, toolFailed, viewCheckModelResult, webSearchSources } from '../../../core/tools/modelToolResult'
import { loadToolsDefinition, loadToolsSchema, requestedTools, type ToolRegistrationMetadata } from '../../../core/tools/ToolRegistration'
import { AgentFileMissingParent, isAgentFileMutation, isAgentFileTool, type AgentFileContext, type AgentFileMutationName,
  type AgentFileOutcome, type AgentFileToolName, type AgentFileService } from '../../../core/tools/AgentFileTools'
import { isOrdinaryTool, ordinaryToolCapability, ordinaryToolEffect, ordinaryToolRoute } from '../../../core/tools/ordinaryTools'
import { projectEditToolDefinition } from '../../../core/tools/ProjectFileTools'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { ordinaryExternalCall, parseOrdinaryInput } from '../../../core/tools/ordinaryInput'
import { viewCheckInputSchema } from '../../../core/tools/ViewActionTools'
import type { ModelJsonObject } from '../../../shared/workbench/modelProvider'
import { localRunSchema } from '../../../core/tools/ordinaryJobs'
import { isInsideRoot, permissionLabels, type ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import type { ExecutionEventInput } from '../../../shared/workbench/executionEvents'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import { externalMcpEndpoint, type ExternalMcpSettings, type ExternalMcpState, type ExternalMcpStatus,
  type ExternalSessionView, type ExternalUiState } from '../../../shared/workbench/external'
import type { ToolResult, ToolResultImage } from '../../../shared/workbench/tools'
import type { LocalToolRunIntent, LocalToolRunPreview } from '../../../shared/workbench/toolPorts'
import type { ConversationStore } from '../conversations/ConversationStore'
import { executionContextCapabilityProfile, executionContextToolProfile } from '../execution/ExecutionContextProjection'
import { EDITABLE_SOURCE_GUIDANCE, suggestEditableSource } from '../execution/editableSourceGuidance'
import { pendingRewriteSource } from '../execution/AgentFileText'
import { observationTextResult, observationTools } from '../execution/observationModelInput'
import { continueDocumentTargets } from '../execution/continuationTargets'
import { McpProtocolError, ResidentMcpServer, type ResidentMcpCall, type ResidentMcpClientInfo, type ResidentMcpHandler } from './ResidentMcpServer'
import type { ResidentMcpSettingsStore } from './ResidentMcpSettings'
import type { ExecutionEventPendingState } from '../execution/ExecutionEventStore'
import type { AcpHandoffReadInput } from '../../../shared/workbench/acp'
import type { TaskCapabilitySelection } from '../../../shared/workbench/taskCapabilities'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import { acpHandoffReadSchema } from './acp/AcpHandoffFacts'
import { acpWorkingCopyPrompt } from './acp/AcpPageContext'
import { GlxWorkingCopyBridge, type GlxWorkingCopyResult, type GlxWorkingCopyHost } from './GlxWorkingCopyBridge'
import { programSelectionContext } from '../execution/programSelectionContext'
import { managedHtmlOverview, managedObservationPreview, managedObservationResult, managedOperationRead, managedReviewPreview } from './managedToolDelivery'
import { mcpObjectInputSchema } from './mcpObjectInputSchema'

export interface ExternalApproval {
  clientName: string; label: string; reason: 'ask' | 'outside-workspace'; paths?: readonly string[]
  local?: LocalToolRunPreview & Pick<LocalToolRunIntent, 'stdin' | 'timeoutMs'>
  python?: Awaited<ReturnType<DocumentToolGateway['prepareNativeCompute']>>['preview']
  image?: unknown
}
export interface ExternalFilePort extends Pick<AgentFileService, 'captureOfficeDraftTargets'> {
  execute(context: AgentFileContext, name: AgentFileToolName, raw: unknown, operationId: string): Promise<AgentFileOutcome>
  preflightMutation(context: AgentFileContext, name: AgentFileMutationName, raw: unknown): Promise<{ paths: string[]; outside: boolean }>
  releaseRun(runId: string): void
}
export interface ExternalMcpServiceOptions {
  settings: Pick<ResidentMcpSettingsStore, 'read' | 'update'>
  conversations: Pick<ConversationStore, 'listWorkspaces' | 'readWorkspace' | 'listConversations' | 'createConversation' | 'updateConversation'>
  registry: DocumentRegistry
  gateway: DocumentToolGateway
  /** The same file service the built-in AI uses; permission and workspace checks stay inside it. */
  files: ExternalFilePort
  /** Canonical authorized root of a registered workspace. */
  workspaceRoot(rootPath: string): Promise<string>
  /** The app's current space and foreground selection; null when no window can answer. */
  uiState(): Promise<ExternalUiState | null>
  appendEvent(event: ExecutionEventInput): Promise<unknown>
  /** Host confirmation for a modification the session's frozen permission asks about. */
  confirm(request: ExternalApproval): Promise<boolean>
  /** A desktop MCP run has a Gateway grant but no ThinExecutionEngine parent. Other hosts may supply their own workers. */
  supportsTaskDelegation?: boolean
  /** Same non-authoritative record queue shown by the GUI and normal quit. */
  recordingState?(): ExecutionEventPendingState
  now?: () => number
  /** Private ACP instance; this token is never persisted in account settings or exposed to the renderer. */
  transportToken?: string
  managedConversation?: {
    agentId?: import('../../../shared/workbench/acp').AcpAgentId
    workspaceId: string
    conversationId: string
    /** Host-owned worker scope; not an Agent-provided workspace switch or a sandbox claim. */
    worker?: { cwd: string; taskId: string; parentRunId: string; jobId: string; capabilities?: TaskCapabilitySelection }
    linkRun(input: { runId: string; portId: string }): Promise<string>
    /** Main-only adapter. Resolve the granted live v2 session or return undefined for other formats. */
    workingCopySession?(grant: { runId: string; documentId: string; epoch: string; revision: number; writable: boolean; assertActive(): void }):
      Promise<GlxWorkingCopyHost | undefined>
    /** Already scoped to this product conversation; never accepts a caller-selected conversation ID. */
    readHandoff?(input: AcpHandoffReadInput): Promise<unknown>
  }
}
/** Host-accepted task metadata; this is never an MCP tool input or a new permission source. */
export type ManagedTaskPreparationInput = Partial<Pick<ExecutionStart, 'documents' | 'fileContext' | 'contentOutput' | 'skills' | 'capabilityProfile'>> & {
  taskId?: string
  /** Main only. Merge protection for an unobserved whole-file rewrite. */
  pageBeforeChanges?: string
}
export interface ManagedTaskPreparationResult {
  taskSkills: Awaited<ReturnType<DocumentToolGateway['prepareTaskSkills']>>
  capabilityContext: string
  pageTarget?: string
  documentTargets?: Record<string, string>
  /** Private success callback identity. Never an Agent tool argument. */
  workingCopyRunId?: string
}
export type ManagedWorkingCopyResult = GlxWorkingCopyResult & { cleanupWarning?: string }
type InitialToolProfile = ReturnType<typeof executionContextToolProfile>
type ToolKind = 'gateway' | 'file' | 'load' | 'service' | 'bridge'
interface HostTool { name: string; description: string; schema: Record<string, unknown>; read: boolean; label: string; kind: ToolKind }
// Live document IDs carry session revisions. Closed files use their canonical
// absolute path and the same disk version already verified by AgentFileText.
type SourceRevisions = Map<string, { epoch: string; revision: number; priorSource?: string } | { diskVersion: string }>
const normalize = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
interface CallScope {
  runId: string; taskId: string; workspaceId: string; workspaceRoot: string; permission: ExecutionPermissionMode
  sourceRevisions?: SourceRevisions
  protectedProject?: boolean
  boundPaths: readonly string[]; boundDocumentIds: readonly string[]
  toolProfile: InitialToolProfile; loadedHostFamilies: ReadonlySet<string>; loadedHostNames: ReadonlySet<string>
}
interface OperationScope { runId: string; workspaceId: string; workspaceRoot: string }
interface OperationSummary {
  status: 'applied' | 'unchanged' | 'completed' | 'pending' | 'failed'; documentId?: string; revision?: number; operationId?: string; message?: string
  save?: { savedRevision: number; currentRevision: number; dirty: boolean; current: boolean }
}
interface Operation {
  ticket: string; runId: string; workspaceId: string; workspaceRoot: string; tool: string; label: string; digest: string; time: number
  /** Existing in-memory receipt retained for exact-identity retries until the session ends; never a persistent ledger. */
  result?: Promise<ToolResult>
  summary?: OperationSummary
  delivered?: boolean
  deliveryAttempt?: number
  deliveryContext?: { conversationId: string; taskId: string }
  deliveryWrite?: Promise<void>
  recordError?: unknown
  terminalError?: unknown
}
interface Session {
  sessionId: string; clientName: string; permission: ExecutionPermissionMode
  connectedAt: number; lastCallAt?: number; pending: number; stopped: boolean
  workspaceId: string; workspaceName: string; workspaceRoot: string
  runId: string; taskId: string
  conversation?: Promise<string>; conversationId?: string
  /** Per managed turn, the base for preserving edits by other authors. Never a write grant. */
  sourceRevisions?: SourceRevisions
  operations: Operation[]
  notices: string[]; listChanged: boolean
  structuredContent?: boolean; refreshTools?: boolean; publishedTools?: readonly unknown[]
  /** Non-authoritative disclosure hint, frozen by the first precise workbench.state in this run; never a grant. */
  toolProfileFrozen: boolean
  toolProfile: InitialToolProfile; loadedHostFamilies: Set<string>; loadedHostNames: Set<string>
  /** A task can prepare its real run before the native client initializes MCP. */
  awaitingClient?: boolean
  authority: Promise<void>; transitioning: boolean; boundDocumentIds: readonly string[]
}

const STOPPED = '此外部会话已被用户在果铃中停止，后续调用不会执行。如需继续，请在客户端重新连接（重新初始化 MCP 会话）。'
const parentTaskTools = new Set(['delegate.agent', 'delegate.acp', 'delegate.resume', 'delegate.start', 'delegate.readonly'])
const PARENT_TASK_REQUIRED = '当前外部连接没有果铃内置父任务，无法发起或续接果铃子任务。可由当前 Agent 直接处理，或在果铃内置助手中发起委派。'
const serviceSchemas = {
  'workspace.list': z.object({}).strict(),
  'workspace.switch': z.object({ workspaceId: z.string().min(1) }).strict(),
  'workbench.state': z.object({}).strict(),
  'handoff.read': acpHandoffReadSchema,
  'operation.recent': z.object({ limit: z.number().int().min(1).optional() }).strict(),
  'operation.read': z.object({ ticket: z.string().min(1), path: z.array(z.union([z.string(), z.number().int().nonnegative()])).optional(),
    offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional() }).strict(),
}
const serviceTools = [
  { name: 'workspace.list', label: '列出工作空间', description: '列出果铃中已登记的工作空间及本会话当前绑定的空间。', read: true },
  { name: 'workspace.switch', label: '切换工作空间', description: '把本会话切换到另一个已登记的工作空间。之前打开的文档句柄随之失效，需在新空间按路径重新打开。', read: true },
  { name: 'workbench.state', label: '查看当前界面', description: '查看当前打开的文档、前台文档与选区。GLX 页面和块由 selection.glxSelection 标明，读取原件使用 activeDocument.target 作为 project。选区不增加权限。', read: true },
  { name: 'handoff.read', label: '读取交接事实', description: '只读当前产品会话的持久用户指令和公开执行事实；instructions按页或messageId读原文，work列执行项，item按runId/itemId读正文。跨Agent或重启后核对目标、提交/保存及未决结果；不会执行或重放旧操作，不读取原生Agent私有历史。', read: true },
  { name: 'operation.recent', label: '最近操作结果', description: '只读：本会话最近的修改、资源获取和新发起任务的正式结果及回复是否送达。用于连接中断后核对，不会执行或重放工具。', read: true },
  { name: 'operation.read', label: '读取原操作结果', description: '只读当前授权范围内的原票据结果；path选择JSON字段，offset/limit按字符串、数组或对象键续页。来源冻结，不重新执行原调用，大单项也有界。', read: true },
] as const
const toolCallSchema = z.object({ name: z.string().min(1), input: z.record(z.string(), z.unknown()) }).strict()
const loadToolDefinition: HostTool = { name: loadToolsDefinition.name, label: '展开工具', read: true, kind: 'load',
  schema: loadToolsDefinition.inputSchema, description: loadToolsDefinition.description }
// Local version history belongs to the built-in assistant's workspace, outside the MCP grant.
const fileLabels: Record<AgentFileToolName, string | null> = { 'file.list': '列出文件', 'file.open': '打开文件', 'file.create': '新建文件',
  'file.versions': null, 'file.archive': null,
  'file.observe': '比较磁盘版本', 'file.reconcile': '处理文件变化',
  'file.read': '读取文件', 'file.grep': '搜索正文', 'file.write': '写入文件', 'file.patch': '修改文件', 'file.mkdir': '新建文件夹', 'file.copy': '复制文件',
  'file.move': '移动文件', 'file.rename': '重命名', 'file.trash': '移入回收站' }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const callDigest = (name: string, input: unknown) => createHash('sha256').update(JSON.stringify([name, canonical(input)])).digest('hex')
const failure = (code: string, message: string, data?: unknown): ToolResult => ({ kind: 'error', code, message, ...(data !== undefined ? { data } : {}) })
function summarize(name: string, result: ToolResult): OperationSummary {
  const receipt = operationFact(name, result), saved = saveFact(name, result)
  const outcome = serviceToolOutcome(name, result)
  return { status: receipt?.status === 'applied' || receipt?.status === 'unchanged' ? receipt.status
    : outcome?.status === 'pending' ? 'pending' : toolFailed(name, result) ? 'failed' : 'completed',
    ...(receipt ? { documentId: receipt.documentId, operationId: receipt.operationId,
      ...('revision' in receipt ? { revision: receipt.revision } : { message: receipt.message }) } : {}),
    ...(result.kind === 'error' ? { message: result.message } : outcome ? { message: outcome.message } : {}),
    ...(saved && saved.savedRevision !== undefined ? { save: { savedRevision: saved.savedRevision, currentRevision: saved.currentRevision,
      dirty: saved.dirty, current: currentSave(saved) } } : {}) }
}
const workspaceName = (rootPath: string) => path.basename(rootPath) || rootPath

/** Resident external sessions over the shared Gateway: one workspace-bound run per session, the built-in AI's tool selection and permission levels. */
export class ExternalMcpService implements ResidentMcpHandler {
  readonly server: ResidentMcpServer
  private get managedAgent() { return !!this.options.managedConversation && !this.options.managedConversation.worker }
  private readonly directTools?: ReturnType<DocumentToolGateway['ordinaryTools']>
  private managedActive = false
  // createAcpDomainBinding owns one private service per native conversation
  // segment. Each prompt rotates taskId and runId inside that same segment.
  private suggestedEditableSource = false
  private managedGeneration = 0
  private managedTask?: ManagedTaskPreparationInput
  private workingCopy?: { runId: string; documentId: string; copy: GlxWorkingCopyBridge; session: Session
    writable: boolean; recover?: GlxWorkingCopyHost['recover']; completing?: boolean }
  private readonly managedRevocations = new Set<Promise<void>>()
  private readonly sessions = new Map<string, Session>()
  private readonly toolQueues = new Map<string, Promise<void>>()
  private state: ExternalMcpState = 'disabled'
  private closing = false
  private message?: string
  private lifecycle: Promise<unknown> = Promise.resolve()
  private initialWorkspaceId?: string
  private lastWorkspaceId?: string
  private readonly requests = new Set<Promise<unknown>>()
  private readonly deliveryWrites = new Set<Promise<void>>()
  private readonly failedOperationRecords = new Set<Operation>()
  private sessionGeneration = 0
  private detachCatalog?: () => void
  private readonly now: () => number
  constructor(private readonly options: ExternalMcpServiceOptions) {
    this.now = options.now ?? Date.now
    this.server = new ResidentMcpServer(this, options.transportToken)
    // Keep the core stable. Only a live writable project lease adds project.edit.
    if (this.managedAgent) this.directTools = options.gateway.ordinaryTools().filter(tool => tool.name !== 'ask_user' && tool.name !== 'local.run')
      .map(tool => tool.name !== 'view.check' || !options.gateway.supportsLocalHtmlPreview() ? tool : {
        ...tool, description: tool.description + 'detail="state" 只查交互。另需双屏截图时，已保存网页可用 path 和 detail="review"，交互默认手机尺寸，可指定 viewport。逐块读取返回的文字和图片。',
        inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties as ModelJsonObject,
          detail: { type: 'string', enum: ['state', 'review'] } } },
      })
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lifecycle.catch(() => undefined).then(work)
    this.lifecycle = next
    return next
  }
  /** Starts listening when enabled. An occupied port leaves the service stopped with a visible reason. */
  start(): Promise<ExternalMcpStatus> { return this.serial(async () => { await this.restart(); return this.status() }) }
  private async restart(): Promise<void> {
    await this.server.stop()
    await this.closeSessions()
    const settings = await this.options.settings.read()
    this.message = undefined
    if (!settings.enabled) { this.state = 'disabled'; return }
    if (!this.managedAgent) this.detachCatalog ??= this.options.gateway.subscribeCatalogChanges(runId => {
      for (const session of this.sessions.values()) if (session.runId === runId) session.listChanged = true
    })
    const started = await this.server.start(settings.port)
    this.state = started.state
    if (started.state !== 'running') this.message = started.message
  }
  async status(): Promise<ExternalMcpStatus> {
    const settings = await this.options.settings.read()
    const recording = this.options.recordingState?.(), pending = recording ? recording.pendingEvents + recording.pendingTiming : 0
    const message = [this.message, pending ? `还有 ${pending} 条运行记录正在写入；文档修改的提交与保存结果独立保留。` : undefined,
      recording?.lastFailure ? `运行记录曾出现写入失败：${recording.lastFailure.message}。记录失败不会重新执行操作。` : undefined].filter(Boolean).join('\n')
    return { state: this.state, ...(message ? { message } : {}), settings,
      endpoint: externalMcpEndpoint(this.server.listeningPort ?? settings.port), sessions: [...this.sessions.values()].map(session => this.view(session)) }
  }
  configure(patch: Partial<ExternalMcpSettings>): Promise<ExternalMcpStatus> {
    return this.serial(async () => {
      const before = await this.options.settings.read(), after = await this.options.settings.update(patch)
      // This preference sets new connections; host-only configureSession rotates the selected live connection.
      if (before.enabled !== after.enabled || before.port !== after.port || after.enabled && this.state !== 'running') await this.restart()
      return this.status()
    })
  }
  /** Host/UI authority change for one live connection, without transport reinitialization. */
  configureSession(sessionId: string, permission: ExecutionPermissionMode): Promise<ExternalMcpStatus> {
    return this.serial(async () => {
      const session = this.sessions.get(sessionId)
      if (!session || session.stopped) throw new Error('外部会话已停止或不存在')
      await this.bind(session, session.workspaceId, permission)
      return this.status()
    })
  }
  /** Revokes one session: its run is stopped and later calls are refused with an explanation. */
  async stopSession(sessionId: string): Promise<ExternalMcpStatus> {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('外部会话已不存在')
    if (!session.stopped) { session.stopped = true; await this.stopRun(session.runId) }
    return this.status()
  }
  /** Only currently pending calls count as work, not idle long-lived connections. */
  activity(): { clientName: string; pendingCalls: number }[] {
    return [...this.sessions.values()].filter(session => session.pending > 0)
      .map(session => ({ clientName: session.clientName, pendingCalls: session.pending }))
  }
  writableSessionsForDocument(documentId: string): string[] {
    const runs = new Set(this.options.gateway.writableRunIdsForDocument(documentId))
    return [...this.sessions.values()].filter(session => !session.stopped && runs.has(session.runId)).map(session => session.sessionId)
  }
  /** Close/trash stops only the affected document; the session's other documents keep their handles. */
  async stopForDocument(documentId: string): Promise<void> {
    const affected = new Set(this.options.gateway.runIdsForDocument(documentId))
    await Promise.all([...this.sessions.values()].filter(session => !session.stopped && affected.has(session.runId)).map(async session => {
      const release = this.workingCopy?.runId === session.runId && this.workingCopy.documentId === documentId
        ? this.releaseWorkingCopy(session.runId) : undefined
      await Promise.all([this.options.gateway.stopRunDocument(session.runId, documentId), release])
      session.listChanged = !this.managedAgent
      session.notices.push('用户在果铃中关闭或移走了你已打开的一份文档；该文档的句柄已失效，其他文档可继续使用。')
    }))
  }
  /** Called inside ConversationStore's delete transaction: never read that store here. Sessions log into a new conversation next time. */
  releaseConversation(input: { workspaceId: string; conversationId: string }): void {
    for (const session of this.sessions.values()) if (session.workspaceId === input.workspaceId && session.conversationId === input.conversationId) {
      session.conversation = undefined; session.conversationId = undefined
    }
  }
  close(): Promise<void> {
    // Stop intake synchronously, before close enters the same lifecycle queue used by initialize.
    this.closing = true; this.state = 'disabled'; this.sessionGeneration++; this.managedActive = false; this.managedGeneration++
    return this.serial(async () => {
    this.state = 'disabled'; await this.server.stop(); await this.closeSessions()
    // Transport disposal is not completion of the received tool calls or their event/journal ACKs.
    await Promise.allSettled([...this.requests])
    this.detachCatalog?.(); this.detachCatalog = undefined
    await this.settleDeliveryWrites()
  }) }

  /** ACP prompts rotate real domain runs. Idle native sessions can list tools but cannot execute them. */
  activateManaged(): Promise<void> {
    return this.activateManagedTask().then(() => undefined)
  }
  /** Prepare the same run the transport will use, even before its first initialize/tools/list. */
  prepareManagedTask(input: ManagedTaskPreparationInput): Promise<ManagedTaskPreparationResult> {
    return this.activateManagedTask(structuredClone(input)).then(result => result!)
  }
  private activateManagedTask(task?: ManagedTaskPreparationInput): Promise<ManagedTaskPreparationResult | undefined> {
    if (!this.options.managedConversation) return Promise.reject(new Error('不是宿主管理的 ACP 会话'))
    const generation = ++this.managedGeneration
    this.managedActive = false
    return this.serial(async () => {
      const assertCurrent = () => {
        if (this.closing || generation !== this.managedGeneration) throw new Error('ACP 领域激活已被停止')
      }
      assertCurrent()
      const settings = await this.options.settings.read()
      assertCurrent()
      this.managedTask = task
      if (task && ![...this.sessions.values()].some(session => !session.stopped)) {
        const prepared = this.newSession('ACP', settings.permission)
        prepared.awaitingClient = true
        this.sessions.set(prepared.sessionId, prepared)
      }
      const prepared: Session[] = []
      let result: ManagedTaskPreparationResult | undefined
      try {
        for (const session of this.sessions.values()) {
          if (session.stopped) continue
          prepared.push(session)
          await this.rebind(session, session.workspaceId || await this.currentWorkspace(), settings.permission, true)
          assertCurrent()
          if (task) {
            const taskSkills = await this.options.gateway.prepareTaskSkills(session.runId)
            assertCurrent()
            result ??= { taskSkills, capabilityContext: this.managedAgent ? ''
              : `本轮已按任务装配 ${this.options.gateway.runCapabilitySelection(session.runId).capabilityProfile ?? 'general'} 能力和显式指定的 Skill 正文。已有工具可直接调用；tools.load({}) 查看可用能力，按 names 或 families 取得所需定义。客户端固定工具表或旧参数时，用 tools.call({name,input}) 调用返回的规范工具。披露不增加权限。` }
          }
        }
        const documents = task?.documents
        // A handle belongs to one live MCP session and one frozen document.
        // Never guess which session a native client with several connections will use.
        if (result && this.managedAgent && prepared.length === 1 && documents?.length) {
          const facts = await this.options.gateway.currentDocumentFacts(prepared[0]!.runId)
          const current = facts.filter(fact => documents.some(doc => doc.documentId === fact.documentId
            && doc.epoch === fact.epoch && doc.revision === fact.revision))
          if (documents.length === 1) {
            const fact = current[0], session = prepared[0]!
            result.pageTarget = fact?.target
            const provider = this.options.managedConversation?.workingCopySession
            if (!fact && provider && this.options.registry.get(documents[0]!.documentId).glx)
              throw new Error('工程版本已改变，未交给外接 Agent。')
            if (provider && fact) {
              const writable = session.permission !== 'read-only' && documents[0]!.writable.some(scope => scope.kind === 'document')
              const { documentId, epoch, revision } = fact, { runId } = session
              assertCurrent()
              const assertActive = () => {
                assertCurrent()
                this.assertActive(session, runId, true)
                if (!this.options.gateway.runIdsForDocument(documentId).includes(runId)) throw new Error('工程授权已结束')
              }
              const host = await provider({ runId, documentId, epoch, revision, writable, assertActive })
              assertActive()
              if (host) {
                if (host.session.revision !== revision) throw new Error('工程版本已改变，未生成旧版工作副本。')
                const copy = await GlxWorkingCopyBridge.materialize(host.session, host.temporaryRoot, host.media,
                  documents[0]!.glxSelection, documents[0]!.selection)
                  .catch(() => { throw new Error('无法准备工程工作副本，请检查原件、媒体和磁盘可用空间。') })
                try {
                  assertActive()
                  result.capabilityContext = acpWorkingCopyPrompt(copy.root, writable, copy.summary, Object.keys(host.media ?? {}))
                  result.workingCopyRunId = runId
                  this.workingCopy = { runId, documentId, copy, session, writable, recover: host.recover }
                } catch (error) { await copy.release(); throw error }
              }
            }
          } else if (current.length) result.documentTargets = Object.fromEntries(current.map(fact => [fact.documentId, fact.target]))
        }
        assertCurrent()
        if (result && this.managedAgent && task?.taskId && !this.suggestedEditableSource &&
            settings.permission !== 'read-only' && suggestEditableSource(task)) {
          result.capabilityContext = [result.capabilityContext, EDITABLE_SOURCE_GUIDANCE].filter(Boolean).join('\n')
          this.suggestedEditableSource = true
        }
        this.managedActive = true
        return result
      } catch (error) {
        await Promise.allSettled(prepared.filter(session => session.runId).map(session => this.stopRun(session.runId)))
        throw error
      }
    })
  }
  suspendManaged(): Promise<void> {
    return this.revokeManaged().then(() => this.settleManaged())
  }
  /** Main calls this only on confirmed native completion, before revoke.
   * Cancellation, transport failure and grant rotation can only discard. */
  async completeManagedWorkingCopy(runId: string): Promise<ManagedWorkingCopyResult> {
    const grant = this.workingCopy
    if (!grant || grant.runId !== runId || grant.completing) throw new Error('本轮工程工作副本已失效或正在回流')
    const { session, documentId, copy, writable } = grant
    const active = () => {
      this.assertActive(session, runId)
      if (this.workingCopy !== grant || !this.options.gateway.runIdsForDocument(documentId).includes(runId))
        throw new Error('工程授权已结束')
    }
    active()
    grant.completing = true
    let result: GlxWorkingCopyResult
    let cleanupWarning: string | undefined
    try {
      result = await copy.merge(async paths => {
        active()
        if (!writable) throw Object.assign(new Error('本轮没有整件工程写入授权'), { code: 'working-copy-denied' })
        const location = () => {
          const binding = this.options.registry.get(documentId).readIdentity().binding
          return binding?.kind === 'file' ? binding.path : undefined
        }
        const file = location()
        const outside = file && !isInsideRoot(session.workspaceRoot, file)
        if ((session.permission === 'ask' || outside && session.permission !== 'full')
          && !await this.options.confirm({ clientName: session.clientName, label: '合并工程工作副本',
            reason: outside ? 'outside-workspace' : 'ask', paths: file ? [file, ...paths] : paths }))
          throw Object.assign(new Error('未批准工作副本回流'), { code: 'working-copy-denied' })
        active()
        if (file !== location()) throw new Error('工程位置已改变，未合并工作副本。')
      })
      if (result.status === 'conflict' && grant.recover) {
        active()
        result.recoveryDocumentId = await grant.recover(result)
      }
    } finally {
      // The live commit, recovery document or original rejection is final.
      // Cleanup cannot undo it. Raw filesystem errors may contain protected paths.
      try { await this.releaseWorkingCopy(runId) }
      catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        cleanupWarning = code === 'EBUSY'
          ? '临时工作副本仍被占用，未能清理。请关闭正在使用副本的外接程序。'
          : '临时工作副本清理未完成，磁盘上可能仍有临时文件。'
        console.warn('ACP 临时工作副本清理未完成', { runId, code })
      }
    }
    return cleanupWarning ? { ...result, cleanupWarning } : result
  }
  private releaseWorkingCopy(runId: string) {
    if (this.workingCopy?.runId !== runId) return
    const { copy } = this.workingCopy
    this.workingCopy = undefined
    return copy.release()
  }
  /** Revoke first; native cancellation must not wait behind pending tool replies. */
  revokeManaged(): Promise<void> {
    if (!this.options.managedConversation) return Promise.reject(new Error('不是宿主管理的 ACP 会话'))
    // Intake closes before any async wait, including the planning-to-commit window.
    this.managedActive = false; this.managedGeneration++; this.managedTask = undefined
    // stopRun installs each Gateway barrier synchronously before its settlement awaits.
    // The native process can now be cancelled even if a previously committed write is draining.
    for (const session of this.sessions.values()) {
      // An unclaimed run belongs only to this turn. Keeping it would count the first
      // client connecting between turns twice and disable the next GLX checkout.
      if (session.awaitingClient) this.sessions.delete(session.sessionId)
      const stopped = this.stopRun(session.runId)
      this.managedRevocations.add(stopped)
      void stopped.finally(() => this.managedRevocations.delete(stopped)).catch(() => undefined)
    }
    return Promise.resolve()
  }
  async settleManaged(): Promise<void> {
    // Do not await initialize's lifecycle promise inside its own serial queue.
    await Promise.allSettled([...this.managedRevocations])
    await Promise.allSettled([...this.toolQueues.values()])
    await Promise.allSettled([...this.sessions.values()].flatMap(session => session.operations.flatMap(operation => operation.result ? [operation.result] : [])))
    await this.settleDeliveryWrites()
  }
  managedOperations(): Array<{ ticket: string; tool: string; status: string; delivered: boolean | undefined }> {
    return [...this.sessions.values()].flatMap(session => session.operations.map(operation => ({ ticket: operation.ticket, tool: operation.tool,
      status: operation.summary?.status ?? 'running', delivered: operation.delivered })))
  }

  /** Startup chooses a registered, already-authorized root; it grants no extra authority. */
  async setInitialWorkspace(workspaceId: string): Promise<void> {
    if (!await this.options.conversations.readWorkspace(workspaceId)) throw new Error('后台工作空间未登记')
    this.initialWorkspaceId = workspaceId
    this.lastWorkspaceId = workspaceId
  }

  async connectionInfo(): Promise<{ endpoint: string; workspace: string; workspaceId: string; permission: ExecutionPermissionMode }> {
    const status = await this.status()
    if (status.state !== 'running') throw new Error(status.message ?? '外部 MCP 未在监听')
    const workspaceId = await this.currentWorkspace(), workspace = await this.options.conversations.readWorkspace(workspaceId)
    if (!workspace) throw new Error('宿主工作空间已移除')
    return { endpoint: status.endpoint, workspaceId, workspace: await this.options.workspaceRoot(workspace.rootPath), permission: status.settings.permission }
  }

  private view(session: Session): ExternalSessionView {
    return { sessionId: session.sessionId, clientName: session.clientName, workspaceId: session.workspaceId, workspaceName: session.workspaceName,
      permission: session.permission, connectedAt: session.connectedAt, ...(session.lastCallAt !== undefined ? { lastCallAt: session.lastCallAt } : {}),
      pendingCalls: session.pending, stopped: session.stopped }
  }
  private async closeSessions(): Promise<void> {
    this.sessionGeneration++
    this.managedTask = undefined
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(sessions.map(session => this.stopRun(session.runId)))
  }
  private async stopRun(runId: string): Promise<void> {
    try { await Promise.all([this.options.gateway.stop(runId), this.releaseWorkingCopy(runId)]) }
    finally { this.options.files.releaseRun(runId) }
  }
  private async currentWorkspace(): Promise<string> {
    if (this.options.managedConversation) return this.options.managedConversation.workspaceId
    // A CLI launch owns its default root even after the same host gains a GUI.
    // Session workspace.switch changes only that session, not this startup choice.
    if (this.initialWorkspaceId) return this.initialWorkspaceId
    const ui = await this.options.uiState().catch(() => null)
    for (const id of [ui?.workspaceId, this.lastWorkspaceId]) if (id && await this.options.conversations.readWorkspace(id)) return id
    // No window answered: fall back to the most recently used registered space.
    const recent = (await this.options.conversations.listWorkspaces()).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (recent) return recent.workspaceId
    throw new McpProtocolError(-32000, '果铃还没有打开任何工作空间。请先在果铃中打开工作空间，再重新连接。')
  }
  /** Authority transitions are ordered independently of the tool planning/commit queue. */
  private bind(session: Session, workspaceId: string, permission?: ExecutionPermissionMode): Promise<void> {
    const pending = session.authority.then(() => this.rebind(session, workspaceId, permission ?? session.permission))
    session.authority = pending.catch(() => undefined)
    return pending
  }
  /** The same connection gets a fresh frozen run; old uncommitted work stops before the new grant exists. */
  private async rebind(session: Session, workspaceId: string, permission: ExecutionPermissionMode, force = false): Promise<void> {
    const workspace = await this.options.conversations.readWorkspace(workspaceId)
    if (!workspace) throw new Error('工作空间不存在或已移除')
    const worker = this.options.managedConversation?.worker
    const root = worker?.cwd ?? await this.options.workspaceRoot(workspace.rootPath), runId = randomUUID(), previous = session.runId
    if (previous) this.assertActive(session, previous, force)
    if (!force && session.workspaceId === workspaceId && session.workspaceRoot === root && session.permission === permission && previous) return
    const task = this.options.managedConversation ? this.managedTask : undefined
    const ui = worker || task ? null : await this.options.uiState().catch(() => null)
    // Explicit task references were accepted by Main. Worker copies never inherit parent documents.
    const documents = worker ? [] : (task?.documents ?? []).map(document => ({ ...document,
      writable: permission === 'read-only' ? [] : document.writable }))
    const context = { ...worker?.capabilities, ...task, documents: worker ? [] : task?.documents ?? [] }
    const toolProfile = worker ? executionContextToolProfile(context, []) : 'general'
    // Legacy MCP binds trusted foreground state; explicit tasks keep their original references.
    const boundDocumentIds = [...new Set(task ? documents.map(document => document.documentId)
      : [ui?.activeDocumentId, ui?.selection?.documentId].filter((id): id is string => !!id))]
    const boundPaths = Object.fromEntries(this.options.registry.list().filter(snapshot => boundDocumentIds.includes(snapshot.documentId)
      && snapshot.binding.kind === 'file').map(snapshot => [snapshot.documentId, snapshot.binding.kind === 'file' ? snapshot.binding.path : '']))
    session.transitioning = true
    try {
      if (previous) await this.stopRun(previous)
      if (session.stopped || previous && !this.sessions.has(session.sessionId)) throw new Error('外部会话已停止')
      await this.options.gateway.beginRun({ runId, actor: 'agent', documents, fileAccess: { permission, workspaceRoot: root, boundPaths },
        ...(task?.contentOutput && !worker && permission !== 'read-only' ? { contentOutput: task.contentOutput } : {}),
        ...(worker ? { delegatedBy: { runId: worker.parentRunId, jobId: worker.jobId } } : {}) })
      if (!worker && task?.fileContext) this.options.files.captureOfficeDraftTargets?.(runId, task.fileContext)
      if (worker && (task || worker.capabilities)) this.options.gateway.setInitialToolProfile(runId, toolProfile,
        { capabilityProfile: executionContextCapabilityProfile(context, []), ...(context.skills ? { skills: context.skills } : {}) })
      else if (task?.skills?.length) this.options.gateway.setInitialToolProfile(runId, 'general', { skills: task.skills })
      if (session.stopped || previous && !this.sessions.has(session.sessionId)) { await this.stopRun(runId); throw new Error('外部会话已停止') }
      if (this.managedAgent) {
        const prior = session.workspaceRoot === root && session.workspaceId === workspaceId ? session.sourceRevisions : undefined
        session.sourceRevisions = new Map()
        for (const { documentId, epoch, revision } of documents) {
          if (!epoch || revision === undefined) continue
          const document = this.options.registry.get(documentId)
          const last = prior?.get(documentId)
          const continued = last && 'epoch' in last && last.epoch === epoch && last.revision <= revision ? last : undefined
          // Refocusing or reconnecting is not a read. A native peer may still be
          // editing the saved copy until delivery of the full current source.
          const carried = previous && continued
            ? pendingRewriteSource(document, previous, continued.revision, revision, continued.priorSource)
            : document.readIdentity().dirty ? document.readSavedSource() : undefined
          const priorSource = carried ?? (documents.length === 1 ? task?.pageBeforeChanges : undefined)
          session.sourceRevisions.set(documentId, { epoch, revision, priorSource })
        }
      }
      session.conversation = undefined; session.conversationId = undefined
      Object.assign(session, { runId, taskId: task?.taskId ?? worker?.taskId ?? randomUUID(), workspaceId, workspaceRoot: root, permission,
        workspaceName: workspaceName(root), listChanged: !this.managedAgent, toolProfileFrozen: !!task, toolProfile, boundDocumentIds,
        loadedHostFamilies: new Set<string>(), loadedHostNames: new Set<string>() })
      this.lastWorkspaceId = workspaceId
    } catch (cause) {
      if (previous) session.stopped = true
      throw cause
    } finally { session.transitioning = false }
  }

  initialize(client: ResidentMcpClientInfo): ReturnType<ResidentMcpHandler['initialize']> {
    if (this.closing || this.state !== 'running') return Promise.reject(new McpProtocolError(-32001, '外部连接尚未启动或已停止'))
    const pending = this.serial(() => this.openSession(client, this.sessionGeneration))
    this.requests.add(pending)
    void pending.then(() => this.requests.delete(pending), () => this.requests.delete(pending))
    return pending
  }
  private newSession(clientName: string, permission: ExecutionPermissionMode): Session {
    return { sessionId: randomUUID(), clientName, permission,
      connectedAt: this.now(), pending: 0, stopped: false, workspaceId: '', workspaceName: '', workspaceRoot: '', runId: '', taskId: randomUUID(),
      operations: [], notices: [], listChanged: false, toolProfileFrozen: false, toolProfile: 'general',
      loadedHostFamilies: new Set(), loadedHostNames: new Set(), authority: Promise.resolve(), transitioning: false, boundDocumentIds: [] }
  }
  private async openSession(client: ResidentMcpClientInfo, generation: number): ReturnType<ResidentMcpHandler['initialize']> {
    if (this.closing || this.state !== 'running') throw new McpProtocolError(-32001, '外部连接尚未启动或已停止')
    const managedGeneration = this.managedGeneration
    const settings = await this.options.settings.read()
    const prepared = this.options.managedConversation && this.managedActive
      ? [...this.sessions.values()].find(session => session.awaitingClient && !session.stopped) : undefined
    const session = prepared ?? this.newSession(client.title ?? client.name, settings.permission)
    if (prepared) { session.awaitingClient = false; session.clientName = client.title ?? client.name; session.connectedAt = this.now() }
    else {
      await this.bind(session, await this.currentWorkspace())
      try {
        if (this.options.managedConversation && this.managedActive && this.managedTask) await this.options.gateway.prepareTaskSkills(session.runId)
      } catch (error) {
        await this.stopRun(session.runId)
        throw error
      }
    }
    // Revocation while initialization awaits disk/workspace facts must not leave a late, live run behind.
    if (generation !== this.sessionGeneration || this.state !== 'running'
      || this.options.managedConversation && managedGeneration !== this.managedGeneration) {
      await this.stopRun(session.runId)
      throw new McpProtocolError(-32001, '外部连接已停止或更新，请重新连接')
    }
    session.listChanged = false
    session.structuredContent = client.structuredContent === true
    session.refreshTools = !this.managedAgent && client.listChanged === true
    this.sessions.set(session.sessionId, session)
    if (this.managedAgent) return { sessionId: session.sessionId, instructions: '' }
    return { sessionId: session.sessionId, listChanged: session.refreshTools, instructions: [
      this.options.managedConversation
        ? `已连接到正在运行的果铃，本连接用于工作空间「${session.workspaceName}」（${session.workspaceRoot}）内的 ACP 任务。工具清单仅声明宿主已接通的能力；每轮工具调用仍受当前用户任务、权限和文档范围约束，空闲或撤权时不可执行。`
        : `已连接到正在运行的果铃。本会话绑定工作空间「${session.workspaceName}」（${session.workspaceRoot}），权限为「${permissionLabels[session.permission]}」，由果铃主进程执行。`,
      '用 file.* 按路径在空间内打开、新建、读写文件与文档。已有工具直接使用。tools.load({}) 发现可用能力，按 names 或 families 展开。'
        + (session.refreshTools ? '目录变化后通过 tools/list 刷新定义。' : '固定工具表或旧参数可用 tools.call({name,input}) 调用返回的规范工具。'),
      this.options.managedConversation
        ? '指定 Skill 随任务提供，缺失或需查方法时用 skills.read。普通创作可直接使用现有工具。采用图片时复用原图，可通过回复图片块或工作空间内的图片文件链接交回，无需再次生成。'
        : '任务指定 Skill 或需要查阅方法时，可在授权范围内用 skills.list 查看目录，用 skills.read 读取所需内容。',
      'workspace.list / workspace.switch 查看和切换空间；workbench.state 只读查看用户当前打开的文档与选中内容。',
      '操作票据由果铃自动编号，不需要填写 ticket。同一授权范围内，未送达修改可原样重发取回回执。切空间/调权后重试原操作须带原 ticket 与 _meta[guoling/operation]=operationScope；普通新调用在新范围执行。operation.recent 可核对最近事实。',
      ...(this.options.managedConversation?.readHandoff ? ['跨Agent或重启后的旧指令与执行事实用 handoff.read 回读；operation.read 的旧连接票据不能当作跨连接回执。先核对当前版本，不重放未知操作。'] : []),
      '果铃只记录收到的工具调用；你自己的对话、用量与磁盘操作不由果铃管理。',
    ].join('\n') }
  }
  terminate(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.stopped = true
    this.sessions.delete(sessionId)
    const stopping = this.stopRun(session.runId).catch(() => undefined)
    this.requests.add(stopping)
    void stopping.finally(() => this.requests.delete(stopping))
  }
  private async professionalList(session: Session) {
    await session.authority
    const mode = this.options.managedConversation && !this.managedActive ? 'idle' : 'active'
    const visible = await this.catalog(this.scope(session, true), mode)
    return visible.map(tool => ({ name: tool.name, title: tool.label, description: tool.description,
      inputSchema: mcpObjectInputSchema(tool.schema),
      ...(tool.read ? { annotations: { readOnlyHint: true } } : {}) }))
  }
  async request(sessionId: string, call: ResidentMcpCall): Promise<unknown> {
    const session = this.sessions.get(sessionId)
    if (!session) throw new McpProtocolError(-32001, '外部会话已结束，请重新连接')
    if (session.stopped) throw new McpProtocolError(-32000, STOPPED)
    if (call.method === 'tools/list') {
      if (this.directTools) return { tools: this.canEditProject(session.runId)
        ? [...this.directTools, projectEditToolDefinition] : this.directTools }
      session.listChanged = false
      const tools = await this.professionalList(session)
      if (session.refreshTools) session.publishedTools = tools
      return { tools }
    }
    if (call.method !== 'tools/call') throw new McpProtocolError(-32601, '不支持此 MCP 方法')
    if (this.options.managedConversation && !this.managedActive) throw new McpProtocolError(-32000, 'ACP 当前没有活动任务；领域工具权限尚未启用或已撤销')
    session.pending++; session.lastCallAt = this.now()
    // ACKs arriving in the queue (or during approval) cannot inform an already submitted write.
    const sourceRevisions = session.sourceRevisions?.size ? new Map(session.sourceRevisions) : undefined
    // Keep each session's planning through commit together, so two calls do not plan the same document revision.
    const pending = (this.toolQueues.get(session.sessionId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const result = await this.callTool(session, call, sourceRevisions)
      if (session.refreshTools && session.listChanged && session.publishedTools && !session.stopped) {
        session.listChanged = false
        // A catalog failure must never turn an already committed write into an unknown result.
        const tools = await this.professionalList(session).catch(() => { session.listChanged = true })
        if (tools && !isDeepStrictEqual(tools, session.publishedTools)) {
          session.publishedTools = tools
          call.notify('notifications/tools/list_changed')
        }
      }
      return result
    })
    const tail = pending.then(() => undefined, () => undefined)
    this.toolQueues.set(session.sessionId, tail)
    void tail.finally(() => { if (this.toolQueues.get(session.sessionId) === tail) this.toolQueues.delete(session.sessionId) })
    this.requests.add(pending)
    const result = await pending.finally(() => { session.pending--; this.requests.delete(pending) })
    // Codex 0.170 selects structuredContent instead of all image blocks.
    const { content, structuredContent, isError } = result
    if (session.structuredContent && !(this.options.managedConversation?.agentId === 'codex' && content.some(item => item.type === 'image')))
      return result
    return { isError, content: [{ type: 'text', text: JSON.stringify(structuredContent) }, ...content] }
  }

  private missingParent(name: string): boolean {
    return this.options.supportsTaskDelegation === false && parentTaskTools.has(name)
  }
  /** The family description also lists tool names, including deferred tools. */
  private async externalFamilies(runId: string, available: Awaited<ReturnType<DocumentToolGateway['availableToolFamilies']>>) {
    if (this.options.supportsTaskDelegation !== false || !available.some(item => item.family === 'jobs')) return available
    const { describeToolFamily, familyOfTool } = await import('../../../core/tools/ToolCatalog.js')
    const jobs = (await this.options.gateway.discoverRunToolNames(runId)).filter(name => familyOfTool(name) === 'jobs' && !this.missingParent(name))
    return available.flatMap(item => item.family !== 'jobs' ? [item] : jobs.length
      ? [{ ...item, description: describeToolFamily('jobs', jobs), count: jobs.length }] : [])
  }
  /** Professional resident and delegated clients retain their discovery protocol. */
  private async catalog(scope: CallScope, mode: 'active' | 'idle' | 'discovery' = 'active'): Promise<HostTool[]> {
    const toolCallDefinition: HostTool = { name: 'tools.call', label: '调用已发现工具', kind: 'bridge', read: false,
      description: '客户端不能新增工具或更新同名参数定义时，用 {name,input} 调用 tools.load 返回的规范工具：name 为工具名，input 为其 inputSchema 要求的参数。已提供的工具可直接调用。原权限、确认和操作票据不变；不能调用 tools.call 自身。',
      schema: z.toJSONSchema(toolCallSchema) as Record<string, unknown> }
    // MCP requires an object root even when Zod represents object variants as oneOf.
    const services = serviceTools.filter(tool => tool.name !== 'handoff.read' || this.options.managedConversation?.readHandoff)
      .map(tool => ({ ...tool, kind: 'service' as const, schema: { ...z.toJSONSchema(serviceSchemas[tool.name]), type: 'object' } }))
    if (mode === 'idle') return [loadToolDefinition, toolCallDefinition, ...services]
    const { familyOfTool, initialHostToolVisible } = await import('../../../core/tools/ToolCatalog.js')
    const { agentFileTools } = await import('../../../core/tools/AgentFileExtensions.js')
    const domain = (await this.options.gateway.describeRun(scope.runId)).filter(tool => !isOrdinaryTool(tool.name) && !this.missingParent(tool.name))
    const hostLoaded = (name: string) => scope.loadedHostNames.has(name)
      || !!familyOfTool(name) && scope.loadedHostFamilies.has(familyOfTool(name)!)
    const hostVisible = (name: string) => initialHostToolVisible(name, scope.toolProfile) || hostLoaded(name)
    const tools: HostTool[] = domain.map(tool => ({ name: tool.name, description: tool.description, schema: tool.schema, read: tool.manual.group === 'read', label: tool.manual.label, kind: 'gateway' }))
    for (const tool of this.options.gateway.ordinaryTools()) {
      if (mode !== 'discovery' && !hostVisible(tool.name)) continue
      const core = this.coreTool(tool)
      if (core && (core.read || scope.permission !== 'read-only')) tools.push(core)
    }
    for (const tool of agentFileTools) {
      const label = fileLabels[tool.name]
      if (!label) continue
      const mutation = isAgentFileMutation(tool.name)
      if ((mode === 'discovery' || hostVisible(tool.name)) && (!mutation || scope.permission !== 'read-only')) tools.push({ name: tool.name,
        description: tool.description, schema: tool.inputSchema, read: !mutation, label, kind: 'file' })
    }
    return [...tools, loadToolDefinition, toolCallDefinition, ...services]
  }
  private coreTool(tool: ReturnType<DocumentToolGateway['ordinaryTools']>[number], input?: unknown): HostTool | undefined {
    const { name, description, inputSchema } = tool
    const kind = ordinaryToolRoute(name, input)
    if (!kind || kind === 'question') return
    return { name, kind, description, schema: inputSchema, read: ordinaryToolCapability(name) === 'read',
      label: isAgentFileTool(name) ? fileLabels[name] ?? name : name }
  }
  private canEditProject(runId: string) {
    return this.managedActive && this.workingCopy?.runId === runId && this.workingCopy.writable && !this.workingCopy.completing
  }
  private async resolveTool(scope: CallScope, name: string, input: unknown, directResident: boolean): Promise<HostTool | undefined> {
    if (name === 'project.edit' && this.canEditProject(scope.runId))
      return { name, kind: 'gateway', read: false, label: '编辑工程关系', description: projectEditToolDefinition.description,
        schema: projectEditToolDefinition.inputSchema }
    if (this.directTools || isOrdinaryTool(name)) {
      const tool = (this.directTools ?? this.options.gateway.ordinaryTools()).find(item => item.name === name)
      const core = tool && this.coreTool(tool, input)
      // Only professional MCP hides writes when listing a read-only grant.
      return !this.directTools && !core?.read && scope.permission === 'read-only' ? undefined : core
    }
    const service = serviceTools.find(tool => tool.name === name && (name !== 'handoff.read' || this.options.managedConversation?.readHandoff))
    if (service) return { ...service, kind: 'service', schema: {} }
    if (name === loadToolDefinition.name) return loadToolDefinition
    if (isAgentFileTool(name)) {
      // Legacy headless clients attach and reconcile files directly. These names
      // are not discoverable and do not belong to the ACP or tools.call surface.
      const legacy = directResident && (name === 'file.open' || name === 'file.observe' || name === 'file.reconcile')
      if (!legacy && !(await import('../../../core/tools/AgentFileExtensions.js')).agentFileRegistration(name)) return
      const label = fileLabels[name], read = !isAgentFileMutation(name)
      if (label && (read || scope.permission !== 'read-only')) return { name, description: '', schema: {}, read, label, kind: 'file' }
      return
    }
    const definition = await this.options.gateway.resolveRunTool(scope.runId, name)
    return definition ? { name: definition.name, description: definition.description, schema: definition.schema,
      read: definition.manual.group === 'read', label: definition.manual.label, kind: 'gateway' } : undefined
  }

  private async callTool(session: Session, call: ResidentMcpCall, sourceRevisions?: SourceRevisions) {
    // A disconnected transport may settle before the owner finishes its write.
    // Consume a rejected delivery here; track records uncertainty once identity exists.
    void call.delivery.catch(() => undefined)
    await session.authority
    const scope = this.scope(session)
    scope.sourceRevisions = sourceRevisions
    let name = typeof call.params.name === 'string' ? call.params.name : ''
    let input = call.params.arguments ?? {}
    if (!record(input)) throw new McpProtocolError(-32602, '工具 arguments 必须是对象')
    // Unwrap once, before identity, effects, confirmation and delivery tracking.
    // Direct and bridged retries are consequently the same canonical operation.
    if (!this.managedAgent && name === 'tools.call') {
      const envelope = toolCallSchema.safeParse(input)
      if (!envelope.success) return this.reply(session, failure('invalid-tool-call', 'tools.call 需要 {name,input}，input 为规范工具参数对象；未执行。'))
      if (envelope.data.name === 'tools.call') return this.reply(session, failure('invalid-tool-call', 'tools.call 不能调用自身；未执行。'))
      name = envelope.data.name
      input = envelope.data.input
    }
    // Optional explicit replay identity is transport metadata, never part of a tool's input schema.
    const supplied = record(call.params._meta) ? call.params._meta['guoling/ticket'] : undefined
    // Client correlation text is not the host's operation identity. Non-string metadata carries no identity.
    const clientTicket = typeof supplied === 'string' && supplied.length > 0 ? supplied : undefined
    const original = record(call.params._meta) ? call.params._meta['guoling/operation'] : undefined
    if (original !== undefined) {
      if (!clientTicket || !record(original) || typeof original.runId !== 'string' || typeof original.workspaceId !== 'string' || typeof original.workspaceRoot !== 'string')
        return this.reply(session, failure('invalid-retry', '原操作重试需要原 ticket 和完整 operationScope；未执行。'))
      const prior = session.operations.find(item => item.ticket === clientTicket && item.runId === original.runId
        && item.workspaceId === original.workspaceId && item.workspaceRoot === original.workspaceRoot)
      if (!prior) return this.reply(session, failure('unknown-operation', '本连接没有该原范围的操作回执；未执行。'))
      if (prior.tool !== name || prior.digest !== callDigest(name, input))
        return this.reply(session, failure('operation-payload-mismatch', '原操作身份已用于其他参数；未执行。'))
      await this.retryDelivery(prior, call.delivery)
      return this.reply(session, await prior.result!, prior.ticket, true, prior.tool, prior.runId, prior, input)
    }
    if (!this.managedAgent && this.missingParent(name)) return this.reply(session, failure('service-unavailable', PARENT_TASK_REQUIRED))
    const tool = await this.resolveTool(scope, name, input, !this.options.managedConversation && call.params.name === name)
    this.assertActive(session, scope.runId)
    if (!tool) {
      if (this.managedAgent) return this.reply(session, failure('unknown-tool', '本连接不提供该工具，未执行。'))
      const tools = await this.catalog(scope)
      this.assertActive(session, scope.runId)
      return this.reply(session, failure('unknown-tool', '未执行未知或当前不可用的工具。请使用回执中的实际工具名和参数，或通过 MCP tools/list 刷新本会话目录。',
        { requestedName: name, recovery: this.toolRecovery([name], tools) }))
    }
    const core = isOrdinaryTool(tool.name)
    // MCP file definitions never include the built-in model's external services.
    // Reject those variants before assigning a local operation or requesting approval.
    if (core) {
      try {
        if (ordinaryExternalCall(tool.name, input))
          return this.reply(session, failure('unsupported-tool', '本连接的文件工具不提供联网或生图，未执行。'))
      } catch (cause) {
        return this.reply(session, failure('invalid-tool-call', cause instanceof Error ? cause.message : String(cause)))
      }
    }
    const registration = core ? undefined : (await import('../../../core/tools/ToolCatalog.js')).toolRegistration(tool.name)
    let effectful = core ? ordinaryToolEffect(tool.name, input) !== null : !tool.read
    if (registration) {
      try { effectful = (typeof registration.effect === 'function' ? registration.effect(input) : registration.effect) !== null }
      catch { effectful = true } // Invalid arguments retain one operation identity; the owner returns the precise error.
    }
    if (!effectful) {
      const ticket = randomUUID()
      const result = await this.traced(session, scope, tool, ticket, input, () => this.execute(session, scope, tool, ticket, input, registration))
      // A compact state-only observation needs the same frozen readback as
      // a screenshot. Reading a ticket must never observe or act a second time.
      const capture = observationTools.includes(tool.name) && result.kind === 'read'
      let operation: Operation | undefined
      if (tool.name !== 'operation.read' && !(tool.name === 'file.read' && record(input) && input.source === 'operation')
        && (capture || modelJsonBytes(result) > MODEL_DELIVERY_BYTES)) {
        operation = { ticket, runId: scope.runId, workspaceId: scope.workspaceId, workspaceRoot: scope.workspaceRoot,
          tool: tool.name, label: tool.label, digest: callDigest(tool.name, input), time: this.now(), result: Promise.resolve(result), summary: summarize(tool.name, result) }
        session.operations.push(operation)
        this.track(operation, call.delivery)
      }
      const reply = await this.reply(session, result, ticket, false, tool.name, scope.runId, operation, input)
      if (tool.kind === 'file' && tool.name === 'file.read' && session.sourceRevisions && session.runId === scope.runId)
        this.rememberSourceRead(session.sourceRevisions, result, reply.structuredContent.result, call.delivery)
      return reply
    }
    const digest = callDigest(tool.name, input)
    // The previous identical call's reply never reached the client: answer with its receipt instead of executing again.
    const undelivered = clientTicket === undefined ? [...session.operations].reverse()
      .find(item => item.runId === scope.runId && item.tool === tool.name && item.digest === digest && item.delivered === false && item.result) : undefined
    if (undelivered) {
      await this.retryDelivery(undelivered, call.delivery)
      return this.reply(session, await undelivered.result!, undelivered.ticket, true, tool.name, scope.runId, undelivered, input)
    }
    const ticket = clientTicket === undefined ? randomUUID() : /^[A-Za-z0-9_.:-]{1,200}$/.test(clientTicket)
      ? clientTicket : `client:${createHash('sha256').update(clientTicket).digest('hex')}`
    const prior = clientTicket ? session.operations.find(item => item.ticket === ticket && item.runId === scope.runId) : undefined
    if (prior) {
      if (prior.tool !== tool.name || prior.digest !== digest) return this.reply(session, failure('operation-payload-mismatch', '操作身份已用于其他参数；未执行。'))
      await this.retryDelivery(prior, call.delivery)
      return this.reply(session, await prior.result!, prior.ticket, true, tool.name, prior.runId, prior, input)
    }
    let deliveryContext: Operation['deliveryContext']
    if (this.options.managedConversation) {
      const conversationId = await this.conversation(session, scope)
      if (conversationId !== this.options.managedConversation.conversationId) throw new Error('ACP 操作记录会话不匹配；未执行')
      deliveryContext = { conversationId, taskId: scope.taskId }
    }
    const operation: Operation = { ticket, runId: scope.runId, workspaceId: scope.workspaceId, workspaceRoot: scope.workspaceRoot, tool: tool.name, label: tool.label, digest, time: this.now(), deliveryContext }
    // No side effect starts before its uncertainty marker is durable.
    const attempt = await this.prepareDelivery(operation)
    operation.result = this.traced(session, scope, tool, ticket, input, () => this.execute(session, scope, tool, ticket, input, registration), operation)
      .then(result => { operation.summary = summarize(tool.name, result); return result })
    session.operations.push(operation)
    this.track(operation, call.delivery, attempt)
    return this.reply(session, await operation.result, ticket, false, tool.name, scope.runId, operation, input)
  }
  private deliveryRecord(operation: Operation, transportDelivery: 'unknown' | 'undelivered' | 'delivered'): Promise<unknown> {
    const context = operation.deliveryContext!
    return this.options.appendEvent({ eventId: randomUUID(), conversationId: context.conversationId, taskId: context.taskId,
      runId: operation.runId, itemId: operation.ticket, source: 'external-mcp', type: 'tool', time: this.now(),
      update: 'append', data: { toolName: operation.tool, label: operation.label, transportDelivery } })
  }
  private queueDeliveryWrite(operation: Operation, work: () => Promise<void>): Promise<void> {
    const write = (operation.deliveryWrite ?? Promise.resolve()).catch(() => undefined).then(work)
    operation.deliveryWrite = write
    this.deliveryWrites.add(write)
    void write.finally(() => this.deliveryWrites.delete(write)).catch(() => undefined)
    return write
  }
  private async prepareDelivery(operation: Operation): Promise<number> {
    const attempt = operation.deliveryAttempt = (operation.deliveryAttempt ?? 0) + 1
    if (operation.deliveryContext) await this.queueDeliveryWrite(operation, async () => {
      await this.deliveryRecord(operation, 'unknown')
    })
    operation.delivered = undefined
    return attempt
  }
  private async retryDelivery(operation: Operation, delivery: Promise<boolean>): Promise<void> {
    try { this.track(operation, delivery, await this.prepareDelivery(operation)) }
    catch (error) {
      if (operation.deliveryContext) { operation.recordError = error; this.failedOperationRecords.add(operation) }
      // Keep the original result and ticket even when the new marker cannot be written.
      throw error
    }
  }
  private track(operation: Operation, delivery: Promise<boolean>, attempt = operation.deliveryAttempt = (operation.deliveryAttempt ?? 0) + 1): void {
    void delivery.then(delivered => {
      if (attempt !== operation.deliveryAttempt) return
      operation.delivered = delivered
      if (!operation.deliveryContext) return
      const write = this.queueDeliveryWrite(operation, async () => {
        await operation.result
        if (attempt !== operation.deliveryAttempt) return
        if (operation.terminalError) throw operation.terminalError
        await this.deliveryRecord(operation, delivered ? 'delivered' : 'undelivered')
        if (attempt !== operation.deliveryAttempt) return
        operation.recordError = undefined
        this.failedOperationRecords.delete(operation)
      })
      void write.catch(error => {
        if (attempt === operation.deliveryAttempt) { operation.recordError = error; this.failedOperationRecords.add(operation) }
      })
    }, error => {
      if (operation.deliveryContext && attempt === operation.deliveryAttempt) {
        operation.recordError = error; this.failedOperationRecords.add(operation)
      }
    }).catch(() => undefined)
  }
  private async settleDeliveryWrites(): Promise<void> {
    // Pending HTTP replies retain durable unknown. Waiting for them here would
    // deadlock the response that cannot finish until the domain request returns.
    await Promise.resolve()
    while (this.deliveryWrites.size) await Promise.allSettled([...this.deliveryWrites])
    const failed = [...this.failedOperationRecords][0]
    if (failed) throw new Error(`ACP 操作记录未完整持久化（${failed.ticket}）；请核对原操作结果，不能重放：${String(failed.terminalError ?? failed.recordError)}`)
  }
  private async reply(session: Session, result: ToolResult, ticket?: string, replayed = false, toolName = '', runId = session.runId,
    operation?: OperationScope, input?: unknown) {
    const precision = record(input) ? input.detail : undefined
    const source = operation && ticket ? this.managedAgent ? managedOperationRead(ticket) : { tool: 'operation.read', input: { ticket } } : undefined
    const observe = operation && ticket && observationTools.includes(toolName) && result.kind === 'read'
    const previous = observe && !replayed ? await session.operations.findLast(item => item.runId === runId && item.ticket !== ticket
      && item.delivered && item.summary?.status === 'completed' && observationTools.includes(item.tool))?.result : undefined
    const compact = observe && ticket ? managedObservationResult(toolName, result, ticket, precision, previous,
      this.managedAgent ? undefined : { tool: 'operation.read', input: { ticket, path: ['data'] } }) : undefined
    let publicResult = compact ?? modelToolResult(toolName,
      this.managedAgent && toolName === 'view.check' ? viewCheckModelResult(result, true)
        : this.managedAgent ? agentFileReceipt(toolName, result, input) : result, source)
    const content: ({ type: 'text'; text: string } | {
      type: 'image'; data: string; mimeType: string; _meta?: { 'codex/imageDetail': 'low' }
    })[] = []
    if (replayed) content.push({ type: 'text', text: '这是原范围同一调用的正式回执，本次未重复执行。' })
    let imageMissing = false
    if (result.kind === 'read' && result.images?.length) {
      try {
        const images = await this.options.gateway.prepareResultImages(runId, result)
        this.assertActive(session, runId)
        const page = this.managedAgent && precision !== 'low' && precision !== 'high' && precision !== 'full'
          && managedHtmlOverview(toolName, result)
        const preview = page && !('modelDelivery' in publicResult) && operation && ticket && images.length === 1 && result.images[0]?.source === 'observation'
          && page.image?.resourceId === result.images[0].resourceId && await managedObservationPreview(page, images[0]!, ticket, publicResult)
        this.assertActive(session, runId)
        if (this.managedAgent && toolName === 'view.check' && precision === 'review' && ticket && publicResult.kind === 'read') {
          const frames = await Promise.all(images.map((image, index) => managedReviewPreview(image, ticket, index)))
          this.assertActive(session, runId)
          const modelImages = frames.map(frame => frame.modelImage)
          publicResult = modelToolResult(toolName, { ...publicResult, data: { ...publicResult.data as object, modelImages } }, source)
          for (const { content: frame } of frames) if (frame) content.push({ ...frame,
            ...(this.options.managedConversation?.agentId === 'codex' && { _meta: { 'codex/imageDetail': 'low' } }) })
        } else if (preview && publicResult.kind === 'read') {
          publicResult = { ...publicResult, data: { ...publicResult.data as object, modelImage: preview.modelImage } }
          content.push(preview.content)
        } else {
          const low = precision === 'low' && toolName === 'view.observe' && this.managedAgent && this.options.managedConversation?.agentId === 'codex'
          for (const image of images) content.push({ type: 'image', data: Buffer.from(image.bytes).toString('base64'),
            mimeType: image.mimeType, ...(low && { _meta: { 'codex/imageDetail': 'low' } }) })
        }
      } catch {
        imageMissing = true
        content.push({ type: 'text', text: '图片资源未能读取或授权已失效；本次结果只有身份元数据，不能据此声称已看见画面。' })
      }
    }
    for (const notice of session.notices.splice(0)) content.push({ type: 'text', text: notice })
    // An accepted background job is unfinished, but its MCP call succeeded. The
    // client must keep the session and query that job instead of treating it as a failed call.
    const pending = serviceToolOutcome(toolName, result)?.status === 'pending'
    return { content, structuredContent: { result: publicResult, ...(ticket ? { ticket } : {}), ...(operation ? { operationScope: { runId: operation.runId, workspaceId: operation.workspaceId, workspaceRoot: operation.workspaceRoot } } : {}), ...(replayed ? { replayed: true } : {}) }, isError: !pending && toolFailed(toolName, result) || imageMissing }
  }
  private scope(session: Session, allowManagedIdle = false): CallScope {
    this.assertActive(session, session.runId, allowManagedIdle)
    const access = this.options.gateway.runFileAccess(session.runId)
    return { runId: session.runId, taskId: session.taskId, workspaceId: session.workspaceId, workspaceRoot: session.workspaceRoot,
      protectedProject: this.workingCopy?.runId === session.runId,
      permission: session.permission, boundPaths: Object.values(access?.boundPaths ?? {}), boundDocumentIds: [...session.boundDocumentIds],
      toolProfile: session.toolProfile, loadedHostFamilies: session.loadedHostFamilies, loadedHostNames: session.loadedHostNames }
  }
  private assertActive(session: Session, runId: string, allowManagedIdle = false): void {
    if (!allowManagedIdle && this.options.managedConversation && !this.managedActive) throw new Error('ACP 任务已停止，领域操作未提交')
    if (session.stopped || session.transitioning || session.runId !== runId || !this.sessions.has(session.sessionId)) throw new Error('外部会话已停止或已切换，操作未提交')
  }
  /** Unknown names give hints only. Full definitions require an explicit request. */
  private toolRecovery(names: readonly string[], tools: readonly HostTool[]) {
    const actions = new Set(names.map(name => name.split('.').at(-1)).filter(Boolean))
    return { catalog: { method: 'tools/list' }, tools: tools.filter(tool => tool.name === 'tools.load'
      || actions.has(tool.name) || actions.has(tool.name.split('.').at(-1)))
      .map(tool => ({ name: tool.name })) }
  }
  private discoveredTool(tool: HostTool) {
    return { name: tool.name, description: tool.description, inputSchema: mcpObjectInputSchema(tool.schema),
      invocation: { name: 'tools.call', arguments: { name: tool.name, input: {} } } }
  }
  private async execute(session: Session, scope: CallScope, tool: HostTool, ticket: string, input: unknown, registration?: ToolRegistrationMetadata): Promise<ToolResult> {
    const { runId } = scope
    try {
      this.assertActive(session, runId)
      const read = this.managedAgent && tool.name === 'file.read' && record(input) ? input : undefined
      if (read?.source === 'handoff') {
        const { source: _source, ...request } = read
        return { kind: 'read', data: await this.service(session, scope, 'handoff.read', request) }
      }
      if (read?.source === 'operation' || tool.kind === 'service' && tool.name === 'operation.read') {
        const { source: _source, keys: requestedKeys, ...address } = read ?? {}
        const request = serviceSchemas['operation.read'].parse(read ? { ...address, path: requestedKeys } : input)
        const prior = session.operations.find(item => item.ticket === request.ticket && item.runId === scope.runId
          && item.workspaceId === scope.workspaceId && item.workspaceRoot === scope.workspaceRoot)
        if (!prior?.result) return failure('unknown-operation', '本连接当前授权范围没有该原票据结果；未执行原调用。')
        const original = await prior.result
        let value: unknown = observationTools.includes(prior.tool) ? observationTextResult(original) : original
        this.assertActive(session, runId)
        for (const key of request.path ?? []) {
          if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
            return failure('result-path-unavailable', '原结果没有该字段；请读取父路径目录。')
          value = (value as Record<string | number, unknown>)[key]
        }
        // Only an explicit address in this active task may retrieve pixels.
        // The gateway rechecks resource ownership and length before transfer.
        const keys = request.path ?? []
        const frame = keys.at(-2) === 'images' && (keys.at(-1) === 0 || prior.tool === 'view.check' && keys.length === 2 && keys.at(-1) === 1)
          && (keys.length === 2 && observationTools.includes(prior.tool)
            || prior.tool === 'view.check' && keys[0] === 'data' && keys[1] === 'check'
              && (keys.length === 5 && keys[2] === 'initial'
                || keys.length === 7 && keys[2] === 'steps' && typeof keys[3] === 'number' && keys[4] === 'result'))
        let image = frame ? value as ToolResultImage | undefined : undefined
        // A GLX clip's images[0] is the crop. Only the same frozen capture can
        // identify its unclipped PNG, never a caller-provided resource handle.
        if (prior.tool === 'view.observe' && keys.length === 2 && keys[0] === 'data' && keys[1] === 'originalImage'
          && original.kind === 'read' && record(original.data) && record(original.data.fullObservation)
          && record(value) && isDeepStrictEqual(original.data.fullObservation.image, value)
          && typeof value.resourceId === 'string' && value.mimeType === 'image/png' && typeof value.byteLength === 'number') {
          image = { kind: 'image', source: 'observation', resourceId: value.resourceId, mimeType: value.mimeType, byteLength: value.byteLength }
        }
        return { kind: 'read', ...(image && image.source === 'observation' && { images: [image] }), data: { ticket: prior.ticket,
          ...boundedModelValue(value, { path: request.path, offset: request.offset, limit: request.limit,
            maxBytes: MODEL_DELIVERY_BYTES - 2048 }), read: this.managedAgent ? managedOperationRead(prior.ticket, keys)
              : { tool: 'operation.read', input: { ticket: prior.ticket, path: keys } } } }
      }
      if (tool.kind === 'service') return { kind: 'read', data: await this.service(session, scope, tool.name, input) }
      if (tool.kind === 'load') {
        const { familyOfTool, toolRegistration } = await import('../../../core/tools/ToolCatalog.js')
        const request = loadToolsSchema.parse(input), families = request.families ?? []
        if (!families.length && !request.names?.length) {
          const available = await this.externalFamilies(runId, await this.options.gateway.availableToolFamilies(runId))
          // Fixed clients may have initialized while idle, before even general
          // file tools were disclosed. Discover actual ungrouped names here;
          // their schemas remain an explicit names request, not another catalog.
          const tools = (await this.catalog(scope, 'discovery')).filter(item => !familyOfTool(item.name)
            && !['load', 'bridge', 'service'].includes(item.kind))
            .map(item => ({ name: item.name, description: item.description.split('。', 1)[0]!.slice(0, 200) }))
          this.assertActive(session, runId)
          return { kind: 'read', data: { loaded: [], available, tools } }
        }
        const available = await this.externalFamilies(runId, await this.options.gateway.loadToolFamilies(runId, families, request.names))
        this.assertActive(session, runId)
        for (const family of families) session.loadedHostFamilies.add(family)
        for (const name of request.names ?? []) session.loadedHostNames.add(name)
        const tools = await this.catalog(scope)
        this.assertActive(session, runId)
        const selected = requestedTools(tools, families, request.names ?? [], familyOfTool,
          name => isOrdinaryTool(name) || !!toolRegistration(name))
        const unavailable = selected.unavailable.map(item => this.missingParent(item.name) ? { ...item, message: PARENT_TASK_REQUIRED } : item)
        session.listChanged = true
        return { kind: 'read', data: { loaded: selected.loaded,
          tools: selected.tools.map(item => session.refreshTools ? { name: item.name } : this.discoveredTool(item)),
          ...(request.names ? { unavailable } : {}),
          ...(unavailable.length ? { recovery: this.toolRecovery(unavailable.map(item => item.name), tools) } : {}),
          ...(!session.refreshTools && { available }) } }
      }
      const core = isOrdinaryTool(tool.name)
      const review = this.managedAgent && tool.name === 'view.check' && record(input) && input.detail === 'review'
        && this.options.gateway.supportsLocalHtmlPreview()
        ? viewCheckInputSchema.parse({ ...input, detail: 'state' }) : undefined
      if (core && !review) parseOrdinaryInput(tool.name, input)
      const effect = core ? ordinaryToolEffect(tool.name, input)
        : typeof registration?.effect === 'function' ? registration.effect(input) : registration?.effect
      const localIntent = tool.name === 'local.run' && effect !== 'job-cancel' ? localRunSchema.parse(input) : undefined
      const local = localIntent ? await this.options.gateway.prepareLocalRun(runId, ticket, localIntent) : undefined
      this.assertActive(session, runId)
      if (local && localIntent) {
        if (scope.permission !== 'full' && !await this.options.confirm({ clientName: session.clientName, label: tool.label, reason: 'ask',
          paths: [local.cwd, ...local.sources.map(source => source.name)],
          local: { ...local, ...(localIntent.stdin !== undefined ? { stdin: localIntent.stdin } : {}),
            ...(localIntent.timeoutMs !== undefined ? { timeoutMs: localIntent.timeoutMs } : {}) } }))
          return failure('approval-denied', '用户未批准此次本地命令，未执行。')
        this.assertActive(session, runId)
        await this.options.gateway.authorizeLocalRun(runId, ticket, localIntent)
      }
      const artifact = tool.name === 'artifact.save' || effect === 'artifact-save'
        ? await this.options.gateway.preflightArtifactSave(runId, input) : undefined
      if (this.options.managedConversation?.worker && scope.permission !== 'full' && artifact?.outsideWorkspace)
        return failure('worker-scope-denied', 'ACP worker 成果超出当前工作副本，未申请扩大权限')
      if (artifact?.approvalRequired) {
        const reason = artifact.outsideWorkspace ? 'outside-workspace' : 'ask'
        if (!await this.options.confirm({ clientName: session.clientName, label: tool.label, reason, paths: [artifact.path] }))
          return failure('approval-denied', '用户未批准此次修改，未执行。')
        this.assertActive(session, runId)
        this.options.gateway.authorizeOperationPaths(runId, ticket, [artifact.path])
      }
      const modifies = registration ? registration.capability === 'write' || registration.capability === 'save' || effect === 'document-edit'
        : !tool.read
      const image = effect === 'image-generation'
      if (!local && !artifact && tool.kind === 'gateway' && effect !== 'job-cancel' && effect !== 'delegation-message'
        && (image || modifies && scope.permission !== 'full')) {
        if (scope.permission === 'read-only') return failure('not-authorized', '只读任务不能执行此操作。')
        const python = effect === 'compute-job' && (input as { language?: string }).language !== 'javascript' && this.options.gateway.usesNativePython
          ? await this.options.gateway.prepareNativeCompute(runId, ticket, input) : undefined
        // A fresh handle identifies the document, not permission for its file.
        // Resolve implicit save targets and project handles in the same owning run.
        const targets = await this.options.gateway.effectTargets(runId, { name: tool.name, input })
        const locations = () => [...new Set((targets ?? []).flatMap(({ documentId, epoch }) => {
          const doc = this.options.registry.get(documentId).readIdentity()
          if (epoch && doc.epoch !== epoch) throw new Error('文档已重新打开，请重新确认当前稿。')
          return doc.binding.kind === 'file' ? [doc.binding.path] : []
        }))]
        const paths = locations()
        const outside = scope.permission !== 'full' && paths.some(filename => !isInsideRoot(scope.workspaceRoot, filename))
        if (outside && this.options.managedConversation?.worker)
          return failure('worker-scope-denied', 'ACP worker 修改超出当前工作副本。')
        if (outside || python || image || scope.permission === 'ask') {
          this.assertActive(session, runId)
          if (!await this.options.confirm({ clientName: session.clientName, label: tool.label,
            reason: outside ? 'outside-workspace' : 'ask', ...(paths.length && { paths }),
            ...(python && { python: python.preview }), ...(image && { image: input }) }))
            return failure('approval-denied', '用户未批准此次操作，未执行。')
          this.assertActive(session, runId)
          if (!isDeepStrictEqual(paths, locations())) return failure('target-changed', '文档路径已改变，未执行。')
          python?.approve()
        }
      }
      this.assertActive(session, runId)
      if (review) {
        if (!('path' in review) || typeof review.path !== 'string' || 'project' in review)
          return failure('invalid-tool-call', '双屏检查请提供独立网页 path 和 steps。已有目标可用 detail="state"。')
        const { createAndReviewPage } = await import('../execution/htmlCreation.js')
        const { result, frames } = await createAndReviewPage(async (step, call) => {
          this.assertActive(session, runId)
          return { call, result: await this.options.gateway.executeOrdinary(runId, step === 'check' ? ticket : randomUUID(), call) }
        }, undefined, { saved: { path: review.path, steps: review.steps, purpose: review.purpose, viewport: review.viewport } })
        const images = frames.flatMap(frame => frame.result?.kind === 'read' ? frame.result.images ?? [] : [])
        return { ...result, images }
      }
      if (tool.kind === 'gateway') return core
        ? await this.options.gateway.executeOrdinary(runId, ticket, { name: tool.name, input })
        : await this.options.gateway.execute(runId, ticket, { name: tool.name, input })
      if (tool.kind === 'file') return await this.file(session, scope, ticket, tool, input, true)
      return failure('unknown-tool', '当前连接没有此工具。')
    } catch (cause) { return failure('tool-failed', cause instanceof Error ? cause.message : String(cause),
      cause instanceof AgentFileMissingParent ? { pendingCreationPath: cause.pendingCreationPath } : undefined) }
  }
  private rememberSourceRead(revisions: SourceRevisions, result: ToolResult, projected: ToolResult, delivery: Promise<boolean>) {
    if (result.kind !== 'read' || !record(result.data) || typeof result.data.path !== 'string') return
    const { path: filename, version } = result.data
    if (typeof version !== 'string') return
    const key = normalize(filename)
    const onDisk = version.startsWith('sha256:')
    const current = onDisk ? undefined : this.options.registry.findOpenFile(filename)?.readIdentity()
    if (onDisk) {
      if (!revisions.has(key)) revisions.set(key, { diskVersion: version })
    } else {
      if (!current || version !== sourceDocumentVersion(current)) return
      const { documentId, epoch, revision } = current
      if (!revisions.has(documentId)) revisions.set(documentId, { epoch, revision })
    }
    const disk = revisions.get(key)
    // A search hit, a shortened MCP reply or a dropped response cannot make
    // a concurrent edit part of the author's next whole-file replacement.
    if (result.data.offset !== 0 || result.data.truncated !== false || typeof result.data.text !== 'string'
      || projected.kind !== 'read' || !record(projected.data) || projected.data.version !== result.data.version
      || projected.data.text !== result.data.text) return
    void delivery.then(delivered => {
      if (!delivered) return
      if (!current) {
        // A late ACK cannot roll back a newer read, an opening or a committed patch.
        if (revisions.get(key) === disk && disk && 'diskVersion' in disk && disk.diskVersion !== version)
          revisions.set(key, { diskVersion: version })
        return
      }
      const { documentId, epoch, revision } = current
      const prior = revisions.get(documentId)
      if (prior && 'epoch' in prior && prior.epoch === epoch && prior.revision <= revision) {
        revisions.set(documentId, { epoch, revision })
        if (revisions.get(key) === disk) revisions.delete(key)
      }
    }, () => undefined)
  }
  private async file(session: Session, scope: CallScope, ticket: string, tool: HostTool, input: unknown, approve: boolean): Promise<ToolResult> {
    const { runId, sourceRevisions } = scope
    const revisions = session.sourceRevisions
    const name = tool.name as AgentFileToolName
    this.options.gateway.captureHostOperation(runId, this.options.gateway.operationIdentity(runId, ticket), { name, input })
    const context: AgentFileContext = { runId, workspaceRoot: scope.workspaceRoot, permission: scope.permission, boundPaths: scope.boundPaths,
      preferHtmlAuthorSource: this.managedAgent ? 'opened' : undefined,
      sourceBasis: sourceRevisions && ((filename, doc) => {
        const base = doc && sourceRevisions.get(doc.documentId)
        const revision = base && 'epoch' in base && base.epoch === doc?.epoch ? base.revision : undefined
        const disk = sourceRevisions.get(normalize(filename))
        if (!disk && name === 'file.write' && revision !== undefined && base && 'priorSource' in base
          && base.priorSource !== undefined) return { revision, source: base.priorSource }
        return disk && 'diskVersion' in disk ? { ...disk, revision } : revision
      }),
      assertActive: () => this.assertActive(session, runId) }
    if (approve && isAgentFileMutation(name)) {
      const preflight = await this.options.files.preflightMutation(context, name, input)
      this.assertActive(session, runId)
      if (this.options.managedConversation?.worker && scope.permission !== 'full' && preflight.outside)
        return failure('worker-scope-denied', 'ACP worker 写入超出当前工作副本，未申请扩大权限')
      const reason = scope.permission === 'ask' ? 'ask' : scope.permission === 'workspace' && preflight.outside ? 'outside-workspace' : null
      if (reason && !await this.options.confirm({ clientName: session.clientName, label: tool.label, reason, paths: preflight.paths }))
        return failure('approval-denied', '用户未批准此次修改，未执行。')
      if (reason && preflight.outside) context.approvedOutsidePaths = preflight.paths
    }
    this.assertActive(session, runId)
    const outcome = await this.options.files.execute(context, name, input, this.options.gateway.operationIdentity(runId, ticket))
    const data = outcome.data
    if (revisions && (name === 'file.write' || name === 'file.patch') && record(data) && typeof data.path === 'string'
      && typeof data.afterVersion === 'string' && data.afterVersion.startsWith('sha256:') && data.saved === true) {
      const key = normalize(data.path), prior = revisions.get(key)
      // A successful patch only proves its own delta. Do not adopt an
      // intervening external change as a basis for a later whole-file write.
      if (name === 'file.write' || !prior || 'diskVersion' in prior && prior.diskVersion === data.beforeVersion)
        revisions.set(key, { diskVersion: data.afterVersion })
    }
    if (!outcome.opened) return { kind: 'read', data: outcome.data }
    const opened = await this.options.gateway.completeOpenedDocument(runId, outcome.opened, { selection: 'select' })
    if (revisions && opened.version && !revisions.has(opened.documentId)) {
      const { epoch, binding, dirty } = this.options.registry.get(opened.documentId).readIdentity()
      revisions.set(opened.documentId, { epoch, revision: opened.revision })
      if (binding.kind === 'file' && !dirty) {
        const key = normalize(binding.path), disk = revisions.get(key)
        if (disk && 'diskVersion' in disk && disk.diskVersion === 'sha256:' + binding.version) revisions.delete(key)
      }
    }
    session.listChanged = !this.managedAgent
    return { kind: 'read', data: { ...outcome.data as object, target: opened.target, writable: opened.writable,
      ...(opened.authorIndex && { authorIndex: opened.authorIndex }),
      ...((opened.authorIndex || opened.source?.unchangedSinceWrite) && !(outcome.data as { version?: string }).version && { version: opened.version }),
      ...(name !== 'file.read' && opened.source && (opened.kind === 'markdown' ? { markdown: opened.source } : opened.kind === 'text' ? { text: opened.source } : {})) } }
  }
  private async service(session: Session, scope: CallScope, name: string, raw: unknown): Promise<unknown> {
    if (name === 'handoff.read') {
      const managed = this.options.managedConversation
      if (!managed?.readHandoff || managed.workspaceId !== scope.workspaceId) throw new Error('当前连接无权读取该交接记录')
      const result = await managed.readHandoff(serviceSchemas['handoff.read'].parse(raw))
      this.assertActive(session, scope.runId)
      return result
    }
    if (name === 'workspace.list') {
      serviceSchemas['workspace.list'].parse(raw)
      if (this.options.managedConversation?.worker) return { current: scope.workspaceId,
        workspaces: [{ workspaceId: scope.workspaceId, name: session.workspaceName, rootPath: scope.workspaceRoot, current: true }] }
      return { current: scope.workspaceId, workspaces: (await this.options.conversations.listWorkspaces()).map(workspace => ({
        workspaceId: workspace.workspaceId, name: workspaceName(workspace.rootPath), rootPath: workspace.rootPath, current: workspace.workspaceId === scope.workspaceId })) }
    }
    if (name === 'workspace.switch') {
      const input = serviceSchemas['workspace.switch'].parse(raw)
      if (this.options.managedConversation && input.workspaceId !== this.options.managedConversation.workspaceId) throw new Error('ACP 会话绑定当前工作空间；请在果铃中切换空间后重新连接')
      await this.bind(session, input.workspaceId)
      return { workspaceId: session.workspaceId, name: session.workspaceName, rootPath: session.workspaceRoot, permission: permissionLabels[session.permission] }
    }
    if (name === 'operation.recent') {
      const input = serviceSchemas['operation.recent'].parse(raw)
      return { operations: session.operations.slice(-(input.limit ?? 20)).reverse().map(item => ({ ticket: item.ticket, tool: item.tool, label: item.label,
        runId: item.runId, workspaceId: item.workspaceId, workspaceRoot: item.workspaceRoot, time: new Date(item.time).toISOString(), ...(item.summary ?? { status: 'running' }),
        delivered: item.delivered === undefined ? 'pending' : item.delivered })) }
    }
    serviceSchemas['workbench.state'].parse(raw)
    return this.workbenchState(session, scope)
  }
  /** Read-only view of the user's foreground. Handles follow the same path rule as file.open in this session. */
  private async workbenchState(session: Session, scope: CallScope): Promise<unknown> {
    const { documentSnapshotFacts } = await import('../../../core/tools/DocumentToolGateway.js')
    const { runId } = scope
    const worker = this.options.managedConversation?.worker
    const ui = worker ? null : await this.options.uiState().catch(() => null)
    this.assertActive(session, runId)
    const writableFor = (filePath?: string) => scope.permission !== 'read-only'
      && (scope.permission === 'full' || !filePath || isInsideRoot(scope.workspaceRoot, filePath))
    const readable = (snapshot: ReturnType<DocumentRegistry['list']>[number]) => !worker && scope.permission === 'full'
      || (snapshot.binding.kind === 'file' ? isInsideRoot(scope.workspaceRoot, snapshot.binding.path)
        || scope.boundPaths.some(bound => normalize(bound) === normalize(snapshot.binding.kind === 'file' ? snapshot.binding.path : ''))
        : scope.boundDocumentIds.includes(snapshot.documentId))
    const allowed = this.options.registry.list().filter(readable)
    const documents = allowed.map(snapshot => ({ ...documentSnapshotFacts(snapshot),
      ...(snapshot.model.resources.glx && { kind: 'glx-v2' }),
      name: snapshot.binding.kind === 'file' ? path.basename(snapshot.binding.path) : snapshot.binding.suggestedName,
      active: snapshot.documentId === ui?.activeDocumentId }))
    const handles = async (documentId: string) => {
      const snapshot = allowed.find(item => item.documentId === documentId)
      if (!snapshot) return null
      const opened = await this.options.gateway.completeOpenedDocument(runId, { documentId,
        writable: writableFor(snapshot.binding.kind === 'file' ? snapshot.binding.path : undefined) },
        { selection: documentId === ui?.activeDocumentId ? 'initialize' : 'preserve' })
      session.listChanged = true
      return { writable: opened.writable, target: opened.target }
    }
    const active = ui?.activeDocumentId ? await handles(ui.activeDocumentId) : null
    let selection: unknown = null
    let toolProfile: ReturnType<typeof executionContextToolProfile> | undefined
    let selectionUnavailable: { code: 'selection-version-missing' | 'selection-changed'; message: string } | undefined
    if (ui?.selection) {
      const captured = ui.selection
      const owner = captured.documentId === ui.activeDocumentId ? active : await handles(captured.documentId)
      if (owner) {
        const versioned = captured.epoch !== undefined && captured.revision !== undefined
        // A page ID is stable across a reorder. Text and field coordinates
        // still require the observed revision, even in an authorized document.
        const stablePage = !captured.glxSelection && captured.epoch === undefined && captured.revision === undefined
          && captured.targets.length > 0 && captured.targets.every(target => target.kind === 'course-surface')
        if (!versioned && !stablePage) selectionUnavailable = { code: 'selection-version-missing', message: '当前文字或内部字段选区缺少会话版本，请在果铃中重新选择后再读取；未返回替代选区。' }
        else try {
          const document = this.options.registry.get(captured.documentId), current = document.read()
          const mapped = await continueDocumentTargets(document, { documentId: captured.documentId,
            epoch: captured.epoch ?? current.epoch, revision: captured.revision ?? current.revision,
            writable: [], selection: captured.targets }, new Set<string>())
          const observed = document.read()
          if (observed.epoch !== mapped.epoch || observed.revision !== mapped.revision) throw new Error('选区准备期间文档已改变')
          const { glxSelection } = captured
          if (glxSelection) {
            if (observed.revision !== captured.revision) throw new Error('所选页面已改变')
            programSelectionContext(modelToProjectData(observed.model), observed.revision, glxSelection)
          }
          if (!observed.model.resources.glx && mapped.selection.some(target => target.kind === 'source-asset'))
            throw new Error('文本原件引用需要当前 GLX 工程')
          const targets = await Promise.all(mapped.selection.map(async target => ({ kind: target.kind,
            ...(target.kind === 'source-asset' && { path: target.path }),
            target: await this.options.gateway.issueTarget(runId, captured.documentId, target,
              { readOnly: target.kind === 'source-asset' || !owner.writable, observed }) })))
          selection = { documentId: captured.documentId, epoch: mapped.epoch, revision: mapped.revision, targets,
            ...(glxSelection && { glxSelection }) }
          toolProfile = executionContextToolProfile({ documents: [mapped] }, [document.glx ? 'glx-v2' : current.model.kind])
        } catch {
          selectionUnavailable = { code: 'selection-changed', message: '原选区已改变或文档会话已更新，请在果铃中重新选择后再读取；未返回替代选区。' }
        }
      }
    }
    this.assertActive(session, runId)
    if (!session.toolProfileFrozen && toolProfile && toolProfile !== 'general') {
      this.options.gateway.setInitialToolProfile(runId, toolProfile)
      session.toolProfile = toolProfile
      session.toolProfileFrozen = true
    }
    return { workspace: { workspaceId: scope.workspaceId, name: session.workspaceName, rootPath: scope.workspaceRoot,
      appWorkspaceId: ui?.workspaceId ?? null }, documents, activeDocument: ui?.activeDocumentId && active ? { documentId: ui.activeDocumentId, ...active } : null, selection,
      ...(selectionUnavailable ? { selectionUnavailable } : {}),
      ...(ui ? {} : { note: '果铃窗口暂未回报前台状态；文档列表来自主进程。' }) }
  }

  /** Visible as "外部 AI · <client>" in the bound space; created at the first tool call, not on health-check connects. */
  private conversation(session: Session, scope: CallScope): Promise<string> {
    const { workspaceId, runId } = scope
    if (session.conversation) return session.conversation
    if (this.options.managedConversation) {
      const pending = this.options.managedConversation.linkRun({ runId, portId: session.sessionId })
      session.conversation = pending
      void pending.then(id => { if (session.runId === runId) session.conversationId = id }, () => { if (session.conversation === pending) session.conversation = undefined })
      return pending
    }
    const pending = (async () => {
      const title = `外部 AI · ${session.clientName}`
      const existing = (await this.options.conversations.listConversations(workspaceId)).find(item => item.title === title)
      const created = existing ?? await this.options.conversations.createConversation({ workspaceId, title })
      const updated = await this.options.conversations.updateConversation({ workspaceId, conversationId: created.conversationId, expectedRevision: created.revision,
        // Rebinding permissions starts a new run on the same live connection.
        patch: { runIndex: { ...created.runIndex, externalRunIds: [...created.runIndex.externalRunIds, runId],
          externalPortIds: [...new Set([...created.runIndex.externalPortIds, session.sessionId])] } } })
      if (session.workspaceId === workspaceId && session.runId === runId) session.conversationId = updated.conversationId
      return updated.conversationId
    })().catch(cause => { if (session.conversation === pending) session.conversation = undefined; throw cause })
    session.conversation = pending
    return pending
  }
  private async emit(scope: CallScope, conversationId: string | undefined, itemId: string, type: ExecutionEventInput['type'], data: ExecutionEventInput['data'], update: ExecutionEventInput['update'] = 'snapshot', strict = false) {
    if (!conversationId) { if (strict) throw new Error('ACP 操作结果缺少持久会话身份'); return }
    // A project tool can return protected files, page names or copy paths.
    // Persist the receipt, without copying its payload to the event store.
    if (scope.protectedProject && type === 'tool') {
      const { input, output, error, webSources, text, ...receipt } = data
      data = receipt
    }
    try {
      await this.options.appendEvent({ eventId: randomUUID(), conversationId, taskId: scope.taskId, runId: scope.runId,
        itemId, time: this.now(), source: 'external-mcp', type, update, data })
    } catch (error) { if (strict) throw error /* Never change an already committed domain result. */ }
  }
  private async traced(session: Session, scope: CallScope, tool: HostTool, ticket: string, input: unknown, run: () => Promise<ToolResult>, operation?: Operation): Promise<ToolResult> {
    const strict = !!operation?.deliveryContext
    if (tool.kind === 'service' && !strict) return run()
    const conversationId = operation?.deliveryContext?.conversationId ?? await this.conversation(session, scope).catch(() => undefined)
    await this.emit(scope, conversationId, ticket, 'tool', { toolName: tool.name, label: tool.label, status: 'running',
      input: scope.protectedProject ? undefined : JSON.stringify(input), text: '已收到外部工具请求。' }, 'append')
    await this.emit(scope, conversationId, ticket, 'tool', { status: 'running', text: '正在调用正式工具。' }, 'append')
    const result = await run()
    const receipt = committedFact(tool.name, result), saved = saveFact(tool.name, result)
    const outcome = serviceToolOutcome(tool.name, result)
    const pending = outcome?.status === 'pending'
    try {
      await this.emit(scope, conversationId, ticket, 'tool', { toolName: tool.name, label: tool.label, status: pending ? 'pending' : toolFailed(tool.name, result) ? 'failed' : 'completed',
        ...(!scope.protectedProject && { input: JSON.stringify(input), output: JSON.stringify(result), webSources: webSearchSources(tool.name, result) }),
        ...(pending ? { text: outcome.message } : result.kind === 'error' ? { error: result.message } : toolFailed(tool.name, result) && outcome ? { error: outcome.message } : {}),
        ...applicationEventFacts(tool.name, result),
        ...(saved ? { saveStatus: currentSave(saved) ? 'saved' : 'failed' } : {}) }, 'snapshot', strict)
      if (receipt) await this.emit(scope, conversationId, `${ticket}:commit`, 'document.commit', {
        documentId: receipt.documentId, operationId: receipt.operationId, revision: receipt.revision, status: receipt.status, label: '外部工具修改已应用' }, 'snapshot', strict)
    } catch (error) {
      // The side effect already has its owner result. Retain it for exact-ticket
      // recovery, keep transport unknown, and surface the record failure at settlement.
      if (operation) { operation.terminalError = error; this.failedOperationRecords.add(operation) }
    }
    return result
  }
}
