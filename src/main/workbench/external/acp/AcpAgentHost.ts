import { randomUUID } from 'node:crypto';
import { isAcpExternalAgentId } from '../../../../shared/workbench/acp';
import type { AcpAgentId, AcpAuthenticationMethod, AcpConnectionFacts, AcpHostEvent, AcpHostSnapshot, AcpPermissionPrompt, AcpSessionSegment, AcpStructuredHandoff } from '../../../../shared/workbench/acp';
import { type AcpAgentSession, AcpSessionError, type AcpPermissionRequest, type AcpSessionOptions, type AcpTransport } from './AcpAgentSession';
import type { ModelUsage } from '../../../../shared/workbench/modelProvider';
import { discoverAcpAgents, type AcpAgentLaunch } from './AcpAgentDiscovery';
import { acpConnectionLaunch, acpFailureMessage as errorMessage, initializeAcpConnection } from './AcpConnection';
import { acpConfigurationControls } from './AcpConfiguration';
import { acpHandoffContent, emptyAcpHandoff } from './AcpHandoff';
import { AcpRepairRequired } from './AcpAgentRuntime';
import { formatTaskSkillContext } from '../../../../core/tools/SkillTools';
import type { ManagedTaskPreparationInput, ManagedTaskPreparationResult, ManagedWorkingCopyResult } from '../ExternalMcpService';
import type { ExecutionEventInput } from '../../../../shared/workbench/executionEvents';

type ExternalAgentId = Exclude<AcpAgentId, 'builtin'>;
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};

/** The existing execution/MCP owner supplies authority. This host does not mint its own domain leases. */
export interface AcpDomainBinding {
  cwd: string;
  mcpServers: JsonObject[];
  /** Thin transport alternatives to the same private domain service for stdio-only Agents. */
  stdioMcpServers?: JsonObject[];
  handoff: AcpStructuredHandoff;
  /** Open the current task's revocable lease and prepare its explicitly selected methods before each prompt. */
  activate(task?: ManagedTaskPreparationInput): Promise<ManagedTaskPreparationResult | void>;
  completeWorkingCopy?(runId: string): Promise<ManagedWorkingCopyResult>;
  /** Revoke domain mutations synchronously at the owner, then acknowledge completion. Idempotent. */
  revoke(reason: string): Promise<void>;
  /** Wait for in-flight commits and preserve their receipts, including conflict outcomes. */
  settle(): Promise<void>;
  dispose(): Promise<void>;
}

export interface AcpAgentHostOptions {
  cwd: string;
  runtimeDirectory?: string;
  /** Stop/settle the built-in execution owner before changing Agent. */
  beforeSwitch(): Promise<void>;
  /** Fired once switching actually begins tearing down the current owner (never on rejected preparation). */
  onSwitchStarted?(): void;
  createBinding(input: { agentId: ExternalAgentId; segmentId: string }): Promise<AcpDomainBinding>;
  onEvent?(event: AcpHostEvent): void;
  /** Persist through the existing conversation owner if persistence is available. */
  onSegment?(segment: AcpSessionSegment): void | Promise<void>;
  /** Read this product conversation's segment index from its existing event owner. */
  readSegments?(): Promise<AcpSessionSegment[]>;
  /** The conversation/event owner confirms no accepted task belongs to this native history. Unknown is not empty. */
  canReplaceUnpersistedSession?(segment: AcpSessionSegment): Promise<boolean>;
  discover?: () => ReturnType<typeof discoverAcpAgents>;
  install?: (agentId: ExternalAgentId, signal: AbortSignal) => Promise<void>;
  createTransport?: (launch: AcpAgentLaunch, cwd: string) => AcpTransport;
  sessionOptions?: Pick<AcpSessionOptions, 'requestTimeoutMs' | 'cancellationTimeoutMs' | 'beforeCancelTimeoutMs' | 'authenticationTimeoutMs'>;
}

export function acpMcpServers(initialized: JsonObject, binding?: AcpDomainBinding): JsonObject[] {
  const caps = object(object(initialized.agentCapabilities).mcpCapabilities);
  const servers = binding?.mcpServers ?? [];
  const compatible = servers.every(server => server.type !== 'http' && server.type !== 'sse' || caps[String(server.type)] === true);
  return !compatible && binding?.stdioMcpServers?.length ? binding.stdioMcpServers : servers;
}

