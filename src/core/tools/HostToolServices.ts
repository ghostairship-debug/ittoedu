import { z } from 'zod'
import { shortJobOutput } from './shortJobOutput'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { ToolResult, ToolTarget, ToolRunGrant, ToolResultImage, PreparedToolImage } from '../../shared/workbench/tools'
import type { ImageGenerationRequest, ImageJobSnapshot, ImageModelSelection } from '../../shared/workbench/images'
import { parseGeneratedImageReference } from '../../shared/workbench/images'
import type { HostImageInput, HostImageReference, HostImageRunOptions } from './imageResource'
import type { HostMediaInput } from './mediaResource'
import type { AssetSource } from '../../shared/contracts/media-v1'
import type { ComponentLibraryEntry } from '../../shared/contracts/component-platform/library'
import type { ComputeArtifact, ComputeJobInput, ComputeJobSnapshot, ComputeProgramMember } from '../../shared/workbench/compute'
import { isProjectPythonScript, scriptDependencies } from './projectPythonScript'
import { DocumentRegistry } from '../documents/DocumentRegistry'
import { documentDigest } from '../documents/documentDigest'
import type { SkillServicePort, LocalToolRunIntent, LocalToolRunPreview, ReadonlyDelegationIntent, NativeDelegationIntent,
  NativeDelegationResumeIntent, NativeDelegationMessageIntent, PreparedTaskSource, ImageRoleAvailabilitySnapshot, DelegationTarget, FrozenReviewGrant } from '../../shared/workbench/toolPorts'
import type { ComponentProjectFileInput } from '../projectFiles/componentPlatform'
import { executeSkillRead, executeSkillList } from './SkillTools'
import { documentDeliveryReceiptResult, executeDocumentDeliveryTool, executeTaskFinishDelivery, type DocumentDeliveryToolContext, type TaskFinishDeliveryContext } from './DocumentDeliveryTools'
import { executeViewObserveTool, type ViewObserveToolContext } from './ViewObserveTools'
import type { DocumentDeliveryServicePort, ObservationServicePort } from '../../shared/workbench/toolPorts'
import { handleToolTarget, hasRunWrite, toolRegistrationFor, type ToolSupportContext } from './ToolRegistration'
import { officeContentSchemas, type OfficeContentToolName } from './OfficeContentTools'
import { computeArtifactSource, delegationArtifactSource, resolveArtifactSource, resolveJobArtifactSource, type HostArtifactSaveInput, type HostArtifactResolvedSource } from './HostArtifactTools'
import { artifactGroupInput } from './artifactGroup'
import type { MaterialToolName } from './MaterialTools'
import type { HtmlActionToolName } from './HtmlActionTools'
import { viewActionToolSchemas, type ViewActionToolName } from './ViewActionTools'
import { projectModelJobSnapshot, serviceToolOutcome } from './modelToolResult'
import { taskTargetDeclaration } from '../../shared/workbench/taskTargetContext'
import { ToolError } from './ToolError'
import { validateSealedTaskModuleBindings, TaskSourceBindingError, type SealedTaskModuleBindings } from '../../shared/workbench/taskSourceBindings'
import { BUILTIN_DISCOVERY_ENTRIES, createRecipeDiscoveryEntries, createWorkAssetDiscoveryEntry, searchDiscoveryEntries, type ComponentDiscoveryEntry } from '../../shared/componentDiscovery'
import { RECIPE_CATALOG } from '../course/courseRecipeEdits'
import { builtInWorkAssetMetadata, loadBuiltInWorkAsset } from '../components/library/workAssets'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { AcpDelegationIntent } from '../../shared/workbench/delegation'
import type { AcpWorkerExecutor } from '../../shared/workbench/acp'
import type { WorkflowProductContract } from '../../shared/workbench/workflow'
import { validateWorkflowProduct, workflowProductFormat } from './WorkflowIntent'

