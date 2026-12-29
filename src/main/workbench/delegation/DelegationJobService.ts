import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForHostWork } from '../../../shared/workbench/jobWait'
import { pageSource } from '../../../shared/html/htmlReplyCandidates'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { CodexDelegationRunner, type DelegationEvent, type DelegationExecutionResult } from './CodexDelegationRunner'
import { AcpDelegationRunner } from './AcpDelegationRunner'
import { isAcpExternalAgentId } from '../../../shared/workbench/acp'
import type { AcpWorkerExecutor, AcpWorkerSessionReceipt } from '../../../shared/workbench/acp'
import { LocalToolRunner, type PreparedLocalCommand } from './LocalToolRunner'
import type { ReadonlyTaskRunner } from './ReadonlyTaskRunner'
import type { NativeTaskRunner, NativeTaskRequest, NativeTaskRequirementsReference } from './NativeTaskRunner'
import type { LocalToolRunIntent, LocalToolRunPreview, ReadonlyDelegationIntent, NativeDelegationIntent, PreparedTaskSource, FrozenReviewGrant, FrozenReviewIdentity } from '../../../shared/workbench/toolPorts'
import { documentDigest } from '../../../core/documents/documentDigest'
import { delegationArtifactSource } from '../../../core/tools/HostArtifactTools'
import { delegationArtifactClosure, delegationTextImages } from './delegationArtifactClosure'
import { taskTargetDeclaration } from '../../../shared/workbench/taskTargetContext'
import { DEFAULT_NATIVE_CONCURRENCY_LIMIT, MAX_NATIVE_CONCURRENCY_LIMIT } from '../../../shared/workbench/executionSettings'
import { NativeTaskCapacity } from './NativeTaskCapacity'
import { SnapshotCaptureMetrics, type SnapshotCapturePerformance } from './snapshotCaptureMetrics'
import { FrozenSnapshotFiles, linkFrozenFile } from './frozenSnapshotFiles'
import { nativeTaskRequirementsContext } from './nativeTaskRequirements'
import { frozenWorkflowInputs } from '../execution/materialHandoff'
import { hasMaterialFilePlaceholder, hasMaterialPlaceholder, materialScriptGlobals } from '../images/imageResultSources'
import { creationManuscripts } from './freezeTaskInputs'
import type { AcpDelegationIntent, NativeCollaborationPeer, NativeDelegationMessage, NativeTaskTargetReceipt } from '../../../shared/workbench/delegation'
import { captureNativeTaskTargetReceipt, nativeTaskTargetReceiptContexts } from './frozenNativeTaskTargetContexts'
import { resolveTaskSourceBindings, validateSealedTaskModuleBindings, TaskSourceBindingError,
  type FrozenTaskSourceBindings, type SealedTaskModuleBindings } from '../../../shared/workbench/taskSourceBindings'

export interface DelegationJobInput {
  runId: string
  jobId: string
  taskId: string
  goal: string
  /** Existing, explicitly approved copy beneath the service's copyRootBase. */
  copyRoot: string
  permission: ExecutionPermissionMode
  materials?: readonly string[]
  expectedArtifacts: readonly string[]
}
export interface TaskSourcePreparation {
  documentGrant?: import('../../../shared/workbench/toolPorts').NativeDocumentGrant
  /** Already frozen bytes remain supported for callers which own no asynchronous source work. */
  sources?: readonly PreparedTaskSource[]
  /** Invoked only after the existing job receipt and cancellation controller are registered. */
  prepareSources?(signal: AbortSignal): Promise<readonly PreparedTaskSource[]>
}
export type ManagedDelegationInput = Omit<DelegationJobInput, 'copyRoot' | 'materials'> & TaskSourcePreparation & {
  /** Frozen workspace root from the parent run; only these named regular files enter the managed copy. */
  workspaceRoot: string
  materials?: readonly string[]
  sourceVersion?: 'current' | 'disk'
}

export interface DelegationJobArtifact {
  name: string
  digest: string
  byteLength: number
  moduleBindings?: SealedTaskModuleBindings
}
export interface DelegationJobSnapshot {
  materialReceipt?: DelegationExecutionResult['materialReceipt']
  pageSteps?: DelegationExecutionResult['pageSteps']
  /** Explicit workflow inputs as frozen for this worker, without the source bytes. */
  inputs?: readonly Pick<PreparedTaskSource, 'source' | 'version'>[]
  /** Host operation that admitted this job. User-initiated resumes use resumedFrom. */
  originOperationId?: string
  /** Actual host snapshot work, separate from model waiting and root settlement. */
  snapshotPerformance?: SnapshotCapturePerformance
  frozenReview?: FrozenReviewIdentity
  /** Declared entry files projected from the original job; artifacts also include their sealed dependencies. */
  outputNames?: readonly string[]
  delivery?: NativeDelegationIntent['delivery']
  documentDelivery?: import('../../../shared/workbench/toolPorts').NativeDocumentDelivery
  runId: string
  jobId: string
  requestDigest: string
  status: 'preparing' | 'running' | 'ready' | 'failed' | 'cancelled' | 'unknown' | 'unconfigured'
  terminal: boolean
  stopped: boolean
  createdAt: string
  updatedAt: string
  executionKind?: 'codex' | 'acp' | 'snapshot' | 'local' | 'readonly' | 'native'
  acpSession?: AcpWorkerSessionReceipt
  configuredModel?: string
  configuredSpeed?: string
  account?: string
  actualModel?: string
  connectionId?: string
  usage?: DelegationExecutionResult['usage']
  requestId?: string
  candidateComplete?: boolean
  childRunId?: string
  externalRunIds?: string[]
  /** Durable native executor admission. False proves no child executor was entered; true is conservative after interruption. */
  executionStarted?: boolean
  /** Original owner code and executor boundary; optional for historical receipts. */
  failure?: { phase: 'preparation' | 'execution'; code: string }
  goal?: string
  target?: NativeDelegationIntent['target']
  targetContext?: unknown
  /** Complete host-frozen formal target group; independent of the model brief. */
  nativeTargets?: NativeTaskTargetReceipt
  role?: string
  nativeTreeRoot?: string
  nativeConcurrencyLimit?: number
  scheduling?: 'queued' | 'executing' | 'waiting'
  /** Explicit task continuation; the current run still owns this new job. */
  resumedFrom?: { runId: string; jobId: string; childRunId: string }
  cliVersion?: string
  threadId?: string
  exitCode?: number | null
  artifacts: readonly DelegationJobArtifact[]
  summary?: string
  reason?: string
  /** The CLI does not report a monetary charge through this runner. */
  billedAmount: null
}
export interface DelegationJobLog { entries: readonly { cursor: number; time: number; kind: DelegationEvent['kind'] | 'system'; message: string }[]; nextCursor: number }
type PendingLog = Omit<DelegationJobLog['entries'][number], 'cursor'>
type Stored = Omit<DelegationJobSnapshot, 'outputNames'> & { version: 1; taskId?: string; copyRoot: string; expectedArtifacts: readonly string[];
  materialHandoff?: true
  logs: DelegationJobLog['entries']; nextLogCursor: number; logBytes?: number; nativeIntent?: NativeDelegationIntent;
  acpIntent?: AcpDelegationIntent; executorReceipt?: DelegationExecutionResult;
  executorSealed?: { artifacts: DelegationJobArtifact[]; diagnostics: string[] };
  /** Original capture metadata, in this same Job receipt. No path inference on cold read. */
  frozenModuleBindings?: { entries: FrozenTaskSourceBindings[]; digest: string };
  pendingNativeMessages?: Array<NativeDelegationMessage & { submissionId: string }> }
type NativeScope = { rootRunId: string; limit: number }
type JobHead = Pick<Stored, 'jobId' | 'runId' | 'childRunId' | 'nativeTreeRoot' | 'role' | 'status' | 'createdAt'> & { signature?: string }
type Active = { runId: string; kind: NonNullable<DelegationJobSnapshot['executionKind']>; controller: AbortController; work: Promise<void>;
  pendingLogs?: PendingLog[]
  snapshotMetrics?: SnapshotCaptureMetrics;
  frozenSnapshotFiles?: FrozenSnapshotFiles;
  ownedSnapshotCopy?: string;
  frozenReview?: boolean;
  native?: NativeScope & { release?: () => void; childRunId?: string; ready?: boolean; waits: number } }
type TaskIdentity = { runId: string; jobId: string; taskId: string }
type LocalPlan = TaskIdentity & { intentDigest: string; command: PreparedLocalCommand; sources: readonly PreparedTaskSource[];
  intent: LocalToolRunIntent; preview: LocalToolRunPreview; authorized: boolean }
type LocalPreparation = TaskIdentity & { intentDigest: string; preview: Promise<LocalToolRunPreview>; start(): void }
type TaskPreparation = (signal: AbortSignal) => Promise<string>
type TaskExecution = (active: Active, onEvent: (event: DelegationEvent) => void, copyRoot: string) => Promise<DelegationExecutionResult>
type NativeAcceptance = { intent?: NativeDelegationIntent; acpIntent?: AcpDelegationIntent; frozenReview?: FrozenReviewIdentity;
  resumedFrom?: DelegationJobSnapshot['resumedFrom']; capture(signal: AbortSignal): Promise<void> }

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const terminal = (status: Stored['status']) => !['preparing', 'running'].includes(status)
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
function artifactName(name: string): string {
  if (!name || path.isAbsolute(name) || /[\0\\<>:"|?*]/.test(name)
    || name.split('/').some(part => !part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)))
    throw new Error('委派成果路径必须是工作副本内的普通相对路径')
  return name
}
const sourceKey = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
function overlaps(left: string, right: string) {
  const a = sourceKey(left), b = sourceKey(right)
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}
function appendRequirements(sources: PreparedTaskSource[], requirements: PreparedTaskSource) {
  let name = requirements.name
  for (let index = 2; sources.some(source => overlaps(name, source.name)); index++)
    name = `__task_requirements-${index}.json`
  sources.push({ ...requirements, name })
}
export class DelegationJobError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'DelegationJobError' }
}

/** Continuation and interrupted settlement read the same original bytes, without reacquiring the job lock. */
export async function readFrozenNativeRequirements(root: string, reference: NativeTaskRequirementsReference,
  signal?: AbortSignal): Promise<PreparedTaskSource> {
  const parts = artifactName(reference.path).split('/')
  let filename = root
  for (let index = 0; index < parts.length; index++) {
    filename = path.join(filename, parts[index]!)
    const stat = await fs.lstat(filename)
    if (stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()))
      throw new DelegationJobError('resume-requirements-invalid', '原冻结需求路径包含链接或不是普通文件，未继承上下文')
  }
  if (!inside(root, await fs.realpath(filename)))
    throw new DelegationJobError('resume-requirements-invalid', '原冻结需求离开所属候选空间，未继承上下文')
  signal?.throwIfAborted()
  const before = await fs.stat(filename), bytes = await fs.readFile(filename, { signal }), after = await fs.lstat(filename)
  if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs
    || bytes.byteLength !== reference.byteLength || 'sha256:' + digest(bytes) !== reference.version)
    throw new DelegationJobError('resume-requirements-changed', '原冻结需求缺失或已变化，未使用父任务全文替代')
  const source: PreparedTaskSource = { source: reference.source, name: reference.path, version: reference.version,
    mimeType: 'application/json', bytes: new Uint8Array(bytes) }
  if (nativeTaskRequirementsContext(source).mode !== reference.mode)
    throw new DelegationJobError('resume-requirements-invalid', '原冻结需求模式与宿主引用不一致，未继承上下文')
  signal?.throwIfAborted()
  return source
}

/** Durable parent-owned receipt. A ready artifact is still only a candidate until the parent reviews it. */
export class DelegationJobService {
  private readonly directory: string
  private readonly copyRootBase: string
  private readonly runner: Pick<CodexDelegationRunner, 'run'>
  private readonly acpRunner: Pick<AcpDelegationRunner, 'run' | 'availability'>
  private readonly now: () => Date
  private readonly active = new Map<string, Active>()
  private readonly tails = new Map<string, Promise<unknown>>()
  private readonly localPlans = new Map<string, LocalPlan>()
  private readonly localPreparations = new Map<string, LocalPreparation>()
  private readonly stoppedRuns = new Set<string>()
  /** Operation-scoped cancellation closes admission without revoking its parent run. */
  private readonly cancelledOperations = new Map<string, string>()
  private readonly userResumePreparations = new Map<string, { text: string; work: Promise<DelegationJobSnapshot> }>()
  private readonly localRunner: LocalToolRunner
  private readonly readonlyRunner?: ReadonlyTaskRunner
  private readonly nativeRunner?: Pick<NativeTaskRunner, 'run' | 'message' | 'available'> & Partial<Pick<NativeTaskRunner, 'related' | 'userMessage' | 'context' | 'requirements' | 'requirementsReference' | 'prepareMaterials' | 'settleExisting'>>
  private readonly maxConcurrentNativePerRun: number
  private readonly nativeCapacity = new NativeTaskCapacity()
  private readonly jobHeads = new Map<string, JobHead>()
  private readonly nativeByParent = new Map<string, Set<string>>()
  private readonly nativeByRoot = new Map<string, Set<string>>()
  private readonly nativeByChild = new Map<string, string>()
  private readonly childListeners = new Set<(job: DelegationJobSnapshot) => void>()
  private nativeIndexLoad?: Promise<void>