export function acpConnectionFacts(launch: AcpAgentLaunch, session: AcpAgentSession): AcpConnectionFacts {
  const { nativeCommand, nativeVersion, adapterVersion, updateWarning } = launch;
  return { protocolVersion: session.snapshot.protocolVersion, nativeCommand, nativeVersion, adapterVersion, updateWarning };
}

/** ACP chunks append. A v2 message containing content replaces just that message's previous blocks. */
export function acpPublicMessage(messages: Map<string, string>, update: JsonObject) {
  const replace = update.sessionUpdate === 'agent_message';
  if ((!replace && update.sessionUpdate !== 'agent_message_chunk') || !('content' in update)) return;
  const content = replace ? (update.content ?? []) : [update.content];
  if (!Array.isArray(content)) return;
  const blocks = content.map(object);
  const text = blocks.map(block => block.type === 'text' && typeof block.text === 'string' ? block.text : '').join('');
  const id = typeof update.messageId === 'string' ? 'reply:' + update.messageId : 'reply';
  const previous = messages.get(id);
  const changed = replace ? (previous ?? '') !== text : !!text;
  if (changed) messages.set(id, replace ? text : (previous ?? '') + text);
  return { blocks, text, id, replace, changed };
}

/** Both interactive and delegated turns use the session's terminal evidence. Chunks are never a verdict. */
export async function acpTurnOutcome(prompt: Promise<JsonObject>) {
  let result: JsonObject, status: 'completed' | 'cancelled' | 'failed' | 'unknown', error: string | undefined;
  try {
    result = await prompt;
    status = result.stopReason === 'end_turn' ? 'completed' : result.stopReason === 'cancelled' ? 'cancelled' : 'unknown';
  } catch (cause) {
    result = object(cause);
    status = cause instanceof AcpSessionError ? cause.turnStatus ?? 'failed' : 'unknown';
    error = errorMessage(cause);
  }
  const rpc = object(result.rpcError), reported = object(result.usage);
  const counters: Omit<ModelUsage, 'raw'> = {}, raw: ModelUsage['raw'] = {};
  const fields = { inputTokens: 'inputTokens', outputTokens: 'outputTokens', totalTokens: 'totalTokens',
    thoughtTokens: 'reasoningTokens', cachedReadTokens: 'cachedInputTokens', cachedWriteTokens: 'cacheWriteInputTokens' } as const;
  for (const [source, target] of Object.entries(fields)) {
    const value = reported[source];
    if (value === null) raw[source] = null;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) raw[source] = counters[target] = value;
  }
  // ModelUsage includes cached input. Codex ACP reports it separately, while
  // some agents include it. Only add a split confirmed by the reported total.
  const { inputTokens, outputTokens, totalTokens, cachedInputTokens, cacheWriteInputTokens } = counters;
  const cached = (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0);
  if (cached && inputTokens !== undefined && outputTokens !== undefined && inputTokens + cached + outputTokens === totalTokens)
    counters.inputTokens = inputTokens + cached;
  return { status, error, raw, usage: Object.keys(counters).length ? counters : undefined,
    receipt: {
      ...(typeof result.messageId === 'string' ? { messageId: result.messageId } : {}),
      ...(typeof result.stopReason === 'string' ? { stopReason: result.stopReason } : {}),
      ...(typeof result.code === 'string' ? { errorCode: result.code } : {}),
      ...(typeof rpc.code === 'number' ? { rpcCode: rpc.code } : {}),
    } };
}