/** Main supplies real services. Neither their implementations nor credentials enter core. */
export interface HostToolServices {
  /** The document owner proves a saved source and an opened document share identity; this grants no access. */
  matchesSavedDocument?(sourceDocumentId: string, currentDocumentId: string): Promise<boolean>
  htmlActions?: {
    execute(runId: string, document: { documentId: string; epoch: string; revision: number },
      action: { name: HtmlActionToolName; input: unknown; operationId: string }): Promise<unknown>
    readResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }>
  }
  office?: {
    captureInputs?(runId: string, jobId: string): void
    execute(input: { grant: ToolRunGrant; operationId: string; name: OfficeContentToolName; input: unknown; signal?: AbortSignal
      readImage(source: string): Promise<HostImageInput | null>
      candidateBytes?: Uint8Array; approvedPaths?: readonly string[]; assertActive(): void }): Promise<ToolResult & {
        proofImages?: import('./AgentFileTools').AgentFileOutcome['proofImages']
      }>
  }
  pptxImport?: {
    import(input: { grant: ToolRunGrant; operationId: string; requestDigest: string; path: string; destination?: string; assertActive(): void }): Promise<ToolResult>
    lookup?(runId: string, operationId: string, requestDigest: string): Promise<ToolResult | null>
  }
  materials?: {
    admit(runId: string, sourceIds: readonly string[]): Promise<void>
    read(runId: string, name: MaterialToolName, input: unknown): Promise<ToolResult>
    readResource(input: { runId: string; resourceId: string; purpose?: 'image' | 'media' }): Promise<{ mimeType: string; bytes: Uint8Array; filename?: string }>
  }
  artifacts?: {
    portableHtml?(group: ComponentProjectFileInput): Promise<Uint8Array>
    /** Named job files default to this run's internal assembly; explicit destinations bypass it. */
    assemblyDestination?(input: { grant: ToolRunGrant; job: string; name: string }): Promise<string> | string
    preflight?(input: { grant: ToolRunGrant; destination: string; prepareParent?: boolean }): Promise<{ path: string; parent: string; outsideWorkspace: boolean; approvalRequired: boolean }>
    lookup(runId: string, operationId: string): Promise<unknown | null>
    save(input: { grant: ToolRunGrant; operationId: string; source: HostArtifactResolvedSource; bytes: Uint8Array; prepareParent?: boolean;
      approvedPaths?: readonly string[]; assertActive(): void }): Promise<unknown>
  }
  computeInputs?: { freeze(runId: string, sources: readonly string[], jobId: string): Promise<ComputeJobInput['inputs']> }
  taskInputs?: { freeze(runId: string, sources: readonly string[], options?: { signal?: AbortSignal; sourceVersion?: 'current' | 'disk'; modelRepresentation?: boolean; jobId?: string }): Promise<readonly PreparedTaskSource[]> }
  /** Existing file authorization freezes source bytes; this port owns no document or write state. */
  mediaFiles?: { read(runId: string, source: string): Promise<HostMediaInput> }
  skills?: SkillServicePort
  deliveries?: DocumentDeliveryServicePort
  observations?: ObservationServicePort
  /** Course paths open through the formal document host under the frozen file grant. */
  projectFiles?: {
    /** Open a course named by path through the document host, within the task's file access. */
    openProject?(input: { runId: string; path: string; fileAccess: ToolRunGrant['fileAccess'] }): Promise<{ documentId: string; writable: boolean }>
  }
  /** Thin routes to the existing durable owners; this is not a second job store. */
  jobs?: {
    status(ref: HostJobRef): Promise<HostJobView>
    wait(ref: HostJobRef & { milliseconds: number; signal?: AbortSignal }): Promise<HostJobView>
    logs(ref: HostJobRef & { after?: number; limit?: number }): Promise<unknown>
    cancel(ref: HostJobRef): Promise<HostJobView>
  }
  compute?: {
    availability?(): Promise<{ available: boolean; reason?: string }> | { available: boolean; reason?: string }
    start(input: ComputeJobInput, members?: readonly ComputeProgramMember[]): Promise<ComputeJobSnapshot>
    readProgramInput?(runId: string, jobId: string, member: ComputeProgramMember): Promise<string | undefined>
    readArtifact(runId: string, jobId: string, name: string): Promise<{ artifact: ComputeArtifact; bytes: Uint8Array }>
    cancel(runId: string, jobId: string): Promise<ComputeJobSnapshot>
    cancelRun(runId: string): Promise<void>
  }
  delegation?: {
    availability(): { ready: boolean; reason: string } | Promise<{ ready: boolean; reason: string }>
    acpAvailability?(executor: AcpWorkerExecutor): Promise<{ ready: boolean; reason: string }>
    startAcp?(input: { runId: string; jobId: string; taskId: string; permission: 'workspace' | 'full';
      intent: AcpDelegationIntent } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    startSnapshot?(input: { runId: string; jobId: string; taskId: string; goal?: string } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    /** The native Engine route is independent of legacy local/Codex availability. */
    nativeAvailable?(): boolean
    localAvailability?(): Promise<{ available: boolean; reason?: string }>
    models?(runId: string): unknown | Promise<unknown>
    prepareLocal?(input: { runId: string; jobId: string; taskId: string; intent: LocalToolRunIntent } & HostTaskSourcePreparation): Promise<LocalToolRunPreview>
    authorizeLocal?(input: { runId: string; jobId: string; taskId: string; intent: LocalToolRunIntent }): void | Promise<void>
    startLocal?(input: { runId: string; jobId: string; taskId: string; intent: LocalToolRunIntent }): Promise<HostDelegationSnapshot>
    startReadonly?(input: { runId: string; jobId: string; taskId: string; intent: ReadonlyDelegationIntent } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    startNative?(input: { runId: string; jobId: string; taskId: string; permission: 'read-only' | 'workspace' | 'full';
      intent: NativeDelegationIntent; frozenReview?: FrozenReviewGrant } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    resumeNative?(input: { runId: string; jobId: string; taskId: string; permission: 'workspace' | 'full'; sourceRunId: string; sourceJobId: string;
      intent: NativeDelegationIntent } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    message?(runId: string, jobId: string, submissionId: string, text: string): Promise<{
      status: 'accepted'; job: string; submissionId: string; senderRunId: string; targetRunId?: string; delivery?: 'queued' | 'accepted' }>
    startManaged(input: { runId: string; jobId: string; taskId: string; goal: string; workspaceRoot: string;
      permission: 'workspace' | 'full'; materials?: readonly string[]; sourceVersion?: 'current' | 'disk'; expectedArtifacts: readonly string[] } & HostTaskSourcePreparation): Promise<HostDelegationSnapshot>
    readArtifact(runId: string, jobId: string, name: string): Promise<{
      artifact: { name: string; digest: string; byteLength: number; moduleBindings?: SealedTaskModuleBindings }; bytes: Uint8Array; candidateComplete?: boolean; childRunId?: string }>
    cancel(runId: string, jobId: string): Promise<HostDelegationSnapshot>
    /** Close one accepted operation before its first job receipt, without stopping the parent. */
    cancelPending?(runId: string, jobId: string): Promise<void>
    cancelRun(runId: string): Promise<void>
  }
  web?: {
    describe?(runId: string): { mode: 'auto' | 'openai' | 'deepseek' | 'independent' | 'off'; backend: 'openai-native' | 'deepseek-official' | 'exa-mcp' | 'searxng' | 'off'; configured: boolean; detail: string }
    search(input: { runId: string; query: string; limit?: number; cursor?: string; signal?: AbortSignal }): Promise<unknown>
    open(input: { runId: string; url?: string; sourceId?: string; version?: string; offset?: number; limit?: number; signal?: AbortSignal }): Promise<unknown>
  }
  mcp?: {
    discover(runId: string, signal?: AbortSignal): Promise<unknown>
    invoke(input: { runId: string; operationId: string; name: string; arguments: Record<string, unknown>; snapshotId?: string; signal?: AbortSignal }): Promise<unknown>
    readResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> | { mimeType: string; bytes: Uint8Array }
    lookup(runId: string, operationId: string): Promise<unknown | null>
  }
  media?: {
    discover(runId: string): unknown
    start(runId: string, input: { kind: 'speech' | 'video' | 'music'; prompt: string; durationSeconds?: number; language?: string;
      voice?: string; format?: 'mp3' | 'wav'; referenceResources?: readonly string[] }, options?: { signal?: AbortSignal }): Promise<unknown>
    readResource?(runId: string, resourceId: string): Promise<HostMediaInput>
  }
  /** Open-license image libraries; candidates and previews belong to one run. */
  openImages?: {
    search(input: { runId: string; query?: string; source?: string; limit?: number; page?: number; allowShareAlike?: boolean; signal?: AbortSignal }): Promise<unknown>
    preview(input: { runId: string; images: readonly string[]; representation?: 'model' | 'original'; signal?: AbortSignal }): Promise<unknown>
    readPreview(runId: string, resourceId: string): { mimeType: string; bytes: Uint8Array }
    fetch(input: { runId: string; image: string; format?: 'jpeg' | 'png' | 'webp'; signal?: AbortSignal }): Promise<
      | { status: 'ready'; file: HostImageInput; width: number; height: number; source: AssetSource }
      | { status: 'failed' | 'rejected'; reason: string }>
  }
  /** The same Component API 5 catalog used by the component panel. */
  assetLibrary?: {
    import(input: { runId: string; file: string }): Promise<unknown>
    delete(input: { runId: string; packageId: string; version?: string; sourceId?: string }): Promise<unknown>
    search(input: { runId: string; query: string; limit?: number }): Promise<unknown>
    read(input: { runId: string; packageId: string; version?: string; sourceId?: string }): Promise<
      | { status: 'ready'; packageId: string; version: string; name: string; entry: ComponentLibraryEntry }
      | { status: 'rejected' | 'failed'; reason: string }>
    save(input: { runId: string; entry: ComponentLibraryEntry; description?: string; subject?: readonly string[]; schoolStage?: readonly string[];
      tags?: readonly string[]; sourceCourse?: string }): Promise<unknown>
  }
  /** Freeze role/connection selections before the run can issue any service operation. */
  beginRun?(grant: ToolRunGrant): Promise<void>
  stopRun?(runId: string): Promise<void> | void
  images?: {
    /** Read already frozen configuration without resolving credentials or sending a provider request. */
    describe?(runId: string): ImageRoleAvailabilitySnapshot | undefined
    selection(runId: string, documentId: string, operation: 'generate' | 'edit'): ImageModelSelection | Promise<ImageModelSelection>
    run(request: ImageGenerationRequest, options?: HostImageRunOptions): Promise<ImageJobSnapshot>
    read(jobId: string): Promise<ImageJobSnapshot>
    stop(jobId: string): Promise<ImageJobSnapshot>
    readResource(resourceId: string): Promise<HostImageInput>
    list?(filter: 'completed'): Promise<ImageJobSnapshot[]>
    listWorkspaceResources?(scope: string): Promise<{ resourceId: string; source: AssetSource; width: number; height: number; time: number }[]>
    registerWorkspaceResource?(scope: string, image: HostImageInput, source: AssetSource): Promise<string>
    readWorkspaceResource?(scope: string, resource: string): Promise<HostImageInput>
    readReadyResourceFromJob?(input: { jobId: string; sourceRunId: string; sourceDocumentId: string; resourceId: string }): Promise<HostImageInput>
  }
}
export type HostJobRef = { runId: string; kind: 'image' | 'compute' | 'delegation'; jobId: string; callerRunId?: string }
export type HostJobView = { kind: HostJobRef['kind']; jobId: string; status: string; terminal: boolean; snapshot: unknown }
export type ComputeRunInput = Omit<ComputeJobInput, 'runId' | 'jobId' | 'scope'> & {
  sources?: readonly string[]; script?: string; project?: string; projectSources?: readonly string[]
}
export interface HostTaskSourcePreparation { sources?: readonly PreparedTaskSource[]; prepareSources?(signal: AbortSignal): Promise<readonly PreparedTaskSource[]>;
  documentGrant?: import('../../shared/workbench/toolPorts').NativeDocumentGrant }
export type DelegationRunInput = { goal: string; materials?: readonly string[]; sourceVersion?: 'current' | 'disk'; expectedArtifacts: readonly string[] }
export type DelegationReadInput = { job: string; name: string; offset?: number; limit?: number; version?: string }
type HostDelegationSnapshot = { jobId: string; status: string; terminal: boolean; stopped: boolean;
  runId?: string; childRunId?: string; executionKind?: string; candidateComplete?: boolean;
  target?: DelegationTarget; targetContext?: unknown; nativeTargets?: import('../../shared/workbench/delegation').NativeTaskTargetReceipt;
  reason?: string; artifacts: readonly { name: string; digest: string; byteLength: number; moduleBindings?: SealedTaskModuleBindings }[] }
const handle = z.string().min(1)
// The currently supported OAuth and OpenAI-compatible Images routes accept these
// common request options; decoding still preserves the actual raster format.
const output = z.object({ size: z.union([z.literal('auto'), z.string().regex(/^\d{2,5}x\d{2,5}$/)]).optional(), quality: z.enum(['auto', 'low', 'medium', 'high']).optional(), format: z.literal('png').optional(), background: z.enum(['auto', 'opaque', 'transparent']).optional() }).strict()
// Document work binds resources to its captured target; workspace work needs no empty course.
export const imageInput = z.object({ target: handle.optional(), prompt: z.string().min(1), output: output.optional(),
  application: z.object({ mode: z.enum(['insert', 'replace']), target: handle }).strict().optional() }).strict()
const schema = {
  'image.generate': imageInput,
  'image.edit': imageInput.extend({ references: z.array(handle).min(1) }).strict(),
  'image.status': z.object({ job: handle }).strict(),
} as const
export type HostToolName = keyof typeof schema
const descriptions: Record<HostToolName, string> = {
  'image.generate': '通过任务开始时冻结的 GPT OAuth 或已显式启用的 OpenAI Images API 连接生成图片。target 只绑定获授权文档，不代表应用；省略返回工作空间候选。用户明确生成并插入或替换时，传 application:{mode:insert|replace,target:已观察句柄}，软件冻结目标，生成后一次正式应用并返回独立 generation/application/save 结果；人工同目标变更或停止不覆盖，图片保留，无需再生成。候选可用 project.apply from 或 media.apply，也可将 htmlSource 用作局部 HTML 图片/CSS URL。当前请求 PNG、auto/low/medium/high 画质。',
  'image.edit': '编辑图片，或用一张/多张真实参考图创作下一幅。references 原样传已授权的 source/resource、材料或工程整张图片句柄；参考与 target 独立。省略 application 返回候选；用户明确编辑并插入/替换时传 application:{mode:insert|replace,target:已观察句柄}，软件冻结目标并正式应用，保全同期人工修改与晚到候选。宿主读取原字节并使用冻结图片连接，不承诺绝对一致，未知结果不自动重发。',
  'image.status': '读取已有图片任务的兼容入口；新流程使用 job.status/job.wait。ready 返回可应用的图片资源引用，不返回 base64 或临时 URL。',
}
interface HostImageToolHandler {
  run(name: HostToolName, input: z.infer<(typeof schema)[HostToolName]>): Promise<ToolResult>
}
const registerImage = toolRegistrationFor<HostImageToolHandler>()
export const hostToolCatalog = (Object.keys(schema) as HostToolName[]).map(name => registerImage({ name, description: descriptions[name], inputSchema: schema[name],
  manual: { label: name, group: name === 'image.status' ? 'read' : 'edit', targetKinds: ['document', 'course-surface', 'course-instance'] },
}, {
  capability: name === 'image.status' ? 'read' : 'resource', effect: name === 'image.status' ? null : 'image-generation', family: 'media',
  ...(name === 'image.status' ? {} : { exposure: 'direct' as const }),
  supports: context => context.images !== false
    && (name === 'image.status' || context.imageRoles?.[name === 'image.generate' ? 'generate' : 'edit'].status !== 'unavailable')
    && (context.standaloneImage === true || hasRunWrite(context, ['course-instance'], 'course-v10')),
  targets: (input, resolver) => 'application' in input && input.application ? handleToolTarget({ target: input.application.target }, resolver)
    : 'target' in input && input.target ? handleToolTarget({ target: input.target }, resolver) : [],
  handler: (context, input) => context.run(name, input),
}))
export function hostToolRegistration(name: string) { return hostToolCatalog.find(tool => tool.name === name) }
export const isHostToolName = (name: string): name is HostToolName => Object.hasOwn(schema, name)
const hostTaskTargetContextSchema = z.object({
  path: z.string().min(1), documentId: z.string().min(1), epoch: z.string().min(1),
  target: z.object({ kind: z.literal('container'),
    container: z.object({ kind: z.literal('surface'), surfaceId: z.string().min(1) }).strict() }).strict(),
}).passthrough()

/** Host receipt identities accompany logical paths; they are never model arguments or new authority. */
export function hostTaskTargetContexts(target: DelegationTarget | undefined, facts: readonly unknown[]) {
  const reject = (): never => { throw new ToolError('invalid-host-task-targets', '宿主页面身份须唯一匹配本次正式委派的原逻辑范围') }
  if (!target || target.region || !Array.isArray(facts) || !facts.length) return reject()
  const requested = [...new Set([target.path, ...(target.paths ?? [])])]
  if (requested.some(path => typeof path !== 'string' || !path) || requested.length !== facts.length) return reject()
  const contexts = new Map<string, z.infer<typeof hostTaskTargetContextSchema>>()
  for (const raw of facts) {
    const parsed = hostTaskTargetContextSchema.safeParse(raw)
    if (!parsed.success || !requested.includes(parsed.data.path) || contexts.has(parsed.data.path)
      || parsed.data.region !== undefined || parsed.data.regionStatus === 'explicit') return reject()
    contexts.set(parsed.data.path, structuredClone(parsed.data))
  }
  return contexts
}

/** Keep the checked logical path while exposing the owner's current physical entrance. */
function logicalTaskTargetContext(context: unknown, original: z.infer<typeof hostTaskTargetContextSchema>): unknown {
  if (!context || typeof context !== 'object' || Array.isArray(context))
    throw new ToolError('invalid-host-task-targets', '正式页面来源没有返回可核对的当前身份')
  const current = context as Record<string, unknown>
  if (current.documentId !== original.documentId || current.epoch !== original.epoch
    || documentDigest(current.target) !== documentDigest(original.target) || typeof current.path !== 'string')
    throw new ToolError('invalid-host-task-targets', '正式页面来源与原宿主目标身份不符，未采用同名内容')
  const physical = current.currentPath ?? current.path
  if (typeof physical !== 'string' || !physical) throw new ToolError('invalid-host-task-targets', '正式页面来源没有当前物理入口')
  const { currentPath: _currentPath, pathNote: _pathNote, ...rest } = current
  return { ...rest, path: original.path, ...(physical !== original.path ? { currentPath: physical,
    pathNote: 'path 保留原宿主检查范围；currentPath 是当前同一正式目标的自然地址，不按名称替换原身份。' } : {}) }
}

interface HostAuthority {
  currentComputeProject?(runId: string): Promise<string>
  resolveComputeProject?(runId: string, project: string): Promise<{ target: ToolTarget; model: DocumentSnapshot['model']
    member(path: string): { name: string; bytes: Uint8Array; instanceId?: string } | undefined }>
  prepareNativeDocument?(runId: string, target: DelegationTarget, hostTaskTargets?: readonly unknown[]): Promise<import('../../shared/workbench/toolPorts').NativeDocumentGrant>
  /** Only the Gateway may project current project facts through this run's actual readable scope. */
  projectDiscovery?(runId: string): Promise<readonly ComponentDiscoveryEntry[]>
  /** Current file/selection projection, resolved by the existing Gateway owner. */
  taskTargetContext?(runId: string, target?: DelegationTarget, resumeContext?: unknown): Promise<unknown | null>
  prepareTaskTargetInputs?(runId: string, target: DelegationTarget | undefined, resumeContext: unknown,
    existingSources: readonly PreparedTaskSource[]): Promise<{ context: unknown; sources: readonly PreparedTaskSource[] }>
  resolveImage(runId: string, target: string): Promise<{ snapshot: DocumentSnapshot; target: ToolTarget }>
  active(runId: string, documentId: string, epoch: string): void
  ownsDocument(runId: string, documentId: string): boolean
  /** Current Gateway grants include documents opened after the run began. */
  documentIds?(runId: string): readonly string[]
  /** Prior receipt identity, including a detached document; never edit authority. */
  ownsReceiptDocument?(runId: string, documentId: string): boolean
  provideImage(runId: string, documentId: string, source: HostImageInput): Promise<string>
  readImage(runId: string, documentId: string, resource: string): Promise<HostImageInput>
  /** The Gateway resolves its current-run resource or whole-image handle; absent means another image source. */
  readRunImage?(runId: string, resource: string): Promise<HostImageInput | null>
}
interface Job { runId: string; documentId: string; epoch: string; jobId: string }
interface ImageJob extends Job { kind: 'image'; scope: 'document' | 'workspace'; sourceRunId?: string; sourceDocumentId?: string; controller: AbortController; resources: Map<string, string> }
interface CachedResult { runId: string; name: string; promise: Promise<ToolResult>; pending: boolean; uncertain: boolean; receipt: boolean }

/** Service work prepares resources; the Gateway owns canonical document operations. */
export class HostToolCoordinator {
  private readonly jobs = new Map<string, ImageJob>()
  private readonly runs = new Map<string, { grant: ToolRunGrant; stopped: boolean; officePreview?: AbortController;
    computeJobs: Set<string>; pendingCompute: Set<Promise<ComputeJobSnapshot>>; continuationReads: Set<string>;
    delegationJobs: Set<string>; pendingDelegation: Set<Promise<HostDelegationSnapshot>> }>()
  private readonly results = new Map<string, CachedResult>()
  private readonly reissuedImages = new Map<string, { runId: string; promise: Promise<string> }>()
  private readonly approvedPaths = new Map<string, { runId: string; paths: readonly string[] }>()
  private readonly htmlResources = new Map<string, Set<string>>()
  private readonly officeProofs = new Map<string, Map<string, Uint8Array>>()
  private localToolsAvailable?: boolean
  constructor(private services: HostToolServices, private readonly registry: DocumentRegistry, private readonly authority: HostAuthority) {}
  configure(services: HostToolServices) { this.services = services; this.localToolsAvailable = undefined }
  async beginRun(grant: ToolRunGrant) {
    await this.services.beginRun?.(structuredClone(grant))
    if (this.services.delegation?.localAvailability) {
      const availability = await this.services.delegation.localAvailability().catch(() => ({ available: false }))
      this.localToolsAvailable = availability.available
    }
    this.runs.set(grant.runId, { grant: structuredClone(grant), stopped: false, computeJobs: new Set(), pendingCompute: new Set(), continuationReads: new Set(),
      delegationJobs: new Set(), pendingDelegation: new Set() })
  }
  private serviceRun(runId: string) {
    const run = this.runs.get(runId)
    if (!run || run.stopped) throw new Error('任务尚未授权或已经停止')
    return run
  }
  private builtInRun(runId: string) {
    const run = this.serviceRun(runId)
    if (!run.grant.fileAccess) throw new Error('当前任务没有冻结的宿主服务授权')
    return run
  }
  private writableRun(runId: string) {
    const run = this.builtInRun(runId)
    if (run.grant.fileAccess?.permission === 'read-only') throw new Error('只读任务不能提交外部作业')
    return run
  }
  private workspaceImageScope(runId: string): string {
    const run = this.builtInRun(runId)
    const root = run.grant.fileAccess?.workspaceRoot
    if (!root) throw new Error('独立图片需要本任务冻结的工作空间根目录')
    return `workspace:${documentDigest({ root })}`
  }
  /** Main supplies verified same-task ancestors. This permits ready-result reads, never writes or cancellation. */
  authorizeContinuationReads(runId: string, sourceRunIds: readonly string[]): void {
    const run = this.builtInRun(runId)
    run.continuationReads = new Set(sourceRunIds.filter(source => source !== runId))
  }
  private standaloneReference(jobId: string, resourceId: string): string {
    return `${jobId}@${resourceId}`
  }
  parseStandaloneImageReference(value: string): { jobId: string; resourceId: string } | null {
    return parseGeneratedImageReference(value)
  }
  projectFileServices() { return this.services.projectFiles }
  authorizeOperationPaths(runId: string, operationId: string, paths: readonly string[]): void {
    this.serviceRun(runId)
    this.approvedPaths.set(operationId, { runId, paths: [...paths] })
  }
  async executeOffice(runId: string, operationId: string, name: OfficeContentToolName, input: unknown): Promise<ToolResult> {
    const run = name === 'office.inspect' ? this.serviceRun(runId) : this.writableRun(runId)
    if (!this.services.office) return this.serviceUnavailable('Office 原格式服务尚未接入')
    const execute = async () => {
      let candidateBytes: Uint8Array | undefined
      if (name === 'office.acceptCandidate') {
        const candidate = officeContentSchemas[name].parse(input)
        const source = resolveJobArtifactSource(candidate.source)
        if (!source) throw new Error('Office 候选必须来自本任务已授权且就绪的计算或委派成果')
        const artifact = source.kind === 'compute' ? await this.readComputeArtifact(runId, source.job, source.name)
          : await this.readDelegationArtifact(runId, source.job, source.name)
        candidateBytes = artifact.bytes
        this.writableRun(runId)
      }
      const { proofImages, ...result } = await this.services.office!.execute({ grant: run.grant, operationId, name, input,
        signal: (run.officePreview ??= new AbortController()).signal,
        readImage: source => this.readImageReference(runId, source),
        ...(candidateBytes ? { candidateBytes } : {}),
        approvedPaths: this.approvedPaths.get(operationId)?.paths, assertActive: () => { this.serviceRun(runId) } })
      if (result.kind !== 'read' || !proofImages?.length) return result
      // A committed write can settle after stop. Keep its receipt without
      // recreating image handles that were already released with the run.
      if (name !== 'office.inspect' && run.stopped) return result
      this.serviceRun(runId)
      const resources = this.officeProofs.get(runId) ?? new Map<string, Uint8Array>()
      this.officeProofs.set(runId, resources)
      const images = proofImages.map(({ page, bytes }): ToolResultImage => {
        const resourceId = 'office-proof:' + crypto.randomUUID()
        resources.set(resourceId, bytes)
        return { kind: 'image', source: 'observation', resourceId, mimeType: 'image/png', byteLength: bytes.byteLength,
          label: '打印页 ' + page, detail: 'high' }
      })
      return { ...result, images }
    }
    if (name === 'office.inspect') return execute()
    const previous = this.results.get(operationId)
    if (previous) return structuredClone(await previous.promise)
    const result = execute()
    this.rememberResult(runId, operationId, name, result)
    return structuredClone(await result)
  }
  async importPptx(runId: string, operationId: string, requestDigest: string, input: { path: string; destination?: string }): Promise<ToolResult> {
    const run = this.writableRun(runId), service = this.services.pptxImport
    if (!service) return this.serviceUnavailable('PPTX 课件导入服务尚未接入')
    const previous = this.results.get(operationId)
    if (previous) return structuredClone(await previous.promise)
    const result = service.import({ grant: run.grant, operationId, requestDigest, ...input, assertActive: () => { this.writableRun(runId) } })
    this.rememberResult(runId, operationId, 'course.importPptx', result)
    return structuredClone(await result)
  }
  async readMaterial(runId: string, name: MaterialToolName, input: unknown): Promise<ToolResult> {
    this.serviceRun(runId)
    if (!this.services.materials) return this.serviceUnavailable('材料读取服务尚未接入')
    const result = await this.services.materials.read(runId, name, input)
    this.serviceRun(runId)
    return this.observationImageResult(result)
  }
  async bindMaterialSources(runId: string, sourceIds: readonly string[]): Promise<void> {
    this.serviceRun(runId)
    if (!this.services.materials) throw new Error('材料读取服务尚未接入')
    await this.services.materials.admit(runId, sourceIds)
  }
  async saveArtifact(runId: string, operationId: string, _requestDigest: string, input: HostArtifactSaveInput,
    product?: WorkflowProductContract): Promise<ToolResult> {
    const run = this.writableRun(runId), service = this.services.artifacts
    if (!service) return this.serviceUnavailable('成果文件保存服务尚未接入')
    const previous = await service.lookup(runId, operationId)
    if (previous) return { kind: 'read', data: previous }
    const resolved = resolveArtifactSource(await this.artifactSaveInput(runId, input, Boolean(product)))
    if (product && (resolved.kind !== 'delegation' || resolved.name !== product.file
      || resolved.destination.replace(/\\/g, '/') !== product.file))
      throw new ToolError('workflow-product-contract', '正式发布必须使用原作业声明的文件及目标路径')
    const group = product?.portableHtml ? await this.readArtifactGroup(runId, input.source) : undefined
    if (product?.portableHtml && (!group || !service.portableHtml))
      throw new ToolError('workflow-product-contract', '当前宿主无法打包 HTML 及其封存依赖，原候选保留')
    const source = group ? { bytes: await service.portableHtml!(group) }
      : resolved.kind === 'media-resource' ? await this.readMediaSource(runId, resolved.resource)
      : resolved.kind === 'image' ? await this.readGeneratedImageReference(runId, input.source)
      : resolved.kind === 'image-resource' ? await this.readImageReference(runId, resolved.resource)
      : resolved.kind === 'compute' ? await this.readComputeArtifact(runId, resolved.job, resolved.name)
        : await this.readDelegationArtifact(runId, resolved.job, resolved.name)
    if (!source) throw new Error('图片资源引用无效')
    const format = product && workflowProductFormat(product)
    if (product && format) {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes) }
      catch { throw new ToolError('workflow-product-contract', '声明的文本成果不是有效 UTF-8，原成果保留') }
      if (text.includes('\0')) throw new ToolError('workflow-product-contract', '声明的文本成果含有 NUL，原成果保留')
      validateWorkflowProduct({ ...product, format }, text)
    }
    return { kind: 'read', data: await service.save({ grant: run.grant, operationId, source: resolved, bytes: source.bytes, prepareParent: true,
      approvedPaths: this.approvedPaths.get(operationId)?.paths, assertActive: () => { this.writableRun(runId) } }) }
  }
  async preflightArtifactSave(runId: string, input: HostArtifactSaveInput, normalizeRelative = false) {
    const run = this.writableRun(runId)
    if (!this.services.artifacts?.preflight) throw new Error('成果文件保存服务尚未接入路径预检')
    const resolved = await this.artifactSaveInput(runId, input, normalizeRelative)
    const result = await this.services.artifacts.preflight({ grant: run.grant, destination: resolved.destination, prepareParent: true })
    this.writableRun(runId)
    return result
  }
  private async artifactSaveInput(runId: string, input: HostArtifactSaveInput, normalizeRelative = false): Promise<Required<HostArtifactSaveInput>> {
    if (input.destination !== undefined) return { source: input.source,
      destination: normalizeRelative ? input.destination.replace(/\\/g, '/') : input.destination }
    const run = this.writableRun(runId), reference = resolveJobArtifactSource(input.source)
    if (!reference) throw new Error('图片和媒体交付需要明确 destination；只有具名计算或委派文件可以默认内部装配')
    if (!this.services.artifacts?.assemblyDestination) throw new Error('当前运行没有内部装配目录，请明确 destination')
    const destination = await this.services.artifacts.assemblyDestination({ grant: run.grant, job: reference.job, name: reference.name })
    this.writableRun(runId)
    return { source: input.source, destination }
  }
  supportContext(): ToolSupportContext {
    return { pptxImport: !!this.services.pptxImport, htmlActions: !!this.services.htmlActions, office: !!this.services.office, materials: !!this.services.materials, artifacts: !!this.services.artifacts,
      images: !!this.services.images, skills: !!this.services.skills, deliveries: !!this.services.deliveries,
      workspaceImages: !!this.services.images?.listWorkspaceResources && !!this.services.images.list,
      observations: !!this.services.observations,
      viewActions: !!(this.services.observations?.actionIdentity && this.services.observations.click && this.services.observations.input),
      projectFiles: !!this.services.projectFiles, jobs: !!this.services.jobs,
      compute: !!this.services.compute, delegation: !!this.services.delegation, web: !!this.services.web,
      nativeDelegation: !!this.services.delegation?.startNative && (this.services.delegation.nativeAvailable?.() ?? true),
      acpDelegation: !!this.services.delegation?.startAcp,
      localTools: !!this.services.delegation?.prepareLocal && this.localToolsAvailable !== false,
      mcp: !!this.services.mcp, media: !!this.services.media, openImages: !!this.services.openImages, assetLibrary: !!this.services.assetLibrary }
  }
  describeSearch(runId: string) { return this.services.web?.describe?.(runId) }
  describeImages(runId: string) { return this.services.images?.describe?.(runId) }
  async observePage(context: ViewObserveToolContext, input: unknown): Promise<ToolResult> {
    if (!this.services.observations) return { kind: 'error', code: 'service-unavailable', message: '画面观察服务尚未就绪' }
    return this.observationImageResult(await executeViewObserveTool(this.services.observations, context, input))
  }
  async observeWorkflowSnapshot(input: Parameters<NonNullable<ObservationServicePort['observeFrozen']>>[0]): Promise<ToolResult> {
    this.serviceRun(input.runId)
    if (!this.services.observations?.observeFrozen)
      return this.serviceUnavailable('候选冻结画面观察服务尚未配置')
    const data = await this.services.observations.observeFrozen(input)
    this.serviceRun(input.runId)
    return this.observationImageResult({ kind: 'read', data })
  }
  viewActionIdentity(runId: string) {
    this.serviceRun(runId)
    return this.services.observations?.actionIdentity?.(runId) ?? null
  }
  runViewCheck(runId: string, operationId: string, work: () => Promise<ToolResult>): Promise<ToolResult> {
    this.serviceRun(runId)
    const cached = this.results.get(operationId)
    if (cached) return cached.promise.then(result => structuredClone(result))
    const promise = work()
    this.rememberResult(runId, operationId, 'view.check', promise)
    return promise.then(result => structuredClone(result))
  }
  async executeViewAction(runId: string, operationId: string, name: ViewActionToolName, raw: unknown): Promise<ToolResult> {
    const run = this.serviceRun(runId)
    const service = this.services.observations, frozen = run.grant.frozenReview
    const matchesFrozen = (identity: NonNullable<ReturnType<NonNullable<ObservationServicePort['actionIdentity']>>>, currentTarget = true) => {
      const binding = identity.frozenCandidate
      return !!frozen && binding?.candidateId === frozen.candidateId && frozen.scopes.some(scope =>
        binding.scope === scope.path && binding.scopeVersion === scope.version
        && identity.documentId === scope.snapshot.documentId && identity.epoch === scope.snapshot.epoch && identity.revision === scope.snapshot.revision
        && (!currentTarget || identity.locationId === scope.locationId
          && (scope.stateId === undefined || (identity.stateId ?? null) === scope.stateId)))
    }
    const identity = service?.actionIdentity?.(runId)
    if (frozen ? !identity || !matchesFrozen(identity) : run.grant.fileAccess?.permission === 'read-only')
      return { kind: 'error', code: 'not-authorized', message: '只读任务不能点击或输入页面内容' }
    if (!service?.click || !service.input) return this.serviceUnavailable('页面操作服务尚未配置')
    const data = name === 'view.click'
      ? await service.click({ runId, operationId, ...viewActionToolSchemas['view.click'].parse(raw) })
      : await service.input({ runId, operationId, ...viewActionToolSchemas['view.input'].parse(raw) })
    this.serviceRun(runId)
    // An authorized action may navigate within its original immutable runtime.
    // Preserve that destination as a fact with the origin binding; the next
    // dispatch must still satisfy the exact current-target check above.
    if (frozen && !matchesFrozen({ ...data.identity, frozenCandidate: data.frozenCandidate }, false))
      return { kind: 'error', code: 'frozen-review-scope-mismatch', message: '动作回执不属于本次冻结候选范围，未作为检查证据采用',
        data: { actionReceipt: data.actionReceipt, frozenCandidate: data.frozenCandidate, identity: data.identity } }
    return this.observationImageResult({ kind: 'read', data })
  }
  /** Result producers declare pixels once; transport consumers never infer their source. */
  private observationImageResult(result: ToolResult): ToolResult {
    if (result.kind !== 'read' || !result.data || typeof result.data !== 'object') return result
    type Image = { resourceId?: unknown; mimeType?: unknown; byteLength?: unknown }
    const data = result.data as { image?: Image; sections?: { image?: Image }[]; detail?: unknown }
    const candidates = [data.image, ...(Array.isArray(data.sections) ? data.sections.map(section => section?.image) : [])]
    const images: ToolResultImage[] = []
    for (const image of candidates) {
      if (!image || typeof image.resourceId !== 'string' || typeof image.mimeType !== 'string' || !image.mimeType.startsWith('image/')) continue
      images.push({ kind: 'image', source: 'observation', resourceId: image.resourceId, mimeType: image.mimeType,
        ...(typeof image.byteLength === 'number' ? { byteLength: image.byteLength } : {}),
        ...(data.detail === 'auto' || data.detail === 'low' || data.detail === 'high' ? { detail: data.detail } : {}) })
    }
    return images.length ? { ...result, images } : result
  }
  /** Authorized bytes shared by UI/model/MCP adapters; no resource or document is created here. */
  async prepareResultImages(runId: string, result: ToolResult): Promise<readonly PreparedToolImage[]> {
    this.serviceRun(runId)
    if (result.kind !== 'read') return []
    const images: PreparedToolImage[] = []
    for (const image of result.images ?? []) {
      let prepared: { mimeType: string; bytes: Uint8Array }
      switch (image.source) {
        case 'preview': prepared = await this.readImagePreview(runId, image.resourceId); break
        case 'observation': prepared = await this.readObservationResource({ runId, resourceId: image.resourceId }); break
        case 'mcp': prepared = await this.readMcpResource(runId, image.resourceId); break
        default: { const unavailable: never = image.source; throw new Error(`不支持的图片来源：${unavailable}`) }
      }
      this.serviceRun(runId)
      if (prepared.mimeType !== image.mimeType || image.byteLength !== undefined && prepared.bytes.byteLength !== image.byteLength)
        throw new Error('图片资源身份或字节长度已变化')
      images.push({ kind: 'image', source: this.imageSourceIdentity(runId, image), mimeType: prepared.mimeType, bytes: Uint8Array.from(prepared.bytes),
        ...(image.label ? { label: image.label } : {}), ...(image.detail ? { detail: image.detail } : {}) })
    }
    return images
  }
  private imageSourceIdentity(runId: string, image: ToolResultImage): string {
    if (image.resourceId.startsWith('mcp:')) return `mcp:${runId}:${image.resourceId.slice(4)}`
    if (this.isImageSource(image.resourceId)) return image.resourceId
    for (const job of this.jobs.values()) if (job.runId === runId)
      for (const [resourceId, handle] of job.resources) if (handle === image.resourceId) return this.standaloneReference(job.jobId, resourceId)
    return `${image.source}:${runId}:${image.resourceId}`
  }
  readObservationResource(input: { runId: string; resourceId: string }): Promise<{ mimeType: string; bytes: Uint8Array }> {
    if (input.resourceId.startsWith('office-proof:')) {
      this.serviceRun(input.runId)
      const bytes = this.officeProofs.get(input.runId)?.get(input.resourceId)
      if (!bytes) return Promise.reject(new Error('此打印页不属于当前任务或已释放'))
      return Promise.resolve({ mimeType: 'image/png', bytes: Uint8Array.from(bytes) })
    }
    if (this.htmlResources.get(input.runId)?.has(input.resourceId) && this.services.htmlActions) {
      this.serviceRun(input.runId)
      return this.services.htmlActions.readResource(input.runId, input.resourceId)
    }
    if (input.resourceId.startsWith('material:')) {
      this.serviceRun(input.runId)
      if (!this.services.materials) return Promise.reject(new Error('材料图片服务尚未接入'))
      return this.services.materials.readResource(input)
    }
    if (!this.services.observations) return Promise.reject(new Error('画面观察服务尚未就绪'))
    return this.services.observations.readResource(input)
  }
  async executeHtmlAction(runId: string, document: { documentId: string; epoch: string; revision: number },
    action: { name: HtmlActionToolName; input: unknown; operationId: string }): Promise<ToolResult> {
    const run = this.serviceRun(runId)
    if ((action.name === 'html.click' || action.name === 'html.input') && run.grant.fileAccess?.permission === 'read-only')
      return { kind: 'error', code: 'not-authorized', message: '只读任务不能点击或输入 HTML 页面内容' }
    if (!this.services.htmlActions) return this.serviceUnavailable('HTML 页面操作服务尚未配置')
    const data = await this.services.htmlActions.execute(runId, document, action)
    this.serviceRun(runId)
    const resourceId = (data as { image?: { resourceId?: string } })?.image?.resourceId
    if (resourceId) {
      let resources = this.htmlResources.get(runId)
      if (!resources) { resources = new Set(); this.htmlResources.set(runId, resources) }
      resources.add(resourceId)
    }
    return this.observationImageResult({ kind: 'read', data })
  }
  deliverDocument(context: DocumentDeliveryToolContext, name: 'file.save' | 'document.export', input: unknown): Promise<ToolResult> {
    if (!this.services.deliveries) return Promise.resolve({ kind: 'error', code: 'service-unavailable', message: '文档保存与导出服务尚未就绪' })
    return executeDocumentDeliveryTool(this.services.deliveries, context, name, input)
  }
  completeTaskDelivery(context: TaskFinishDeliveryContext, input: unknown): Promise<ToolResult> {
    if (!this.services.deliveries) return Promise.resolve({ kind: 'error', code: 'service-unavailable', message: '文档保存与导出服务尚未就绪' })
    return executeTaskFinishDelivery(this.services.deliveries, context, input)
  }
  readSkill(runId: string, input: unknown): Promise<ToolResult> {
    if (!this.services.skills) return Promise.resolve({ kind: 'error', code: 'service-unavailable', message: '随附 Skill 尚未就绪' })
    return executeSkillRead(this.services.skills, input, runId)
  }
  async skillCatalog(runId: string, selection?: import('../../shared/workbench/taskCapabilities').TaskCapabilitySelection) {
    if (!this.services.skills) return []
    return this.services.skills.catalog(runId, selection)
  }
  listSkills(runId: string, input: unknown, selection?: import('../../shared/workbench/taskCapabilities').TaskCapabilitySelection): Promise<ToolResult> {
    if (!this.services.skills) return Promise.resolve({ kind: 'error', code: 'service-unavailable', message: 'Skill 服务尚未就绪' })
    return executeSkillList(this.services.skills, runId, input, selection)
  }
  private serviceUnavailable(message: string): ToolResult { return { kind: 'error', code: 'service-unavailable', message } }
  private recoveredWorkspaceImageScope(runId: string, snapshot: ImageJobSnapshot): string {
    const scope = this.workspaceImageScope(runId)
    if (snapshot.documentId !== scope || snapshot.runId !== runId && (snapshot.status !== 'ready' || snapshot.stopped))
      throw new Error('图片作业不属于当前任务工作空间的已完成成果')
    return scope
  }
  private async recoveredImageScope(runId: string, snapshot: ImageJobSnapshot): Promise<Pick<ImageJob, 'scope' | 'documentId' | 'epoch' | 'sourceDocumentId'>> {
    if (/^workspace:[a-f0-9]{64}$/.test(snapshot.documentId))
      return { scope: 'workspace', documentId: this.recoveredWorkspaceImageScope(runId, snapshot), epoch: '' }
    this.serviceRun(runId)
    if (snapshot.status !== 'ready' || snapshot.stopped)
      throw new Error('图片作业不属于当前已授权文档的已完成成果')
    let documentId = this.authority.ownsDocument(runId, snapshot.documentId) ? snapshot.documentId : undefined
    if (!documentId && this.services.matchesSavedDocument) for (const candidate of this.authority.documentIds?.(runId) ?? []) {
      if (this.authority.ownsDocument(runId, candidate) && await this.services.matchesSavedDocument(snapshot.documentId, candidate)) {
        documentId = candidate
        break
      }
    }
    if (!documentId) throw new Error('图片作业不属于当前已授权文档的已完成成果')
    const current = await this.registry.get(documentId).drain()
    this.authority.active(runId, documentId, current.epoch)
    return { scope: 'document', documentId, epoch: current.epoch, sourceDocumentId: snapshot.documentId }
  }
  private async readableJobRef(runId: string, input: Omit<HostJobRef, 'runId'>,
    options?: { nativeResume?: boolean; diagnostic?: boolean }): Promise<HostJobRef> {
    const run = this.builtInRun(runId)
    if ((input.kind === 'compute' || input.kind === 'delegation') && this.services.jobs && run.continuationReads.size) {
      try { await this.services.jobs.status({ runId, ...input }); return { runId, ...input } }
      catch (error) {
        if ((error as { code?: string }).code !== 'job-not-authorized') throw error
        for (const sourceRunId of run.continuationReads) {
          let view: HostJobView
          try { view = await this.services.jobs.status({ runId: sourceRunId, ...input }) }
          catch (cause) { if ((cause as { code?: string }).code === 'job-not-authorized') continue; throw cause }
          const snapshot = view.snapshot as { status: string; stopped: boolean; executionKind?: string; childRunId?: string }
          const nativeResume = options?.nativeResume && input.kind === 'delegation'
            && view.terminal && snapshot.executionKind === 'native'
          const diagnostic = options?.diagnostic && view.terminal
          if (!nativeResume && !diagnostic && (snapshot.status !== 'ready' || snapshot.stopped)) throw new Error('原作业不是可读取的已完成成果')
          this.builtInRun(runId)
          return { runId: sourceRunId, ...input }
        }
        throw error
      }
    }
    if (input.kind !== 'image' || !this.services.images) return { runId, ...input }
    const snapshot = await this.services.images.read(input.jobId)
    if (options?.diagnostic && run.continuationReads.has(snapshot.runId)) return { runId: snapshot.runId, ...input }
    if (snapshot.runId !== runId) await this.recoveredImageScope(runId, snapshot)
    // Only completed results admitted by the existing image reader can refer to
    // their durable producer. This does not grant that producer's cancel rights.
    return { runId: snapshot.runId, ...input }
  }
  async jobStatus(runId: string, input: Omit<HostJobRef, 'runId'> & { detail?: 'diagnostic' }): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.jobs) return this.serviceUnavailable('通用作业服务尚未配置')
    const view = await this.services.jobs.status(await this.readableJobRef(runId, { kind: input.kind, jobId: input.jobId },
      { diagnostic: input.detail === 'diagnostic' }))
    // The marker is produced only from this canonical explicit status parameter.
    // Normal model receipts never spread the owner's internal request ledger.
    const data = input.detail === 'diagnostic' ? { ...view, detail: 'diagnostic' as const } : this.jobResult(view)
    this.builtInRun(runId)
    return { kind: 'read', data }
  }
  /** Engine has verified this owner in workflowSources/taskLineage. Read only
   * original target metadata, including document-only continuations without a
   * workspace root; this does not expand model Job/file reads or writer grants. */
  async nativeTaskTargetReceipt(runId: string, jobId: string, expected: { runId: string; childRunId: string }) {
    this.builtInRun(runId)
    if (!this.services.jobs) throw new Error('通用作业服务尚未配置')
    const owner = { runId: expected.runId, kind: 'delegation' as const, jobId }
    const view = await this.services.jobs.status(owner), snapshot = view.snapshot as HostDelegationSnapshot
    this.builtInRun(runId)
    if (view.kind !== 'delegation' || !view.terminal || snapshot.status !== 'ready' || snapshot.stopped
      || snapshot.executionKind !== 'native' || snapshot.candidateComplete !== true
      || snapshot.jobId !== jobId || snapshot.runId !== owner.runId || snapshot.runId !== expected.runId
      || snapshot.childRunId !== expected.childRunId)
      throw new Error('原生产Job尚无可接收的正式目标回执')
    return snapshot.nativeTargets
  }
  async jobWait(runId: string, input: Omit<HostJobRef, 'runId'> & { milliseconds: number }, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.jobs) return this.serviceUnavailable('通用作业服务尚未配置')
    const owner = await this.readableJobRef(runId, input)
    const waited = await this.services.jobs.wait({ ...input, ...owner, callerRunId: runId, signal })
    const data = this.jobResult(waited)
    this.builtInRun(runId)
    if (data.kind !== 'compute' || !data.terminal) return { kind: 'read', data }
    let output: unknown
    const after = (waited.snapshot as ComputeJobSnapshot).programOutputAfter ?? 0
    try { output = shortJobOutput(await this.services.jobs.logs({ ...owner, after, limit: 33 }), input.jobId, after) }
    catch { output = { complete: false, unavailable: true, source: { tool: 'job.logs', input: { job: input.jobId, after: 0 } } } }
    this.builtInRun(runId)
    return { kind: 'read', data: { ...data, output } }
  }
  async jobLogs(runId: string, input: Omit<HostJobRef, 'runId'> & { after?: number; limit?: number }): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.jobs) return this.serviceUnavailable('通用作业服务尚未配置')
    const data = await this.services.jobs.logs({ ...input, ...await this.readableJobRef(runId, input) })
    this.builtInRun(runId)
    return { kind: 'read', data }
  }
  async jobCancel(runId: string, input: Omit<HostJobRef, 'runId'>): Promise<ToolResult> {
    this.builtInRun(runId) // Cancellation controls this run's own job; it is not a document write grant.
    const owner = await this.readableJobRef(runId, input)
    if (owner.runId !== runId) throw Object.assign(new Error('当前任务只能读取其他任务的作业（包括只读和接续访问），不能取消；取消须由原所属任务发起'), { code: 'job-not-authorized' })
    return this.services.jobs ? { kind: 'read', data: this.jobResult(await this.services.jobs.cancel({ runId, ...input })) }
      : this.serviceUnavailable('通用作业服务尚未配置')
  }
  private computeArtifacts(snapshot: ComputeJobSnapshot) {
    return snapshot.artifacts.map(artifact => ({ ...artifact, source: computeArtifactSource(snapshot.jobId, artifact.name) }))
  }
  private delegationArtifacts(snapshot: HostDelegationSnapshot) {
    return snapshot.artifacts.map(artifact => ({ ...artifact, source: delegationArtifactSource(snapshot.jobId, artifact.name),
      read: { job: snapshot.jobId, name: artifact.name, version: artifact.digest } }))
  }
  private imageSources(snapshot: ImageJobSnapshot) {
    return snapshot.resources.map(resource => ({ ...resource, source: this.standaloneReference(snapshot.jobId, resource.resourceId),
      htmlSource: `cw-result:${encodeURIComponent(this.standaloneReference(snapshot.jobId, resource.resourceId))}`,
      resource: this.standaloneReference(snapshot.jobId, resource.resourceId) }))
  }
  private jobResult(view: HostJobView): HostJobView {
    if (view.kind === 'compute') {
      const snapshot = view.snapshot as ComputeJobSnapshot
      return { ...view, snapshot: projectModelJobSnapshot({ ...snapshot, artifacts: this.computeArtifacts(snapshot) }) }
    }
    if (view.kind === 'image') {
      const snapshot = view.snapshot as ImageJobSnapshot
      return { ...view, snapshot: projectModelJobSnapshot({ ...snapshot, resources: this.imageSources(snapshot) }) }
    }
    if (view.kind === 'delegation') {
      const snapshot = view.snapshot as HostDelegationSnapshot
      return { ...view, snapshot: projectModelJobSnapshot({ ...snapshot, artifacts: this.delegationArtifacts(snapshot) },
        { includeTaskContext: false }) }
    }
    return view
  }
  async runCompute(runId: string, operationId: string, input: ComputeRunInput): Promise<ToolResult> {
    const run = this.writableRun(runId)
    if (!this.services.compute) return this.serviceUnavailable('内置 Python 计算服务未配置')
    const { sources = [], script, project: explicitProject, projectSources = [], ...request } = input
    // Bind before asynchronous workspace reads. A project script must never fall back to a namesake on disk.
    const project = explicitProject ?? (projectSources.length ? await this.authority.currentComputeProject?.(runId) : undefined)
    if (projectSources.length && !project) return this.serviceUnavailable('当前宿主无法绑定计算所需的工程。')
    const availability = await this.services.compute.availability?.()
    if (availability && !availability.available) return this.serviceUnavailable(availability.reason ?? '受限计算后端尚未配置')
    if (!operationId || operationId.length > 512) throw new Error('计算操作身份无效')
    const jobId = `compute-${documentDigest([runId, operationId])}`
    const paths = script && !project ? [script, ...sources] : sources
    if (paths.length && !this.services.computeInputs) return this.serviceUnavailable('计算输入文件读取尚未接入')
    const inputs = [...((paths.length ? await this.services.computeInputs!.freeze(runId, paths, jobId) : request.inputs) ?? [])]
    const members: ComputeProgramMember[] = []
    let scriptBytes: Uint8Array | undefined
    if (project) {
      // One authorized current revision supplies both the program and all its workbook inputs.
      const resolved = await this.authority.resolveComputeProject?.(runId, project)
      if (resolved?.target.kind !== 'document' || resolved.model.kind !== 'course-v10')
        throw new Error('使用工程内工具需要本次任务的整件可编辑工程句柄。')
      const { project: course, resources } = resolved.model
      const asset = (path: string) => {
        const item = Object.values(course.assets).find(value => value.path === path)
        const bytes = item && resources.assets[item.id]
        if (!item || !bytes) throw new Error(`工程内找不到素材 ${path}，请用 project.list 查看当前路径。`)
        return { name: item.filename || path.split('/').at(-1)!, bytes }
      }
      if (script) {
        if (!isProjectPythonScript(script)) throw new Error('工程脚本路径应为 tools/ 下的 .py 文件。')
        scriptBytes = asset(script).bytes
      }
      const pages = new Set<(typeof inputs)[number]>()
      for (const path of projectSources) {
        const original = path.includes('.program/')
        const member = original || path === 'entry.html' || path.endsWith('.content.html') ? resolved.member(path) : undefined
        if (member?.instanceId) members.push({ projectId: course.id, instanceId: member.instanceId, name: member.name })
        if (member && !original) pages.add(member)
        inputs.push(member ?? asset(path))
      }
      // An original named entry.html keeps its relative path. Disambiguate
      // only colliding current pages, without changing argument order.
      if (pages.size) {
        const occupied = new Set(inputs.filter(file => !pages.has(file)).map(file => file.name.toLowerCase()))
        const roots = new Set(inputs.map(file => file.name.split('/')[0]!.toLowerCase()))
        let folder = 'current'
        for (let i = 2; roots.has(folder); i++) folder = 'current-' + i
        for (const page of pages) if (occupied.has(page.name.toLowerCase())) page.name = folder + '/' + page.name
      }
    } else if (script) {
      const file = inputs.shift()
      if (!file || !/\.py$/i.test(file.name) || file.name.includes('/')) throw new Error('script 需要一个已授权的 Python 文件。')
      scriptBytes = file.bytes
    }
    if (scriptBytes) {
      request.code = new TextDecoder('utf-8', { fatal: true }).decode(scriptBytes)
      if (!request.code.trim()) throw new Error('脚本没有可运行的内容。')
      request.dependencies ??= scriptDependencies(request.code)
    }
    this.writableRun(runId)
    if (!paths.length && !project) this.services.office?.captureInputs?.(runId, jobId)
    const pending = this.services.compute.start({ ...structuredClone(request), ...(inputs.length ? { inputs } : {}),
      ...(request.dependencies?.length ? { scope: run.grant.fileAccess?.workspaceRoot ?? runId } : {}), runId, jobId }, members)
    run.pendingCompute.add(pending)
    try {
      const snapshot = await pending
      run.computeJobs.add(jobId)
      if (run.stopped) {
        const stopped = await this.services.compute.cancel(runId, jobId)
        return { kind: 'read', data: { job: jobId, status: stopped.status, stopped: true, outputNames: stopped.outputNames,
          artifacts: stopped.artifacts, reason: stopped.reason ?? '任务已停止；成果不自动应用' } }
      }
      return { kind: 'read', data: { job: jobId, status: snapshot.status, stopped: snapshot.stopped,
        outputNames: snapshot.outputNames, artifacts: this.computeArtifacts(snapshot), ...(snapshot.reason ? { reason: snapshot.reason } : {}),
        ...(snapshot.outputDiagnostics ? { outputDiagnostics: snapshot.outputDiagnostics } : {}),
        ...(snapshot.locations ? { locations: snapshot.locations } : {}), ...(snapshot.inputs ? { inputs: snapshot.inputs } : {}) } }
    } finally { run.pendingCompute.delete(pending) }
  }
  async computeBasis(runId: string, jobId: string, member: ComputeProgramMember) {
    const ref = await this.readableJobRef(runId, { kind: 'compute', jobId })
    const basis = await this.services.compute?.readProgramInput?.(ref.runId, jobId, member)
    this.builtInRun(runId)
    return basis
  }
  async readComputeArtifact(runId: string, jobId: string, name: string): Promise<{ artifact: ComputeArtifact; bytes: Uint8Array }> {
    this.builtInRun(runId)
    if (!this.services.compute) throw new Error('受限计算后端未配置')
    const ref = await this.readableJobRef(runId, { kind: 'compute', jobId })
    const artifact = await this.services.compute.readArtifact(ref.runId, jobId, name)
    this.builtInRun(runId)
    return artifact
  }
  async runDelegate(runId: string, operationId: string, input: DelegationRunInput): Promise<ToolResult> {
    const run = this.writableRun(runId)
    if (!this.services.delegation) return this.serviceUnavailable('有限委派服务尚未配置')
    const available = await this.services.delegation.availability()
    if (!available.ready) return { kind: 'error', code: 'delegation-blocked', message: available.reason }
    const permission = run.grant.fileAccess?.permission
    if (permission !== 'workspace' && permission !== 'full')
      return { kind: 'error', code: 'delegation-blocked', message: '修改前询问权限尚无外部委派逐项确认通道' }
    const workspaceRoot = run.grant.fileAccess?.workspaceRoot
    if (!workspaceRoot) return { kind: 'error', code: 'delegation-blocked', message: '本次任务没有冻结的工作空间根目录' }
    if (!operationId || operationId.length > 512) throw new Error('委派操作身份无效')
    const jobId = `delegate-${documentDigest([runId, operationId])}`
    const pending = this.services.delegation.startManaged({ ...structuredClone(input), runId, jobId,
      taskId: operationId, workspaceRoot, permission,
      ...(this.services.taskInputs ? { prepareSources: this.taskSourcePreparation({ runId, jobId }, input.materials ?? [], input.sourceVersion) } : {}) })
    run.pendingDelegation.add(pending)
    try {
      const snapshot = await pending
      run.delegationJobs.add(jobId)
      if (run.stopped) {
        const stopped = await this.services.delegation.cancel(runId, jobId)
        return { kind: 'read', data: { job: jobId, status: stopped.status, stopped: true,
          reason: stopped.reason ?? '父任务已停止；委派成果不自动应用' } }
      }
      return { kind: 'read', data: { job: jobId, status: snapshot.status, stopped: snapshot.stopped,
        artifacts: this.delegationArtifacts(snapshot), ...(snapshot.reason ? { reason: snapshot.reason } : {}) } }
    } finally { run.pendingDelegation.delete(pending) }
  }
  private delegationIdentity(runId: string, operationId: string) {
    if (!operationId || operationId.length > 512) throw new Error('任务操作身份无效')
    return { runId, jobId: `delegate-${documentDigest([runId, operationId])}`, taskId: operationId }
  }
  /** Workflow cleanup uses the same operation identity, including while source capture is pending. */
  async cancelTaskOperation(runId: string, operationId: string): Promise<void> {
    const identity = this.delegationIdentity(runId, operationId)
    if (!this.services.delegation?.cancelPending) throw new Error('委派操作取消尚未接入')
    await this.services.delegation.cancelPending(runId, identity.jobId)
  }
  private taskSourcePreparation({ runId, jobId }: { runId: string; jobId?: string }, sources: readonly string[], sourceVersion?: 'current' | 'disk', target?: DelegationTarget,
    resumeContext?: unknown, readonlySelection = false, hostTaskTargets?: readonly unknown[]) {
    const targetContexts = hostTaskTargets === undefined ? undefined : hostTaskTargetContexts(target, hostTaskTargets)
    return async (signal: AbortSignal): Promise<readonly PreparedTaskSource[]> => {
      signal.throwIfAborted(); this.builtInRun(runId)
      const paths = sources.filter(source => !resolveJobArtifactSource(source))
      if (paths.length && !this.services.taskInputs) throw new Error('任务输入读取服务尚未接入')
      const frozen = paths.length ? [...await this.services.taskInputs!.freeze(runId, paths, { signal, sourceVersion, jobId })] : []
      const groups = new Map<string, { kind: 'compute' | 'delegation'; job: string; names: Set<string> }>()
      for (const source of sources) {
        const reference = resolveJobArtifactSource(source)
        if (!reference) continue
        const key = `${reference.kind}:${reference.job}`, group = groups.get(key)
        if (group) group.names.add(reference.name)
        else groups.set(key, { ...reference, names: new Set([reference.name]) })
      }
      for (const group of groups.values()) {
        signal.throwIfAborted(); this.builtInRun(runId)
        if (!this.services.jobs) throw new Error('成果文件组状态读取尚未配置')
        const ref = await this.readableJobRef(runId, { kind: group.kind, jobId: group.job })
        const view = await this.services.jobs.status(ref)
        const snapshot = view.snapshot as ComputeJobSnapshot | HostDelegationSnapshot
        if (snapshot.status !== 'ready' || snapshot.stopped) throw new Error('成果文件组尚未完成或已停止')
        if ([...group.names].some(name => !snapshot.artifacts.some(artifact => artifact.name === name)))
          throw new Error('任务输入未在原作业封存文件组中声明')
        // A sealed entry keeps its full dependency group and original relative paths.
        // Distinct job roots also prevent two ordinary report.md outputs from colliding.
        // Mechanical snapshot Jobs already retain the complete candidate closure.
        // A clean reviewer receives its explicitly selected evidence, while normal
        // executable artifact entries still carry their whole dependency group.
        const artifacts = readonlySelection && 'executionKind' in snapshot && snapshot.executionKind === 'snapshot'
          ? snapshot.artifacts.filter(artifact => group.names.has(artifact.name)) : snapshot.artifacts
        for (const artifact of artifacts) {
          signal.throwIfAborted(); this.builtInRun(runId)
          const result = group.kind === 'delegation'
            ? await this.services.delegation!.readArtifact(ref.runId, ref.jobId, artifact.name)
            : await this.services.compute!.readArtifact(ref.runId, ref.jobId, artifact.name)
          signal.throwIfAborted(); this.builtInRun(runId)
          const declared = artifact as typeof artifact & { moduleBindings?: SealedTaskModuleBindings }
          const returned = result.artifact as typeof result.artifact & { moduleBindings?: SealedTaskModuleBindings }
          if (returned.name !== artifact.name || returned.digest !== artifact.digest || returned.byteLength !== artifact.byteLength
            || documentDigest(returned.moduleBindings) !== documentDigest(declared.moduleBindings))
            throw new TaskSourceBindingError('来源读取与原Job封存清单的名称、版本或模块绑定不一致')
          const bindings = validateSealedTaskModuleBindings(returned.moduleBindings, snapshot.artifacts)
          frozen.push({ source: group.kind === 'delegation' ? delegationArtifactSource(ref.jobId, artifact.name)
            : computeArtifactSource(ref.jobId, artifact.name), name: `jobs/${ref.jobId}/${artifact.name}`,
          mimeType: fileResourceMime(artifact.name), version: result.artifact.digest, bytes: new Uint8Array(result.bytes),
          ...(bindings ? { moduleBindings: Object.fromEntries(Object.entries(bindings).map(([specifier, bound]) => [specifier, {
            source: group.kind === 'delegation' ? delegationArtifactSource(ref.jobId, bound.name) : computeArtifactSource(ref.jobId, bound.name),
            version: bound.digest,
          }])) } : {}) })
        }
      }
      signal.throwIfAborted(); this.builtInRun(runId)
      if (jobId && !sources.length && !target) this.services.office?.captureInputs?.(runId, jobId)
      if (target?.paths?.length) {
        const inputs = [...frozen]
        for (const [index, path] of [...new Set([target.path, ...target.paths])].entries()) {
          signal.throwIfAborted(); this.builtInRun(runId)
          if (!this.authority.prepareTaskTargetInputs) throw new Error('页面分组的冻结来源服务尚未接通')
          const original = targetContexts?.get(path)
          const prepared = await this.authority.prepareTaskTargetInputs(runId, original ? undefined : { project: target.project, path }, original, inputs)
          inputs.push(...prepared.sources)
          const context = original ? logicalTaskTargetContext(prepared.context, original) : prepared.context
          const text = JSON.stringify(context)
          const occupied = new Set(inputs.map(source => source.name))
          let name = `__task_target_context-${index + 1}.json`, serial = 1
          while (occupied.has(name)) name = `__task_target_context-${index + 1}-${serial++}.json`
          inputs.push({ source: `task-target:${runId}:${index}`, name, mimeType: 'application/json',
            bytes: new TextEncoder().encode(text), version: documentDigest(context),
            modelRepresentation: { mimeType: 'application/json', text } })
        }
        signal.throwIfAborted(); this.builtInRun(runId)
        return inputs
      }
      const original = target && targetContexts?.get(target.path)
      const prepared = original ? this.authority.prepareTaskTargetInputs
        ? await this.authority.prepareTaskTargetInputs(runId, undefined, original, frozen)
        : (() => { throw new Error('原宿主页面身份的冻结来源服务尚未接通') })()
        : resumeContext === null && !target ? { context: null, sources: [] }
        : (target || resumeContext) && this.authority.prepareTaskTargetInputs ? await this.authority.prepareTaskTargetInputs(runId, target, resumeContext, frozen)
          : { context: await this.authority.taskTargetContext?.(runId, target, resumeContext), sources: [] }
      signal.throwIfAborted(); this.builtInRun(runId)
      const context = original ? logicalTaskTargetContext(prepared.context, original) : prepared.context
      const inputs = [...frozen, ...prepared.sources]
      if (context === undefined || context === null) return inputs
      const text = JSON.stringify(context)
      const usedNames = new Set(inputs.map(source => source.name))
      let name = '__task_target_context.json', serial = 1
      while (usedNames.has(name)) name = `__task_target_context-${serial++}.json`
      return [...inputs, { source: `task-target:${runId}`, name, mimeType: 'application/json', bytes: new TextEncoder().encode(text),
        version: documentDigest(context), modelRepresentation: { mimeType: 'application/json', text } }]
    }
  }
  /** Internal caller still uses the same readable Job owner and original byte/digest checks. */
  prepareFrozenReviewSources(runId: string, sources: readonly string[], signal: AbortSignal): Promise<readonly PreparedTaskSource[]> {
    this.builtInRun(runId)
    if (!sources.length || sources.some(source => resolveJobArtifactSource(source)?.kind !== 'delegation'))
      throw new Error('冻结检查只能读取原候选Job已声明的来源')
    return this.taskSourcePreparation({ runId }, sources, undefined, undefined, null, true)(signal)
  }
  /** Host-only Workflow entry; no model tool accepts frozen runtime authority. */
  async runFrozenReview(runId: string, operationId: string, request: Pick<ReadonlyDelegationIntent, 'goal' | 'sources'>,
    frozenReview: FrozenReviewGrant): Promise<ToolResult> {
    const run = this.builtInRun(runId)
    if (run.grant.frozenReview || !request.goal.trim() || !frozenReview.candidateId || !frozenReview.sourceJob || !frozenReview.scopes.length
      || request.sources.some(source => { const ref = resolveJobArtifactSource(source); return ref?.kind !== 'delegation' || ref.job !== frozenReview.sourceJob }))
      throw new Error('冻结检查需要原候选同一Job来源及当前宿主签发的独立范围')
    if (!this.services.delegation?.startNative) return this.serviceUnavailable('冻结交互检查尚未接入原生执行引擎')
    return this.startTaskJob(runId, this.services.delegation.startNative({ ...this.delegationIdentity(runId, operationId),
      permission: 'read-only', intent: { goal: request.goal, sources: [...request.sources], delivery: 'text', role: 'checker' },
      frozenReview, prepareSources: signal => request.sources.length ? this.prepareFrozenReviewSources(runId, request.sources, signal) : Promise.resolve([]) }))
  }
  async prepareLocalRun(runId: string, operationId: string, intent: LocalToolRunIntent): Promise<LocalToolRunPreview> {
    this.writableRun(runId)
    if (!this.services.delegation?.prepareLocal) throw new Error('本地工具执行服务尚未接入')
    if (intent.sources?.some(source => !resolveJobArtifactSource(source)) && !this.services.taskInputs) throw new Error('任务输入读取服务尚未接入')
    const job = this.delegationIdentity(runId, operationId)
    return this.services.delegation.prepareLocal({ ...job, intent,
      prepareSources: this.taskSourcePreparation(job, intent.sources ?? [], intent.sourceVersion) })
  }
  async authorizeLocalRun(runId: string, operationId: string, intent: LocalToolRunIntent): Promise<void> {
    this.writableRun(runId)
    if (!this.services.delegation?.authorizeLocal) throw new Error('本地工具逐项批准服务尚未接入')
    await this.services.delegation.authorizeLocal({ ...this.delegationIdentity(runId, operationId), intent })
    this.writableRun(runId)
  }
  async runLocalTool(runId: string, operationId: string, intent: LocalToolRunIntent): Promise<ToolResult> {
    this.writableRun(runId)
    if (!this.services.delegation?.startLocal) return this.serviceUnavailable('本地工具执行服务尚未接入')
    return this.startTaskJob(runId, this.services.delegation.startLocal({ ...this.delegationIdentity(runId, operationId), intent }))
  }
  async runReadonlyDelegate(runId: string, operationId: string, intent: ReadonlyDelegationIntent): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.delegation?.startReadonly) return this.serviceUnavailable('只读子任务服务尚未接入')
    if (intent.sources.some(source => !resolveJobArtifactSource(source)) && !this.services.taskInputs) return this.serviceUnavailable('任务输入读取服务尚未接入')
    const job = this.delegationIdentity(runId, operationId)
    return this.startTaskJob(runId, this.services.delegation.startReadonly({ ...job, intent,
      prepareSources: this.taskSourcePreparation(job, intent.sources, intent.sourceVersion, undefined, null, true) }))
  }
  private nativePermission(runId: string, operationId: string): 'workspace' | 'full' {
    const run = this.writableRun(runId)
    if (run.grant.fileAccess?.permission === 'ask' && this.approvedPaths.get(operationId)?.runId !== runId)
      throw new Error('原生子任务的本次候选写入尚未得到批准')
    return run.grant.fileAccess?.permission === 'full' ? 'full' : 'workspace'
  }
  async runAcpDelegate(runId: string, operationId: string, intent: AcpDelegationIntent): Promise<ToolResult> {
    const permission = this.nativePermission(runId, operationId)
    if (!this.services.delegation?.startAcp) return this.serviceUnavailable('ACP worker 尚未接入原作业服务')
    const availability = await this.services.delegation.acpAvailability?.(intent.executor)
    if (availability && !availability.ready) return { kind: 'error', code: 'delegation-blocked', message: availability.reason }
    this.writableRun(runId)
    const job = this.delegationIdentity(runId, operationId)
    return this.startTaskJob(runId, this.services.delegation.startAcp({ ...job, permission, intent,
      prepareSources: this.taskSourcePreparation(job, intent.sources ?? [], intent.sourceVersion, undefined, null) }))
  }
  /** Trusted Workflow preparation only; it seals already captured bytes without exposing another model tool. */
  async sealWorkflowSources(runId: string, operationId: string, sources: readonly PreparedTaskSource[]): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.delegation?.startSnapshot) return this.serviceUnavailable('Workflow 候选封存尚未接入原作业服务')
    return this.startTaskJob(runId, this.services.delegation.startSnapshot({ ...this.delegationIdentity(runId, operationId), sources }))
  }
  private nativeTaskSourcePreparation(job: { runId: string; jobId: string }, intent: NativeDelegationIntent, resumeContext?: unknown,
    hostTaskTargets?: readonly unknown[]) {
    // Only an explicit HTML input selects a generated original. Never interpret a
    // failed image read as a disk path or expand it to the rest of the image job.
    const images = new Map<string, string>()
    if (intent.outputs?.some(name => /\.html?$/i.test(name))) for (const source of intent.sources ?? []) {
      const image = this.parseStandaloneImageReference(source)
      if (image && !resolveJobArtifactSource(source)) images.set(source, image.resourceId.slice('image_'.length))
    }
    const sources = (intent.sources ?? []).filter(source => !images.has(source))
    if (!this.services.taskInputs && sources.some(source => !resolveJobArtifactSource(source))) return
    const prepare = this.taskSourcePreparation(job, sources, intent.sourceVersion, intent.target, resumeContext, false, hostTaskTargets)
    if (!images.size) return prepare
    return async (signal: AbortSignal): Promise<readonly PreparedTaskSource[]> => {
      const frozen = [...await prepare(signal)]
      const occupied = new Set(frozen.map(file => file.name.split('/')[0]!.toLowerCase()))
      let directory = 'assets', index = 0
      for (let n = 2; occupied.has(directory); n++) directory = 'assets-' + n
      for (const [source, version] of images) {
        signal.throwIfAborted()
        const file = await this.readGeneratedImageReference(job.runId, source)
        signal.throwIfAborted()
        const format = file && /^image\/(jpeg|png|webp)$/.exec(file.mimeType)?.[1]
        if (!file || !format) throw new Error(`第 ${index + 1} 张网页配图不可用，请检查上游图片结果。`)
        const name = `${directory}/image-${++index}.${format === 'jpeg' ? 'jpg' : format}`
        frozen.push({ source, name, version, mimeType: file.mimeType, bytes: file.bytes })
      }
      return frozen
    }
  }
  async runNativeDelegate(runId: string, operationId: string, intent: NativeDelegationIntent, hostTaskTargets?: readonly unknown[]): Promise<ToolResult> {
    if (hostTaskTargets !== undefined) {
      if (intent.delivery !== 'document') throw new ToolError('invalid-host-task-targets', '宿主页面身份只可用于正式页面委派')
      hostTaskTargetContexts(intent.target, hostTaskTargets)
    }
    const permission = this.nativePermission(runId, operationId)
    if (!this.services.delegation?.startNative) return this.serviceUnavailable('原生子任务尚未接入现有执行引擎')
    const job = this.delegationIdentity(runId, operationId)
    const prepareSources = this.nativeTaskSourcePreparation(job, intent, undefined, hostTaskTargets)
    if (!prepareSources) return this.serviceUnavailable('任务输入读取服务尚未接入')
    const documentGrant = intent.delivery === 'document'
      ? await this.authority.prepareNativeDocument?.(runId, intent.target, hostTaskTargets) : undefined
    if (intent.delivery === 'document' && !documentGrant) return this.serviceUnavailable('正式页面委派尚未接通')
    this.writableRun(runId)
    return this.startTaskJob(runId, this.services.delegation.startNative({ ...job,
      permission, intent, ...(documentGrant ? { documentGrant } : {}), prepareSources }))
  }
  async delegationModels(runId: string): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.delegation?.models) return this.serviceUnavailable('子模型配置发现尚未接通；可沿用父任务已冻结模型')
    const data = await this.services.delegation.models(runId)
    this.builtInRun(runId)
    return { kind: 'read', data }
  }
  async resumeNativeDelegate(runId: string, operationId: string, input: NativeDelegationResumeIntent): Promise<ToolResult> {
    const permission = this.nativePermission(runId, operationId)
    if (!this.services.delegation?.resumeNative) return this.serviceUnavailable('原生子任务续接尚未接入')
    const source = await this.readableJobRef(runId, { kind: 'delegation', jobId: input.job }, { nativeResume: true })
    const sourceView = await this.services.jobs!.status(source)
    const previous = sourceView.snapshot as HostDelegationSnapshot
    const { job: _job, ...requested } = input
    // Omission continues the original destination. Re-resolve its identity and region
    // through the current target owner rather than preparing the editor's new focus.
    const originalTargets = !requested.target ? previous.nativeTargets?.contexts : undefined
    const inheritedTarget = originalTargets?.length ? previous.target
      : source.runId === runId && previous.targetContext === undefined ? previous.target : undefined
    const intent = { ...requested, ...(!requested.target && inheritedTarget ? { target: inheritedTarget } : {}) }
    const resumeContext = !requested.target && !inheritedTarget
      ? taskTargetDeclaration(previous.targetContext) ? previous.targetContext : null : undefined
    const job = this.delegationIdentity(runId, operationId)
    const prepareSources = this.nativeTaskSourcePreparation(job, intent, resumeContext, originalTargets)
    if (!prepareSources) return this.serviceUnavailable('任务输入读取服务尚未接入')
    const documentGrant = intent.delivery === 'document'
      ? await this.authority.prepareNativeDocument?.(runId, intent.target!, originalTargets) : undefined
    if (intent.delivery === 'document' && !documentGrant) return this.serviceUnavailable('正式页面委派尚未接通')
    this.writableRun(runId)
    return this.startTaskJob(runId, this.services.delegation.resumeNative({ ...job,
      permission, ...(documentGrant ? { documentGrant } : {}),
      sourceRunId: source.runId, sourceJobId: source.jobId, intent, prepareSources }))
  }
  async messageNativeDelegate(runId: string, operationId: string, input: NativeDelegationMessageIntent): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!operationId || operationId.length > 512) throw new Error('协作消息操作身份无效')
    if (!this.services.delegation?.message) return this.serviceUnavailable('原生子任务定向消息尚未接入')
    const data = await this.services.delegation.message(runId, input.job, operationId, input.text)
    return { kind: 'read', data }
  }
  private async startTaskJob(runId: string, pending: Promise<HostDelegationSnapshot>): Promise<ToolResult> {
    const run = this.builtInRun(runId)
    run.pendingDelegation.add(pending)
    try {
      const snapshot = await pending
      run.delegationJobs.add(snapshot.jobId)
      const result = run.stopped ? await this.services.delegation!.cancel(runId, snapshot.jobId) : snapshot
      return { kind: 'read', data: projectModelJobSnapshot({ ...result, job: result.jobId, artifacts: this.delegationArtifacts(result) }) }
    } finally { run.pendingDelegation.delete(pending) }
  }
  async readDelegationArtifact(runId: string, jobId: string, name: string) {
    this.builtInRun(runId)
    if (!this.services.delegation) throw new Error('任务成果读取尚未配置')
    const ref = await this.readableJobRef(runId, { kind: 'delegation', jobId })
    const result = await this.services.delegation.readArtifact(ref.runId, jobId, name)
    this.builtInRun(runId)
    return result
  }
  /** Only sealed result identities enter here; normal paths retain the FileService authority. */
  async readArtifactGroup(runId: string, source: string): Promise<ComponentProjectFileInput | null> {
    const selected = resolveJobArtifactSource(source)
    if (!selected) return null
    this.builtInRun(runId)
    if (!this.services.jobs) throw new Error('成果文件组状态读取尚未配置')
    const ref = await this.readableJobRef(runId, { kind: selected.kind, jobId: selected.job })
    const view = await this.services.jobs.status(ref)
    const snapshot = view.snapshot as ComputeJobSnapshot | HostDelegationSnapshot
    if (snapshot.status !== 'ready' || snapshot.stopped) throw new Error('成果文件组尚未完成或已停止')
    if (!snapshot.artifacts.some(file => file.name === selected.name)) throw new Error('成果入口未在封存文件组中声明')
    const files: { name: string; bytes: Uint8Array }[] = []
    for (const artifact of snapshot.artifacts) {
      const result = selected.kind === 'delegation'
        ? await this.services.delegation!.readArtifact(ref.runId, ref.jobId, artifact.name)
        : await this.services.compute!.readArtifact(ref.runId, ref.jobId, artifact.name)
      this.builtInRun(runId)
      files.push({ name: artifact.name, bytes: result.bytes })
    }
    return artifactGroupInput(selected.name, files, selected.kind === 'delegation'
      ? { targetContext: (snapshot as HostDelegationSnapshot).targetContext } : undefined)
  }
  async readDelegation(runId: string, input: DelegationReadInput): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.delegation) return this.serviceUnavailable('有限委派服务尚未配置')
    const { artifact, bytes, candidateComplete, childRunId } = await this.readDelegationArtifact(runId, input.job, input.name)
    if (input.version && input.version !== artifact.digest) throw new Error('委派成果版本已变化')
    let content: string
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { return { kind: 'read', data: { status: 'binary', job: input.job, artifact } } }
    if (content.includes('\0')) return { kind: 'read', data: { status: 'binary', job: input.job, artifact } }
    const offset = input.offset ?? 0, limit = input.limit ?? 20_000
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20_000)
      throw new Error('委派成果分页无效')
    if (offset > content.length) throw new Error('委派成果读取位置超过末尾')
    const text = content.slice(offset, offset + limit)
    return { kind: 'read', data: { status: 'read', job: input.job, name: artifact.name,
      version: artifact.digest, byteLength: artifact.byteLength, verifiedBytes: true, offset, text,
      ...(candidateComplete !== undefined ? { candidateComplete } : {}), ...(childRunId ? { childRunId } : {}),
      ...(offset + limit < content.length ? { nextOffset: offset + limit } : {}),
      source: delegationArtifactSource(input.job, artifact.name), trust: 'delegated-candidate-untrusted' } }
  }
  /** Byte port for the file owner. A model never receives the generated bytes. */
  async readStandaloneImage(runId: string, jobId: string, resourceId: string): Promise<HostImageInput> {
    const scope = this.workspaceImageScope(runId)
    if (!this.services.images?.readReadyResourceFromJob) throw new Error('独立图片资源读取服务尚未配置')
    const snapshot = await this.services.images.read(jobId)
    if (snapshot.documentId !== scope) throw new Error('图片作业不属于当前任务工作空间')
    return this.services.images.readReadyResourceFromJob({ jobId, sourceRunId: snapshot.runId, sourceDocumentId: scope, resourceId })
  }
  async webSearch(runId: string, input: { query: string; limit?: number; cursor?: string }, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    return this.services.web ? { kind: 'read', data: await this.services.web.search({ runId, ...input, signal }) }
      : this.serviceUnavailable('联网搜索服务尚未配置')
  }
  async webOpen(runId: string, input: { url?: string; sourceId?: string; version?: string; offset?: number; limit?: number }, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    return this.services.web ? { kind: 'read', data: await this.services.web.open({ runId, ...input, signal }) }
      : this.serviceUnavailable('网页读取服务尚未配置')
  }
  async mcpDiscover(runId: string, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    return this.services.mcp ? { kind: 'read', data: await this.services.mcp.discover(runId, signal) }
      : this.serviceUnavailable('外部 MCP 服务尚未配置')
  }
  async mcpInvoke(runId: string, operationId: string, name: string, args: Record<string, unknown>, snapshotId?: string, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    if (!this.services.mcp) return this.serviceUnavailable('外部 MCP 服务尚未配置')
    const data = await this.services.mcp.invoke({ runId, operationId, name, arguments: args, ...(snapshotId ? { snapshotId } : {}), signal })
    this.builtInRun(runId)
    return { kind: 'read', data: this.mcpResultSources(data) }
  }
  /** Normal replies and uncertain-call lookup expose the same owner-issued sources without granting resource access. */
  private mcpResultSources(data: unknown): unknown {
    if (!data || typeof data !== 'object') return data
    const source = (item: unknown): unknown => item && typeof item === 'object' && 'resourceId' in item
      && typeof item.resourceId === 'string' && 'mimeType' in item && typeof item.mimeType === 'string' && /^(?:image|audio|video)\//.test(item.mimeType)
      ? { ...item, source: `mcp:${item.resourceId}` } : item
    const result = data as { content?: unknown[]; downloads?: unknown[] }
    return { ...data, ...(Array.isArray(result.content) ? { content: result.content.map(source) } : {}),
      ...(Array.isArray(result.downloads) ? { downloads: result.downloads.map(source) } : {}) }
  }
  async readMcpResource(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    this.builtInRun(runId)
    if (!this.services.mcp) throw new Error('外部 MCP 服务尚未配置')
    return this.services.mcp.readResource(runId, resourceId)
  }
  async lookupMcp(runId: string, operationId: string): Promise<unknown | null> {
    return this.mcpResultSources(await this.services.mcp?.lookup(runId, operationId) ?? null)
  }
  mediaDiscover(runId: string): ToolResult {
    this.builtInRun(runId)
    return this.services.media ? { kind: 'read', data: this.services.media.discover(runId) }
      : this.serviceUnavailable('媒体生成服务尚未配置')
  }
  async mediaStart(runId: string, input: { kind: 'speech' | 'video' | 'music'; prompt: string; durationSeconds?: number; language?: string;
    voice?: string; format?: 'mp3' | 'wav'; engine?: 'local' | 'remote'; instructions?: string; speed?: number;
    referenceResources?: readonly string[] }, signal?: AbortSignal): Promise<ToolResult> {
    this.writableRun(runId)
    return this.services.media ? { kind: 'read', data: await this.services.media.start(runId, input, { signal }) }
      : this.serviceUnavailable('媒体生成服务尚未配置')
  }
  /** Only workspace-owned results are discoverable. The normal readers still check scope and bytes on use. */
  private async searchWorkspaceImages(runId: string, { query, limit = 5, page = 1 }: { query?: string; limit?: number; page?: number }): Promise<ToolResult> {
    const scope = this.workspaceImageScope(runId), images = this.services.images
    if (!images?.listWorkspaceResources || !images.list) return this.serviceUnavailable('工作空间图片目录尚未配置')
    const [stored, jobs] = await Promise.all([images.listWorkspaceResources(scope), images.list('completed')])
    this.builtInRun(runId)
    const labels = { agent: '原生 Agent', generate: '生成', edit: '编辑', search: '下载 图库' }
    const entries: { resource: string; kind: keyof typeof labels; updatedAt: string; width: number; height: number; source?: AssetSource }[] = []
    for (const { resourceId, source, width, height, time } of stored)
      entries.push({ resource: resourceId, kind: source.kind === 'agent-result' ? 'agent' : 'search', updatedAt: new Date(time).toISOString(), width, height, source })
    for (const job of jobs) {
      // The desktop picker also includes late results, which require an explicit owner action.
      if (job.documentId !== scope || job.status !== 'ready' || job.stopped) continue
      for (const { resourceId, width, height } of job.resources)
        entries.push({ resource: this.standaloneReference(job.jobId, resourceId), kind: job.operation, updatedAt: job.updatedAt, width, height })
    }
    const term = query?.trim().toLowerCase(), start = (page - 1) * limit
    const matches = entries.filter(({ kind, source }) => !term || [kind, labels[kind], source?.title, source?.author]
      .some(field => field?.toLowerCase().includes(term)))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.resource.localeCompare(b.resource))
    const results = matches.slice(start, start + limit).map(({ source, ...item }) => ({
      ...item, htmlSource: `cw-result:${encodeURIComponent(item.resource)}`,
      ...(source && { title: source.title, author: source.author, license: source.license?.id }),
    }))
    return { kind: 'read', data: { status: 'results', scope: 'workspace', results, total: matches.length,
      ...(start + limit < matches.length && { nextPage: page + 1 }) } }
  }
  async imageSearch(runId: string, input: { scope?: 'workspace'; query?: string; source?: string; limit?: number; page?: number; allowShareAlike?: boolean }, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    if (input.scope === 'workspace') return this.searchWorkspaceImages(runId, input)
    return this.services.openImages ? { kind: 'read', data: await this.services.openImages.search({ runId, ...input, signal }) }
      : this.serviceUnavailable('开放图库服务尚未配置')
  }
  async imagePreview(runId: string, input: { images: readonly string[]; representation?: 'model' | 'original' }, signal?: AbortSignal): Promise<ToolResult> {
    this.builtInRun(runId)
    const previews: { image: string; resourceId: string; mimeType: string; byteLength: number }[] = []
    const failures: { image: string; reason: string }[] = [], candidates: string[] = []
    for (const image of input.images) {
      try {
        const file = await this.generatedImagePreview(runId, image)
        if (file) previews.push({ image, resourceId: image, mimeType: file.mimeType, byteLength: file.bytes.byteLength })
        else candidates.push(image)
      } catch (error) { failures.push({ image, reason: error instanceof Error ? error.message : '图片读取失败' }) }
    }
    if (candidates.length) {
      if (!this.services.openImages) failures.push(...candidates.map(image => ({ image, reason: '图片资源不属于本任务，且开放图库服务尚未配置' })))
      else {
        const result = await this.services.openImages.preview({ runId, images: candidates, representation: input.representation, signal })
        // Preserve the existing library receipt, including its partial-result diagnostics.
        if (!previews.length && !failures.length) return this.previewImageResult(result, input.representation)
        const library = result as { previews?: typeof previews; failures?: typeof failures; reason?: string }
        previews.push(...library.previews ?? [])
        failures.push(...library.failures ?? (library.reason ? candidates.map(image => ({ image, reason: library.reason! })) : []))
      }
    }
    this.builtInRun(runId)
    return this.previewImageResult(previews.length ? { status: 'prepared', previews, ...(failures.length ? { failures } : {}) }
      : { status: 'failed', reason: '没有取得可查看的图片', failures }, input.representation)
  }
  private previewImageResult(data: unknown, representation?: 'model' | 'original'): ToolResult {
    const prepared = data as { status?: string; previews?: { image: string; resourceId: string; mimeType: string; byteLength: number
      representation?: 'model' | 'original'; width?: number; height?: number }[] }
    const images: ToolResultImage[] = prepared?.status === 'prepared' ? (prepared.previews ?? []).map(image => ({
      kind: 'image', source: 'preview', resourceId: image.resourceId, mimeType: image.mimeType,
      byteLength: image.byteLength, label: representation === 'original' && image.representation === 'model'
        ? `图片 ${image.image}（观察图 ${image.width} × ${image.height}，未取得原图）` : `图片 ${image.image}：`,
      ...(representation === 'original' && image.representation !== 'model' ? { detail: 'high' as const } : {}),
    })) : []
    return { kind: 'read', data, ...(images.length ? { images } : {}) }
  }
  private async generatedImagePreview(runId: string, image: string): Promise<HostImageInput | null> {
    return this.readImageReference(runId, image)
  }
  async readImageReference(runId: string, image: string): Promise<HostImageInput | null> {
    this.serviceRun(runId)
    const result = await this.readImageSource(runId, image) ?? await this.authority.readRunImage?.(runId, image) ?? null
    this.serviceRun(runId)
    return result
  }
  isImageSource(source: string): boolean {
    const artifact = resolveJobArtifactSource(source)
    // Job identities can name HTML/code groups as well as images. Keep non-image
    // entries on readArtifactGroup so their sealed siblings and owner checks survive.
    return !!this.parseStandaloneImageReference(source) || !!artifact && fileResourceMime(artifact.name).startsWith('image/')
      || /^(?:workspace-image:|material:|mcp:)/.test(source)
  }
  /** Existing resource owners validate the source; application still registers bytes in its one canonical transaction. */
  private async readResourceSource(runId: string, source: string, purpose: 'image' | 'media' = 'image'): Promise<HostMediaInput | null> {
    if (source.startsWith('media:')) {
      if (!this.services.media?.readResource) throw new Error('此媒体资源的读取服务尚未接通')
      return this.services.media.readResource(runId, source.slice(6))
    }
    if (source.startsWith('workspace-image:')) {
      if (!this.services.images?.readWorkspaceResource) throw new Error('独立图片资源读取服务尚未配置')
      const image = await this.services.images.readWorkspaceResource(this.workspaceImageScope(runId), source)
      this.builtInRun(runId)
      return image
    }
    const generated = await this.readGeneratedImageReference(runId, source)
    if (generated) return generated
    let file: { bytes: Uint8Array; mimeType: string } | undefined, filename: string | undefined
    if (source.startsWith('material:')) {
      this.serviceRun(runId)
      if (!this.services.materials) throw new Error('材料服务尚未接入')
      const item = await this.services.materials.readResource({ runId, resourceId: source, purpose })
      file = item
      if (!item.mimeType.startsWith('image/')) filename = item.filename
    } else if (source.startsWith('mcp:')) file = await this.readMcpResource(runId, source.slice(4))
    else {
      const reference = resolveJobArtifactSource(source)
      if (reference?.kind === 'compute') {
        const result = await this.readComputeArtifact(runId, reference.job, reference.name)
        file = { bytes: result.bytes, mimeType: result.artifact.mimeType }; filename = result.artifact.name
      } else if (reference?.kind === 'delegation') {
        // Reuse the sealed artifact owner: a parseable source is never itself authorization.
        const result = await this.readDelegationArtifact(runId, reference.job, reference.name)
        file = { bytes: result.bytes, mimeType: fileResourceMime(result.artifact.name) }; filename = result.artifact.name
      }
    }
    if (!file) return null
    this.serviceRun(runId)
    return { ...file, filename: filename ?? `source.${file.mimeType.split('/')[1]}` }
  }
  async readImageSource(runId: string, source: string): Promise<HostImageInput | null> {
    const file = await this.readResourceSource(runId, source)
    if (file && !file.mimeType.startsWith('image/')) throw new Error('所选来源不是图片')
    return file
  }
  async readMediaSource(runId: string, source: string): Promise<HostMediaInput> {
    this.serviceRun(runId)
    const file = await this.readResourceSource(runId, source, 'media') ?? await this.authority.readRunImage?.(runId, source)
      ?? await this.services.mediaFiles?.read(runId, source)
    this.serviceRun(runId)
    if (!file) throw new Error('所选媒体来源不可读取')
    if (!/^(?:image|audio|video)\//.test(file.mimeType)) throw new Error('所选来源不是图片、音频或视频')
    return file
  }
  /** One generated-result reader for preview, reference editing and formal application. */
  async readGeneratedImageReference(runId: string, image: string): Promise<HostImageInput | null> {
    const reference = this.parseStandaloneImageReference(image)
    if (!reference) return null
    const service = this.services.images
    if (!service?.readReadyResourceFromJob) throw new Error('图片资源读取服务尚未配置')
    const snapshot = await service.read(reference.jobId), scope = await this.recoveredImageScope(runId, snapshot)
    const file = await service.readReadyResourceFromJob({ ...reference, sourceRunId: snapshot.runId, sourceDocumentId: snapshot.documentId })
    if (scope.scope === 'document') this.authority.active(runId, scope.documentId, scope.epoch)
    else this.workspaceImageScope(runId)
    return file
  }
  /** Preview bytes go only to the run's next model request, never into a document. */
  async readImagePreview(runId: string, resourceId: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    this.builtInRun(runId)
    const generated = await this.generatedImagePreview(runId, resourceId)
    if (generated) return generated
    if (!this.services.openImages) throw new Error('开放图库服务尚未配置')
    return this.services.openImages.readPreview(runId, resourceId)
  }
  /** One candidate's verified bytes and source; the Gateway places them as a project asset or a run resource. */
  openImageFile(runId: string, image: string, format?: 'jpeg' | 'png' | 'webp', signal?: AbortSignal) {
    this.builtInRun(runId)
    if (!this.services.openImages) throw new Error('开放图库服务尚未配置')
    return this.services.openImages.fetch({ runId, image, ...(format ? { format } : {}), signal })
  }
  async registerFetchedImage(runId: string, file: HostImageInput, source: AssetSource): Promise<string> {
    const scope = this.workspaceImageScope(runId)
    if (!this.services.images?.registerWorkspaceResource) throw new Error('独立图片资源登记服务尚未配置')
    const resource = await this.services.images.registerWorkspaceResource(scope, file, source)
    this.builtInRun(runId)
    return resource
  }
  async assetSearch(runId: string, input: { query: string; limit?: number } | { packageId: string; version?: string; sourceId?: string; detail?: 'summary' | 'full' }): Promise<ToolResult> {
    const run = this.serviceRun(runId)
    if ('query' in input) {
      const directory = this.services.assetLibrary && run.grant.fileAccess
        ? await this.services.assetLibrary.search({ runId, ...input }) : undefined
      const result = directory && typeof directory === 'object' && !Array.isArray(directory) ? directory as Record<string, unknown> : {}
      const catalog = Array.isArray(result.entries) ? result.entries as ComponentDiscoveryEntry[] : []
      const matches = searchDiscoveryEntries([...BUILTIN_DISCOVERY_ENTRIES, ...createRecipeDiscoveryEntries(RECIPE_CATALOG),
        ...builtInWorkAssetMetadata().map(createWorkAssetDiscoveryEntry), ...(await this.authority.projectDiscovery?.(runId) ?? []), ...catalog], input.query, input.limit ?? 3,
        { precise: true, preferBuiltins: true })
      // A direct native action needs no second page/template suggestion. Explicit limits still allow inspection.
      const selected = input.limit === undefined && matches[0]?.source.kind === 'builtin' ? matches.slice(0, 1) : matches
      const entries = selected.map(({ aliases: _aliases, preview: _preview, ...entry }) => entry)
      // Compatibility locators follow the final shortlist; never expose a second independently ranked candidate stream.
      const directoryCandidates = Array.isArray(result.candidates) ? result.candidates as Array<Record<string, unknown>> : []
      const candidates = selected.flatMap(entry => {
        if (entry.source.kind !== 'catalog') return []
        const input = entry.action.input
        const candidate = directoryCandidates.find(value => value.packageId === input?.packageId && value.version === input?.version && value.sourceId === input?.sourceId)
        return candidate ? [{ packageId: candidate.packageId, version: candidate.version, sourceId: candidate.sourceId, removable: candidate.removable }] : []
      })
      return { kind: 'read', data: { status: 'results', query: input.query, libraryEntries: 0, ...result, candidates, entries,
        hint: entries.length ? undefined : '没有确定匹配；直接使用现有基础能力或原创即可，无需反复检索。',
        ...(!this.services.assetLibrary ? { directory: { available: false, reason: '资产目录服务尚未配置；内置能力仍可查询。' } }
          : !run.grant.fileAccess ? { directory: { available: false, reason: '当前任务未授权读取资产目录；内置与已授权工程能力仍可查询。' } } : {}) } }
    }
    let result: Awaited<ReturnType<NonNullable<HostToolServices['assetLibrary']>['read']>>
    const builtin = !input.sourceId && (!input.version || input.version === '1.0.0') ? await loadBuiltInWorkAsset(input.packageId) : undefined
    if (builtin) result = { status: 'ready', packageId: builtin.id, version: '1.0.0', name: builtin.title, entry: builtin }
    else {
      this.builtInRun(runId)
      if (!this.services.assetLibrary) return this.serviceUnavailable('资产库检索服务尚未配置')
      result = await this.services.assetLibrary.read({ runId, ...input })
    }
    if (result.status !== 'ready') return { kind: 'read', data: result }
    const { entry } = result
    return { kind: 'read', data: { status: 'entry', packageId: result.packageId, version: result.version, title: entry.title,
      kind: entry.kind ?? 'objects', detail: input.detail ?? 'summary', ...(entry.usage ? { usage: entry.usage } : {}), rootIds: entry.example.rootIds,
      counts: { objects: Object.keys(entry.example.instances).length, definitions: Object.keys(entry.definitions).length, assets: Object.keys(entry.assets).length,
        sourceFiles: Object.values(entry.resources.components).reduce((count, files) => count + Object.keys(files).length, 0) },
      objects: Object.values(entry.example.instances).map(instance => ({
        id: instance.id, title: instance.name ?? entry.definitions[instance.definitionId]?.title, definitionId: instance.definitionId,
        childIds: instance.childIds ?? [], ...(instance.container ? { container: { kind: instance.container.kind } } : {}),
        ...(input.detail === 'full' ? { data: instance.data, ...(instance.container ? { container: instance.container } : {}) } : {}) })),
      pages: entry.example.rootIds.flatMap(id => { const instance = entry.example.instances[id]; return instance?.container ? [{ id, kind: instance.container.kind,
        title: instance.name ?? entry.definitions[instance.definitionId]?.title, childIds: instance.childIds ?? [] }] : [] }), inputs: entry.inputs ?? [],
      ...(input.detail !== 'full' ? { hint: `${entry.inputs?.length ? 'inputs 可直接填写声明的业务值。' : '未声明 asset.use.inputs；采用后可通过当前对象数据、结构与 Source 继续深改。'}需要原示例值时用相同 packageId 加 detail:full 读取。` } : {}) } }
  }
  /** One complete API 5 example for the canonical project writer. */
  async libraryComponent(runId: string, packageId: string, version?: string, sourceId?: string) {
    this.serviceRun(runId)
    const builtin = !sourceId && (!version || version === '1.0.0') ? await loadBuiltInWorkAsset(packageId) : undefined
    if (builtin) return { status: 'ready' as const, packageId, version: '1.0.0', name: builtin.title, entry: builtin }
    this.writableRun(runId)
    if (!this.services.assetLibrary) throw new Error('资产库服务尚未配置')
    return this.services.assetLibrary.read({ runId, packageId, ...(version ? { version } : {}), ...(sourceId ? { sourceId } : {}) })
  }
  async saveLibraryComponent(runId: string, operationId: string, input: Omit<Parameters<NonNullable<HostToolServices['assetLibrary']>['save']>[0], 'runId'>): Promise<ToolResult> {
    this.writableRun(runId)
    const existing = this.results.get(operationId)
    if (existing) return structuredClone(await existing.promise)
    const result: Promise<ToolResult> = this.services.assetLibrary
      ? this.services.assetLibrary.save({ runId, ...input }).then(data => ({ kind: 'read', data }))
      : Promise.resolve(this.serviceUnavailable('资产库服务尚未配置'))
    this.rememberResult(runId, operationId, 'asset.save', result)
    return structuredClone(await result)
  }
  async changeLibrary(runId: string, operationId: string, change: { kind: 'import'; file: string }
    | { kind: 'delete'; packageId: string; version?: string; sourceId?: string }): Promise<ToolResult> {
    this.writableRun(runId)
    const previous = this.results.get(operationId)
    if (previous) return structuredClone(await previous.promise)
    const service = this.services.assetLibrary
    if (!service) return this.serviceUnavailable('资产库服务尚未配置')
    const { kind, ...input } = change
    const result: Promise<ToolResult> = (kind === 'import' ? service.import({ runId, file: (input as { file: string }).file })
      : service.delete({ runId, ...(input as { packageId: string; version?: string; sourceId?: string }) }))
      .then(data => ({ kind: 'read', data }))
    this.rememberResult(runId, operationId, `asset.${kind}`, result)
    return structuredClone(await result)
  }
  /** The caller proves durable continuation lineage or current authority over the exact source document. */
  reissueImageForContinuation(currentRunId: string, sourceDocumentId: string, destinationDocumentId: string,
    sourceRunId: string, jobId: string, resourceId: string): Promise<string> {
    if (!this.services.images?.readReadyResourceFromJob || !this.authority.ownsDocument(currentRunId, destinationDocumentId))
      return Promise.reject(new Error('当前任务无权重新签发此图片资源'))
    const key = JSON.stringify([currentRunId, sourceDocumentId, destinationDocumentId, sourceRunId, jobId, resourceId])
    const existing = this.reissuedImages.get(key)
    if (existing) return existing.promise
    const work = (async () => {
      const snapshot = await this.registry.get(destinationDocumentId).drain()
      this.authority.active(currentRunId, destinationDocumentId, snapshot.epoch)
      const image = await this.services.images!.readReadyResourceFromJob!({ jobId, sourceRunId, sourceDocumentId, resourceId })
      this.authority.active(currentRunId, destinationDocumentId, snapshot.epoch)
      return this.authority.provideImage(currentRunId, destinationDocumentId, image)
    })()
    this.reissuedImages.set(key, { runId: currentRunId, promise: work })
    void work.catch(() => { if (this.reissuedImages.get(key)?.promise === work) this.reissuedImages.delete(key) })
    return work
  }
  async stop(runId: string) {
    const run = this.runs.get(runId)
    if (run) { run.stopped = true; run.officePreview?.abort() }
    for (const job of this.jobs.values()) if (job.runId === runId && job.kind === 'image') job.controller.abort()
    try {
      await Promise.allSettled([
        ...(this.services.stopRun ? [this.services.stopRun(runId)] : []),
        ...(this.services.observations?.stopRun ? [this.services.observations.stopRun(runId)] : []),
        ...[...this.jobs.values()].filter((job): job is ImageJob => job.runId === runId && job.kind === 'image').map(job => this.services.images!.stop(job.jobId)),
        ...(this.services.compute ? [this.services.compute.cancelRun(runId)] : []),
        ...(this.services.delegation ? [this.services.delegation.cancelRun(runId)] : []),
        ...(run?.pendingCompute ? [...run.pendingCompute].map(async pending => { const result = await pending; await this.services.compute?.cancel(runId, result.jobId) }) : []),
        ...(run?.computeJobs ? [...run.computeJobs].map(jobId => this.services.compute?.cancel(runId, jobId)) : []),
        ...(run?.pendingDelegation ? [...run.pendingDelegation].map(async pending => {
          const result = await pending; await this.services.delegation?.cancel(runId, result.jobId)
        }) : []),
        ...(run?.delegationJobs ? [...run.delegationJobs].map(jobId => this.services.delegation?.cancel(runId, jobId)) : []),
      ])
    } finally { this.releaseRuntime(runId) }
  }
  /** Called by stop after cancellation; durable owners retain jobs and delivery receipts. */
  releaseRuntime(runId: string): void {
    if (this.runs.get(runId)?.stopped === false) throw new Error('运行中的任务不能释放宿主授权和资源句柄')
    this.runs.delete(runId)
    for (const [id, job] of this.jobs) if (job.runId === runId) this.jobs.delete(id)
    for (const [id, entry] of this.approvedPaths) if (entry.runId === runId) this.approvedPaths.delete(id)
    for (const [id, entry] of this.reissuedImages) if (entry.runId === runId) this.reissuedImages.delete(id)
    this.htmlResources.delete(runId)
    this.officeProofs.delete(runId)
    for (const [id, entry] of this.results) if (entry.runId === runId && !entry.pending && !entry.uncertain && !entry.receipt) this.results.delete(id)
  }
  /** Counts the actual structures, including receipts which recovery still consumes. */
  runtimeCounts(runId?: string) {
    const belongs = (entry: { runId: string }) => runId === undefined || entry.runId === runId
    const runs = [...this.runs.entries()].filter(([id]) => runId === undefined || id === runId).map(([, run]) => run)
    const jobs = [...this.jobs.values()].filter(belongs), results = [...this.results.values()].filter(belongs)
    return { runs: runs.length, imageJobs: jobs.length, imageResources: jobs.reduce((count, job) => count + job.resources.size, 0),
      computeJobs: runs.reduce((count, run) => count + run.computeJobs.size, 0), pendingCompute: runs.reduce((count, run) => count + run.pendingCompute.size, 0),
      delegationJobs: runs.reduce((count, run) => count + run.delegationJobs.size, 0), pendingDelegation: runs.reduce((count, run) => count + run.pendingDelegation.size, 0),
      approvedPaths: [...this.approvedPaths.values()].filter(belongs).length, reissuedImages: [...this.reissuedImages.values()].filter(belongs).length,
      htmlResources: [...this.htmlResources.entries()].filter(([id]) => runId === undefined || id === runId).reduce((count, [, resources]) => count + resources.size, 0),
      results: results.length, pendingResults: results.filter(entry => entry.pending).length, uncertainResults: results.filter(entry => entry.uncertain).length,
      receiptResults: results.filter(entry => entry.receipt).length }
  }
  private rememberResult(runId: string, operationId: string, name: string, promise: Promise<ToolResult>): void {
    const entry: CachedResult = { runId, name, promise, pending: true, uncertain: false,
      receipt: name.startsWith('office.') || name === 'asset.save' || name === 'asset.import' || name === 'asset.delete'
        || name === 'course.importPptx' && !this.services.pptxImport?.lookup }
    this.results.set(operationId, entry)
    void promise.then(result => {
      entry.pending = false
      const outcome = serviceToolOutcome(name, result)
      entry.uncertain = outcome?.status === 'unknown' || outcome?.status === 'pending'
        || result.kind === 'error' && result.code === 'tool-outcome-unknown'
      // A service call may settle after stop has removed its runtime owner.
      if (!this.runs.has(runId) && !entry.uncertain && !entry.receipt && this.results.get(operationId) === entry) this.results.delete(operationId)
    }, () => { entry.pending = false; entry.uncertain = true })
  }
  invoke(runId: string, operationId: string, requestDigest: string, name: HostToolName, raw: unknown): Promise<ToolResult> {
    this.serviceRun(runId)
    const registration = hostToolRegistration(name)!
    if (!registration.supports(this.supportContext())) return Promise.resolve({ kind: 'error', code: 'service-unavailable', message: '宿主未配置该正式服务' })
    const invoke = () => registration.handler({ run: (toolName, input) => this.execute(runId, operationId, requestDigest, toolName, input) }, raw)
    if (registration.capability === 'read') return invoke()
    const existing = this.results.get(operationId)
    if (existing) return existing.promise.then(result => structuredClone(result))
    const promise = invoke()
    this.rememberResult(runId, operationId, name, promise)
    return promise.then(result => structuredClone(result))
  }
  /** Recovery queries only; no registration of edit authority or reconstruction of a task. */
  async lookup(runId: string, operationId: string, requestDigest: string, name: string): Promise<ToolResult | null> {
    if ((name === 'compute.run' || name === 'delegate.start' || name === 'local.run' || name === 'delegate.readonly'
      || name === 'delegate.agent' || name === 'delegate.acp' || name === 'workflow.snapshot' || name === 'workflow.interaction-review' || name === 'delegate.resume') && this.services.jobs) {
      if (!operationId || operationId.length > 512) throw new Error('任务操作身份无效')
      const kind = name === 'compute.run' ? 'compute' : 'delegation'
      // Exactly the identity used by runCompute/runDelegate/delegationIdentity.
      // Query the existing owner even after stop; never start or resume work.
      const jobId = `${kind === 'compute' ? 'compute' : 'delegate'}-${documentDigest([runId, operationId])}`
      let view: HostJobView
      try { view = await this.services.jobs.status({ runId, kind, jobId }) }
      catch (error) { if ((error as { code?: string }).code === 'unknown-job') return null; throw error }
      const snapshot = this.jobResult(view).snapshot as ComputeJobSnapshot | HostDelegationSnapshot
      return { kind: 'read', data: { ...snapshot, job: jobId } }
    }
    if ((name === 'image.generate' || name === 'image.edit') && this.services.images) {
      const jobId = `image-${operationId}`
      let snapshot: ImageJobSnapshot
      try { snapshot = await this.services.images.read(jobId) }
      catch (error) {
        if ((error as { code?: string } | null)?.code === 'unknown-image-job') return null
        throw error
      }
      const workspace = /^workspace:[a-f0-9]{64}$/.test(snapshot.documentId)
      if (snapshot.jobId !== jobId || snapshot.runId !== runId || snapshot.operation !== (name === 'image.edit' ? 'edit' : 'generate')
        || !workspace && !(this.authority.ownsReceiptDocument?.(runId, snapshot.documentId)
          ?? this.authority.ownsDocument(runId, snapshot.documentId))) throw new Error('原图片回执不属于此任务或文档')
      // The durable owner binds this fixed job/run identity to its original workspace.
      // Only immutable source references are returned; no current-run handle or write grant is reconstructed here.
      return { kind: 'read', data: { job: jobId, ...(workspace ? { scope: 'workspace' } : { documentId: snapshot.documentId }),
        status: snapshot.status, stopped: snapshot.stopped, resources: this.imageSources(snapshot), provenance: structuredClone(snapshot.provenance),
        ...(snapshot.failure ? { failure: structuredClone(snapshot.failure) } : {}), ...(snapshot.timing?.length ? { timing: structuredClone(snapshot.timing) } : {}) } }
    }
    if (name === 'artifact.save' && this.services.artifacts) {
      const receipt = await this.services.artifacts.lookup(runId, operationId)
      return receipt ? { kind: 'read', data: receipt } : null
    }
    if (name === 'course.importPptx' && this.services.pptxImport?.lookup) {
      const receipt = await this.services.pptxImport.lookup(runId, operationId, requestDigest)
      if (receipt) return structuredClone(receipt)
    }
    const cached = this.results.get(operationId)
    if (cached && cached.runId === runId && cached.name === name) return structuredClone(await cached.promise)
    if ((name === 'file.save' || name === 'document.export' || name === 'task.delivery') && this.services.deliveries) {
      const receipt = await this.services.deliveries.lookup({ runId, operationId, requestDigest })
      return receipt ? documentDeliveryReceiptResult(receipt) : null
    }
    return null
  }
  private get(runId: string, id: string, kind: 'image') {
    const job = this.jobs.get(id)
    if (!job || job.runId !== runId || job.kind !== kind) throw new Error('服务任务句柄不属于当前任务')
    if (job.kind === 'image' && job.scope === 'workspace') {
      if (job.documentId !== this.workspaceImageScope(runId)) throw new Error('图片作业不属于当前任务工作空间')
    } else this.authority.active(runId, job.documentId, job.epoch)
    return job
  }
  private async imageResult(job: ImageJob, snapshot: ImageJobSnapshot): Promise<ToolResult> {
    if (snapshot.jobId !== job.jobId || snapshot.runId !== (job.sourceRunId ?? job.runId) || snapshot.documentId !== (job.sourceDocumentId ?? job.documentId)) throw new Error('图像服务返回了不同任务的结果')
    // A stopped operation may finish remotely. Its immutable receipt remains
    // readable through lookup, but the late live call must not become a success.
    if (job.controller.signal.aborted) return { kind: 'error', code: 'run-stopped', message: '任务已停止，迟到图片候选保留，未恢复任务授权',
      data: { job: job.jobId, status: snapshot.status, stopped: true,
      resources: this.imageSources(snapshot), provenance: snapshot.provenance, ...(snapshot.failure ? { failure: snapshot.failure } : {}) } }
    if (job.scope === 'workspace') this.workspaceImageScope(job.runId)
    else this.authority.active(job.runId, job.documentId, job.epoch)
    const resources = []
    if (snapshot.status === 'ready' && !snapshot.stopped) for (const resource of snapshot.resources) {
      let id = job.resources.get(resource.resourceId)
      if (!id) {
        if (job.scope === 'workspace') {
          await this.readStandaloneImage(job.runId, job.jobId, resource.resourceId)
          id = this.standaloneReference(job.jobId, resource.resourceId)
        } else if (job.sourceRunId) {
          id = await this.reissueImageForContinuation(job.runId, job.sourceDocumentId ?? job.documentId, job.documentId, job.sourceRunId, job.jobId, resource.resourceId)
        } else id = await this.authority.provideImage(job.runId, job.documentId, await this.services.images!.readResource(resource.resourceId))
        job.resources.set(resource.resourceId, id)
      }
      resources.push({ resource: id, htmlSource: `cw-result:${encodeURIComponent(id)}`, source: this.standaloneReference(job.jobId, resource.resourceId), resourceId: resource.resourceId, mimeType: resource.mimeType, width: resource.width, height: resource.height, byteLength: resource.byteLength })
    }
    return { kind: 'read', data: { job: job.jobId, ...(job.scope === 'workspace' ? { scope: 'workspace' } : { documentId: job.documentId }), status: snapshot.status, stopped: snapshot.stopped, resources, provenance: snapshot.provenance,
      ...(snapshot.failure ? { failure: snapshot.failure } : {}), ...(snapshot.timing?.length ? { timing: snapshot.timing } : {}) } }
  }
  private async execute(runId: string, operationId: string, requestDigest: string, name: HostToolName, input: z.infer<(typeof schema)[HostToolName]>): Promise<ToolResult> {
    if (name === 'image.generate' || name === 'image.edit') {
      const value = schema[name].parse(input)
      const operation = name === 'image.edit' ? 'edit' : 'generate'
      const references = name === 'image.edit' ? schema['image.edit'].parse(input).references : undefined
      const targetHandle = value.application?.target ?? value.target
      const target = targetHandle ? await this.authority.resolveImage(runId, targetHandle) : undefined
      if (value.target && value.application && value.target !== value.application.target) {
        const binding = await this.authority.resolveImage(runId, value.target)
        if (binding.snapshot.documentId !== target!.snapshot.documentId) throw new Error('图片应用目标与绑定文档不同')
      }
      if (!target) this.writableRun(runId)
      const documentId = target?.snapshot.documentId ?? this.workspaceImageScope(runId)
      const admittedReferences: HostImageReference[] = []
      for (const referenceId of references ?? []) {
        const image = await this.readImageReference(runId, referenceId)
        if (!image) throw new Error('参考图句柄无效；请使用本任务可读取的图片 source/resource 或整张图片句柄')
        admittedReferences.push({ ...image, referenceId })
      }
      const selection = structuredClone(await this.services.images!.selection(runId, documentId, operation))
      if (target) this.authority.active(runId, documentId, target.snapshot.epoch)
      else { this.writableRun(runId); this.workspaceImageScope(runId) }
      const jobId = `image-${operationId}`
      const request: ImageGenerationRequest = { jobId, runId, documentId, operation, prompt: value.prompt, selection, ...(references ? { referenceIds: references } : {}), ...(value.output ? { output: value.output } : {}) }
      const job: ImageJob = { kind: 'image', scope: target ? 'document' : 'workspace', jobId, runId, documentId, epoch: target?.snapshot.epoch ?? '', controller: new AbortController(), resources: new Map() }
      this.jobs.set(jobId, job)
      const result = await this.services.images!.run(request, { signal: job.controller.signal,
        ...(references ? { admittedReferences } : {}) })
      return this.imageResult(job, result)
    }
    if (name === 'image.status') {
      const jobId = schema[name].parse(input).job
      const known = this.jobs.get(jobId)
      if (known?.runId === runId) return this.imageResult(this.get(runId, jobId, 'image') as ImageJob, await this.services.images!.read(jobId))
      // A completed result can outlive its SDK session. Current document grants
      // or the frozen workspace scope prove access; old task handles are not reused.
      const snapshot = await this.services.images!.read(jobId), scope = await this.recoveredImageScope(runId, snapshot)
      const recovered: ImageJob = { kind: 'image', ...scope, jobId, runId, sourceRunId: snapshot.runId,
        controller: new AbortController(), resources: new Map() }
      this.jobs.set(jobId, recovered)
      return this.imageResult(recovered, snapshot)
    }

    throw new Error('宿主服务工具不受支持')
  }
}
