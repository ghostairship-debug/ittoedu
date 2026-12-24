import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import type { ModelUsage } from '../../../shared/workbench/modelProvider'
import { AcpDelegationRunner, type AcpDelegationRunnerOptions } from './AcpDelegationRunner'

/** One external loop over an approved copy. The parent job owns persistence and any document commit. */
export interface CodexDelegationRequest {
  taskId: string
  runId?: string
  jobId?: string
  goal: string
  copyRoot: string
  executablePath?: string
  permission: ExecutionPermissionMode
  /** Relative paths inside copyRoot. These are read back, not automatically committed. */
  materials?: readonly string[]
  expectedArtifacts: readonly string[]
}

export interface DelegationArtifact {
  path: string
  bytes: number
}

export interface DelegationEvent {
  kind: 'started' | 'activity' | 'message' | 'finished' | 'error' | 'stdout' | 'stderr'
  detail: string
}

export interface DelegationVerification {
  accepted: boolean
  detail: string
}

/** One runner receipt; local work must not inherit the CLI's model/account claims. */
export interface DelegationExecutionResult {
  pageSteps?: unknown[]
  materialReceipt?: import('../execution/materialHandoff').MaterialReceipt
  acpSession?: import('../../../shared/workbench/acp').AcpWorkerSessionReceipt
  documentDelivery?: import('../../../shared/workbench/toolPorts').NativeDocumentDelivery
  taskId: string
  status: 'unconfigured' | 'verified' | 'failed' | 'cancelled' | 'unknown'
  /** Model and speed requested from the installed CLI, not an assertion about provider billing. */
  configuredModel?: string
  configuredSpeed?: string
  cliVersion?: string
  account?: string
  actualModel?: string
  connectionId?: string
  usage?: ModelUsage
  /** Identity of a provider request, when the adapter can report it. */
  requestId?: string
  /** A readable candidate may be useful even when the provider ended before completing it. */
  candidateComplete?: boolean
  /** Native agents keep their authoritative history in the existing execution run store. */
  childRunId?: string
  externalRunIds?: string[]
  threadId?: string
  exitCode?: number | null
  artifacts: DelegationArtifact[]
  summary?: string
  /** Native terminal reply only; progress and compact summaries are not a text deliverable. */
  textDelivery?: { text: string; complete: boolean }
  verification?: DelegationVerification
  reason: string
  /** Bounded local diagnostic only; never part of an agent prompt or success claim. */
  diagnostic?: string
  diagnosticFile?: string
  /** External disk effects need FileService review; no document transaction is performed here. */
  externalChangesPossible: boolean
}
export type CodexDelegationResult = DelegationExecutionResult

export interface CodexDelegationRunOptions {
  signal?: AbortSignal
  onEvent?(event: DelegationEvent): void
  onSession?(receipt: import('../../../shared/workbench/acp').AcpWorkerSessionReceipt): Promise<void>
  onReceipt?(receipt: DelegationExecutionResult): Promise<void>
  onDomainRun?(runId: string): Promise<void>
  /** Must inspect the actual result. Exit zero and a model claim never count as acceptance. */
  verify(input: { copyRoot: string; artifacts: readonly DelegationArtifact[]; summary: string }): Promise<DelegationVerification>
  /** A backend can only certify cancellation after its process tree and access have ended. */
  confirmStopped?(): Promise<boolean>
}

/** The selected backend must sandbox model-generated tools within the checked copy. */
export interface CodexDelegationBoundaryPort {
  assertReady(copyRoot: string, permission: 'read-only' | 'workspace', executable: string, options?: { signal?: AbortSignal }): Promise<boolean>
  launchRestricted(input: { copyRoot: string; permission: 'read-only' | 'workspace'; executable: string;
    args: readonly string[]; options: SpawnOptionsWithoutStdio; signal?: AbortSignal }): ChildProcessWithoutNullStreams
  /** True only after this launch and its descendants were terminated, or had already exited. */
  stopRestricted(child: ChildProcessWithoutNullStreams): Promise<boolean>
}

export interface CodexDelegationRunnerOptions {
  acp?: Pick<AcpDelegationRunner, 'run'>
  acpOptions?: AcpDelegationRunnerOptions
  /** Compatibility only. Model execution no longer enters the dedicated Codex boundary. */
  boundary?: CodexDelegationBoundaryPort
  /** Defaults to local, non-generating CLI inspection. Injectable for process fixtures. */
  inspectCli?: (executable: string, options?: { signal?: AbortSignal }) => Promise<CodexCliInspection>
}

export interface CodexCliInspection {
  ready: boolean
  reason: string
  version?: string
  account?: 'ChatGPT'
}


/** Mechanical LocalToolRunner still uses the installed CLI's non-model sandbox command. */
export async function discoverNativeCodexExecutable(): Promise<string | null> {
  const searchPath = process.env.Path || process.env.PATH || ''
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  for (const directory of searchPath.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(directory, name)
    try { if ((await fs.stat(candidate)).isFile()) return await fs.realpath(candidate) }
    catch { /* Try the next PATH entry. */ }
  }
  return null
}

/** Historical import compatibility. Native model/login preflight is now owned by ACP initialization. */
export async function inspectCodexCli(_executable: string, _options: { signal?: AbortSignal } = {}): Promise<CodexCliInspection> {
  return { ready: false, reason: 'Codex 委派已迁入 ACP；通过 ACP discovery/initialize 核对已安装渠道与原生配置' }
}

/** Compatibility entry only. There is no second Codex process loop, fixed model, or private JSONL parser. */
export class CodexDelegationRunner {
  private readonly acp: Pick<AcpDelegationRunner, 'run'>
  constructor(options: CodexDelegationRunnerOptions = {}) {
    this.acp = options.acp ?? new AcpDelegationRunner(options.acpOptions)
  }

  run(request: CodexDelegationRequest, options: CodexDelegationRunOptions): Promise<CodexDelegationResult> {
    if (request.executablePath) return Promise.resolve({ taskId: request.taskId, status: 'unconfigured',
      artifacts: [], externalChangesPossible: false,
      reason: '旧 Codex 原生可执行文件参数不能作为 ACP 入口；请使用已配置的 ACP Agent，未执行旧专用模型循环' })
    return this.acp.run({ runId: request.runId ?? request.taskId, jobId: request.jobId ?? request.taskId,
      taskId: request.taskId, goal: request.goal, copyRoot: request.copyRoot, permission: request.permission,
      executor: { kind: 'acp', agentId: 'codex' }, materials: request.materials,
      expectedArtifacts: request.expectedArtifacts }, options)
  }
}