/** Lightweight product owner for one native conversation segment and the existing MCP binding. */
export class AcpAgentHost {
  private state: AcpHostSnapshot = { selectedAgentId: 'builtin', phase: 'idle', agents: [], configuration: [], authenticationMethods: [], pendingPermissions: [], segments: [], nativeDiskAccess: false };
  private session?: AcpAgentSession;
  private connection?: AcpConnectionFacts;
  private binding?: AcpDomainBinding;
  private nextSegmentId?: string;
  private recoverySegment?: AcpSessionSegment;
  private sessionMcpServers?: JsonObject[];
  private handoff?: AcpStructuredHandoff;
  private activeUpdates?: symbol;
  private generation = 0;
  private transition?: Promise<void>;
  private setupController?: AbortController;
  private prompting?: Promise<JsonObject>;
  private permissionDecisions = new Map<string, { prompt: AcpPermissionPrompt; resolve: (value: string | undefined) => void }>();

  constructor(private readonly options: AcpAgentHostOptions) {}

  get snapshot(): AcpHostSnapshot { return structuredClone(this.state); }

  async discover(): Promise<AcpHostSnapshot> {
    const found = await (this.options.discover?.() ?? discoverAcpAgents({ cwd: this.options.cwd, runtimeDirectory: this.options.runtimeDirectory }));
    this.state.agents = found.agents.map(agent => {
      const prior = this.state.agents.find(candidate => candidate.id === agent.id);
      return this.session && this.state.selectedAgentId === agent.id && prior ? { ...agent, readiness: prior.readiness, detail: prior.detail } : agent;
    });
    this.publish(); return this.snapshot;
  }

  async installAgent(agentId: ExternalAgentId): Promise<AcpHostSnapshot> {
    if (!isAcpExternalAgentId(agentId)) throw new Error('未知 Agent');
    if (this.prompting) throw new Error('请等待当前任务处理结束后安装 Agent');
    return this.connect(agentId, { install: true });
  }

  selectAgent(agentId: AcpAgentId, input: { fresh?: boolean } = {}): Promise<AcpHostSnapshot> {
    return this.connect(agentId, input);
  }

  /** Re-selecting a live owner must not interrupt its work or replace its session. */
  retainSelection(agentId: AcpAgentId): boolean {
    if (this.transition || agentId !== this.state.selectedAgentId) return false;
    const active = agentId === 'builtin' ? this.state.phase === 'idle'
      : this.state.phase === 'prompting' || (this.state.phase === 'ready' && this.session?.snapshot.phase === 'ready');
    if (!active) return false;
    if (this.state.setup) { this.state.setup = undefined; this.publish(); }
    return true;
  }

