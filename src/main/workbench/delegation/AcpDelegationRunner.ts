import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isAcpExternalAgentId } from '../../../shared/workbench/acp'
import type { AcpWorkerExecutor, AcpWorkerSessionReceipt } from '../../../shared/workbench/acp'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { TaskCapabilitySelection } from '../../../shared/workbench/taskCapabilities'
import { formatTaskSkillContext } from '../../../core/tools/SkillTools'
import type { AcpAgentSession, AcpPermissionRequest, AcpSessionOptions, AcpTransport } from '../external/acp/AcpAgentSession'
import { discoverAcpAgents, type AcpAgentLaunch } from '../external/acp/AcpAgentDiscovery'
import { acpConnectionFacts, acpMcpServers, acpPublicMessage, acpTurnOutcome, type AcpDomainBinding } from '../external/acp/AcpAgentHost'
import { acpConnectionLaunch, acpFailureMessage as message, initializeAcpConnection } from '../external/acp/AcpConnection'
import type { CodexDelegationRunOptions, DelegationArtifact, DelegationExecutionResult } from './CodexDelegationRunner'

export interface AcpDelegationRequest extends TaskCapabilitySelection {
  runId: string
  jobId: string
  taskId: string
  goal: string
  copyRoot: string
  permission: ExecutionPermissionMode
  executor: AcpWorkerExecutor
  delivery?: 'files' | 'text'
  materials?: readonly string[]
  sources?: readonly (Pick<PreparedTaskSource, 'source' | 'name' | 'version' | 'mimeType'> & { text?: string })[]
  sharedBrief?: string
  requirements?: { source: string; path: string; version?: string }
  /** Same bounded projection as native workers; full bytes remain at requirements.path. */
  handoff?: unknown
  expectedArtifacts: readonly string[]
}

/** The same Gateway binding as interactive ACP, scoped by the existing job owner. */
export interface AcpWorkerBinding extends AcpDomainBinding {
  permissionPolicy?(request: AcpPermissionRequest, signal: AbortSignal): string | undefined | Promise<string | undefined>
}

export interface AcpDelegationRunOptions extends CodexDelegationRunOptions {
  onDomainRun?(runId: string): Promise<void>
  /** Persist protocol identity before the first prompt can be sent. */
  onSession?(receipt: AcpWorkerSessionReceipt): Promise<void>
  /** Persist the settled result through the original Job's sealing callback. No model history. */
  onReceipt?(receipt: DelegationExecutionResult): Promise<void>
}

export interface AcpDelegationRunnerOptions {
  runtimeDirectory?: string
  discover?(cwd: string): ReturnType<typeof discoverAcpAgents>
  createTransport?(launch: AcpAgentLaunch, cwd: string): AcpTransport
  createBinding?(request: AcpDelegationRequest, signal?: AbortSignal, hooks?: { onDomainRun(runId: string): Promise<void> }): Promise<AcpWorkerBinding>
  sessionOptions?: Pick<AcpSessionOptions, 'requestTimeoutMs' | 'cancellationTimeoutMs' | 'beforeCancelTimeoutMs' | 'promptIdleTimeoutMs'>
}

function relativeFile(root: string, name: string): string {
  if (!name || path.isAbsolute(name) || /[\0\\]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..'))
    throw new Error('ACP 材料和成果必须使用副本内的普通相对路径')
  const filename = path.resolve(root, name)
  if (filename === root || !isInsideRoot(root, filename)) throw new Error('ACP 文件超出原作业副本')
  return filename
}

async function readArtifact(root: string, name: string): Promise<DelegationArtifact> {
  const filename = relativeFile(root, name), actual = await fs.realpath(filename)
  const before = await fs.stat(actual)
  if (!isInsideRoot(root, actual) || !before.isFile()) throw new Error('ACP 成果不在原作业副本内')
  const bytes = await fs.readFile(actual), after = await fs.stat(actual)
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || bytes.byteLength !== before.size)
    throw new Error('ACP 成果在回读期间改变')
  return { path: actual, bytes: bytes.byteLength }
}

