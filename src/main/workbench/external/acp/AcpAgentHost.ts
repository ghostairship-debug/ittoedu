import { randomUUID } from 'node:crypto';
import type { AcpAgentId, AcpAuthenticationMethod, AcpConnectionFacts, AcpHostEvent, AcpHostSnapshot, AcpPermissionPrompt, AcpSessionSegment, AcpStructuredHandoff } from '../../../../shared/workbench/acp';
import { AcpAgentSession, AcpSessionError, createStdioAcpTransport, type AcpPermissionRequest, type AcpSessionOptions, type AcpTransport } from './AcpAgentSession';
import type { ModelUsage } from '../../../../shared/workbench/modelProvider';
import { acpLaunchInvocation, discoverAcpAgents, type AcpAgentLaunch } from './AcpAgentDiscovery';
import { acpConfigurationControls } from './AcpConfiguration';
import { acpHandoffContent, emptyAcpHandoff } from './AcpHandoff';
import { prepareAcpAgent } from './AcpAgentRuntime';
import { formatTaskSkillContext } from '../../../../core/tools/SkillTools';
import type { ManagedTaskPreparationInput, ManagedTaskPreparationResult } from '../ExternalMcpService';

type ExternalAgentId = Exclude<AcpAgentId, 'builtin'>;
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const errorMessage = (value: unknown): string => value instanceof Error ? value.message : String(value);

/** The existing execution/MCP owner supplies authority. This host does not mint its own domain leases. */
export interface AcpDomainBinding {
  cwd: string;
  mcpServers: JsonObject[];
  /** Thin transport alternatives to the same private domain service for stdio-only Agents. */
  stdioMcpServers?: JsonObject[];
  handoff: AcpStructuredHandoff;
  /** Open the current task's revocable lease and prepare its explicitly selected methods before each prompt. */
  activate(task?: ManagedTaskPreparationInput): Promise<ManagedTaskPreparationResult | void>;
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
  createBinding(input: { agentId: ExternalAgentId; segmentId: string }): Promise<AcpDomainBinding>;
  onEvent?(event: AcpHostEvent): void;
  /** Persist through the existing conversation owner if persistence is available. */
  onSegment?(segment: AcpSessionSegment): void | Promise<void>;
  /** Read this product conversation's segment index from its existing event owner. */
  readSegments?(): Promise<AcpSessionSegment[]>;
  /** The conversation/event owner confirms no accepted task belongs to this native history. Unknown is not empty. */
  canReplaceUnpersistedSession?(segment: AcpSessionSegment): Promise<boolean>;
  discover?: () => ReturnType<typeof discoverAcpAgents>;
  install?: (agentId: ExternalAgentId) => Promise<void>;
  createTransport?: (launch: AcpAgentLaunch, cwd: string) => AcpTransport;
  sessionOptions?: Pick<AcpSessionOptions, 'requestTimeoutMs' | 'cancellationTimeoutMs' | 'beforeCancelTimeoutMs' | 'authenticationTimeoutMs'>;
}