  private async connect(agentId: AcpAgentId, input: { fresh?: boolean; install?: boolean }): Promise<AcpHostSnapshot> {
    if (agentId !== 'builtin' && !isAcpExternalAgentId(agentId)) throw new Error('未知 Agent');
    if (this.transition) throw new Error('正在切换 Agent，请等待当前操作结束');
    if (!input.fresh && this.retainSelection(agentId)) return this.snapshot;
    const generation = ++this.generation;
    const controller = this.setupController = new AbortController();
    const { signal } = controller;
    let keepingSession = agentId !== 'builtin' && this.state.phase === 'ready' && this.session?.snapshot.phase === 'ready';
    this.state.setup = undefined;
    this.state.phase = 'switching'; this.state.error = undefined; this.publish();
    const switchOwner = async () => {
      keepingSession = false;
      this.options.onSwitchStarted?.();
      await this.stopCurrent(input.install ? 'install' : 'switch');
      await this.options.beforeSwitch();
      this.assertGeneration(generation);
      this.state.selectedAgentId = agentId;
      this.state.nativeDiskAccess = false;
      this.state.configuration = []; this.state.authenticationMethods = [];
    };
    const cleanupUnused = async (binding: AcpDomainBinding | undefined, session: AcpAgentSession | undefined, reason: string) => {
      try { await binding?.revoke(reason); } catch { /* Best-effort cleanup of an abandoned startup. */ }
      try { await session?.close(); } catch { /* Best-effort cleanup of an abandoned startup. */ }
      try { await binding?.settle(); } catch { /* Best-effort cleanup of an abandoned startup. */ }
      try { await binding?.dispose(); } catch { /* Best-effort cleanup of an abandoned startup. */ }
    };
    this.transition = (async () => {
      // A blocked preparation for another Agent must not tear down a usable connection.
      if (!keepingSession) await switchOwner();
      if (agentId === 'builtin') { this.state.phase = 'idle'; return; }
      const onProgress = (detail: string, action: 'install' | 'update') => {
        if (signal.aborted || generation !== this.generation) return;
        this.state.phase = 'installing';
        this.state.setup = { agentId, action, status: 'running', detail };
        this.setReadiness('installing', detail, agentId); this.publish();
      };
      if (input.install && this.options.install) {
        onProgress('正在安装，完成后自动连接', 'install');
        await this.options.install(agentId, signal);
        signal.throwIfAborted();
      }
      const options = { ...this.options, signal, onProgress };
      const { launch, agents } = await acpConnectionLaunch(agentId, options);
      signal.throwIfAborted();
      this.assertGeneration(generation);
      this.state.setup = undefined;
      this.state.phase = 'switching';
      if (keepingSession) await switchOwner();
      this.state.agents = agents;
      const persisted = await this.options.readSegments?.() ?? [];
      signal.throwIfAborted();
      this.assertGeneration(generation);
      const segments = new Map(persisted.map(segment => [segment.id, structuredClone(segment)]));
      for (const segment of this.state.segments) segments.set(segment.id, segment);
      this.state.segments = [...segments.values()].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
      this.recoverySegment = input.fresh ? undefined : this.state.segments.findLast(segment => segment.agentId === agentId);
      const nextSegmentId = randomUUID();
      const createdBinding = await this.options.createBinding({ agentId, segmentId: nextSegmentId });
      if (signal.aborted || generation !== this.generation) {
        await cleanupUnused(createdBinding, undefined, signal.aborted ? 'startup_cancelled' : 'switch');
        signal.throwIfAborted();
        this.assertGeneration(generation);
      }
      this.nextSegmentId = nextSegmentId;
      this.binding = createdBinding;
      const updateOwner = this.activeUpdates = Symbol();
      this.handoff = structuredClone(createdBinding.handoff ?? emptyAcpHandoff());
      this.state.nativeDiskAccess = true;
      this.setReadiness('connecting', '正在确认本机 Agent 的协议、认证和能力'); this.publish();
      const connection = await initializeAcpConnection(launch, { ...options, cwd: createdBinding.cwd }, {
        ...this.options.sessionOptions,
        onBeforeCancel: ({ reason }) => createdBinding.revoke(reason),
        permissionPolicy: (request, signal) => this.requestPermission(request, signal),
        onIdleFailure: () => {
          if (this.activeUpdates === updateOwner && this.state.phase === 'ready') this.publish();
        },
        onSessionUpdate: event => {
          if (this.activeUpdates !== updateOwner) return;
          this.state.configuration = acpConfigurationControls(this.session?.configuration ?? []);
          this.options.onEvent?.({ type: 'update', segmentId: nextSegmentId,
            nativeSessionId: event.sessionId, update: event.update, replay: event.replay });
          this.publish();
        } }).catch(async error => {
          if (generation === this.generation) {
            await this.stopCurrent(signal.aborted ? 'startup_cancelled' : 'startup_failed');
            this.state.nativeDiskAccess = false;
          } else {
            await cleanupUnused(createdBinding, undefined, 'startup_failed');
            if (this.binding === createdBinding) {
              this.binding = undefined; this.handoff = undefined; this.nextSegmentId = undefined;
              this.state.nativeDiskAccess = false;
            }
          }
          throw error;
        });
      const createdSession = connection.session;
      if (signal.aborted || generation !== this.generation) {
        if (generation === this.generation && this.binding === createdBinding) {
          this.session = createdSession;
          await this.stopCurrent('startup_cancelled').catch(() => undefined);
        } else {
          await cleanupUnused(createdBinding, createdSession, signal.aborted ? 'startup_cancelled' : 'switch');
          if (this.binding === createdBinding) {
            this.binding = undefined; this.handoff = undefined; this.nextSegmentId = undefined;
            this.state.nativeDiskAccess = false;
          }
          if (this.session === createdSession) this.session = undefined;
        }
        signal.throwIfAborted();
        this.assertGeneration(generation);
      }
      this.session = createdSession;
      this.state.setup = undefined;
      this.state.phase = 'switching';
      this.connection = acpConnectionFacts(connection.launch, this.session);
      this.sessionMcpServers = acpMcpServers(connection.initialized, createdBinding);
      this.state.authenticationMethods = this.authenticationMethods(connection.initialized.authMethods);
      await this.openSegment(generation);
    })();
    try { await this.transition; }
    catch (error) {
      if (!keepingSession && signal.aborted && generation === this.generation && (this.binding || this.session)) {
        await this.stopCurrent('startup_cancelled').catch(() => undefined);
      }
      if (generation === this.generation) {
        const action = error instanceof AcpRepairRequired ? error.action : this.snapshot.setup?.action;
        const authRequired = object(object(error).rpcError).code === -32000;
        const detail = signal.aborted ? '已取消组件准备，未发送任务。' : errorMessage(error);
        this.state.phase = keepingSession ? 'ready' : 'error';
        this.state.error = keepingSession ? undefined : detail;
        if (action && agentId !== 'builtin') {
          this.state.setup = { agentId, action, detail, status: signal.aborted ? 'cancelled' : error instanceof AcpRepairRequired ? 'required' : 'failed' };
        }
        this.setReadiness(authRequired ? 'authentication_required' : 'error', detail, agentId);
        if (signal.aborted) return this.snapshot;
      }
      throw error;
    } finally { this.transition = undefined; this.setupController = undefined; this.publish(); }
    return this.snapshot;
  }