  constructor(options: { directory: string; copyRootBase: string; runner?: Pick<CodexDelegationRunner, 'run'>;
    acpRunner?: Pick<AcpDelegationRunner, 'run' | 'availability'>;
    localRunner?: LocalToolRunner; readonlyRunner?: ReadonlyTaskRunner;
    nativeRunner?: Pick<NativeTaskRunner, 'run' | 'message' | 'available'> & Partial<Pick<NativeTaskRunner, 'related' | 'userMessage' | 'context' | 'requirements' | 'requirementsReference' | 'prepareMaterials' | 'settleExisting'>>; now?: () => Date;
    maxConcurrentNativePerRun?: number }) {
    if (!path.isAbsolute(options.directory) || !path.isAbsolute(options.copyRootBase)) throw new Error('委派作业目录和副本授权根必须为绝对路径')
    this.directory = path.resolve(options.directory)
    this.copyRootBase = path.resolve(options.copyRootBase)
    this.acpRunner = options.acpRunner ?? new AcpDelegationRunner()
    this.runner = options.runner ?? new CodexDelegationRunner({ acp: this.acpRunner })
    this.now = options.now ?? (() => new Date())
    this.localRunner = options.localRunner ?? new LocalToolRunner()
    this.readonlyRunner = options.readonlyRunner
    this.nativeRunner = options.nativeRunner
    const limit = options.maxConcurrentNativePerRun ?? DEFAULT_NATIVE_CONCURRENCY_LIMIT
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_NATIVE_CONCURRENCY_LIMIT) throw new Error('原生子任务并发上限必须为 1–32 的整数')
    this.maxConcurrentNativePerRun = limit
  }

  private folder(jobId: string): string {
    if (typeof jobId !== 'string' || !jobId) throw new DelegationJobError('invalid-job', '委派作业身份无效')
    return path.join(this.directory, digest(jobId))
  }
  private stateFile(jobId: string): string { return path.join(this.folder(jobId), 'state.json') }
  subscribeChildren(listener: (job: DelegationJobSnapshot) => void): () => void {
    this.childListeners.add(listener)
    return () => { this.childListeners.delete(listener) }
  }
  private indexChild(job: Stored, publish: boolean): void {
    const native = job.executionKind === 'native'
    const { jobId, runId, childRunId, nativeTreeRoot, role, status } = job
    const previous = this.jobHeads.get(jobId)
    if (!publish && previous) return // A committed write in this process wins over startup enumeration.
    const add = (index: Map<string, Set<string>>, key: string) => {
      const members = index.get(key) ?? new Set<string>()
      members.add(jobId); index.set(key, members)
    }
    if (native && !previous) {
      add(this.nativeByParent, runId)
      if (nativeTreeRoot) add(this.nativeByRoot, nativeTreeRoot)
    }
    if (native && childRunId) this.nativeByChild.set(childRunId, jobId)
    const visible = native || job.executionKind === 'readonly' || job.executionKind === 'acp'
    const signature = publish && visible && this.childListeners.size ? JSON.stringify([status, childRunId, job.stopped, job.reason,
      job.resumedFrom, job.artifacts, job.documentDelivery]) : undefined
    this.jobHeads.set(jobId, { jobId, runId, childRunId, nativeTreeRoot, role, status, createdAt: job.createdAt, signature })
    if (signature && signature !== previous?.signature) {
      const view = this.expose(job)
      for (const listener of this.childListeners) {
        try { listener(view) } catch { /* A display subscriber does not own this committed Job. */ }
      }
    }
  }
  /** One reconstruction of the Job owner's in-memory lookup hints after startup. */
  private prepareNativeIndex(): Promise<void> {
    return this.nativeIndexLoad ??= (async () => {
      const folders = await fs.readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []; throw error
      })
      for (const folder of folders) {
        const filename = path.join(this.directory, folder, 'state.json')
        const stored = await this.serialStateFile(filename, async () => {
          try { return JSON.parse(await fs.readFile(filename, 'utf8')) as Stored }
          catch (error) {
            if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
            throw error
          }
        })
        if (stored?.version === 1 && typeof stored.jobId === 'string' && typeof stored.runId === 'string'
          && path.resolve(this.folder(stored.jobId)) === path.resolve(this.directory, folder)) this.indexChild(stored, false)
      }
    })().catch(error => { this.nativeIndexLoad = undefined; throw error })
  }
  private cancellationFile(jobId: string): string { return path.join(this.folder(jobId), 'cancellation.json') }
  private async operationCancelled(runId: string, jobId: string): Promise<boolean> {
    let raw: string
    try { raw = await fs.readFile(this.cancellationFile(jobId), 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.cancelledOperations.get(jobId) === runId
      throw error
    }
    let marker: { version?: unknown; runId?: unknown; jobId?: unknown }
    try { marker = JSON.parse(raw) as typeof marker }
    catch { throw new DelegationJobError('job-corrupt', '委派操作取消记录损坏，未重新启动执行器') }
    if (marker.version !== 1 || marker.runId !== runId || marker.jobId !== jobId)
      throw new DelegationJobError('job-conflict', '委派操作取消记录身份不一致，未重新启动执行器')
    return true
  }
  private serial<T>(jobId: string, action: () => Promise<T>): Promise<T> {
    return this.serialStateFile(this.stateFile(jobId), action)
  }
  private serialStateFile<T>(filename: string, action: () => Promise<T>): Promise<T> {
    const key = process.platform === 'win32' ? filename.toLowerCase() : filename
    const prior = this.tails.get(key) ?? Promise.resolve()
    const work = prior.catch(() => undefined).then(action)
    const tail = work.catch(() => undefined)
    this.tails.set(key, tail)
    void tail.finally(() => { if (this.tails.get(key) === tail) this.tails.delete(key) })
    return work
  }
  // The state rename publishes the cursor and the corresponding JSONL prefix
  // together. Older inline entries remain the immutable start of the same log.
  private async appendLogs(job: Stored, entries: PendingLog[]) {
    const filename = path.join(this.folder(job.jobId), 'logs.jsonl')
    const file = await fs.open(filename, 'a', 0o600)
    try {
      const offset = job.logBytes ?? 0, { size } = await file.stat()
      if (size < offset) throw new DelegationJobError('job-corrupt', '委派日志缺少已发布的记录')
      // A failed publication can leave a tail. Windows append-only handles
      // cannot truncate it, so use a write handle under the same job lock.
      if (size > offset) await fs.truncate(filename, offset)
      const data = entries.map(entry => JSON.stringify({ ...entry, cursor: ++job.nextLogCursor }) + '\n').join('')
      await file.writeFile(data)
      await file.sync()
      job.logBytes = offset + Buffer.byteLength(data)
    } finally { await file.close() }
  }
  private async save(job: Stored, messages: string[] = []): Promise<void> {
    const filename = this.stateFile(job.jobId), temporary = `${filename}.${randomUUID()}.tmp`
    await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 })
    const pending = this.active.get(job.jobId)?.pendingLogs, count = pending?.length ?? 0
    if (count || messages.length) await this.appendLogs(job, [
      ...pending ?? [], ...messages.map(message => ({ time: Date.now(), kind: 'system' as const, message })),
    ])
    let complete = false
    try {
      const file = await fs.open(temporary, 'wx', 0o600)
      try { await file.writeFile(JSON.stringify(job)); await file.sync() } finally { await file.close() }
      complete = true
      const retryDelays = [25, 75, 150, 300]
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporary, filename); break }
        catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM' || attempt >= retryDelays.length) throw error
          // Republish this same closed, flushed receipt after a transient Windows
          // sharing lock. No child/model/tool operation is retried.
          await delay(retryDelays[attempt])
        }
      }
      pending?.splice(0, count)
      this.indexChild(job, true)
    } finally {
      // A complete but unpublished receipt is diagnostic evidence, not a new job.
      // Keep it and the original error path; the old state remains authoritative.
      if (!complete) await fs.rm(temporary, { force: true }).catch(() => undefined)
    }
  }
  private async load(jobId: string): Promise<Stored | null> {
    let raw: string
    try { raw = await fs.readFile(this.stateFile(jobId), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    try {
      const job = JSON.parse(raw) as Stored
      if (job.version !== 1 || job.jobId !== jobId || !job.runId || !job.requestDigest || !path.isAbsolute(job.copyRoot)
        || !Array.isArray(job.expectedArtifacts) || !Array.isArray(job.artifacts) || !Array.isArray(job.logs)
        || !Number.isSafeInteger(job.nextLogCursor) || job.nextLogCursor < 0
        || job.logBytes !== undefined && (!Number.isSafeInteger(job.logBytes) || job.logBytes < 0)
        || job.failure !== undefined && (!job.failure || typeof job.failure !== 'object'
          || !['preparation', 'execution'].includes(job.failure.phase) || typeof job.failure.code !== 'string' || !job.failure.code)
        || !['preparing', 'running', 'ready', 'failed', 'cancelled', 'unknown', 'unconfigured'].includes(job.status)) throw new Error()
      this.validateModuleBindings(job)
      if (job.nativeTargets !== undefined) {
        const target = job.nativeIntent?.target
        if (job.nativeIntent?.delivery !== 'document' || !target) throw new Error()
        nativeTaskTargetReceiptContexts(job.nativeTargets, [...new Set([target.path, ...(target.paths ?? [])])])
      }
      return job
    } catch { throw new DelegationJobError('job-corrupt', '委派作业记录损坏，未重新启动外部执行器') }
  }
  private expose(job: Stored): DelegationJobSnapshot {
    const { version: _version, taskId: _taskId, copyRoot: _copyRoot, expectedArtifacts: _expected,
      logs: _logs, nextLogCursor: _nextCursor, logBytes: _logBytes, nativeIntent: _intent, acpIntent: _acpIntent,
      executorReceipt: _executorReceipt, executorSealed: _executorSealed, pendingNativeMessages: _pending,
      materialHandoff: _materialHandoff, frozenModuleBindings: _frozenModuleBindings, ...view } = job
    const delivery = _intent?.delivery ?? _acpIntent?.delivery
    return structuredClone({ ...view, ...(_taskId?.startsWith('tool:') ? { originOperationId: _taskId } : {}),
      ...(job.nativeTargets ? { targetContext: job.nativeTargets.contexts[0] } : {}),
      outputNames: [..._expected], ...(delivery ? { delivery } : {}) })
  }
  private validateModuleBindings(job: Stored): void {
    const frozen = job.frozenModuleBindings
    if (frozen && (!Array.isArray(frozen.entries) || frozen.digest !== documentDigest(frozen.entries)))
      throw new TaskSourceBindingError('原Job源码绑定清单已变化')
    const entries = new Map((frozen?.entries ?? []).map(entry => [entry.name, entry]))
    if (entries.size !== (frozen?.entries.length ?? 0)) throw new TaskSourceBindingError('原Job源码绑定重名')
    const pool = new Map<string, { name: string; digest: string }>()
    for (const entry of entries.values()) for (const file of [entry, ...Object.values(entry.moduleBindings)]) {
      artifactName(file.name)
      if (!/^[a-f0-9]{64}$/.test(file.digest) || pool.has(file.name) && pool.get(file.name)!.digest !== file.digest)
        throw new TaskSourceBindingError('原Job源码绑定混合了文件版本')
      pool.set(file.name, { name: file.name, digest: file.digest })
    }
    for (const entry of entries.values()) validateSealedTaskModuleBindings(entry.moduleBindings, [...pool.values()])
    for (const artifacts of [job.artifacts, job.executorSealed?.artifacts ?? []]) for (const artifact of artifacts) {
      const original = entries.get(artifact.name)
      if (original && (artifact.digest !== original.digest || documentDigest(artifact.moduleBindings) !== documentDigest(original.moduleBindings))
        || !original && artifact.moduleBindings !== undefined)
        throw new TaskSourceBindingError('封存源码的绑定不符合原Job捕获清单')
      validateSealedTaskModuleBindings(artifact.moduleBindings, artifacts)
    }
  }
  private async update(jobId: string, mutate: (job: Stored, messages: string[]) => void): Promise<Stored> {
    return this.serial(jobId, async () => {
      const job = await this.load(jobId)
      if (!job) throw new DelegationJobError('unknown-job', '委派作业不存在')
      const messages: string[] = []
      mutate(job, messages); job.updatedAt = this.now().toISOString(); job.terminal = terminal(job.status)
      await this.save(job, messages); return job
    })
  }
  private async scopedCopy(copyRoot: string): Promise<string> {
    if (!path.isAbsolute(copyRoot)) throw new DelegationJobError('copy-root', '委派工作副本必须使用绝对路径')
    await fs.mkdir(this.copyRootBase, { recursive: true })
    const base = await fs.realpath(this.copyRootBase)
    const copy = await fs.realpath(copyRoot)
    if (base === copy || !inside(base, copy) || !(await fs.stat(copy)).isDirectory())
      throw new DelegationJobError('copy-root', '委派工作副本不在已批准的副本授权根内')
    return copy
  }

  private assertRunning(runId: string): void {
    if (this.stoppedRuns.has(runId)) throw new DelegationJobError('run-stopped', '父任务已停止')
  }
  private plannedCopy(input: TaskIdentity, cwd?: string): string {
    const root = path.join(this.copyRootBase, digest(JSON.stringify([input.runId, input.jobId])))
    return !cwd || cwd === '.' ? root : path.join(root, ...artifactName(cwd.replaceAll('\\', '/')).split('/'))
  }
  private frozenSources(sources: readonly PreparedTaskSource[]): readonly PreparedTaskSource[] {
    const result = sources.map(({ bytes, ...source }) => ({ ...structuredClone(source), name: artifactName(source.name), bytes: new Uint8Array(bytes) }))
    const names = new Map(result.map(source => [sourceKey(source.name), source.name]))
    if (names.size !== result.length) throw new DelegationJobError('invalid-materials', '任务输入文件重名')
    // Validate the whole capture before creating a task directory. A virtual
    // file cannot also be another input's physical parent directory.
    for (const source of result) {
      const parts = source.name.split('/')
      for (let length = 1; length < parts.length; length++) {
        const ancestor = names.get(sourceKey(parts.slice(0, length).join('/')))
        if (ancestor) throw new DelegationJobError('invalid-materials', `任务输入文件路径冲突：${ancestor} 同时是 ${source.name} 的目录祖先`)
      }
    }
    return result
  }
  private nativeTaskSources(sources: readonly PreparedTaskSource[], outputs: readonly string[]): readonly PreparedTaskSource[] {
    if (!sources.some(source => outputs.some(output => overlaps(source.name, output)))) return sources
    // Keep the complete source tree together so relative dependencies still
    // resolve. The existing sources brief advertises these actual input paths;
    // a declared output must then be produced, including an explicit unchanged
    // copy when that is the intended result, rather than inheriting input bytes.
    let prefix = 'inputs'
    for (let index = 2; outputs.some(output => overlaps(prefix, output)); index++) prefix = `inputs-${index}`
    const relocated = new Map(sources.map(source => [source.name, `${prefix}/${source.name}`]))
    return sources.map(source => {
      const named = { ...source, name: relocated.get(source.name)! }
      if (!source.source.startsWith('task-target:')) return named
      const context = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes)) as {
        inputs?: { entry: { path: string; read: { tool: string; path: string } }; files: Array<{ path: string }> }
      }
      if (!context.inputs) return named
      const inputPath = (name: string) => {
        const actual = relocated.get(name)
        if (!actual) throw new DelegationJobError('invalid-materials', '目标输入引用不在已冻结的来源中')
        return actual
      }
      // These are candidate file locators, not the parent project's logical paths.
      // Keep the inline context and the on-disk context identical after a source/output collision.
      context.inputs = { ...context.inputs,
        entry: { ...context.inputs.entry, path: inputPath(context.inputs.entry.path),
          read: { ...context.inputs.entry.read, path: inputPath(context.inputs.entry.read.path) } },
        files: context.inputs.files.map(file => ({ ...file, path: inputPath(file.path) })),
      }
      const text = JSON.stringify(context)
      return { ...named, bytes: new TextEncoder().encode(text), version: documentDigest(context),
        ...(source.modelRepresentation ? { modelRepresentation: { ...source.modelRepresentation, text } } : {}) }
    })
  }
  private sourcePreparation(input: TaskSourcePreparation): (signal: AbortSignal) => Promise<readonly PreparedTaskSource[]> {
    if (input.sources !== undefined && input.prepareSources)
      throw new DelegationJobError('invalid-materials', '任务来源只能由一份冻结输入或一个准备回调提供')
    // Preserve the original eager API's ownership: caller mutation after start is harmless.
    const frozen = input.sources === undefined ? undefined : this.frozenSources(input.sources)
    const prepare = input.prepareSources
    return async signal => {
      signal.throwIfAborted()
      if (frozen || !prepare) return frozen ?? []
      let rejectCancellation!: (reason: unknown) => void
      const cancellation = new Promise<never>((_resolve, reject) => { rejectCancellation = reject })
      const aborted = () => rejectCancellation(signal.reason)
      signal.addEventListener('abort', aborted, { once: true })
      try {
        signal.throwIfAborted()
        // Freezing is read-only. A source adapter which settles late cannot keep a
        // stopped job alive or hand its late bytes to an executor.
        const sources = await Promise.race([prepare(signal), cancellation])
        signal.throwIfAborted()
        return this.frozenSources(sources)
      } finally { signal.removeEventListener('abort', aborted) }
    }
  }
  private async createTaskCopy(jobId: string, copyRoot: string, sources: readonly PreparedTaskSource[], materialize: boolean,
    signal: AbortSignal, taskRoot = copyRoot, outputs: readonly string[] = []): Promise<string> {
    signal.throwIfAborted()
    // Readonly analysis can intentionally select a subset; it never executes source modules.
    const active = this.active.get(jobId)
    const metrics = active?.snapshotMetrics
    const bindings = materialize && active?.kind !== 'readonly' && !active?.frozenReview
      ? await (metrics ? metrics.measure('sourceBindings', async () => resolveTaskSourceBindings(sources, metrics.hash))
        : Promise.resolve(resolveTaskSourceBindings(sources, digest))) : []
    await fs.mkdir(this.copyRootBase, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    // Refuse orphaned copies instead of replaying a command whose earlier outcome is unknown.
    try { await fs.mkdir(taskRoot, { recursive: false, mode: 0o700 }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DelegationJobError('copy-unknown', '任务副本已存在但无匹配回执；未重新执行'); throw error }
    if (active?.kind === 'snapshot') active.ownedSnapshotCopy = taskRoot
    await this.scopedCopy(taskRoot)
    signal.throwIfAborted()
    if (copyRoot !== taskRoot) await fs.mkdir(copyRoot, { recursive: true, mode: 0o700 })
    const actual = await this.scopedCopy(copyRoot)
    const frozen = active?.kind === 'snapshot' && metrics ? new FrozenSnapshotFiles(metrics) : undefined
    if (active && frozen) active.frozenSnapshotFiles = frozen
    if (materialize) for (const source of sources) {
      signal.throwIfAborted()
      const destination = path.join(actual, ...source.name.split('/'))
      await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
      signal.throwIfAborted()
      if (frozen) await frozen.write(source, destination, signal)
      else {
        await fs.writeFile(destination, source.bytes, { flag: 'wx', mode: 0o600, signal })
        if (metrics) { metrics.value.io.copiedFiles++; metrics.value.io.copiedBytes += source.bytes.byteLength }
      }
    }
    // A new private copy contains only host-created files and directories.
    // Output names have already been normalized and checked by taskInput.
    await this.prepareOutputParents(actual, outputs, signal)
    signal.throwIfAborted()
    if (bindings.length) await this.update(jobId, job => { job.frozenModuleBindings = { entries: bindings, digest: documentDigest(bindings) } })
    signal.throwIfAborted()
    return actual
  }
  private async prepareOutputParents(root: string, outputs: readonly string[], signal: AbortSignal): Promise<void> {
    for (const parent of new Set(outputs.map(name => path.dirname(path.join(root, ...name.split('/')))))) {
      signal.throwIfAborted()
      if (parent !== root) await fs.mkdir(parent, { recursive: true, mode: 0o700 })
    }
  }
  /** Preview contains the actual resolved command and frozen inputs; it grants no execution. */
  async prepareLocal(input: TaskIdentity & TaskSourcePreparation & { intent: LocalToolRunIntent }): Promise<LocalToolRunPreview> {
    this.assertRunning(input.runId)
    input = { ...input, intent: structuredClone(input.intent) }
    const intentDigest = documentDigest(input.intent), prior = this.localPreparations.get(input.jobId)
    if (prior) {
      if (prior.runId !== input.runId || prior.taskId !== input.taskId || prior.intentDigest !== intentDigest)
        throw new DelegationJobError('job-conflict', '本地命令身份已绑定另一请求')
      return structuredClone(await prior.preview)
    }
    const prepareSources = this.sourcePreparation(input), cwd = this.plannedCopy(input, input.intent.cwd)
    const outputs = (input.intent.outputs ?? []).map(artifactName)
    if (new Set(outputs).size !== outputs.length) throw new DelegationJobError('invalid-input', '声明成果重名')
    let resolvePreview!: (preview: LocalToolRunPreview) => void, rejectPreview!: (reason: unknown) => void, start!: () => void
    const preview = new Promise<LocalToolRunPreview>((resolve, reject) => { resolvePreview = resolve; rejectPreview = reject })
    const approved = new Promise<void>(resolve => { start = resolve })
    // A repeated preview shares preparation, including its failure/cancellation; it never refreezes inputs.
    this.localPreparations.set(input.jobId, { runId: input.runId, jobId: input.jobId, taskId: input.taskId, intentDigest, preview, start })
    void preview.catch(() => undefined)
    const task: DelegationJobInput = { ...input, goal: `运行 ${input.intent.command}`, copyRoot: cwd,
      permission: 'workspace', expectedArtifacts: outputs }
    try {
      const snapshot = await this.startExecution(task, documentDigest({ runId: input.runId, taskId: input.taskId, intent: input.intent }), 'local', async signal => {
        try {
          const sources = await prepareSources(signal)
          const command = await this.localRunner.prepare(cwd, input.intent)
          signal.throwIfAborted()
          const view: LocalToolRunPreview = { executable: command.executable, args: command.args, cwd,
            stdinByteLength: Buffer.byteLength(command.stdin ?? ''), sources: sources.map(({ source, name, version, bytes }) =>
              ({ source, name, version, byteLength: bytes.byteLength })), outputs }
          this.localPlans.set(input.jobId, { ...input, intentDigest, command, sources, preview: view, authorized: false })
          resolvePreview(view)
          // Preparing a preview is not approval. The same registered job waits for startLocal.
          const aborted = () => rejectApproval(signal.reason)
          let rejectApproval!: (reason: unknown) => void
          const cancellation = new Promise<never>((_resolve, reject) => { rejectApproval = reject })
          signal.addEventListener('abort', aborted, { once: true })
          try {
            signal.throwIfAborted()
            await Promise.race([approved, cancellation])
          } finally { signal.removeEventListener('abort', aborted) }
          signal.throwIfAborted()
          return this.createTaskCopy(input.jobId, cwd, sources, true, signal, this.plannedCopy(input))
        } catch (error) { rejectPreview(error); throw error }
      }, (active, onEvent, copyRoot) => this.localRunner.run(input.taskId,
        { ...this.localPlans.get(input.jobId)!.command, cwd: copyRoot }, { signal: active.controller.signal, onEvent }))
      if (!this.active.has(input.jobId)) rejectPreview(new DelegationJobError('command-not-prepared',
        snapshot.reason ?? '本地命令已有终态或上次准备已中断；保留回执，未重新准备'))
      else void this.active.get(input.jobId)!.work.then(() => rejectPreview(new DelegationJobError('command-not-prepared',
        '本地命令准备已结束或停止；未重新准备')), rejectPreview)
      return structuredClone(await preview)
    } catch (error) { rejectPreview(error); throw error }
  }
  authorizeLocal(input: TaskIdentity & { intent: LocalToolRunIntent }): void {
    this.assertRunning(input.runId)
    const plan = this.localPlans.get(input.jobId)
    if (!plan || plan.runId !== input.runId || plan.intentDigest !== documentDigest(input.intent))
      throw new DelegationJobError('command-not-prepared', '只有已预览的同一实际命令可以获准执行')
    plan.authorized = true
  }
  async startLocal(input: TaskIdentity & { intent: LocalToolRunIntent }): Promise<DelegationJobSnapshot> {
    this.assertRunning(input.runId)
    const plan = this.localPlans.get(input.jobId)
    if (!plan || plan.runId !== input.runId || plan.intentDigest !== documentDigest(input.intent) || !plan.authorized)
      throw new DelegationJobError('command-not-approved', '已准备的本地命令尚未获得宿主确认的执行授权')
    const current = await this.status(input.runId, input.jobId)
    this.assertRunning(input.runId)
    if (!current.terminal) this.localPreparations.get(input.jobId)!.start()
    return current
  }
  async startReadonly(input: TaskIdentity & TaskSourcePreparation & { intent: ReadonlyDelegationIntent }): Promise<DelegationJobSnapshot> {
    this.assertRunning(input.runId)
    if (!this.readonlyRunner) throw new DelegationJobError('unconfigured', '只读子任务尚未连接父任务模型')
    input = { ...input, intent: structuredClone(input.intent) }
    const prepareSources = this.sourcePreparation(input), copyRoot = this.plannedCopy(input)
    let sources: readonly PreparedTaskSource[] = []
    let reportName = 'report.md'
    const task: DelegationJobInput = { ...input, goal: input.intent.goal, copyRoot, permission: 'read-only', expectedArtifacts: ['report.md'] }
    const requestDigest = documentDigest({ runId: input.runId, taskId: input.taskId, intent: input.intent })
    return this.startExecution(task, requestDigest, 'readonly', async signal => {
      sources = await prepareSources(signal)
      const sourceNames = sources.map(source => source.name.toLowerCase())
      for (let index = 2; sourceNames.some(name => name === reportName || name.startsWith(`${reportName}/`)); index++) reportName = `report-${index}.md`
      task.expectedArtifacts = [reportName]
      return this.createTaskCopy(input.jobId, copyRoot, sources, true, signal)
    },
      (active, onEvent, actual) => this.readonlyRunner!.run({ ...input, copyRoot: actual, reportName, sources }, { signal: active.controller.signal, onEvent }))
  }

  nativeAvailable(): boolean { return this.nativeRunner?.available() ?? false }

  acpAvailability(executor: AcpWorkerExecutor): Promise<{ ready: boolean; reason: string }> {
    return this.acpRunner.availability(executor, this.copyRootBase)
  }

  /** External workers use the same admission, copy, cancellation and sealed-artifact owner. */
  async startAcp(input: TaskIdentity & TaskSourcePreparation & { permission: ExecutionPermissionMode; intent: AcpDelegationIntent }): Promise<DelegationJobSnapshot> {
    this.assertRunning(input.runId)
    input = { ...input, intent: structuredClone(input.intent) }
    if (input.intent.executor.kind !== 'acp' || !isAcpExternalAgentId(input.intent.executor.agentId))
      throw new DelegationJobError('invalid-input', 'ACP worker 需要明确的外部执行器')
    const textDelivery = input.intent.delivery === 'text'
    if (textDelivery && input.intent.outputs !== undefined)
      throw new DelegationJobError('invalid-input', '文字交付不声明 outputs；文件交付不能静默降级')
    const prepareSources = this.sourcePreparation(input), copyRoot = this.plannedCopy(input)
    let accepted: readonly PreparedTaskSource[] = [], sources: readonly PreparedTaskSource[] = []
    let requirements: PreparedTaskSource | undefined, acceptedRequirements: PreparedTaskSource | undefined
    let requirementsContext: ReturnType<typeof nativeTaskRequirementsContext> | undefined
    const task = this.taskInput({ runId: input.runId, jobId: input.jobId, taskId: input.taskId, goal: input.intent.goal,
      copyRoot, permission: input.permission, expectedArtifacts: textDelivery ? ['report.md'] : input.intent.outputs! })
    const requestDigest = documentDigest({ ...task, intent: input.intent })
    const context = await this.nativeRunner?.context?.(input.runId)
    const scope = { rootRunId: context?.rootRunId ?? input.runId, limit: context?.maxConcurrentNative ?? this.maxConcurrentNativePerRun }
    return this.startExecution(task, requestDigest, 'acp', async signal => {
      signal.throwIfAborted()
      const allSources = [...accepted]
      if (requirements) appendRequirements(allSources, requirements)
      sources = textDelivery ? allSources : this.nativeTaskSources(allSources, task.expectedArtifacts)
      acceptedRequirements = requirements ? sources.at(-1) : undefined
      requirementsContext = acceptedRequirements ? nativeTaskRequirementsContext(acceptedRequirements) : undefined
      if (textDelivery && requirementsContext?.textProduct) task.expectedArtifacts = [artifactName(requirementsContext.textProduct)]
      task.materials = sources.map(source => source.name)
      return this.createTaskCopy(input.jobId, copyRoot, sources, true, signal, copyRoot, textDelivery ? [] : task.expectedArtifacts)
    }, (active, onEvent, actual) => {
      const skills = requirementsContext?.skills ?? input.intent.skills
      const manuscripts = creationManuscripts(sources, textDelivery && !!requirementsContext?.textProduct)
      return this.acpRunner.run({ runId: input.runId, jobId: input.jobId, taskId: input.taskId,
        goal: input.intent.goal, copyRoot: actual, permission: input.permission, executor: input.intent.executor,
        delivery: input.intent.delivery, sharedBrief: input.intent.sharedBrief ?? requirementsContext?.sharedBrief, materials: task.materials,
        capabilityProfile: requirementsContext?.capabilityProfile ?? input.intent.capabilityProfile,
        skills,
        ...(acceptedRequirements ? { requirements: { source: acceptedRequirements.source, path: acceptedRequirements.name, version: acceptedRequirements.version } } : {}),
        ...(requirementsContext?.advisory?.workflow !== undefined ? { handoff: requirementsContext.advisory.workflow } : {}),
        sources: sources.map(({ source, name, version, mimeType }) => ({ source, name, version, mimeType,
          ...(manuscripts.has(name) ? { text: manuscripts.get(name) } : {}) })),
        expectedArtifacts: textDelivery ? [] : task.expectedArtifacts }, {
        signal: active.controller.signal, onEvent,
        onSession: async receipt => { await this.update(input.jobId, job => { job.acpSession = structuredClone(receipt) }) },
        onDomainRun: async runId => { await this.update(input.jobId, job => { job.externalRunIds = [...new Set([...(job.externalRunIds ?? []), runId])] }) },
        onReceipt: receipt => this.persistAcpReceipt(input.jobId, actual, task.expectedArtifacts, textDelivery, active.controller.signal, receipt),
        verify: async ({ artifacts }) => ({ accepted: artifacts.length === task.expectedArtifacts.length && artifacts.every(value => value.bytes > 0),
          detail: 'ACP 声明成果已从原工作副本完整回读；等待父任务审阅和正式交付。' }),
      })
    }, false, scope, textDelivery, { acpIntent: input.intent,
      capture: async signal => {
        if (this.nativeRunner?.requirements) {
          const { executor: _executor, ...intent } = input.intent
          const captured = await this.nativeRunner.requirements(input.runId, { callId: input.taskId, intent })
          signal.throwIfAborted()
          // Only the Engine's accepted isolated handoff is used here, never the ordinary parent transcript.
          if (nativeTaskRequirementsContext(captured).mode === 'isolated') requirements = this.frozenSources([captured])[0]
        }
        accepted = await prepareSources(signal)
      } })
  }

  /** A mechanical frozen candidate uses the original Job seal, with no model or external runner. */
  async startSnapshot(input: TaskIdentity & TaskSourcePreparation & { goal?: string }): Promise<DelegationJobSnapshot> {
    this.assertRunning(input.runId)
    const metrics = new SnapshotCaptureMetrics()
    const prepareSources = this.sourcePreparation(input), copyRoot = this.plannedCopy(input)
    const task = this.taskInput({ runId: input.runId, jobId: input.jobId, taskId: input.taskId,
      goal: input.goal ?? '封存当前候选供独立检查', permission: 'read-only', copyRoot, expectedArtifacts: [] }, true)
    let sources: readonly PreparedTaskSource[] = []
    return this.startExecution(task, documentDigest({ runId: input.runId, taskId: input.taskId, goal: task.goal, kind: 'snapshot' }), 'snapshot', async signal => {
      this.active.get(input.jobId)!.snapshotMetrics = metrics
      sources = await metrics.measure('sourcePreparation', () => prepareSources(signal))
      if (!sources.length) throw new DelegationJobError('snapshot-empty', '检查候选缺少可封存的冻结输入')
      metrics.value.io.sourceFiles = sources.length
      metrics.value.io.sourceBytes = sources.reduce((sum, source) => sum + source.bytes.byteLength, 0)
      task.expectedArtifacts = sources.map(source => source.name)
      return metrics.measure('materialization', () => this.createTaskCopy(input.jobId, copyRoot, sources, true, signal))
    }, async () => ({ taskId: input.taskId, status: 'verified', artifacts: [], candidateComplete: true,
      reason: '候选已由宿主按原来源版本封存；未调用模型或执行外部命令。', externalChangesPossible: false }))
  }

  async startNative(input: TaskIdentity & TaskSourcePreparation & { permission: 'read-only' | 'workspace' | 'full'; intent: NativeDelegationIntent; frozenReview?: FrozenReviewGrant }): Promise<DelegationJobSnapshot> {
    return this.nativeTask(input)
  }

  /** The current host has resolved an allowed source owner; this creates a new job, never revives an old grant. */
  async resumeNative(input: TaskIdentity & TaskSourcePreparation & { sourceRunId: string; sourceJobId: string;
    permission: 'workspace' | 'full'; intent: NativeDelegationIntent }): Promise<DelegationJobSnapshot> {
    if (!input.sourceRunId || !input.sourceJobId || input.sourceJobId === input.jobId)
      throw new DelegationJobError('invalid-resume', '子任务续接来源身份无效')
    return this.nativeTask(input, { runId: input.sourceRunId, jobId: input.sourceJobId })
  }

  /** Read the original frozen requirements through its job-owned copy and immutable child reference. */
  private async resumeRequirements(from: { runId: string; jobId: string }, signal: AbortSignal): Promise<PreparedTaskSource | undefined> {
    signal.throwIfAborted()
    const previous = await this.serial(from.jobId, () => this.load(from.jobId))
    if (!previous || previous.runId !== from.runId || previous.executionKind !== 'native'
      || !terminal(previous.status) || this.active.has(from.jobId))
      throw new DelegationJobError('resume-not-authorized', '原生需求来源身份无法核实或子任务尚未结束')
    if (previous.frozenReview)
      throw new DelegationJobError('frozen-review-resume-unverified', '原冻结检查不能续接运行时权限；原回执保留，须显式启动新的独立检查')
    if (!this.nativeRunner?.requirementsReference)
      throw new DelegationJobError('resume-requirements-unavailable', '原生需求引用核对尚未接入，未使用父任务全文替代')
    const reference = await this.nativeRunner.requirementsReference({ runId: previous.runId, jobId: previous.jobId,
      childRunId: previous.childRunId, copyRoot: previous.copyRoot })
    signal.throwIfAborted()
    if (!reference) return undefined // Proven ordinary preparation failure; no isolated child existed.
    return readFrozenNativeRequirements(await this.scopedCopy(previous.copyRoot), reference, signal)
  }

  private async nativeTask(input: TaskIdentity & TaskSourcePreparation & { permission: 'read-only' | 'workspace' | 'full'; intent: NativeDelegationIntent; frozenReview?: FrozenReviewGrant },
    from?: { runId: string; jobId: string; childRunId?: string }, userInitiatedResume = false,
    childPrepared?: () => void): Promise<DelegationJobSnapshot> {
    if (!userInitiatedResume) this.assertRunning(input.runId)
    if (input.frozenReview ? input.permission !== 'read-only' || input.intent.delivery !== 'text' || input.documentGrant
      || input.intent.target || input.intent.model || from || userInitiatedResume
      : !['workspace', 'full'].includes(input.permission))
      throw new DelegationJobError('native-not-authorized', '原生子任务没有获准的候选范围；冻结检查必须为宿主签发的独立只读文字任务')
    if (!this.nativeRunner) throw new DelegationJobError('unconfigured', '原生子任务尚未接入现有执行引擎')
    input = { ...input, intent: structuredClone(input.intent),
      ...(input.documentGrant ? { documentGrant: structuredClone(input.documentGrant) } : {}),
      ...(input.frozenReview ? { frozenReview: structuredClone(input.frozenReview) } : {}) }
    const frozenReview: FrozenReviewIdentity | undefined = input.frozenReview ? {
      candidateId: input.frozenReview.candidateId, sourceJob: input.frozenReview.sourceJob,
      scopes: input.frozenReview.scopes.map(({ path, version, snapshot, locationId, stateId }) => ({ path, version,
        documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, locationId, ...(stateId ? { stateId } : {}) })),
    } : undefined
    const textDelivery = input.intent.delivery === 'text'
    const documentDelivery = input.intent.delivery === 'document'
    if (documentDelivery && (!input.documentGrant || !input.intent.target))
      throw new DelegationJobError('invalid-input', '正式页面交付需要宿主派生的当前页授权')
    if ((textDelivery || documentDelivery) && input.intent.outputs !== undefined)
      throw new DelegationJobError('invalid-input', '文字或正式页交付不声明 outputs；已有文件交付不能自动降级为成功')
    const prepareSources = this.sourcePreparation(input)
    const captureRequirements = !input.frozenReview && this.nativeRunner.requirements ? this.sourcePreparation({ prepareSources: async signal => {
      const previousRequirements = from ? await this.resumeRequirements(from, signal) : undefined
      const source = await this.nativeRunner!.requirements!(input.runId, { callId: input.taskId, intent: input.intent,
        ...(from ? { continuation: { source: previousRequirements, userInitiated: userInitiatedResume } } : {}) })
      return [source]
    } }) : undefined
    let requirements: PreparedTaskSource | undefined
    let acceptedRequirements: PreparedTaskSource | undefined
    let materialAuthor: NativeTaskRequest['materialAuthor']
    let acceptedSources: readonly PreparedTaskSource[] | undefined
    let sources: readonly PreparedTaskSource[] = []
    let nativeTargets: NativeTaskTargetReceipt | undefined
    const copyRoot = this.plannedCopy(input)
    const task = this.taskInput({ runId: input.runId, jobId: input.jobId, taskId: input.taskId, goal: input.intent.goal,
      permission: input.permission, copyRoot, expectedArtifacts: textDelivery ? ['report.md'] : documentDelivery ? [] : input.intent.outputs! }, documentDelivery)
    const requestDigest = documentDigest({ ...task, intent: input.intent, from, ...(frozenReview ? { frozenReview } : {}) })
    const context = await this.nativeRunner.context?.(input.runId)
    const nativeScope = { rootRunId: context?.rootRunId ?? input.runId,
      limit: context?.maxConcurrentNative ?? this.maxConcurrentNativePerRun }
    let resumeRunId: string | undefined
    return this.startExecution(task, requestDigest, 'native', async signal => {
      signal.throwIfAborted()
      // Preserve the request even when its source owner fails before a child exists.
      await this.update(input.jobId, job => { job.nativeIntent = input.intent; job.goal = input.intent.goal;
        job.target = input.intent.target; job.role = input.intent.role })
      const prepared = acceptedSources ?? await prepareSources(signal)
      signal.throwIfAborted()
      // A new worker owns explicit inputs and targets. The ordinary delegate's
      // default parent focus contributes only this JSON source (no source files),
      // and must not turn an unrelated open document into worker context.
      const context = requirements && nativeTaskRequirementsContext(requirements)
      const isolated = context?.mode === 'isolated'
      if (textDelivery && context?.textProduct) task.expectedArtifacts = [artifactName(context.textProduct)]
      const allSources = prepared.filter(source => !(isolated && !input.intent.target && source.source.startsWith('task-target:')))
      if (requirements) appendRequirements(allSources, requirements)
      sources = textDelivery || documentDelivery ? allSources : this.nativeTaskSources(allSources, task.expectedArtifacts)
      // The host source was appended last; preserve its actual relocated path separately
      // so a caller-supplied source name can never select worker isolation.
      acceptedRequirements = requirements ? sources.at(-1) : undefined
      const workflowInputs = isolated && acceptedRequirements ? frozenWorkflowInputs(acceptedRequirements) : undefined
      if (acceptedRequirements && workflowInputs?.materialHandoff) {
        if (!this.nativeRunner!.prepareMaterials) throw new Error('无法核验原生材料交接')
        const view = await this.nativeRunner!.prepareMaterials({ runId: input.runId, intent: input.intent,
          sources, requirements: acceptedRequirements, resumeRunId: from?.childRunId })
        sources = view.sources
        acceptedRequirements = view.requirements
        materialAuthor = view.author
      }
      const targetSource = sources.find(source => source.source.startsWith('task-target:'))
      const targetContext = targetSource ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(targetSource.bytes)) as unknown : undefined
      nativeTargets = documentDelivery && targetSource ? captureNativeTaskTargetReceipt({ ownerRunId: input.runId,
        document: input.documentGrant!, paths: [...new Set([input.intent.target!.path, ...(input.intent.target!.paths ?? [])])], sources }) : undefined
      await this.update(input.jobId, job => { job.nativeIntent = input.intent; job.goal = input.intent.goal;
        if (materialAuthor) job.materialHandoff = true
        else if ((context?.singlePass || Array.isArray(workflowInputs?.provided?.materials)) && input.intent.sources?.length) {
          job.inputs = sources.filter(file => input.intent.sources?.includes(file.source))
            .map(({ source, version }) => ({ source, version }))
        }
        const declaration = taskTargetDeclaration(targetContext)
        job.target = declaration ? { ...input.intent.target, ...declaration } : input.intent.target; job.role = input.intent.role
        if (nativeTargets) { job.nativeTargets = nativeTargets; delete job.targetContext }
        else job.targetContext = targetContext })
      signal.throwIfAborted()
      if (!from) return this.createTaskCopy(input.jobId, copyRoot, sources, true, signal, copyRoot, textDelivery ? [] : task.expectedArtifacts)
      const previous = await this.serial(from.jobId, () => this.load(from.jobId))
      signal.throwIfAborted()
      if (!previous || previous.runId !== from.runId || previous.executionKind !== 'native')
        throw new DelegationJobError('resume-not-authorized', '原生子任务来源身份无法核实')
      if (previous.frozenReview) throw new DelegationJobError('frozen-review-resume-unverified', '原冻结检查不能续接运行时权限；原回执保留，须显式启动新的独立检查')
      if (this.active.has(from.jobId) || !terminal(previous.status))
        throw new DelegationJobError('resume-running', '原子任务尚未结束；请先等待或停止后再续接')
      if (!previous.childRunId) {
        // Older source failures predate executionStarted. In that implementation
        // nativeIntent was saved only after source preparation, before any copy or
        // runner entry. Require that whole pre-execution shape, not merely a missing ID.
        const oldPreparationFailure = previous.executionStarted === undefined && !previous.nativeIntent
          && !previous.actualModel && !previous.requestId && !previous.threadId && !previous.usage
          && !previous.artifacts.length && (await this.readLogs(previous)).every(entry => entry.kind === 'system')
          && await fs.lstat(previous.copyRoot).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT')
        if (previous.status !== 'failed' || previous.stopped || previous.executionStarted !== false && !oldPreparationFailure)
          throw new DelegationJobError('resume-execution-unknown', '原子任务没有可核实的子运行身份，且不能证明尚未执行；未自动重跑，请先核对原作业')
        if (input.sources === undefined && !input.prepareSources)
          throw new DelegationJobError('resume-sources-required', '原子任务在准备阶段失败，尚未启动子运行；请从父任务提供 sources 重新准备，不能恢复不存在的子会话')
        await this.update(input.jobId, (_, messages) => {
          messages.push(`重新准备原生作业 ${from.runId}/${from.jobId}：原作业尚未启动子运行；本次将使用当前授权来源新建子运行，不恢复不存在的历史。`)
        })
        return this.createTaskCopy(input.jobId, copyRoot, sources, true, signal, copyRoot, task.expectedArtifacts)
      }
      const original = await this.scopedCopy(previous.copyRoot)
      signal.throwIfAborted()
      const actual = await this.createTaskCopy(input.jobId, copyRoot, [], false, signal)
      await this.copyNativeWorkspace(original, actual, signal)
      for (const source of sources) {
        signal.throwIfAborted()
        const destination = path.join(actual, ...source.name.split('/'))
        await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
        if (!inside(actual, await fs.realpath(path.dirname(destination)))) throw new DelegationJobError('material-outside', '续接输入超出当前候选空间')
        signal.throwIfAborted()
        await fs.writeFile(destination, source.bytes, { mode: 0o600, signal })
      }
      await this.prepareOutputParents(actual, task.expectedArtifacts, signal)
      resumeRunId = previous.childRunId
      const replaced = new Set(sources.map(source => source.name))
      const bindings = [...(previous.frozenModuleBindings?.entries ?? []).filter(entry => !replaced.has(entry.name)),
        ...resolveTaskSourceBindings(sources, digest)]
      if (!targetSource && documentDelivery && previous.nativeTargets) {
        const { documentId, epoch, revision, target, targets } = input.documentGrant!
        if (revision < previous.nativeTargets.document.revision)
          throw new DelegationJobError('resume-target-invalid', '续接正式页授权版本倒退，未继承原目标')
        nativeTargets = { version: 1, document: { documentId, epoch, revision, target, ...(targets ? { targets } : {}) },
          contexts: structuredClone(previous.nativeTargets.contexts) }
        nativeTaskTargetReceiptContexts(nativeTargets, [...new Set([input.intent.target!.path, ...(input.intent.target!.paths ?? [])])])
      }
      await this.update(input.jobId, job => { job.resumedFrom = { ...from, childRunId: previous.childRunId! };
        if (bindings.length) job.frozenModuleBindings = { entries: bindings, digest: documentDigest(bindings) }
        if (nativeTargets) { job.nativeTargets = nativeTargets; delete job.targetContext }
        else if (!targetSource) job.targetContext = previous.targetContext })
      signal.throwIfAborted()
      return actual
    }, async (active, onEvent, actual) => {
      const peers = (await this.collaborationPeers(input.runId)).filter(peer => peer.job !== input.jobId)
      const request: NativeTaskRequest = { ...input, sources, requirements: acceptedRequirements, nativeTargets, materialAuthor,
        copyRoot: actual, resumeRunId, userInitiatedResume, peers }
      return this.nativeRunner!.run(request, { signal: active.controller.signal, onEvent,
        onPrepared: async record => { if (active.native) active.native.childRunId = record.runId;
          await this.update(input.jobId, job => { job.childRunId = record.runId }); childPrepared?.() },
        onStarted: async () => {
          const pending = await this.serial(input.jobId, async () => {
            if (active.native) active.native.ready = true
            return (await this.load(input.jobId))?.pendingNativeMessages ?? []
          })
          for (const message of pending) {
            active.controller.signal.throwIfAborted()
            try {
              await this.nativeRunner!.message(active.native!.childRunId!, message.submissionId,
                { senderRunId: message.senderRunId, text: message.text,
                  ...(message.replyJob ? { replyJob: message.replyJob } : {}),
                  ...(message.senderRole ? { senderRole: message.senderRole } : {}) })
              await this.update(input.jobId, job => { job.pendingNativeMessages = job.pendingNativeMessages?.filter(value => value.submissionId !== message.submissionId) })
            } catch (error) {
              // Acceptance into the job queue is not a forged Engine receipt. If
              // the source ended before delivery, retain the message and diagnose
              // it without failing an otherwise usable child candidate.
              await this.update(input.jobId, (_, messages) => {
                messages.push(`排队协作消息未能投递：${error instanceof Error ? error.message : String(error)}`)
              })
            }
          }
        } })
    }, userInitiatedResume, nativeScope, textDelivery, captureRequirements || frozenReview || from?.childRunId ? {
      intent: input.intent, ...(frozenReview ? { frozenReview } : {}),
      ...(from?.childRunId ? { resumedFrom: { ...from, childRunId: from.childRunId } } : {}),
      capture: async signal => {
        if (captureRequirements) [requirements] = await captureRequirements(signal)
        // Workflow workers keep the exact source group accepted with their call,
        // even when capacity is occupied and the parent's current draft changes.
        // Ordinary delegates retain their existing asynchronous preparation.
        if (frozenReview || requirements && nativeTaskRequirementsContext(requirements).mode === 'isolated')
          acceptedSources = await prepareSources(signal)
      },
    } : undefined)
  }

  /** Only a quiescent child's own files are copied. No links, shared writers or provider replay. */
  private async copyNativeWorkspace(sourceRoot: string, destinationRoot: string, signal: AbortSignal): Promise<void> {
    const same = (before: import('node:fs').Stats, after: import('node:fs').Stats) => before.dev === after.dev
      && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs
    const copy = async (relative: string): Promise<void> => {
      signal.throwIfAborted()
      const source = path.join(sourceRoot, relative), destination = path.join(destinationRoot, relative)
      const before = await fs.lstat(source)
      if (before.isSymbolicLink() || !inside(sourceRoot, await fs.realpath(source)))
        throw new DelegationJobError('resume-source-invalid', '原子任务候选含链接或越界文件；未扩大当前任务权限')
      if (before.isDirectory()) {
        const entries = (await fs.readdir(source)).sort()
        if (relative) await fs.mkdir(destination, { mode: 0o700 })
        for (const name of entries) { artifactName(name); await copy(path.join(relative, name)) }
      } else if (before.isFile()) {
        const bytes = await fs.readFile(source, { signal })
        if (bytes.byteLength !== before.size) throw new DelegationJobError('resume-source-changed', '原子任务文件在复制期间改变')
        signal.throwIfAborted()
        await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600, signal })
      } else throw new DelegationJobError('resume-source-invalid', '原子任务候选不是普通文件或目录')
      const after = await fs.lstat(source)
      if (!same(before, after)) throw new DelegationJobError('resume-source-changed', '原子任务文件在复制期间改变')
      signal.throwIfAborted()
    }
    await copy('')
  }

  /** Address one existing job in the same host-owned collaboration tree, without broadcasting. */
  async message(runId: string, jobId: string, submissionId: string, text: string): Promise<{
    status: 'accepted'; job: string; submissionId: string; senderRunId: string; targetRunId?: string; delivery?: 'queued' }> {
    this.assertRunning(runId)
    if (!submissionId || !text.trim()) throw new DelegationJobError('message-invalid', '协作消息身份或正文无效')
    if (!this.nativeRunner) throw new DelegationJobError('unconfigured', '原生子任务执行引擎未接入')
    const job = await this.serial(jobId, () => this.load(jobId))
    this.assertRunning(runId)
    if (!job) throw new DelegationJobError('unknown-job', '未找到该作业；请使用实际返回的 job 编号')
    if (runId !== job.runId && runId !== job.childRunId && !await this.nativeRunner.related?.(runId, job.runId))
      throw new DelegationJobError('job-not-authorized', '协作消息不属于当前运行的协作任务树')
    if (job.executionKind !== 'native') throw new DelegationJobError('message-not-native', '该作业不是可接收协作消息的原生子任务')
    if (job.stopped) throw new DelegationJobError('message-stopped', '该原生子任务已停止，不能投递新消息')
    const origin = await this.messageOrigin(runId, job)
    if (!job.terminal && (!job.childRunId || this.active.get(jobId)?.native?.ready === false)) {
      const identity = `delegation:${jobId}:${runId}:${submissionId}`
      const queued = await this.serial(jobId, async () => {
        if (this.active.get(jobId)?.native?.ready) return false
        const value = await this.load(jobId)
        if (!value) throw new DelegationJobError('unknown-job', '未找到该作业')
        if (value.stopped) throw new DelegationJobError('message-stopped', '该原生子任务已停止，不能投递新消息')
        if (terminal(value.status)) throw new DelegationJobError('message-terminal', '该原生子任务已结束；需要继续修改时请续接该作业')
        const prior = value.pendingNativeMessages?.find(message => message.submissionId === identity)
        if (prior && prior.text !== text) throw new DelegationJobError('message-conflict', '该协作消息身份已绑定另一正文')
        if (!prior) (value.pendingNativeMessages ??= []).push({ submissionId: identity, senderRunId: runId, text, ...origin })
        await this.save(value)
        return true
      })
      if (queued) return { status: 'accepted', job: jobId, submissionId, senderRunId: runId, delivery: 'queued' }
      job.childRunId = this.active.get(jobId)?.native?.childRunId
    }
    if (!job.childRunId) throw new DelegationJobError('message-unavailable', '该原生子任务没有可投递的运行身份')
    const targetRunId = runId === job.childRunId ? job.runId : job.childRunId
    this.assertRunning(job.runId)
    try {
      // Engine checks durable submission identity before terminal state. A lost
      // receipt remains recoverable even if the child finished after acceptance.
      await this.nativeRunner.message(targetRunId, `delegation:${jobId}:${runId}:${submissionId}`, { senderRunId: runId, text, ...origin })
    } catch (error) {
      if (job.terminal && (error as { code?: string }).code === 'steering-terminal')
        throw new DelegationJobError('message-terminal', '该原生子任务已结束；需要继续修改时请续接该作业')
      throw error
    }
    return { status: 'accepted', job: jobId, submissionId, senderRunId: runId, targetRunId }
  }

  private async messageOrigin(runId: string, target: Stored): Promise<Pick<NativeDelegationMessage, 'replyJob' | 'senderRole'>> {
    // The current edge is already an exact reverse route for parent/child messages.
    if (runId === target.childRunId) return { replyJob: target.jobId, ...(target.role ? { senderRole: target.role } : {}) }
    if (runId === target.runId) return { replyJob: target.jobId, senderRole: '父任务' }
    const identity = (await this.nativeRunner?.context?.(runId))?.delegatedBy
    if (!identity) return {} // An ancestor root has no owning job; do not invent a reverse route.
    const sender = await this.serial(identity.jobId, () => this.load(identity.jobId))
    if (!sender || sender.executionKind !== 'native' || sender.runId !== identity.runId || sender.childRunId !== runId)
      throw new DelegationJobError('message-source-invalid', '协作消息来源与当前委派身份不一致')
    return { replyJob: sender.jobId, ...(sender.role ? { senderRole: sender.role } : {}) }
  }

  /** A committed Job write refreshes its tree projection before the next model turn. */
  async collaborationPeers(runId: string): Promise<NativeCollaborationPeer[]> {
    const context = await this.nativeRunner?.context?.(runId)
    if (!context) return []
    await this.prepareNativeIndex()
    const peers: NativeCollaborationPeer[] = []
    for (const jobId of this.nativeByRoot.get(context.rootRunId) ?? []) {
      const stored = this.jobHeads.get(jobId)!
      if (stored.childRunId === runId) continue
      peers.push({ job: stored.jobId, ...(stored.role ? { role: stored.role } : {}), status: stored.status })
    }
    return peers.sort((a, b) => a.job.localeCompare(b.job))
  }

  async listJobs(runIds: ReadonlySet<string>) {
    await this.prepareNativeIndex()
    return [...this.jobHeads.values()].filter(job => runIds.has(job.runId))
  }

  async listNative(runIds: readonly string[]): Promise<DelegationJobSnapshot[]> {
    if (!runIds.length) return []
    await this.prepareNativeIndex()
    const result = await Promise.all([...new Set(runIds)].flatMap(runId =>
      [...(this.nativeByParent.get(runId) ?? [])].map(jobId => this.status(runId, jobId))))
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /** The target preparation remains owned by its existing job, including before child execution begins. */
  async targetContextForRun(runId: string): Promise<unknown | null> {
    if (!this.nativeByChild.has(runId)) await this.prepareNativeIndex()
    const jobId = this.nativeByChild.get(runId)
    if (!jobId) return null
    const stored = await this.serial(jobId, () => this.load(jobId))
    return stored?.childRunId === runId ? structuredClone(stored.nativeTargets?.contexts[0] ?? stored.targetContext ?? null) : null
  }

  async messageFromUser(runId: string, jobId: string, submissionId: string, text: string): Promise<DelegationJobSnapshot> {
    if (!submissionId || !text.trim()) throw new DelegationJobError('message-invalid', '补充消息身份或正文无效')
    const job = await this.status(runId, jobId)
    if (job.executionKind !== 'native' || !job.childRunId || job.stopped || job.terminal)
      throw new DelegationJobError('message-unavailable', '子任务尚未开始或已经结束；终态任务请续接')
    if (!this.nativeRunner?.userMessage) throw new DelegationJobError('unconfigured', '子任务用户补充尚未接入')
    await this.nativeRunner.userMessage(job.childRunId, `delegation-user:${jobId}:${submissionId}`, text)
    return this.status(runId, jobId)
  }

  /** A real user continues this child's history with freshly derived page authority when applicable. */
  async resumeFromUser(input: { runId: string; jobId: string; submissionId: string; text: string;
    permission: 'workspace' | 'full'; documentGrant?: import('../../../shared/workbench/toolPorts').NativeDocumentGrant }): Promise<DelegationJobSnapshot> {
    if (!input.submissionId || !input.text.trim()) throw new DelegationJobError('message-invalid', '续接消息身份或正文无效')
    const previous = await this.serial(input.jobId, () => this.load(input.jobId))
    if (!previous || previous.runId !== input.runId || previous.executionKind !== 'native')
      throw new DelegationJobError('job-not-authorized', '原生子任务来源无法核实')
    if (!previous.terminal || this.active.has(input.jobId)) throw new DelegationJobError('resume-running', '子任务仍在执行，请先等待或停止')
    const original = previous.nativeIntent ?? { goal: previous.goal ?? '继续原子任务', outputs: [...previous.expectedArtifacts] }
    const intent = { ...original, goal: `${original.goal}\n\n用户续接要求：${input.text}` }
    const jobId = `delegate-user-${documentDigest([input.runId, input.jobId, input.submissionId])}`
    const prior = this.userResumePreparations.get(jobId)
    if (prior) {
      if (prior.text !== input.text) throw new DelegationJobError('job-conflict', '同一续接编号已用于其他内容')
      return prior.work
    }
    const work = (async () => {
      let prepared!: () => void
      const preparation = new Promise<void>(resolve => { prepared = resolve })
      const opened = await this.nativeTask({ runId: input.runId, jobId, taskId: `user-resume:${input.submissionId}`,
        permission: input.permission, intent, documentGrant: input.documentGrant },
      { runId: input.runId, jobId: input.jobId, childRunId: previous.childRunId }, true, prepared)
      if (!opened.childRunId && !opened.terminal) {
        // Return a real child identity or a preparation failure. Do not wait for the model loop or poll the owner.
        await Promise.race([preparation, this.active.get(jobId)?.work ?? Promise.resolve()])
      }
      return this.status(input.runId, jobId)
    })()
    this.userResumePreparations.set(jobId, { text: input.text, work })
    try { return await work }
    finally { if (this.userResumePreparations.get(jobId)?.work === work) this.userResumePreparations.delete(jobId) }
  }

  /** Creates an isolated copy without letting the model choose a host write root. */
  async startManaged(input: ManagedDelegationInput): Promise<DelegationJobSnapshot> {
    const hasPreparedSources = input.sources !== undefined || input.prepareSources !== undefined
    const prepareSources = this.sourcePreparation(input)
    input = structuredClone({ ...input, sources: undefined, prepareSources: undefined })
    const materials = hasPreparedSources ? [...(input.materials ?? [])] : (input.materials ?? []).map(artifactName)
    if (new Set(materials).size !== materials.length)
      throw new DelegationJobError('invalid-materials', '委派资料重名')
    if (!path.isAbsolute(input.workspaceRoot)) throw new DelegationJobError('workspace-root', '委派工作空间根无效')
    const copyRoot = this.plannedCopy(input)
    const task = this.taskInput({ runId: input.runId, jobId: input.jobId, taskId: input.taskId, goal: input.goal,
      copyRoot, permission: input.permission, materials, expectedArtifacts: input.expectedArtifacts })
    const requestDigest = documentDigest({ ...task, workspaceRoot: path.resolve(input.workspaceRoot), sourceVersion: input.sourceVersion ?? 'current' })
    return this.startExecution(task, requestDigest, 'acp', async signal => {
      signal.throwIfAborted()
      if (hasPreparedSources) {
        const sources = await prepareSources(signal)
        task.materials = sources.map(source => source.name)
        return this.createTaskCopy(input.jobId, copyRoot, sources, true, signal)
      }
      const workspaceRoot = await fs.realpath(input.workspaceRoot)
      signal.throwIfAborted()
      if (!(await fs.stat(workspaceRoot)).isDirectory()) throw new DelegationJobError('workspace-root', '委派工作空间根不是文件夹')
      const actual = await this.createTaskCopy(input.jobId, copyRoot, [], false, signal)
      for (const name of materials) {
        signal.throwIfAborted()
        const source = await fs.realpath(path.join(workspaceRoot, ...name.split('/')))
        if (!inside(workspaceRoot, source)) throw new DelegationJobError('material-outside', '委派资料超出冻结工作空间')
        const before = await fs.stat(source)
        if (!before.isFile()) throw new DelegationJobError('material-invalid', '委派资料须为普通文件')
        const bytes = await fs.readFile(source, { signal })
        const after = await fs.stat(source)
        signal.throwIfAborted()
        if (bytes.byteLength !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
          throw new DelegationJobError('material-changed', '委派资料复制期间改变')
        const destination = path.join(actual, ...name.split('/'))
        await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
        signal.throwIfAborted()
        await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600, signal })
      }
      signal.throwIfAborted()
      return actual
    }, (active, onEvent, actual) => this.executeCodex(task, actual, active, onEvent))
  }

  private taskInput(input: DelegationJobInput, documentDelivery = false): DelegationJobInput {
    if (!input.runId || !input.taskId?.trim() || !input.goal?.trim()
      || !['workspace', 'full', 'read-only'].includes(input.permission) || !Array.isArray(input.expectedArtifacts)
      || !documentDelivery && input.expectedArtifacts.length < 1)
      throw new DelegationJobError('invalid-input', '委派目标、权限或声明成果无效')
    const expectedArtifacts = input.expectedArtifacts.map(artifactName)
    if (new Set(expectedArtifacts).size !== expectedArtifacts.length) throw new DelegationJobError('invalid-input', '委派声明成果重名')
    if (!path.isAbsolute(input.copyRoot)) throw new DelegationJobError('copy-root', '委派工作副本必须使用绝对路径')
    const copyRoot = path.resolve(input.copyRoot)
    if (copyRoot === this.copyRootBase || !inside(this.copyRootBase, copyRoot))
      throw new DelegationJobError('copy-root', '委派工作副本不在已批准的副本授权根内')
    return { ...structuredClone(input), copyRoot, expectedArtifacts }
  }

  async start(input: DelegationJobInput): Promise<DelegationJobSnapshot> {
    input = this.taskInput(input)
    const requestDigest = digest(JSON.stringify({ runId: input.runId, taskId: input.taskId, goal: input.goal,
      copyRoot: input.copyRoot, permission: input.permission, materials: input.materials ?? [], expectedArtifacts: input.expectedArtifacts }))
    return this.startExecution(input, requestDigest, 'acp', async signal => {
      signal.throwIfAborted()
      const copyRoot = await this.scopedCopy(input.copyRoot)
      signal.throwIfAborted()
      return copyRoot
    }, (active, onEvent, copyRoot) => this.executeCodex(input, copyRoot, active, onEvent))
  }

  private executeCodex(input: DelegationJobInput, copyRoot: string, active: Active, onEvent: (event: DelegationEvent) => void) {
    return this.runner.run({ runId: input.runId, jobId: input.jobId, taskId: input.taskId, goal: input.goal, copyRoot, permission: input.permission,
        materials: input.materials, expectedArtifacts: input.expectedArtifacts }, {
        signal: active.controller.signal, onEvent,
        onSession: async receipt => { await this.update(input.jobId, job => { job.acpSession = structuredClone(receipt) }) },
        onDomainRun: async runId => { await this.update(input.jobId, job => { job.externalRunIds = [...new Set([...(job.externalRunIds ?? []), runId])] }) },
        onReceipt: receipt => this.persistAcpReceipt(input.jobId, copyRoot, input.expectedArtifacts, false, active.controller.signal, receipt),
        verify: async ({ artifacts }) => ({ accepted: artifacts.length === input.expectedArtifacts.length
          && artifacts.every(artifact => artifact.bytes > 0), detail: '声明成果已在批准副本内回读；等待父任务审阅和正式交付。' }),
      })
  }

  private async startExecution(input: DelegationJobInput, requestDigest: string, executionKind: NonNullable<DelegationJobSnapshot['executionKind']>,
    prepare: TaskPreparation, execute: TaskExecution, userInitiatedResume = false, nativeScope?: NativeScope,
    textDelivery = false, nativeAcceptance?: NativeAcceptance): Promise<DelegationJobSnapshot> {
    return this.serial(input.jobId, async () => {
      if (!userInitiatedResume) this.assertRunning(input.runId)
      const prior = await this.load(input.jobId)
      if (prior) {
        if (prior.runId !== input.runId || prior.requestDigest !== requestDigest)
          throw new DelegationJobError('job-conflict', '委派作业身份已绑定另一请求')
        if (!this.active.has(input.jobId) && !terminal(prior.status)) {
          await this.settleInterrupted(prior)
        }
        return this.expose(prior)
      }
      const cancelled = await this.operationCancelled(input.runId, input.jobId)
      const jobRoot = this.folder(input.jobId)
      try {
        await fs.access(jobRoot)
        const entries = await fs.readdir(jobRoot)
        if (!cancelled || entries.some(name => name !== 'cancellation.json'))
          throw new DelegationJobError('job-create-unknown', '委派作业目录存在但没有完整回执，未重复启动执行器')
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      // Nothing asynchronous separates admission checks from registration.
      // cancelRun closes admission and aborts every registered controller before
      // waiting for persistence, so a Stop during save cannot launch late work.
      if (!userInitiatedResume) this.assertRunning(input.runId)
      const time = this.now().toISOString()
      const stopped = cancelled || this.cancelledOperations.get(input.jobId) === input.runId
      const job: Stored = { version: 1, taskId: input.taskId, runId: input.runId, jobId: input.jobId, requestDigest,
        status: stopped ? 'cancelled' : 'preparing', terminal: stopped, stopped, goal: input.goal, createdAt: time, updatedAt: time,
        ...(stopped ? { reason: '此操作已取消，尚未启动子执行器；父任务的后续新操作仍可继续。' } : {}),
        executionKind, billedAmount: null,
        ...(['native', 'acp'].includes(executionKind) ? { executionStarted: false } : {}),
        ...(nativeAcceptance?.intent ? { nativeIntent: structuredClone(nativeAcceptance.intent),
          target: nativeAcceptance.intent.target, role: nativeAcceptance.intent.role } : {}),
        ...(nativeAcceptance?.acpIntent ? { acpIntent: structuredClone(nativeAcceptance.acpIntent), role: nativeAcceptance.acpIntent.role } : {}),
        ...(nativeAcceptance?.frozenReview ? { frozenReview: structuredClone(nativeAcceptance.frozenReview) } : {}),
        ...(nativeAcceptance?.resumedFrom ? { resumedFrom: nativeAcceptance.resumedFrom } : {}),
        ...(nativeScope ? { nativeTreeRoot: nativeScope.rootRunId, nativeConcurrencyLimit: nativeScope.limit, scheduling: 'queued' as const } : {}),
        copyRoot: input.copyRoot, expectedArtifacts: input.expectedArtifacts, artifacts: [], logs: [], nextLogCursor: 0 }
      if (stopped) { await this.save(job); return this.expose(job) }
      const active: Active = { runId: input.runId, kind: executionKind, controller: new AbortController(), work: Promise.resolve(),
        ...(nativeAcceptance?.frozenReview ? { frozenReview: true } : {}),
        ...(nativeScope ? { native: { ...nativeScope, waits: 0, ready: false } } : {}) }
      this.active.set(input.jobId, active)
      const persisted = this.save(job)
      // Admission owns the current parent stage. Capture while its delegate call
      // is still pending, before returning a queued receipt or acquiring capacity.
      // The existing source wrapper races Stop; late read completion cannot start work.
      const captured = persisted.then(async () => {
        try { await nativeAcceptance?.capture(active.controller.signal); return undefined }
        catch (reason) { return { reason } }
      })
      active.work = captured.then(failure => this.execute(input.jobId, input, active, prepare, execute, textDelivery, failure)).finally(() => {
        active.native?.release?.()
        if (this.active.get(input.jobId) === active) this.active.delete(input.jobId)
      })
      void active.work.catch(() => undefined)
      await captured
      return this.expose(job)
    })
  }

  private async readArtifactSnapshot(jobId: string, copyRoot: string, name: string, allowEmpty = false, frozenSource = false) {
    const active = this.active.get(jobId), metrics = active?.snapshotMetrics
    let bytes: Uint8Array, source: string
    try {
      if (frozenSource) {
        let filename = copyRoot
        const parts = artifactName(name).split('/')
        for (const [index, part] of parts.entries()) {
          filename = path.join(filename, part)
          const stat = await fs.lstat(filename)
          if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()))
            throw new DelegationJobError('artifact-invalid', '冻结来源必须为副本内的普通文件，不能经过链接或目录替代文件')
        }
      }
      source = await fs.realpath(path.join(copyRoot, ...name.split('/')))
      if (!inside(copyRoot, source)) throw new DelegationJobError('artifact-outside', '委派成果离开批准副本')
      const stat = await fs.stat(source)
      if (!stat.isFile() || !stat.size && !allowEmpty) throw new DelegationJobError('artifact-invalid', '委派成果为空或类型无效')
      if (frozenSource && active?.frozenSnapshotFiles) bytes = await active.frozenSnapshotFiles.read(source, active.controller.signal)
      else {
        const readStarted = performance.now()
        bytes = await fs.readFile(source)
        metrics?.read(bytes, performance.now() - readStarted)
      }
      const after = await fs.stat(source)
      if (bytes.byteLength !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs
        || after.ctimeMs !== stat.ctimeMs || after.ino !== stat.ino || after.dev !== stat.dev)
        throw new DelegationJobError('artifact-changed', '委派成果读取期间发生变化')
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw new DelegationJobError('artifact-missing', `未找到${allowEmpty ? '成果依赖' : '声明成果'}文件“${name}”，无法封存。outputs 必须填写子任务实际保存的相对文件路径；可检查或续接原子任务补全。`)
      throw error
    }
    return { name, bytes, frozenFile: frozenSource ? source : undefined }
  }

  private rejectPlaceholder(result: DelegationExecutionResult, name: string): never {
    result.candidateComplete = false
    result.status = 'failed'
    throw new DelegationJobError('material-placeholder', name + ' 图片占位符尚未装配，未封存网页')
  }

  private async snapshotArtifactBytes(jobId: string, name: string, bytes: Uint8Array, frozenFile?: string): Promise<DelegationJobArtifact> {
    const metrics = this.active.get(jobId)?.snapshotMetrics, hash = metrics?.hash ?? digest
    const output = path.join(this.folder(jobId), 'artifacts', digest(name))
    await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 })
    try {
      if (frozenFile && await linkFrozenFile(frozenFile, output)) {
        if (metrics) metrics.value.io.linkedArtifacts++
      } else {
        await fs.writeFile(output, bytes, { flag: 'wx', mode: 0o600 })
        if (frozenFile) await fs.chmod(output, 0o400)
        if (metrics) { metrics.value.io.sealedFiles++; metrics.value.io.sealedBytes += bytes.byteLength }
      }
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      // A crash can follow sealing but precede the job receipt. Only identical
      // original bytes are idempotent; never overwrite an existing sealed result.
      const existing = await fs.readFile(output)
      metrics?.read(existing)
      if (existing.byteLength !== bytes.byteLength || hash(existing) !== hash(bytes))
        throw new DelegationJobError('artifact-conflict', '原封存成果与子运行结果不一致，未覆盖或重新执行')
    }
    return { name, digest: hash(bytes), byteLength: bytes.byteLength }
  }

  /** Save settled ACP outputs through this Job owner before publishing the original executor receipt. */
  private async persistAcpReceipt(jobId: string, copyRoot: string, outputs: readonly string[], textDelivery: boolean,
    signal: AbortSignal, receipt: DelegationExecutionResult): Promise<void> {
    const sealed = await this.sealExecutionResult(jobId, copyRoot, outputs, receipt, textDelivery, signal)
    await this.update(jobId, job => {
      job.executorReceipt = structuredClone(receipt)
      job.executorSealed = structuredClone(sealed)
    })
  }

  /** Live and recovered terminal runs use the same artifact closure and sealing owner. */
  private async sealExecutionResult(jobId: string, copyRoot: string, expectedArtifacts: readonly string[],
    result: DelegationExecutionResult, textDelivery: boolean, signal: AbortSignal, executionKind?: DelegationJobSnapshot['executionKind']): Promise<{
      artifacts: DelegationJobArtifact[]; diagnostics: string[] }> {
    const artifacts: DelegationJobArtifact[] = [], diagnostics: string[] = []
    if (result.status !== 'verified' || signal.aborted) return { artifacts, diagnostics }
    if (textDelivery) {
      if (!result.textDelivery?.text.trim())
        throw new DelegationJobError('text-delivery-missing', '原生文字子任务没有可封存的最终正文；未采用进度消息或摘要代替成果')
      result.candidateComplete = result.textDelivery.complete
      const entry = artifactName(expectedArtifacts[0]!)
      const text = result.candidateComplete && /\.html?$/i.test(entry) ? pageSource(result.textDelivery.text) : result.textDelivery.text
      let closure: Awaited<ReturnType<typeof delegationTextImages>> | undefined
      if (!this.active.get(jobId)?.frozenReview && /\.(?:html?|md|markdown)$/i.test(entry)) {
        try {
          closure = await delegationTextImages(await this.scopedCopy(copyRoot), entry, text, signal)
          for (const diagnostic of closure.diagnostics) diagnostics.push(`${entry}：${diagnostic.message}`)
        } catch (error) {
          signal.throwIfAborted()
          diagnostics.push(`${entry}：未能读取正文图片（${error instanceof Error ? error.message : String(error)}），已保留正文`)
        }
      }
      if (result.materialReceipt) {
        const files = closure?.siblingFiles
        const globals = materialScriptGlobals(text, files, files?.keys())
        if (hasMaterialPlaceholder(text, 'html', globals)) this.rejectPlaceholder(result, entry)
        if (files) for (const [name, bytes] of files)
          if (hasMaterialFilePlaceholder(name, bytes, globals)) this.rejectPlaceholder(result, name)
      }
      const bytes = result.materialReceipt?.cw04Handoff ? encodePortableHtml(text) : new TextEncoder().encode(text)
      artifacts.push(await this.snapshotArtifactBytes(jobId, entry, bytes))
      if (closure) for (const [name, bytes] of closure.images) {
        signal.throwIfAborted()
        try { artifacts.push(await this.snapshotArtifactBytes(jobId, artifactName(name), bytes)) }
        catch (error) { diagnostics.push(`${name}：图片未能封存（${error instanceof Error ? error.message : String(error)}）`) }
      }
    } else if (!result.documentDelivery) {
      const frozenBindings = (await this.load(jobId))?.frozenModuleBindings?.entries ?? []
      const metrics = this.active.get(jobId)?.snapshotMetrics
      const frozen = this.active.get(jobId)?.frozenSnapshotFiles
      const captureClosure = () => delegationArtifactClosure(copyRoot, expectedArtifacts, signal, frozenBindings, metrics,
        frozen ? filename => frozen.read(filename, signal) : undefined)
      const closure = await (metrics ? metrics.measure('dependencyAnalysis', captureClosure) : captureClosure())
      diagnostics.push(...closure.diagnostics)
      // Validate the entire material closure before sealing any of its captured bytes.
      const pending = new Map<string, Uint8Array>()
      for (const name of closure.names) {
        if (signal.aborted) break
        // A mechanical snapshot preserves exact source bytes, including legal empty
        // styles/resources. Production declarations still require nonempty results.
        try {
          const { bytes, frozenFile } = await this.readArtifactSnapshot(jobId, copyRoot, name,
            executionKind === 'snapshot' || !expectedArtifacts.includes(name), executionKind === 'snapshot')
          if (result.materialReceipt) pending.set(name, bytes)
          else artifacts.push(await this.snapshotArtifactBytes(jobId, name, bytes, frozenFile))
        }
        catch (error) {
          if (expectedArtifacts.includes(name)) throw error
          diagnostics.push(`${name}：成果依赖未能封存（${error instanceof Error ? error.message : String(error)}）；原入口及其他可用文件已保留`)
        }
      }
      const globals = materialScriptGlobals('', pending, pending.keys())
      for (const [name, bytes] of pending) {
        signal.throwIfAborted()
        if (hasMaterialFilePlaceholder(name, bytes, globals)) this.rejectPlaceholder(result, name)
      }
      for (const [name, bytes] of pending) {
        signal.throwIfAborted()
        artifacts.push(await this.snapshotArtifactBytes(jobId, name, bytes))
      }
      for (const artifact of artifacts) {
        const original = frozenBindings.find(entry => entry.name === artifact.name)
        if (!original) continue
        if (artifact.digest !== original.digest) throw new TaskSourceBindingError('封存源码在模块绑定捕获后改变，未沿用旧解释')
        artifact.moduleBindings = validateSealedTaskModuleBindings(original.moduleBindings, artifacts)
      }
    }
    return { artifacts, diagnostics }
  }

  /** Called under the existing job serialization lock; never restarts an executor. */
  private async settleInterrupted(job: Stored): Promise<void> {
    const messages: string[] = []
    if (job.executionKind === 'acp' && job.executorReceipt) {
      const result = job.executorReceipt
      try {
        if (result.taskId !== job.taskId || result.acpSession?.nativeSessionId !== job.acpSession?.nativeSessionId)
          throw new Error('ACP 原回执身份不一致')
        job.stopped ||= this.stoppedRuns.has(job.runId) || await this.operationCancelled(job.runId, job.jobId)
        const sealed = job.executorSealed
        if (result.status === 'verified' && !sealed) throw new Error('原候选封存未持久化，不能采用重启后当前文件代替')
        for (const artifact of sealed?.artifacts ?? []) {
          const bytes = await fs.readFile(path.join(this.folder(job.jobId), 'artifacts', digest(artifact.name)))
          if (bytes.byteLength !== artifact.byteLength || digest(bytes) !== artifact.digest) throw new Error('原ACP封存成果已变化')
        }
        job.artifacts = job.stopped ? [] : sealed?.artifacts ?? []
        job.status = job.stopped ? result.status === 'cancelled' || result.status === 'verified' ? 'cancelled' : 'unknown'
          : result.status === 'verified' ? 'ready' : result.status
        job.reason = result.reason
        this.recordExecutionResult(job, result)
        messages.push('已读取原 ACP 终态回执及原封存字节；未启动新会话、重发 prompt 或重放工具。')
      } catch (error) { job.status = 'unknown'; job.artifacts = []; job.reason = `ACP 原回执尚不能结算，未重新执行：${error instanceof Error ? error.message : String(error)}` }
      job.terminal = true; job.updatedAt = this.now().toISOString(); await this.save(job, messages); return
    }
    if (job.executionStarted === false && (job.executionKind === 'native' || job.executionKind === 'acp')) {
      job.stopped ||= this.stoppedRuns.has(job.runId) || await this.operationCancelled(job.runId, job.jobId)
      job.status = job.stopped ? 'cancelled' : 'failed'
      job.reason = job.stopped ? '准备期间已取消，尚未启动子执行器。' : '宿主重启中断了作业准备，尚未启动子执行器。'
      if (!job.stopped) job.failure = { phase: 'preparation', code: 'delegation-preparation-failed' }
      job.terminal = true; job.updatedAt = this.now().toISOString()
      await this.save(job); return
    }
    if (job.executionKind !== 'native' || !job.childRunId || !this.nativeRunner?.settleExisting) {
      job.status = 'unknown'; job.terminal = true; job.updatedAt = this.now().toISOString()
      job.reason = '宿主重启后外部执行结果未知；未自动重试或应用副本变化。'
      await this.save(job); return
    }
    const active: Active = { runId: job.runId, kind: 'native', controller: new AbortController(), work: Promise.resolve(),
      frozenReview: !!job.frozenReview }
    this.active.set(job.jobId, active)
    active.work = (async () => {
      let result: DelegationExecutionResult | undefined
      try {
        if (job.stopped || this.stoppedRuns.has(job.runId) || await this.operationCancelled(job.runId, job.jobId)) active.controller.abort()
        result = await this.nativeRunner!.settleExisting!({ runId: job.runId, jobId: job.jobId,
          childRunId: job.childRunId!, copyRoot: job.copyRoot, delivery: job.nativeIntent?.delivery,
          materialHandoff: job.materialHandoff, scopedCopy: () => this.scopedCopy(job.copyRoot),
          ...(job.nativeTargets ? { nativeTargets: job.nativeTargets } : {}),
          ...(job.frozenReview ? { frozenReview: job.frozenReview } : {}),
          ...(!job.resumedFrom && job.taskId ? { taskId: job.taskId } : {}), stopped: active.controller.signal.aborted })
        const copyRoot = result.status === 'verified' && !active.controller.signal.aborted
          && job.nativeIntent?.delivery !== 'text' && !result.documentDelivery ? await this.scopedCopy(job.copyRoot) : job.copyRoot
        const sealed = await this.sealExecutionResult(job.jobId, copyRoot, job.expectedArtifacts, result,
          job.nativeIntent?.delivery === 'text', active.controller.signal)
        job.stopped ||= active.controller.signal.aborted
        job.artifacts = job.stopped ? [] : sealed.artifacts
        job.status = job.stopped ? result.status === 'cancelled' || result.status === 'verified' ? 'cancelled' : 'unknown'
          : result.status === 'verified' ? 'ready' : result.status
        job.reason = result.reason
        messages.push(`已按原父作业和子运行身份核对回执；未启动或重放模型与工具。${sealed.diagnostics.join('；')}`)
        this.recordExecutionResult(job, result)
      } catch (error) {
        job.stopped ||= active.controller.signal.aborted
        job.status = 'unknown'; job.artifacts = []
        job.reason = `原生子运行结果尚不能结算，未重新执行：${error instanceof Error ? error.message : String(error)}`
        if (result) this.recordExecutionResult(job, result)
      }
      job.terminal = terminal(job.status); job.updatedAt = this.now().toISOString()
      await this.save(job, messages)
    })()
    try { await active.work }
    finally { if (this.active.get(job.jobId) === active) this.active.delete(job.jobId) }
  }

  /** Executor facts survive a later artifact failure; they do not make the job ready. */
  private recordExecutionResult(job: Stored, result: DelegationExecutionResult): void {
    if (result.externalRunIds) job.externalRunIds = [...result.externalRunIds]
    if (result.acpSession) job.acpSession = structuredClone(result.acpSession)
    if (result.documentDelivery) job.documentDelivery = structuredClone(result.documentDelivery)
    job.account = result.account; job.cliVersion = result.cliVersion; job.threadId = result.threadId
    if (result.configuredModel) job.configuredModel = result.configuredModel
    if (result.configuredSpeed) job.configuredSpeed = result.configuredSpeed
    job.actualModel = result.actualModel; job.connectionId = result.connectionId; job.usage = result.usage
    job.requestId = result.requestId; job.candidateComplete = result.candidateComplete
    if (result.materialReceipt) job.materialReceipt = structuredClone(result.materialReceipt)
    if (result.pageSteps?.length) job.pageSteps = structuredClone(result.pageSteps)
    if (result.childRunId !== undefined) job.childRunId = result.childRunId
    job.exitCode = result.exitCode
    if (job.nativeIntent?.delivery === 'text' || job.acpIntent?.delivery === 'text') {
      const completeness = result.candidateComplete === true ? '完整' : result.candidateComplete === false ? '不完整' : '完整程度未确认'
      const report = job.status === 'ready' && !job.stopped ? job.artifacts.find(artifact => artifact.name === job.expectedArtifacts[0]) : undefined
      job.summary = report && job.frozenReview ? result.textDelivery?.text : report
        ? `文字成果已封存（${completeness}）；正文按需读取 source=${delegationArtifactSource(job.jobId, report.name)}。`
        : `文字交付 ${job.status}；候选${completeness}；无可交付的封存正文。`
    } else if (job.nativeIntent?.delivery === 'document' && job.documentDelivery) {
      job.summary = `正式页${job.documentDelivery.target.surfaceId}：${job.documentDelivery.status}，已记录${job.documentDelivery.commits.length}项真实事务回执；工程保存和整体验收分别以实际结果为准。`
        + (result.summary ? `\n子助手最终报告（作者陈述，不替代宿主事务或独立验收）：\n${result.summary}` : '')
    } else job.summary = job.executionKind === 'readonly' ? result.summary : result.summary?.slice(0, 8000)
  }

  private async execute(jobId: string, input: DelegationJobInput, active: Active, prepare: TaskPreparation, execute: TaskExecution,
    textDelivery: boolean, captureFailure?: { reason: unknown }): Promise<void> {
    let result: DelegationExecutionResult | undefined
    let executionStarted = false
    try {
      active.controller.signal.throwIfAborted()
      if (captureFailure) throw captureFailure.reason
      if (active.native) {
        active.native.release = await this.nativeCapacity.acquire(active.native.rootRunId, active.native.limit, active.controller.signal)
        await this.update(jobId, job => { job.scheduling = 'executing' })
      }
      const copyRoot = await prepare(active.controller.signal)
      active.controller.signal.throwIfAborted()
      await this.update(jobId, job => { job.copyRoot = copyRoot; job.expectedArtifacts = input.expectedArtifacts;
        if (!job.stopped) job.status = 'running'
        if (active.kind === 'native' || active.kind === 'acp') job.executionStarted = true })
      active.controller.signal.throwIfAborted()
      executionStarted = true
      let queued = false
      result = await execute(active, event => {
        const pending = active.pendingLogs ??= []
        pending.push({ time: Date.now(), kind: event.kind, message: event.detail })
        if (queued) return
        queued = true
        // One queued publication per burst. A failed write leaves the batch
        // pending for the next read or settlement under the same job lock.
        void this.update(jobId, () => { queued = false }).catch(() => { queued = false })
      }, copyRoot)
      const staged = active.kind === 'acp' ? (await this.serial(jobId, () => this.load(jobId)))?.executorSealed : undefined
      const seal = () => this.sealExecutionResult(jobId, copyRoot, input.expectedArtifacts, result!, textDelivery, active.controller.signal, active.kind)
      const { artifacts, diagnostics: artifactDiagnostics } = active.controller.signal.aborted
        ? { artifacts: [], diagnostics: [] } : result.status === 'verified' && staged ? staged
          : await (active.snapshotMetrics ? active.snapshotMetrics.measure('sealing', seal) : seal())
      const settle = () => this.update(jobId, (job, messages) => {
        job.reason = result!.reason.slice(0, 1000); job.artifacts = artifacts
        if (result!.reason.length > 1000) messages.push(result!.reason)
        if (result!.diagnostic) messages.push(result!.diagnostic)
        for (const message of artifactDiagnostics) messages.push(message)
        job.stopped ||= active.controller.signal.aborted
        job.status = job.stopped
          ? result!.status === 'cancelled' || result!.status === 'verified' ? 'cancelled' : 'unknown'
          : result!.status === 'verified' ? 'ready' : result!.status
        if (job.stopped && result!.status === 'verified') job.reason = result!.documentDelivery
          ? '作业已停止；已提交页面修改以原事务回执为准，停止后未继续写入。' : '作业已停止；执行已结束，迟到候选未采用'
        this.recordExecutionResult(job, result!)
      })
      if (active.snapshotMetrics) await active.snapshotMetrics.measure('receiptSettlement', settle)
      else await settle()
    } catch (error) {
      const detail = error instanceof Error ? error.message : '委派作业失败'
      const message = active.kind === 'native' && !executionStarted && !active.controller.signal.aborted
        ? `原生子任务准备失败，尚未启动子运行：${detail}` : detail
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code
        ? error.code : executionStarted ? 'delegation-execution-failed' : 'delegation-preparation-failed'
      await this.update(jobId, (job, messages) => {
        job.stopped ||= active.controller.signal.aborted
        job.status = active.controller.signal.aborted
          ? !executionStarted || result?.status === 'verified' || result?.status === 'cancelled' ? 'cancelled' : 'unknown'
          : 'failed'
        job.reason = message.slice(0, 1000)
        if (!active.controller.signal.aborted) job.failure = { phase: executionStarted ? 'execution' : 'preparation', code }
        messages.push(message)
        if (result) this.recordExecutionResult(job, result)
      }).catch(() => undefined)
    } finally {
      if (active.snapshotMetrics) {
        // Cancellation of an already-ready Job must keep its immutable history.
        // The original durable terminal state, not a late AbortSignal, decides cleanup.
        const cancelled = active.controller.signal.aborted ? await this.serial(jobId, () => this.load(jobId)) : undefined
        if (cancelled?.stopped && cancelled.status !== 'ready' && active.ownedSnapshotCopy) {
          try {
            await active.snapshotMetrics.measure('cancelCleanup', async () => {
              await fs.rm(active.ownedSnapshotCopy!, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
              await fs.rm(path.join(this.folder(jobId), 'artifacts'), { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
            })
          } catch (error) {
            await this.update(jobId, (_, messages) => {
              messages.push(`取消后的冻结副本清理未完成：${error instanceof Error ? error.message : String(error)}`)
            }).catch(() => undefined)
          }
        }
        active.snapshotMetrics.finish()
        await this.update(jobId, job => { job.snapshotPerformance = structuredClone(active.snapshotMetrics!.value) }).catch(() => undefined)
      }
    }
  }

  async status(runId: string, jobId: string): Promise<DelegationJobSnapshot> {
    const job = await this.serial(jobId, async () => {
      const value = await this.load(jobId)
      if (!value) throw new DelegationJobError('unknown-job', '委派作业不存在')
      if (value.runId !== runId) throw new DelegationJobError('job-not-authorized', '委派作业不属于当前运行')
      if (!this.active.has(jobId) && !terminal(value.status)) {
        await this.settleInterrupted(value)
      }
      return value
    })
    return this.expose(job)
  }
  /** Display lookup for a host publication receipt that already authorized this exact Job. */
  async publishedChildJob(jobId: string): Promise<DelegationJobSnapshot | undefined> {
    const job = await this.serial(jobId, () => this.load(jobId))
    if (job?.executionKind === 'native' || job?.executionKind === 'readonly') return this.expose(job)
  }
  async wait(runId: string, jobId: string, milliseconds: number, signal?: AbortSignal, callerRunId = runId): Promise<DelegationJobSnapshot> {
    const current = await this.status(runId, jobId)
    if (current.terminal || milliseconds <= 0 || signal?.aborted) return current
    const waitingEntry = [...this.active.entries()].find(([, value]) => value.native?.childRunId === callerRunId)
    const waiting = waitingEntry?.[1]
    const native = waiting?.native && waiting.native.rootRunId === current.nativeTreeRoot ? waiting.native : undefined
    const caller = native && waiting!.controller.signal
    try {
      if (native && !native.waits++) {
        // Keep the lease if publishing the transition fails. There is then no
        // second transition that could mask the original persistence error.
        await this.update(waitingEntry![0], job => { job.scheduling = 'waiting' })
        native.release?.(); native.release = undefined
      }
      await waitForHostWork(this.active.get(jobId)?.work, milliseconds,
        caller && signal && caller !== signal ? AbortSignal.any([caller, signal]) : caller ?? signal)
    } finally {
      // The deadline bounds observing the job. Resuming a live caller still
      // requires a tree slot, even if its observation timed out or was cancelled.
      if (native && !--native.waits && !native.release && caller && !caller.aborted) {
        try { native.release = await this.nativeCapacity.acquire(native.rootRunId, native.limit, caller) }
        catch (error) { if (!caller.aborted || error !== caller.reason) throw error }
        if (native.release) await this.update(waitingEntry![0], job => { job.scheduling = 'executing' })
      }
    }
    return this.status(runId, jobId)
  }
  /** Desktop has observed the child Engine's terminal state; await only this job's remaining candidate sealing. */
  async settleNativeChild(runId: string, jobId: string): Promise<DelegationJobSnapshot> {
    const job = await this.status(runId, jobId)
    if (job.executionKind !== 'native') throw new DelegationJobError('invalid-job', '只有原生子任务拥有子运行封存阶段')
    await this.active.get(jobId)?.work
    return this.status(runId, jobId)
  }
  private async readLogs(job: Stored): Promise<DelegationJobLog['entries']> {
    if (!job.logBytes) return job.logs
    const data = await fs.readFile(path.join(this.folder(job.jobId), 'logs.jsonl'))
    if (data.length < job.logBytes) throw new DelegationJobError('job-corrupt', '委派日志缺少已发布的记录')
    const lines = data.toString('utf8', 0, job.logBytes).trimEnd().split('\n')
    return [...job.logs, ...lines.map(line => JSON.parse(line))]
  }
  async logs(runId: string, jobId: string, after = 0, limit = 100): Promise<DelegationJobLog> {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1)
      throw new DelegationJobError('invalid-page', '委派日志分页无效：after 须为非负安全整数，limit 须为正安全整数；用 nextCursor 继续读取。')
    await this.status(runId, jobId)
    return this.serial(jobId, async () => {
      const job = await this.load(jobId)
      if (!job) throw new DelegationJobError('unknown-job', '委派作业不存在')
      if (this.active.get(jobId)?.pendingLogs?.length) await this.save(job)
      const entries = (await this.readLogs(job)).filter(entry => entry.cursor > after).slice(0, Math.min(limit, 100))
      return { entries, nextCursor: entries.at(-1)?.cursor ?? after }
    })
  }
  async cancel(runId: string, jobId: string): Promise<DelegationJobSnapshot> {
    const active = this.active.get(jobId)
    if (active && active.runId !== runId) throw new DelegationJobError('job-not-authorized', '委派作业不属于当前运行')
    // Revoke preparation immediately; disk receipts can be awaited afterwards.
    active?.controller.abort()
    const current = await this.status(runId, jobId)
    if (current.terminal) return current
    await this.update(jobId, job => {
      job.stopped = true
      if (!terminal(job.status)) { job.status = 'unknown'; job.reason = '正在撤销委派；外部进程和副作用待核对。' }
    })
    await waitForHostWork(active?.work, 5000)
    return this.status(runId, jobId)
  }
  /** Host-only cancellation by the original operation identity, even before its receipt exists. */
  async cancelPending(runId: string, jobId: string): Promise<void> {
    if (!runId) throw new DelegationJobError('invalid-job', '委派操作缺少所属运行')
    this.folder(jobId)
    const active = this.active.get(jobId), previous = this.cancelledOperations.get(jobId)
    if (active && active.runId !== runId || previous && previous !== runId)
      throw new DelegationJobError('job-not-authorized', '委派作业不属于当前运行')
    // Synchronous closure covers the gap before startExecution registers a controller.
    this.cancelledOperations.set(jobId, runId)
    active?.controller.abort()
    const exists = await this.serial(jobId, async () => {
      const job = await this.load(jobId)
      if (job && job.runId !== runId) {
        if (!previous) this.cancelledOperations.delete(jobId)
        throw new DelegationJobError('job-not-authorized', '委派作业不属于当前运行')
      }
      const filename = this.cancellationFile(jobId)
      await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 })
      try {
        const file = await fs.open(filename, 'wx', 0o600)
        try { await file.writeFile(JSON.stringify({ version: 1, runId, jobId })); await file.sync() }
        finally { await file.close() }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        await this.operationCancelled(runId, jobId)
      }
      return !!job
    })
    if (exists) await this.cancel(runId, jobId)
  }
  /** Called after the parent Gateway has revoked its canonical write authority. */
  async cancelRun(runId: string) {
    this.stoppedRuns.add(runId)
    for (const [jobId, plan] of this.localPlans) if (plan.runId === runId) this.localPlans.delete(jobId)
    for (const [jobId, preparation] of this.localPreparations) if (preparation.runId === runId) this.localPreparations.delete(jobId)
    const active = [...this.active.entries()].filter(([, value]) => value.runId === runId)
    for (const [, value] of active) value.controller.abort()
    // A start receipt can still be in flight for an already registered job.
    const receipts = new Map(active.map(([jobId]) => [jobId, this.cancel(runId, jobId)]))
    await Promise.allSettled(receipts.values())
    return receipts
  }
  async readArtifact(runId: string, jobId: string, name: string): Promise<{
    artifact: DelegationJobArtifact; bytes: Uint8Array; candidateComplete?: boolean; childRunId?: string }> {
    const job = await this.status(runId, jobId), safe = artifactName(name)
    if (job.status !== 'ready' || job.stopped) throw new DelegationJobError('artifact-not-ready', '委派成果尚未完成或已停止')
    const artifact = job.artifacts.find(value => value.name === safe)
    if (!artifact) throw new DelegationJobError('unknown-artifact', '成果未在作业封存清单中')
    const bytes = await fs.readFile(path.join(this.folder(jobId), 'artifacts', digest(safe)))
    if (digest(bytes) !== artifact.digest || bytes.byteLength !== artifact.byteLength)
      throw new DelegationJobError('artifact-changed', '委派成果封存副本已变化，未交付')
    return { artifact, bytes, ...(job.candidateComplete !== undefined ? { candidateComplete: job.candidateComplete } : {}),
      ...(job.childRunId ? { childRunId: job.childRunId } : {}) }
  }
}