/** Resolve again for each new connection. A running session keeps its own process and configuration. */
export async function acpConnectionLaunch(agentId: ExternalAgentId, cwd: string, options: {
  runtimeDirectory?: string;
  discover?(cwd: string): ReturnType<typeof discoverAcpAgents>;
}) {
  if (!options.discover) return prepareAcpAgent(agentId, { cwd, runtimeDirectory: options.runtimeDirectory });
  const { launches, agents } = await options.discover(cwd);
  const launch = launches.find(candidate => candidate.id === agentId);
  if (!launch) throw new Error(agents.find(candidate => candidate.id === agentId)?.detail ?? '尚未发现所选 Agent 的 ACP 入口');
  return { launch, agents };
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
  private generation = 0;
  private transition?: Promise<void>;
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
    if (!['codex', 'claude', 'opencode'].includes(agentId)) throw new Error('未知 Agent');
    if (this.prompting) throw new Error('请等待当前任务处理结束后安装 Agent');
    return this.connect(agentId, { install: true });
  }

  selectAgent(agentId: AcpAgentId, input: { fresh?: boolean } = {}): Promise<AcpHostSnapshot> {
    return this.connect(agentId, input);
  }

  private async connect(agentId: AcpAgentId, input: { fresh?: boolean; install?: boolean }): Promise<AcpHostSnapshot> {
    if (!['builtin', 'codex', 'claude', 'opencode'].includes(agentId)) throw new Error('未知 Agent');
    if (this.transition) throw new Error('正在切换 Agent，请等待当前操作结束');
    if (!input.fresh && !input.install && agentId === this.state.selectedAgentId && this.state.phase === 'ready' && this.session?.snapshot.phase === 'ready') return this.snapshot;
    const generation = ++this.generation;
    this.state.phase = 'switching'; this.state.error = undefined; this.publish();
    this.transition = (async () => {
      await this.stopCurrent(input.install ? 'install' : 'switch');
      await this.options.beforeSwitch();
      this.assertGeneration(generation);
      this.state.selectedAgentId = agentId;
      this.state.nativeDiskAccess = false;
      this.state.configuration = []; this.state.authenticationMethods = [];
      if (agentId === 'builtin') { this.state.phase = 'idle'; return; }
      if (input.install) {
        this.state.phase = 'installing';
        this.setReadiness('installing', '正在安装，完成后自动连接'); this.publish();
        await this.options.install?.(agentId);
        this.assertGeneration(generation);
      }
      const { launch, agents } = await acpConnectionLaunch(agentId, this.options.cwd, this.options);
      this.assertGeneration(generation);
      this.state.phase = 'switching';
      this.state.agents = agents;
      const persisted = await this.options.readSegments?.() ?? [];
      this.assertGeneration(generation);
      const segments = new Map(persisted.map(segment => [segment.id, structuredClone(segment)]));
      for (const segment of this.state.segments) segments.set(segment.id, segment);
      this.state.segments = [...segments.values()].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
      this.recoverySegment = input.fresh ? undefined : this.state.segments.findLast(segment => segment.agentId === agentId);
      this.nextSegmentId = randomUUID();
      this.binding = await this.options.createBinding({ agentId, segmentId: this.nextSegmentId });
      this.assertGeneration(generation);
      this.handoff = structuredClone(this.binding.handoff ?? emptyAcpHandoff());
      this.state.nativeDiskAccess = true;
      const transport = this.options.createTransport?.(launch, this.binding.cwd)
        ?? createStdioAcpTransport({ ...acpLaunchInvocation(launch), cwd: this.binding.cwd });
      this.session = new AcpAgentSession({ ...this.options.sessionOptions, transport, agentId,
        onBeforeCancel: ({ reason }) => this.binding?.revoke(reason),
        permissionPolicy: (request, signal) => this.requestPermission(request, signal),
        onSessionUpdate: event => {
          this.state.configuration = acpConfigurationControls(this.session?.configuration ?? []);
          this.options.onEvent?.({ type: 'update', segmentId: this.nextSegmentId,
            nativeSessionId: event.sessionId, update: event.update, replay: event.replay });
          this.publish();
        } });
      this.setReadiness('connecting', '正在确认本机 Agent 的协议、认证和能力'); this.publish();
      const initialized = await this.session.initialize();
      this.assertGeneration(generation);
      this.connection = acpConnectionFacts(launch, this.session);
      this.sessionMcpServers = acpMcpServers(initialized, this.binding);
      this.state.authenticationMethods = this.authenticationMethods(initialized.authMethods);
      await this.openSegment(generation);
    })();
    try { await this.transition; }
    catch (error) {
      if (generation === this.generation) {
        const authRequired = object(object(error).rpcError).code === -32000;
        this.state.phase = 'error'; this.state.error = errorMessage(error);
        this.setReadiness(authRequired ? 'authentication_required' : 'error', this.state.error);
      }
      throw error;
    } finally { this.transition = undefined; this.publish(); }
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

  prompt(text: string, task?: ManagedTaskPreparationInput): Promise<JsonObject> {
    if (!text.trim()) return Promise.reject(new Error('请输入消息'));
    if (this.state.phase !== 'ready' || !this.session || !this.binding || this.transition || this.prompting) return Promise.reject(new Error('所选 Agent 尚未就绪，请先连接或完成认证'));
    const session = this.session, binding = this.binding, generation = this.generation;
    this.state.phase = 'prompting'; this.state.error = undefined; this.publish();
    const run = (async () => {
      let activated = false;
      try {
        const prepared = await binding.activate(task); activated = true;
        this.assertGeneration(generation);
        const handoff = this.handoff && acpHandoffContent(this.handoff);
        const content = [...(handoff ? [handoff] : []),
          ...(prepared?.capabilityContext ? [{ type: 'text', text: prepared.capabilityContext }] : []),
          ...(prepared?.taskSkills ?? []).map(entry => ({ type: 'text', text: formatTaskSkillContext(entry).content })),
          { type: 'text', text }];
        const result = await session.prompt(content);
        this.handoff = undefined;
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

  async dispose(): Promise<void> { ++this.generation; await this.transition?.catch(() => undefined); await this.stopCurrent('close'); }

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
    this.state.configuration = acpConfigurationControls(session.configuration);
    this.state.phase = 'ready'; this.state.error = undefined;
    const detail = recoveryFailure !== undefined ? `空会话恢复失败（${recoveryFailure}），已建立新会话并保留显式配置`
      : restoring ? '已恢复同一 Agent 的原生会话；已接收的任务不会自动重发'
      : recovery ? '该 Agent 未声明原生恢复能力，已建立新会话并准备当前工作交接' : '原生会话已就绪';
    this.setReadiness('ready', this.connection?.updateWarning ? detail + '。' + this.connection.updateWarning : detail); this.publish();
  }

  private async stopCurrent(reason: string): Promise<void> {
    const binding = this.binding, session = this.session;
    let failure: unknown;
    try { await binding?.revoke(reason); } catch (error) { failure = error; }
    try {
      if (session?.snapshot.phase === 'prompting') { try { await session.cancel(); } catch (error) { failure ??= error; } }
    } finally {
      try { await session?.close(); } catch (error) { failure ??= error; }
      try { await this.prompting; } catch { /* The prompt caller receives its failure; settlement below still gates activation. */ }
      try { await binding?.settle(); } catch (error) { failure ??= error; }
      try { await binding?.dispose(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    if (this.state.segment) { this.state.segment.endedAt = new Date().toISOString(); await this.options.onSegment?.(structuredClone(this.state.segment)); }
    if (this.state.selectedAgentId !== 'builtin') this.setReadiness('unverified', '原生会话已关闭，可重新连接');
    this.session = undefined; this.connection = undefined; this.binding = undefined; this.handoff = undefined; this.nextSegmentId = undefined; this.recoverySegment = undefined; this.sessionMcpServers = undefined;
    this.state.segment = undefined; this.state.configuration = []; this.state.authenticationMethods = [];
  }

  private requestPermission(request: AcpPermissionRequest, signal: AbortSignal): Promise<string | undefined> {
    const id = randomUUID();
    const paths = new Set<string>();
    if (Array.isArray(request.toolCall.locations)) for (const location of request.toolCall.locations) {
      const path = object(location).path;
      if (typeof path === 'string' && path.trim()) paths.add(path);
    }
    const prompt: AcpPermissionPrompt = { id, title: typeof request.toolCall.title === 'string' ? request.toolCall.title : 'Agent 请求执行操作',
      kind: typeof request.toolCall.kind === 'string' ? request.toolCall.kind : undefined,
      ...(paths.size ? { paths: [...paths] } : {}),
      options: request.options.map(option => ({ ...option, name: option.name ?? option.kind })) };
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
  private setReadiness(readiness: AcpHostSnapshot['agents'][number]['readiness'], detail?: string): void {
    this.state.agents = this.state.agents.map(agent => agent.id === this.state.selectedAgentId ? { ...agent, readiness, detail } : agent);
  }
  private assertGeneration(generation: number): void { if (generation !== this.generation) throw new Error('Agent 会话已被停止或替换'); }
  private publish(): void { this.options.onEvent?.({ type: 'state', snapshot: this.snapshot }); }
}