  async authenticate(methodId: string): Promise<AcpHostSnapshot> {
    if (this.transition || this.state.phase === 'authenticating' || !this.session || this.session.snapshot.phase !== 'initialized') throw new Error('请先连接已安装的 Agent');
    const generation = this.generation;
    this.state.phase = 'authenticating'; this.state.error = undefined; this.publish();
    try {
      await this.session.authenticate(methodId);
      this.assertGeneration(generation);
      await this.openSegment(generation);
      return this.snapshot;
    } catch (error) {
      if (generation === this.generation) { this.state.phase = 'error'; this.state.error = errorMessage(error); this.publish(); }
      throw error;
    }
  }

  async configure(values: Record<string, string | boolean>): Promise<AcpHostSnapshot> {
    if (this.state.phase !== 'ready' || !this.session || this.transition) throw new Error('请在 Agent 就绪且空闲时修改配置');
    this.state.setup = undefined;
    const session = this.session, generation = this.generation;
    this.state.phase = 'switching'; this.state.error = undefined; this.publish();
    this.transition = (async () => {
      await session.configureOptions(values);
      this.assertGeneration(generation);
      this.state.configuration = acpConfigurationControls(session.configuration);
      if (this.state.segment) {
        this.state.segment.modelId = session.snapshot.modelId; this.state.segment.effort = session.snapshot.effort;
        const confirmed = session.configuration;
        const choices = Object.fromEntries(Object.entries({ ...this.state.segment.configurationChoices, ...values })
          .filter(([id, value]) => confirmed.some(option => option.id === id && option.currentValue === value)));
        if (Object.keys(choices).length) this.state.segment.configurationChoices = choices;
        else delete this.state.segment.configurationChoices;
        await this.options.onSegment?.(structuredClone(this.state.segment));
      }
      this.assertGeneration(generation);
      this.state.phase = 'ready';
    })();
    try {
      await this.transition;
      return this.snapshot;
    } catch (error) {
      // A rejected explicit choice must not silently return the user to the previous model.
      if (generation === this.generation) { this.state.phase = 'error'; this.state.error = errorMessage(error); }
      throw error;
    } finally { this.transition = undefined; this.publish(); }
  }