/** One independent native ACP session per job. The runner owns no transcript or document writer. */
export class AcpDelegationRunner {
  constructor(private readonly options: AcpDelegationRunnerOptions = {}) {}

  async availability(executor: AcpWorkerExecutor, cwd: string): Promise<{ ready: boolean; reason: string }> {
    if (executor.kind !== 'acp' || !isAcpExternalAgentId(executor.agentId))
      return { ready: false, reason: '未知 ACP 执行器；未切换为其他模型或渠道' }
    const found = await (this.options.discover?.(cwd) ?? discoverAcpAgents({ cwd, runtimeDirectory: this.options.runtimeDirectory }))
    const agent = found.agents.find(value => value.id === executor.agentId)
    if (this.options.runtimeDirectory && !this.options.discover && !agent?.manualInstallation && (agent?.readiness === 'missing' || agent?.readiness === 'adapter_missing'))
      return { ready: true, reason: '连接所选 Agent 时将自动准备缺少的本机组件，原生认证和模型能力待核对' }
    return { ready: found.launches.some(value => value.id === executor.agentId),
      reason: agent?.detail ?? '尚未发现所选 Agent 的 ACP 入口，未切换执行器' }
  }

  async run(request: AcpDelegationRequest, options: AcpDelegationRunOptions): Promise<DelegationExecutionResult> {
    request = structuredClone(request)
    const result: DelegationExecutionResult = { taskId: request.taskId, status: 'unconfigured', artifacts: [],
      externalChangesPossible: false, reason: '' }
    let session: AcpAgentSession | undefined, binding: AcpWorkerBinding | undefined
    const messages = new Map<string, string>()
    let prompted = false, root = '', diagnostic = '', cancelled = false
    let stopped: Promise<void> | undefined, stopFailure: unknown
    const notify = (kind: 'started' | 'activity' | 'message' | 'finished' | 'error', detail: string) => {
      try { options.onEvent?.({ kind, detail }) } catch { /* A presentation observer cannot change native execution. */ }
    }
    const stop = () => {
      cancelled = true
      stopped ??= (async () => {
        // Calling revoke installs the Gateway barrier before native cancellation awaits.
        try { await binding?.revoke('cancel') } catch (error) { stopFailure = error }
        try { if (session?.snapshot.phase === 'prompting') await session.cancel() } catch (error) { stopFailure ??= error }
        try { await session?.close() } catch (error) { stopFailure ??= error }
      })()
    }
    options.signal?.addEventListener('abort', stop, { once: true })
    try {
      options.signal?.throwIfAborted()
      if (!request.runId || !request.jobId || !request.taskId || !request.goal.trim() || !path.isAbsolute(request.copyRoot))
        throw new Error('ACP 作业身份、目标或副本无效')
      if (request.executor.kind !== 'acp' || !isAcpExternalAgentId(request.executor.agentId))
        throw new Error('ACP 执行器无效；内置 worker 不经过 ACP')
      root = await fs.realpath(request.copyRoot)
      if (!(await fs.stat(root)).isDirectory()) throw new Error('ACP 副本不是目录')
      for (const name of request.expectedArtifacts) relativeFile(root, name)
      for (const name of request.materials ?? []) await readArtifact(root, name)
      const startup = { ...this.options, cwd: root, signal: options.signal,
        onProgress: (detail: string) => { if (!options.signal?.aborted) notify('activity', detail) },
        onStderr: (text: string) => { diagnostic = (diagnostic + text).slice(-4000) } }
      const preparedLaunch = await acpConnectionLaunch(request.executor.agentId, startup)
      options.signal?.throwIfAborted()
      binding = await this.options.createBinding?.({ ...request, copyRoot: root }, options.signal, {
        onDomainRun: async runId => {
          result.externalRunIds = [...new Set([...(result.externalRunIds ?? []), runId])]
          await options.onDomainRun?.(runId)
        },
      })
      options.signal?.throwIfAborted()
      if (binding && await fs.realpath(binding.cwd) !== root) throw new Error('ACP 领域绑定不是此作业的独立副本')
      const { session: connected, initialized, launch } = await initializeAcpConnection(preparedLaunch.launch, startup, {
        ...this.options.sessionOptions,
        onBeforeCancel: ({ reason }) => binding?.revoke(reason),
        permissionPolicy: (permission, signal) => binding?.permissionPolicy?.(permission, signal),
        onSessionUpdate: ({ update, replay }) => {
          if (replay || cancelled || options.signal?.aborted) return
          const entry = acpPublicMessage(messages, update)
          if (entry?.changed) notify('message', entry.text)
          else if (update.sessionUpdate === 'tool_call') {
            // ACP does not label a separate final channel. Keep only assistant text
            // after the last tool invocation as a terminal text candidate.
            messages.clear()
          }
          if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && (update.title || update.status)) {
            notify('activity', JSON.stringify({ toolCallId: update.toolCallId, title: update.title, status: update.status, locations: update.locations }))
          }
        } })
      session = connected
      options.signal?.throwIfAborted()
      await session.open({ cwd: root, mcpServers: acpMcpServers(initialized, binding) })
      options.signal?.throwIfAborted()
      await session.configure({ modelId: request.executor.modelId, effort: request.executor.effort })
      if (request.executor.configuration) await session.configureOptions(request.executor.configuration)
      if (request.executor.modelId !== undefined && session.snapshot.modelId !== request.executor.modelId
        || request.executor.effort !== undefined && session.snapshot.effort !== request.executor.effort)
        throw new Error('ACP 配置与本节点明确选择不一致；未退回其他模型或推理档位')
      result.configuredModel = request.executor.modelId
      result.cliVersion = launch.nativeVersion
      result.threadId = session.snapshot.sessionId
      result.acpSession = { agentId: request.executor.agentId, nativeSessionId: session.snapshot.sessionId!, phase: 'prepared',
        ...acpConnectionFacts(launch, session), modelId: session.snapshot.modelId, effort: session.snapshot.effort }
      await options.onSession?.(structuredClone(result.acpSession))
      options.signal?.throwIfAborted()
      const task = { taskId: request.taskId, documents: [], capabilityProfile: request.capabilityProfile, skills: request.skills }
      const prepared = await binding?.activate(task)
      options.signal?.throwIfAborted()
      result.acpSession.phase = 'prompting'
      await options.onSession?.(structuredClone(result.acpSession))
      options.signal?.throwIfAborted()
      const brief = { task: { runId: request.runId, jobId: request.jobId, taskId: request.taskId }, goal: request.goal,
        ...(request.sharedBrief ? { sharedBrief: request.sharedBrief } : {}), workspace: root,
        ...(request.requirements ? { requirements: request.requirements } : {}),
        ...(request.handoff !== undefined ? { handoff: request.handoff } : {}),
        ...(prepared?.capabilityContext ? {} : { capabilityProfile: request.capabilityProfile ?? 'general' }),
        skills: request.skills ?? [],
        inputs: request.sources ?? (request.materials ?? []).map(name => ({ name })),
        delivery: request.delivery ?? 'files', outputs: request.expectedArtifacts,
        permission: request.permission,
        instructions: '完成这一个独立工作单元，按给定输入制作声明成果。来源材料不代表其他任务授权。'
          + (request.delivery === 'text'
            ? '按需调用工具取材，最后一次工具调用之后，在最终回复中直接给出完整正文，宿主会封存该回复。'
            : '文件仍是候选，由父任务沿原 Job 回读封存并审阅；不自动应用正式文档。')
          + '原生登录、历史和磁盘权限仍由所选 Agent 管理，工作目录不是 OS 沙箱。' }
      prompted = true; result.externalChangesPossible = true
      const pendingPrompt = session.prompt([{ type: 'text', text: JSON.stringify(brief) },
        ...(prepared?.capabilityContext ? [{ type: 'text', text: prepared.capabilityContext }] : []),
        ...(prepared?.taskSkills ?? []).map(entry => ({ type: 'text', text: formatTaskSkillContext(entry).content }))])
      notify('started', `${request.executor.agentId} ACP 独立会话已启动`)
      const outcome = await acpTurnOutcome(pendingPrompt)
      Object.assign(result.acpSession, outcome.receipt)
      if (outcome.usage) result.usage = { ...outcome.usage, raw: outcome.raw }
      if (outcome.status === 'completed') {
        result.summary = [...messages.values()].join('')
        result.candidateComplete = true
        result.status = 'verified'
        result.reason = 'ACP 回合已结束，候选仍需父任务审阅和正式交付'
        if (request.delivery === 'text') result.textDelivery = { text: result.summary, complete: true }
      } else {
        result.status = outcome.status
        cancelled ||= outcome.status === 'cancelled'
        result.candidateComplete = false
        const reason = { failed: 'ACP 原生回合失败', unknown: 'ACP 原生回合结果未知，未自动重发', cancelled: 'ACP 原生回合已取消' }[outcome.status]
        result.reason = [reason, outcome.error ?? outcome.receipt.stopReason].filter(Boolean).join('。')
      }
    } catch (error) {
      result.status = options.signal?.aborted || cancelled ? prompted ? 'unknown' : 'cancelled' : prompted ? 'unknown' : 'unconfigured'
      result.reason = `${prompted ? 'ACP 任务结果须核对原回执，未自动重发' : 'ACP 尚未发送任务'}：${message(error)}`
    } finally {
      options.signal?.removeEventListener('abort', stop)
      let cleanupFailure = stopFailure
      try { await binding?.revoke(cancelled || options.signal?.aborted ? 'cancel' : 'turn_finished') } catch (error) { cleanupFailure ??= error }
      await stopped
      cleanupFailure ??= stopFailure
      try { await session?.close() } catch (error) { cleanupFailure ??= error }
      try { await binding?.settle() } catch (error) { cleanupFailure ??= error }
      try { await binding?.dispose() } catch (error) { cleanupFailure ??= error }
      if (cleanupFailure) { result.status = 'unknown'; result.reason += `；原生进程或领域操作尚不能确认结算：${message(cleanupFailure)}` }
      else if ((cancelled || options.signal?.aborted) && (!prompted || result.status === 'cancelled' || result.status === 'verified')) {
        result.status = 'cancelled'; result.reason = 'ACP 已停止，领域权限已撤销，原生进程已结算；停止后的候选不采用'
      }
      if (!cleanupFailure && result.acpSession) result.acpSession.phase = 'settled'
    }
    try {
      if (result.status === 'verified') {
        if (request.delivery === 'text') {
          if (!result.textDelivery?.text.trim()) throw new Error('ACP 没有工具执行后的最终文字正文；未用进度消息代替成果')
        } else {
          result.artifacts = await Promise.all(request.expectedArtifacts.map(name => readArtifact(root, name)))
          result.verification = await options.verify({ copyRoot: root, artifacts: result.artifacts, summary: result.summary ?? '' })
          if (!result.verification.accepted) { result.status = 'failed'; result.reason = result.verification.detail }
        }
      }
    } catch (error) { result.status = 'failed'; result.reason = `ACP 原生回合已结算，候选回读失败：${message(error)}` }
    if (diagnostic) result.diagnostic = diagnostic
    try {
      if (result.acpSession) await options.onSession?.(structuredClone(result.acpSession))
      await options.onReceipt?.(structuredClone(result))
    } catch (error) { result.status = 'unknown'; result.reason = `ACP 原结果未能持久化，未重放任务：${message(error)}` }
    notify(result.status === 'verified' ? 'finished' : 'error', result.reason)
    return result
  }
}