  prompt(text: string, task?: ManagedTaskPreparationInput,
    onWorkingCopy?: (notice: ExecutionEventInput['data'], committedRunId?: string) => void): Promise<JsonObject> {
    if (!text.trim()) return Promise.reject(new Error('请输入消息'));
    if (this.state.phase !== 'ready' || !this.session || !this.binding || this.transition || this.prompting) return Promise.reject(new Error('所选 Agent 尚未就绪，请先连接或完成认证'));
    const session = this.session, binding = this.binding, generation = this.generation;
    this.state.phase = 'prompting'; this.state.setup = undefined; this.state.error = undefined; this.publish();
    const run = (async () => {
      let activated = false;
      try {
        const prepared = await binding.activate(task); activated = true;
        this.assertGeneration(generation);
        const handoff = this.handoff && acpHandoffContent(this.handoff);
        const content = [...(handoff ? [handoff] : []),
          ...(prepared?.capabilityContext ? [{ type: 'text', text: prepared.capabilityContext }] : []),
          ...(prepared?.pageTarget ? [{ type: 'text', text: '当前文档本轮 target=' + JSON.stringify(prepared.pageTarget) }] : []),
          ...(prepared?.documentTargets ? [{ type: 'text', text: '本轮文档 target（按 documentId）' + JSON.stringify(prepared.documentTargets) }] : []),
          ...(prepared?.taskSkills ?? []).map(entry => ({ type: 'text', text: formatTaskSkillContext(entry).content })),
          { type: 'text', text }];
        const result = await session.prompt(content);
        this.handoff = undefined;
        // session.prompt has already checked typed native failures. Nothing
        // from the native reply can select a run, file, or document to commit.
        if (prepared?.workingCopyRunId && result.stopReason === 'end_turn') {
          this.assertGeneration(generation);
          try {
            if (!binding.completeWorkingCopy) throw new Error('工作副本接收服务未连接。');
            const outcome = await binding.completeWorkingCopy(prepared.workingCopyRunId);
            if (outcome.status === 'conflict') {
              onWorkingCopy?.({ status: 'conflict', applicationStatus: 'conflict', label: '外接修改与当前稿冲突，未合并',
                documentId: outcome.recoveryDocumentId, documentName: '外接修改恢复.glx',
                text: (outcome.recoveryDocumentId
                  ? `共 ${outcome.conflicts.length} 处冲突。原工程保留当前稿，可定位到恢复稿核对基稿、当前稿和本轮全部外接提议。`
                  : '原工程保留当前稿，外接提议未写入。') + (outcome.cleanupWarning ?? '') });
            } else onWorkingCopy?.({ status: outcome.status, applicationStatus: outcome.status, revision: outcome.revision,
              ...(outcome.cleanupWarning && { text: outcome.cleanupWarning }),
              documentId: task?.documents?.[0]?.documentId, label: outcome.status === 'applied'
                ? `外接工作副本已合并 ${outcome.paths.length} 个文件，可撤销，未自动保存` : '外接工作副本没有新改动' }, prepared.workingCopyRunId);
          } catch (error) {
            this.assertGeneration(generation);
            if (!onWorkingCopy) throw error;
            if (object(error).code === 'working-copy-denied') onWorkingCopy({ status: 'failed', applicationStatus: 'denied',
              label: '未授权合并外接工作副本', text: '工作副本的改动没有写入当前工程。' });
            else onWorkingCopy({ status: 'failed', applicationStatus: 'failed', label: '外接工作副本接收未完成',
              text: '请先检查当前稿和撤销记录，未自动重试。' });
          }
        }
        return result;
      } catch (error) {
        if (generation === this.generation) {
          this.state.error = errorMessage(error); this.state.phase = 'error'; this.setReadiness('error', this.state.error);
        }
        throw error;
      } finally {
        try {
          try { await binding.revoke(activated ? 'turn_finished' : 'activation_failed'); }
          finally { await binding.settle(); }
          if (generation === this.generation && this.state.phase === 'prompting') this.state.phase = 'ready';
        } catch (error) {
          if (generation === this.generation) { this.state.phase = 'error'; this.state.error = errorMessage(error); }
          throw error;
        } finally { this.publish(); }
      }
    })();
    this.prompting = run;
    void run.finally(() => { if (this.prompting === run) this.prompting = undefined; }).catch(() => undefined);
    return run;
  }

  respondPermission(id: string, optionId: string): void {
    const decision = this.permissionDecisions.get(id);
    if (!decision || !decision.prompt.options.some(option => option.optionId === optionId)) throw new Error('权限请求已结束或选项不可用');
    decision.resolve(optionId);
  }

  /** Stop native disk access as well as domain writes; never represent a domain lease as a native sandbox. */
  async cancel(): Promise<AcpHostSnapshot> {
    if (this.transition) throw new Error('正在切换 Agent');
    ++this.generation;
    this.activeUpdates = undefined;
    this.state.phase = 'switching'; this.publish();
    this.transition = this.stopCurrent('cancel');
    try {
      await this.transition;
      this.state.phase = this.state.selectedAgentId === 'builtin' ? 'idle' : 'error';
      this.state.error = this.state.selectedAgentId === 'builtin' ? undefined : '已停止本机会话。重新连接会优先恢复原生历史，已接收的任务不会自动重发。';
      if (this.state.selectedAgentId !== 'builtin') this.setReadiness('unverified', this.state.error);
      return this.snapshot;
    } catch (error) { this.state.phase = 'error'; this.state.error = errorMessage(error); throw error; }
    finally { this.transition = undefined; this.publish(); }
  }

  async cancelSetup(agentId: ExternalAgentId): Promise<AcpHostSnapshot> {
    if (this.state.setup?.agentId === agentId && this.state.setup.status === 'running') {
      this.setupController?.abort();
      await this.transition?.catch(() => undefined);
    }
    return this.snapshot;
  }

  async dispose(): Promise<void> {
    ++this.generation; this.activeUpdates = undefined; this.setupController?.abort();
    await this.transition?.catch(() => undefined); await this.stopCurrent('close');
  }

  private async openSegment(generation: number): Promise<void> {
    const session = this.session!, binding = this.binding!;
    const recovery = this.recoverySegment;
    const restoring = !!recovery && !!session.recoveryMethod;
    let recoveryFailure: string | undefined;
    const mcpServers = this.sessionMcpServers ?? binding.mcpServers;
    if (restoring) {
      try { await session.restore({ sessionId: recovery!.nativeSessionId, cwd: binding.cwd, mcpServers }); }
      catch (error) {
        const rpcError = object(object(error).rpcError);
        if (this.state.selectedAgentId !== 'codex' || rpcError.code !== -32603
          || await this.options.canReplaceUnpersistedSession?.(recovery!) !== true) throw error;
        this.assertGeneration(generation);
        // An internal error does not identify a lost rollout. Only the owner can prove this segment was empty.
        recoveryFailure = errorMessage(error);
        await session.open({ cwd: binding.cwd, mcpServers });
      }
    }
    else await session.open({ cwd: binding.cwd, mcpServers });
    this.assertGeneration(generation);
    const choices = restoring ? recovery!.configurationChoices ?? {} : {};
    const model = session.configuration.find(option => option.category === 'model' || option.id === 'model');
    // The model may replace the effort list; restore that explicit choice before dependent options.
    const orderedChoices = model && model.id in choices ? { [model.id]: choices[model.id], ...choices } : choices;
    await session.configureOptions(orderedChoices);
    this.assertGeneration(generation);
    const segment: AcpSessionSegment = { id: this.nextSegmentId!, agentId: this.state.selectedAgentId as ExternalAgentId,
      nativeSessionId: session.snapshot.sessionId!, ...this.connection, ...(recoveryFailure ? { recoveryFailure } : {}),
      startedAt: new Date().toISOString(), modelId: session.snapshot.modelId, effort: session.snapshot.effort,
      ...(Object.keys(choices).length ? { configurationChoices: structuredClone(choices) } : {}) };
    this.state.segment = segment; this.state.segments.push(segment);
    await this.options.onSegment?.(structuredClone(segment));
    this.assertGeneration(generation);
    this.state.configuration = acpConfigurationControls(session.configuration);
    this.state.phase = 'ready'; this.state.error = undefined;
    const detail = recoveryFailure !== undefined ? `空会话恢复失败（${recoveryFailure}），已建立新会话并保留显式配置`
      : restoring ? '已恢复同一 Agent 的原生会话；已接收的任务不会自动重发'
      : recovery ? '该 Agent 未声明原生恢复能力，已建立新会话并准备当前工作交接' : '原生会话已就绪';
    this.setReadiness('ready', detail); this.publish();
  }

  private async stopCurrent(reason: string): Promise<void> {
    const binding = this.binding, session = this.session;
    this.activeUpdates = undefined;
    let failure: unknown;
    try {
      try { await binding?.revoke(reason); } catch (error) { failure = error; }
      try {
        if (session?.snapshot.phase === 'prompting') { try { await session.cancel(); } catch (error) { failure ??= error; } }
      } finally {
        try { await session?.close(); } catch (error) { failure ??= error; }
        try { await this.prompting; } catch { /* The prompt caller receives its failure; settlement below still gates activation. */ }
        try { await binding?.settle(); } catch (error) { failure ??= error; }
        try { await binding?.dispose(); } catch (error) { failure ??= error; }
      }
      if (this.state.segment) { this.state.segment.endedAt = new Date().toISOString(); await this.options.onSegment?.(structuredClone(this.state.segment)); }
      if (this.state.selectedAgentId !== 'builtin') this.setReadiness('unverified', '原生会话已关闭，可重新连接');
    } finally {
      this.session = undefined; this.connection = undefined; this.binding = undefined; this.handoff = undefined; this.nextSegmentId = undefined; this.recoverySegment = undefined; this.sessionMcpServers = undefined;
      this.state.segment = undefined; this.state.configuration = []; this.state.authenticationMethods = []; this.state.nativeDiskAccess = false;
    }
    if (failure) throw failure;
  }

  private requestPermission(request: AcpPermissionRequest, signal: AbortSignal): Promise<string | undefined> {
    const id = randomUUID();
    const paths = new Set<string>();
    if (Array.isArray(request.toolCall.locations)) for (const location of request.toolCall.locations) {
      const path = object(location).path;
      if (typeof path === 'string' && path.trim()) paths.add(path);
    }
    const prompt: AcpPermissionPrompt = { id, title: typeof request.toolCall.title === 'string' ? request.toolCall.title : 'Agent 请求执行操作',
      ...(request.activity && { activity: request.activity }),
      ...(request.mcp && { mcp: { ...request.mcp } }),
      kind: typeof request.toolCall.kind === 'string' ? request.toolCall.kind : undefined,
      ...(paths.size ? { paths: [...paths] } : {}),
      options: request.options.map(({ optionId, kind, name }) => ({ optionId, kind, name: name ?? optionId })) };
    return new Promise(resolve => {
      const finish = (value?: string) => {
        if (!this.permissionDecisions.delete(id)) return;
        signal.removeEventListener('abort', aborted);
        this.state.pendingPermissions = this.state.pendingPermissions.filter(item => item.id !== id);
        resolve(value); this.publish();
      };
      const aborted = () => finish();
      this.permissionDecisions.set(id, { prompt, resolve: finish });
      this.state.pendingPermissions.push(prompt);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      this.publish();
    });
  }

  private authenticationMethods(value: unknown): AcpAuthenticationMethod[] {
    return (Array.isArray(value) ? value : []).flatMap(item => {
      const method = object(item);
      return typeof method.id === 'string' && method.type !== 'terminal' ? [{ id: method.id, name: typeof method.name === 'string' ? method.name : method.id,
        description: typeof method.description === 'string' ? method.description : undefined }] : [];
    });
  }
  private setReadiness(readiness: AcpHostSnapshot['agents'][number]['readiness'], detail?: string, agentId = this.state.selectedAgentId): void {
    this.state.agents = this.state.agents.map(agent => agent.id === agentId ? { ...agent, readiness, detail } : agent);
  }
  private assertGeneration(generation: number): void { if (generation !== this.generation) throw new Error('Agent 会话已被停止或替换'); }
  private publish(): void {
    // An idle adapter can also exit while the host is settling a turn or preparing a replacement.
    if (this.state.phase === 'ready' && this.session?.snapshot.phase === 'failed') {
      this.state.phase = 'error';
      this.state.nativeDiskAccess = false;
      this.state.error = '本机 Agent 连接已中断，请重新连接后再发送。已接收的任务不会自动重发。';
      this.setReadiness('error', this.state.error);
    }
    this.options.onEvent?.({ type: 'state', snapshot: this.snapshot });
  }
}
