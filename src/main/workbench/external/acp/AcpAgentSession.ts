import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';

import type { AcpAgentId } from '../../../../shared/workbench/acp';

type JsonObject = Record<string, unknown>;
type RpcId = string | number;
type RpcMessage = JsonObject & { id?: RpcId; method?: string; params?: JsonObject };
type Phase = 'created' | 'initialized' | 'opening' | 'ready' | 'configuring' | 'prompting' | 'closing' | 'closed' | 'failed';
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const errorOf = (value: unknown): Error => value instanceof Error ? value : new Error(String(value));
const declared = (value: unknown): boolean => !!value && typeof value === 'object' && !Array.isArray(value);

export interface AcpTransport {
  send(message: RpcMessage): void;
  onMessage(listener: (message: RpcMessage) => void): () => void;
  onClose(listener: (error: Error) => void): () => void;
  close(): Promise<void>;
}

export interface AcpConfigOption extends JsonObject {
  id: string;
  category?: string;
  currentValue: unknown;
  options?: Array<JsonObject>;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall: JsonObject;
  /** For display only. Neither a native option nor a grant to MCP. */
  activity?: string;
  mcp?: { server: string; tool: string; innerTool?: string; path?: string };
  options: Array<{ optionId: string; kind: string; name?: string }>;
}

// Codex can send the MCP request separately from its permission prompt.
// Retain only what identifies the operation, never file bodies, stdin or credentials.
type McpActivity = NonNullable<AcpPermissionRequest['mcp']>;
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
function mcpActivity(value: unknown, previous?: McpActivity | null): McpActivity | null | undefined {
  const { server, tool, arguments: args } = object(value);
  if (server === undefined && tool === undefined) return previous;
  // A native command's arguments are not required to use the MCP envelope.
  if (previous === undefined && (server === undefined || tool === undefined)) return;
  if (!nonempty(server) || !nonempty(tool) || args !== undefined && !declared(args)) return null;
  const bridge = tool === 'tools.call';
  const innerTool = bridge ? object(args).name : undefined;
  const target = bridge ? object(args).input : args;
  if (innerTool !== undefined && !nonempty(innerTool) || target !== undefined && !declared(target)) return null;
  const filename = object(target).path;
  const current = { server, tool, ...(innerTool && { innerTool }), ...(nonempty(filename) && { path: filename }) };
  // Reused IDs must not label one request with another operation's scope.
  if (previous === null || previous && (previous.server !== server || previous.tool !== tool
    || previous.innerTool && innerTool && previous.innerTool !== innerTool
    || previous.path && current.path && previous.path !== current.path)) return null;
  return { ...previous, ...current };
}

export interface AcpSessionOptions {
  transport: AcpTransport;
  agentId?: Exclude<AcpAgentId, 'builtin'>;
  /** Return an offered optionId. No policy means reject; titles never grant permission. */
  permissionPolicy?: (request: AcpPermissionRequest, signal: AbortSignal) => string | undefined | Promise<string | undefined>;
  /** Composition owner revokes domain writes before protocol cancellation/owned-process cleanup. */
  onBeforeCancel?: (context: { sessionId?: string; reason: string }) => void | Promise<void>;
  beforeCancelTimeoutMs?: number;
  onSessionUpdate?: (event: { sessionId: string; update: JsonObject; replay: boolean }) => void;
  /** No pending request can report an idle disconnect to the host. */
  onIdleFailure?: () => void;
  requestTimeoutMs?: number;
  authenticationTimeoutMs?: number;
  cancellationTimeoutMs?: number;
  /** Optional silence detection, reset by progress. This is not a total task limit. */
  promptIdleTimeoutMs?: number;
}

interface Pending {
  method: string;
  resolve: (value: JsonObject) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}
interface Turn {
  toolActivity?: Map<string, McpActivity | null>;
  requestId?: number;
  cancelled: boolean;
  failure?: Error;
  done?: Promise<JsonObject>;
  beforeCancel?: Promise<void>;
  cancelling?: Promise<void>;
  /** v2 acknowledges insertion and publishes foreground completion independently. */
  insertion?: string;
  userMessages: Set<string>;
  started?: boolean;
  unobservable?: boolean;
  idle?: JsonObject;
}
interface Permission {
  id: RpcId;
  turn: Turn;
  abort: AbortController;
}

export class AcpSessionError extends Error {
  readonly code: string;
  turnStatus?: 'failed' | 'unknown';
  rpcError?: JsonObject;
  stopReason?: string;
  messageId?: string;
  protocolVersion?: 1 | 2;
  usage?: JsonObject;
  _meta?: JsonObject;
  constructor(code: string, message: string) { super(message); this.name = 'AcpSessionError'; this.code = code; }
}

const air = (message: JsonObject) => object(object(object(message._meta).jetbrains).air);
function supportsExtension(message: JsonObject, name: string): boolean {
  const { version, capabilities } = air(message);
  return typeof version === 'number' && version >= 1 && Array.isArray(capabilities) && capabilities.includes(name);
}

/** Keep one capability view for the host, delegation, and this connection. */
function normalizeV2(result: JsonObject): JsonObject {
  const session = object(result.capabilities).session;
  if (!declared(session)) throw new AcpSessionError('session_unsupported', 'ACP v2 Agent did not advertise sessions');
  const flags = (value: unknown) => Object.fromEntries(Object.entries(object(value)).map(([key, capability]) => [key, declared(capability)]));
  return { ...result, agentInfo: result.info, agentCapabilities: {
    sessionCapabilities: { ...object(session), resume: {}, close: {} },
    mcpCapabilities: flags(object(session).mcp), promptCapabilities: flags(object(session).prompt),
  }, authMethods: (Array.isArray(result.authMethods) ? result.authMethods : []).map(value => ({ ...object(value), id: object(value).methodId })) };
}

function rpcFailure(value: unknown): AcpSessionError {
  const rpcError = object(value), details = object(rpcError.data).details;
  return Object.assign(new AcpSessionError('rpc_error', String(rpcError.message ?? 'ACP request failed')
    + (typeof details === 'string' && details ? `: ${details}` : '')), { rpcError });
}

/** One ACP connection/session owner. It does not own model history, domain writes or artifact adoption. */
export class AcpAgentSession {
  private phase: Phase = 'created';
  private failure?: Error;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private permissions = new Map<RpcId, Permission>();
  private initialized: JsonObject = {};
  private protocolVersion?: 1 | 2;
  private foreground = false;
  private readonly entityOwner = new Map<string, number>();
  private config: AcpConfigOption[] = [];
  private expected?: { values: Record<string, string | boolean>; modelId?: string; effort?: string };
  private sessionId?: string;
  private turn?: Turn;
  private replay = false;
  private earlyUpdates: RpcMessage[] = [];
  private closePromise?: Promise<void>;
  private unsubscribe: Array<() => void>;
  private readonly options: AcpSessionOptions;

  constructor(options: AcpSessionOptions) {
    this.options = options;
    this.unsubscribe = [
      options.transport.onMessage(message => { try { this.receive(message); } catch (error) { this.fail(errorOf(error)); } }),
      options.transport.onClose(error => this.fail(error)),
    ];
  }

  get snapshot() {
    return { phase: this.phase, sessionId: this.sessionId, protocolVersion: this.protocolVersion, pendingRequests: this.pending.size,
      pendingPermissions: this.permissions.size, cancelling: this.turn?.cancelled ?? false,
      modelId: this.expected?.modelId, effort: this.expected?.effort };
  }

  get configuration(): AcpConfigOption[] { return structuredClone(this.config); }

  private get codex(): boolean {
    const name = object(this.initialized.agentInfo).name;
    return this.options.agentId === 'codex' || name === '@agentclientprotocol/codex-acp' || name === 'codex-acp';
  }

  /** A native history may only be reopened through a capability the Agent declared. */
  get recoveryMethod(): 'session/resume' | 'session/load' | undefined {
    const caps = object(this.initialized.agentCapabilities);
    return declared(object(caps.sessionCapabilities).resume) ? 'session/resume'
      : caps.loadSession === true ? 'session/load' : undefined;
  }

  async initialize(): Promise<JsonObject> {
    this.requirePhase('created');
    const info = { name: 'guoling-workbench', version: '1.0.0' };
    // Codex and Claude expose typed v1 failures and local renaming through these optional extensions.
    const capabilities = { _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure', 'sessionIndex'] } } } };
    const v1 = { clientInfo: info, clientCapabilities: { ...capabilities, session: { configOptions: { boolean: {} } } } };
    let result: JsonObject;
    if (this.options.agentId === 'codex') {
      // Codex ACP 2.5 loses the title on correlated MCP approvals when converting
      // them to v2, cancelling before the client can review the request. Its v1
      // protocol preserves the native permission exchange and required extensions.
      result = await this.request('initialize', { protocolVersion: 1, ...v1 });
    } else {
      try {
        // A v1 peer can select v1 immediately and read its own fields in the same exchange.
        result = await this.request('initialize', { protocolVersion: 2, info, capabilities, ...v1 });
      } catch (error) {
        const rpc = error instanceof AcpSessionError ? error.rpcError : undefined;
        const versions = object(rpc?.data).supported;
        if (rpc?.code !== -32602 && !(rpc?.code === -32022 && Array.isArray(versions) && versions.includes(1))) throw error;
        this.requirePhase('created');
        result = await this.request('initialize', { protocolVersion: 1, ...v1 });
      }
    }
    this.requirePhase('created');
    if (result.protocolVersion !== 1 && result.protocolVersion !== 2) throw this.fail(new AcpSessionError('protocol_version', 'Unsupported ACP protocol version'));
    this.protocolVersion = result.protocolVersion;
    try { this.initialized = this.protocolVersion === 2 ? normalizeV2(result) : result; }
    catch (error) { throw this.fail(errorOf(error)); }
    this.phase = 'initialized';
    return structuredClone(this.initialized);
  }

  /** Only an Agent-advertised native method may authenticate; credentials stay with the Agent. */
  async authenticate(methodId: string): Promise<void> {
    this.requirePhase('initialized');
    const methods = Array.isArray(this.initialized.authMethods) ? this.initialized.authMethods.map(object) : [];
    const method = methods.find(method => method.id === methodId);
    if (!method) throw new AcpSessionError('auth_method', 'Agent did not advertise this authentication method');
    if (method.type === 'terminal') throw new AcpSessionError('auth_terminal', 'Complete authentication in the native CLI terminal, then reconnect');
    await this.request(this.protocolVersion === 2 ? 'auth/login' : 'authenticate', { methodId }, this.options.authenticationTimeoutMs ?? 180000);
    this.requirePhase('initialized');
  }

  async open(input: { cwd: string; mcpServers: JsonObject[] }): Promise<JsonObject> {
    return this.setup('session/new', input);
  }

  async restore(input: { sessionId: string; cwd: string; mcpServers: JsonObject[]; configOptions?: AcpConfigOption[] }): Promise<JsonObject> {
    this.requirePhase('initialized');
    if (!input.sessionId) throw new AcpSessionError('session_id', 'A native session ID is required for recovery');
    const method = this.recoveryMethod;
    if (!method) throw new AcpSessionError('recovery_unsupported', 'Agent did not advertise resume or load support');
    return this.setup(method, input);
  }

  private async setup(method: string, input: { cwd: string; mcpServers: JsonObject[]; sessionId?: string; configOptions?: AcpConfigOption[] }): Promise<JsonObject> {
    this.requirePhase('initialized');
    if (!path.isAbsolute(input.cwd)) throw new AcpSessionError('cwd', 'ACP cwd must be absolute');
    const caps = object(object(this.initialized.agentCapabilities).mcpCapabilities);
    for (const server of input.mcpServers) {
      const type = server.type ?? 'stdio';
      if ((type !== 'stdio' || this.protocolVersion === 2) && caps[String(type)] !== true) {
        throw new AcpSessionError('mcp_transport', `Agent did not advertise ${String(type)} MCP transport`);
      }
      if (server.type !== undefined && !['stdio', 'http', 'sse'].includes(String(server.type))) throw new AcpSessionError('mcp_transport', 'Unknown MCP transport');
    }
    this.phase = 'opening';
    this.sessionId = input.sessionId;
    this.replay = method === 'session/load' || method === 'session/resume';
    try {
      const mcpServers = this.protocolVersion === 2 ? input.mcpServers.map(server => ({ type: 'stdio', ...server })) : input.mcpServers;
      const result = await this.request(method, { cwd: input.cwd, mcpServers,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}) });
      this.requirePhase('opening');
      const sessionId = result.sessionId ?? input.sessionId;
      if (typeof sessionId !== 'string' || !sessionId || input.sessionId && sessionId !== input.sessionId) {
        throw new AcpSessionError('session_id', 'ACP returned a missing or changed native session ID');
      }
      this.sessionId = sessionId;
      this.config = this.readConfig(result.configOptions ?? input.configOptions ?? []);
      for (const update of this.earlyUpdates.splice(0)) this.receive(update);
      // A local name prevents adapters generating a second model request. Never rename restored history.
      if (method === 'session/new') {
        const standard = declared(object(object(this.initialized.agentCapabilities).sessionCapabilities).title);
        if (standard || supportsExtension(this.initialized, 'sessionRename')) {
          await this.request(standard ? 'session/set_title' : '_session/rename', { sessionId, title: `果铃 · ${sessionId.slice(-8)}` });
          this.requirePhase('opening');
        }
      }
      this.phase = 'ready';
      return { ...result, configOptions: this.configuration, sessionId, recoveryMethod: input.sessionId ? method : undefined };
    } catch (error) {
      // Application errors (including auth_required) leave initialization usable for native authentication.
      if (error instanceof AcpSessionError && error.code === 'rpc_error' && this.phase === 'opening') {
        this.phase = 'initialized'; this.sessionId = undefined; this.earlyUpdates = [];
        throw error;
      }
      throw this.fail(errorOf(error));
    } finally { this.replay = false; }
  }

  /** Explicit choices must be advertised. Omitted knobs retain the Agent's authoritative defaults. */
  async configure(input: { modelId?: string; effort?: string } = {}): Promise<AcpConfigOption[]> {
    this.requirePhase('ready');
    this.expected = undefined;
    const values: Record<string, string> = {};
    if (input.modelId !== undefined) {
      const model = this.identityOption('model');
      if (!model) throw new AcpSessionError('model_unavailable', `Exact model ${input.modelId} is not advertised`);
      values[model.id] = input.modelId;
    }
    if (input.effort !== undefined) {
      const effort = this.identityOption('effort');
      if (!effort) throw new AcpSessionError('effort_unavailable', `Exact effort ${input.effort} is not advertised`);
      values[effort.id] = input.effort;
    }
    return this.configureOptions(values);
  }

  /** Use IDs and values from configOptions; never manufacture models, levels, or a fallback. */
  async configureOptions(values: Record<string, string | boolean>): Promise<AcpConfigOption[]> {
    this.requirePhase('ready');
    const priorModel = this.identityOption('model');
    const pinnedModel = priorModel && typeof priorModel.currentValue === 'string' && !(priorModel.id in values)
      ? { id: priorModel.id, value: priorModel.currentValue } : undefined;
    this.expected = undefined;
    this.phase = 'configuring';
    try {
      for (const [id, value] of Object.entries(values)) {
        const option = this.config.find(candidate => candidate.id === id);
        const valid = option && (option.type === 'boolean' ? typeof value === 'boolean'
          : (option.type === undefined || option.type === 'select') && typeof value === 'string' && this.values(option.options).includes(value));
        if (!valid) throw new AcpSessionError('configuration_unavailable', `Exact value for ${id} is not advertised`);
        await this.request('session/set_config_option', { sessionId: this.sessionId, configId: id, value,
          ...(option.type === 'boolean' ? { type: 'boolean' } : this.protocolVersion === 2 ? { type: 'id' } : {}) });
        this.requirePhase('configuring');
        this.assertValue(id, value);
      }
      // A later setting may change the available options; confirm every explicit choice once more.
      for (const [id, value] of Object.entries(values)) this.assertValue(id, value);
      if (pinnedModel) this.assertValue(pinnedModel.id, pinnedModel.value);
      const model = this.identityOption('model'), effort = this.identityOption('effort');
      const confirmed = { ...values };
      for (const option of [model, effort]) {
        if (option && (typeof option.currentValue === 'string' || typeof option.currentValue === 'boolean')) confirmed[option.id] = option.currentValue;
      }
      this.expected = { values: confirmed,
        modelId: typeof model?.currentValue === 'string' ? model.currentValue : undefined,
        effort: typeof effort?.currentValue === 'string' ? effort.currentValue : undefined };
      return this.configuration;
    } finally { if (this.phase === 'configuring') this.phase = 'ready'; }
  }

  private identityOption(kind: 'model' | 'effort'): AcpConfigOption | undefined {
    return this.config.find(option => kind === 'model' ? option.category === 'model' || option.id === 'model'
      : option.category === 'thought_level' || /reasoning.*effort|^thought_level$/.test(option.id));
  }

  private assertConfiguration(): void {
    if (!this.expected) throw new AcpSessionError('configuration_unverified', 'Verify the Agent configuration before prompting');
    for (const [id, value] of Object.entries(this.expected.values)) this.assertValue(id, value);
  }

  async prompt(prompt: JsonObject[]): Promise<JsonObject> {
    this.requirePhase('ready');
    if (!prompt.length) throw new AcpSessionError('empty_prompt', 'ACP prompt must contain content');
    this.assertConfiguration();
    const caps = object(object(this.initialized.agentCapabilities).promptCapabilities);
    for (const block of prompt) {
      const capability = block.type === 'resource' ? 'embeddedContext' : block.type;
      if (!['text', 'resource_link'].includes(String(block.type)) && caps[String(capability)] !== true) {
        throw new AcpSessionError('prompt_capability', `Agent did not advertise ${String(block.type)} prompt content`);
      }
    }
    const turn: Turn = { cancelled: false, userMessages: new Set() };
    this.turn = turn;
    this.phase = 'prompting';
    try {
      turn.done = this.request('session/prompt', { sessionId: this.sessionId, prompt });
      const result = await turn.done;
      if (turn.failure) throw turn.failure;
      if (turn.cancelled && result.stopReason !== 'cancelled') throw new AcpSessionError('cancel_race', 'Turn ended during cancellation; inspect domain receipts before any retry');
      return this.outcome(result);
    } catch (error) {
      const failure = error instanceof AcpSessionError ? error : new AcpSessionError('connection_failure', errorOf(error).message);
      failure.turnStatus ??= failure.code === 'rpc_error' && !(this.codex && failure.rpcError?.code === 1001) ? 'failed' : 'unknown';
      failure.protocolVersion = this.protocolVersion;
      failure.messageId = turn.insertion;
      throw failure;
    } finally {
      try { await turn.beforeCancel; }
      finally {
        for (const permission of [...this.permissions.values()]) if (permission.turn === turn) this.settlePermission(permission);
        if (this.turn === turn) this.turn = undefined;
        if (this.phase === 'prompting') this.phase = 'ready';
      }
    }
  }

  private outcome(result: JsonObject): JsonObject {
    const { stopReason, usage, _meta } = result;
    const typed = object(air(result).sessionFailure);
    const detail = result.error ?? (typed.severity === 'error' ? typed : undefined);
    // Older Codex adapters send ordinary assistant text + end_turn even for provider failures.
    // Only the negotiated terminal failure extension makes that v1 response unambiguous.
    const ambiguous = this.protocolVersion === 1 && this.codex && !supportsExtension(this.initialized, 'sessionFailure');
    if (!detail && (stopReason === 'cancelled' || stopReason === 'end_turn' && !ambiguous)) {
      return { ...result, protocolVersion: this.protocolVersion };
    }
    // A dead native process can leave writes behind without reporting the model's outcome.
    const lost = typed.category === 'connection' && typed.severity === 'error' || this.codex && object(detail).code === 1001;
    const failed = !lost && (detail != null || ['error', 'max_tokens', 'max_turn_requests', 'refusal'].includes(String(stopReason)));
    const reason = failed || lost ? (object(detail).message ?? object(detail).title ?? `ACP 回合未完成（${String(stopReason)}）`)
      : ambiguous ? 'Codex 的 ACP v1 连接未提供结构化错误信息，无法确认本轮是否完成。'
        : 'ACP 未报告可确认的结束原因，请核对本轮操作记录。';
    throw Object.assign(new AcpSessionError(failed ? 'turn_failed' : 'turn_unknown', String(reason)), {
      turnStatus: failed ? 'failed' : 'unknown', stopReason, usage, _meta, rpcError: detail,
    });
  }

  async cancel(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    await this.beginCancel(turn);
    await turn.done;
  }

  private beforeCancel(turn: Turn, reason: string): Promise<void> {
    if (turn.beforeCancel) return turn.beforeCancel;
    let resolveRevoke!: () => void, rejectRevoke!: (error: Error) => void;
    // Reserve the same revocation before abort listeners or the owner hook can reenter cancellation.
    turn.beforeCancel = new Promise<void>((resolve, reject) => { resolveRevoke = resolve; rejectRevoke = reject; });
    turn.cancelled = true;
    if (turn.requestId !== undefined) clearTimeout(this.pending.get(turn.requestId)?.timer);
    for (const permission of [...this.permissions.values()]) if (permission.turn === turn) this.settlePermission(permission);
    if (!this.options.onBeforeCancel) { resolveRevoke(); return turn.beforeCancel; }
    let result: void | Promise<void>;
    try { result = this.options.onBeforeCancel({ sessionId: this.sessionId, reason }); }
    catch (error) { result = Promise.reject(error); }
    const timer = setTimeout(() => rejectRevoke(new AcpSessionError('domain_revoke_timeout', 'Domain cancellation hook did not acknowledge revocation')),
      this.options.beforeCancelTimeoutMs ?? 5000);
    Promise.resolve(result).then(() => { clearTimeout(timer); resolveRevoke(); }, error => {
      clearTimeout(timer); rejectRevoke(new AcpSessionError('domain_revoke_failed', `Domain cancellation hook failed: ${errorOf(error).message}`));
    });
    return turn.beforeCancel;
  }

  private beginCancel(turn: Turn, reason = 'cancel'): Promise<void> {
    if (turn.cancelling) return turn.cancelling;
    const revoked = this.beforeCancel(turn, reason);
    return turn.cancelling ??= revoked.then(() => {
      const pending = turn.requestId === undefined ? undefined : this.pending.get(turn.requestId);
      if (!pending || this.failure) return;
      this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
      this.arm(pending, this.options.cancellationTimeoutMs ?? 3000, () => {
        this.fail(new AcpSessionError('cancel_timeout', 'ACP did not acknowledge cancellation; connection closed without replaying writes'));
      });
    }).catch(error => { throw this.fail(errorOf(error)); });
  }

  private request(method: string, params: JsonObject, timeoutMs = this.options.requestTimeoutMs ?? 30000): Promise<JsonObject> {
    if (this.failure || this.phase === 'closed') return Promise.reject(this.failure ?? new AcpSessionError('closed', 'ACP session is closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const pending: Pending = { method, resolve, reject };
      this.pending.set(id, pending);
      if (method === 'session/prompt' && this.turn) { this.turn.requestId = id; this.refreshPromptTimer(); }
      else this.arm(pending, timeoutMs, () => this.fail(new AcpSessionError('request_timeout', `${method} timed out; connection cannot be reused safely`)));
      try { this.options.transport.send({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { this.fail(errorOf(error)); }
    });
  }

  private receive(message: RpcMessage): void {
    if (this.failure || this.phase === 'closed') return;
    if (message.id !== undefined && !message.method) {
      const pending = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
      if (!pending) return;
      const turn = this.turn;
      if (pending.method === 'session/prompt' && this.protocolVersion === 2 && turn && !message.error && 'result' in message) {
        if (turn.insertion !== undefined) return;
        const { messageId } = object(message.result);
        if (typeof messageId !== 'string' || !messageId) {
          this.fail(new AcpSessionError('invalid_response', 'ACP v2 did not confirm an inserted message ID'));
          return;
        }
        turn.insertion = messageId;
        this.settleForeground(turn);
        this.refreshPromptTimer();
        return;
      }
      this.pending.delete(message.id as number); clearTimeout(pending.timer);
      if (message.error) {
        if (pending.method === 'session/prompt' && object(message.error).code === -32800) {
          pending.resolve({ stopReason: 'cancelled' });
        } else pending.reject(rpcFailure(message.error));
      }
      else if ('result' in message) {
        const result = object(message.result);
        try {
          // Consume acknowledgements in wire order so an await continuation cannot overwrite a later update.
          if (pending.method === 'session/set_config_option') this.config = this.readConfig(result.configOptions);
          pending.resolve(result);
        } catch (error) { pending.reject(errorOf(error)); }
      }
      else pending.reject(new AcpSessionError('invalid_response', 'ACP response has neither result nor error'));
      return;
    }
    if (message.method === 'session/update' && message.id === undefined) {
      const params = object(message.params);
      if (!this.sessionId && this.phase === 'opening') { this.earlyUpdates.push(message); return; }
      if (params.sessionId !== this.sessionId) return;
      let update = object(params.update);
      const turn = this.turn;
      const live = turn && turn.requestId !== undefined && this.pending.has(turn.requestId) && !turn.idle;
      const kind = update.sessionUpdate;
      if (this.protocolVersion === 2 && kind === 'state_update') {
        // Resume snapshots and repeated idle may carry the last stopReason. A cancellation
        // of previous work can also arrive after the next insertion but before its start.
        if (update.state === 'running' || update.state === 'requires_action') {
          if (!this.foreground && live) turn.started = true;
          if (live) turn.unobservable = false;
          this.foreground = true;
        } else if (update.state === 'idle') {
          this.foreground = false;
          if (live && turn.started && (turn.insertion || turn.userMessages.size)) {
            turn.idle = update;
            this.settleForeground(turn);
          } else if (live) turn.started = false;
        } else if (live) turn.unobservable = true;
      }
      if (this.protocolVersion === 2 && live && (kind === 'user_message' || kind === 'user_message_chunk')
        && typeof update.messageId === 'string') turn.userMessages.add(update.messageId);
      if (kind === 'agent_message' || kind === 'agent_message_chunk' || kind === 'agent_thought' || kind === 'agent_thought_chunk'
        || kind === 'tool_call' || kind === 'tool_call_update' || kind === 'tool_call_content_chunk') {
        if (!this.replay && !live) return;
        if (this.protocolVersion === 2) {
          // An upsert for an older entity is not new output from this prompt.
          const tool = kind.startsWith('tool_call');
          const key = tool ? 'tool:' + update.toolCallId : kind.split('_chunk')[0] + ':' + update.messageId;
          const owner = this.entityOwner.get(key);
          if (!this.replay && (!turn?.started || owner !== undefined && owner !== turn.requestId)) return;
          this.entityOwner.set(key, turn?.requestId ?? 0);
          if (tool) update = { ...update, sessionUpdate: owner === undefined ? 'tool_call' : 'tool_call_update',
            ...(kind === 'tool_call_content_chunk' ? { content: [update.content] } : {}) };
        }
      }
      if (live && !this.replay && (kind === 'tool_call' || kind === 'tool_call_update') && nonempty(update.toolCallId)) {
        const id = update.toolCallId;
        const activity = mcpActivity(update.rawInput, turn.toolActivity?.get(id));
        if (update.status === 'completed' || update.status === 'failed') turn.toolActivity?.delete(id);
        else if (activity !== undefined) (turn.toolActivity ??= new Map()).set(id, activity);
      }
      if (update.sessionUpdate === 'config_option_update') {
        this.config = this.readConfig(update.configOptions);
        if (this.turn && live && this.expected) {
          try { this.assertConfiguration(); }
          catch (error) { this.turn.failure = errorOf(error); void this.beginCancel(this.turn, 'configuration_changed').catch(() => undefined); }
        }
      }
      this.refreshPromptTimer();
      this.options.onSessionUpdate?.({ sessionId: this.sessionId!, update, replay: this.replay });
      return;
    }
    if (message.method === '$/cancel_request' && message.id === undefined) {
      const permission = this.permissions.get(object(message.params).requestId as RpcId);
      if (permission) this.settlePermission(permission);
      return;
    }
    if (message.id === undefined) return;
    if (message.method === 'session/request_permission') { void this.permission(message); return; }
    this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `ACP client does not implement ${message.method}` } });
  }

  /** Notifications may precede the JSON-RPC response, including the final idle itself. */
  private settleForeground(turn: Turn): void {
    const id = turn.requestId, pending = id === undefined ? undefined : this.pending.get(id);
    if (id === undefined || !pending || !turn.idle || !turn.insertion) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (turn.unobservable || !turn.userMessages.has(turn.insertion)) {
      pending.reject(new AcpSessionError('turn_unknown', 'ACP v2 回合缺少对应的输入或执行状态，无法确认结果。'));
      return;
    }
    pending.resolve({ ...turn.idle, messageId: turn.insertion });
  }

  private async permission(message: RpcMessage): Promise<void> {
    const params = object(message.params);
    if (params.sessionId !== this.sessionId) {
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Unknown ACP session' } }); return;
    }
    const turn = this.turn;
    if (!turn || !this.isActiveTurn(turn)) {
      this.send({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } }); return;
    }
    const duplicate = this.permissions.get(message.id!);
    if (duplicate) { this.settlePermission(duplicate); return; }
    const permission: Permission = { id: message.id!, turn, abort: new AbortController() };
    this.permissions.set(permission.id, permission);
    this.refreshPromptTimer();
    const options: AcpPermissionRequest['options'] = [], offered = new Set<string>();
    for (const entry of Array.isArray(params.options) ? params.options : []) {
      const { optionId, kind, name } = object(entry);
      if (!nonempty(optionId) || !nonempty(kind) || name !== undefined && typeof name !== 'string'
        || offered.has(optionId)) return this.settlePermission(permission);
      offered.add(optionId);
      options.push({ optionId, kind, ...(name && { name }) });
    }
    if (!options.length) return this.settlePermission(permission);
    const reject = options.find(option => option.kind === 'reject_once')?.optionId;
    let picked: string | undefined;
    const subject = object(params.subject);
    const command = this.protocolVersion === 2 && subject.type === 'command';
    if (!command && !declared(this.protocolVersion === 2 ? subject.toolCall : params.toolCall)) return this.settlePermission(permission);
    const toolCall: JsonObject = this.protocolVersion === 2 ? {
      title: params.title, description: params.description,
      ...(command ? { kind: 'execute', rawInput: subject } : object(subject.toolCall)),
    } : object(params.toolCall);
    const description = toolCall.description ?? object(object(params._meta).permission_prompt).description ?? object(toolCall.rawInput).description;
    const id = toolCall.toolCallId;
    if (id !== undefined && !nonempty(id)) return this.settlePermission(permission);
    const mcp = command ? undefined : mcpActivity(toolCall.rawInput, id ? turn.toolActivity?.get(id) : undefined);
    if (mcp === null) return this.settlePermission(permission);
    const activity = mcp ? [mcp.server, mcp.tool, mcp.innerTool, mcp.path].filter(Boolean).join(' · ').slice(0, 1000)
      : command && typeof subject.command === 'string' ? subject.command
      : typeof description === 'string' ? description : undefined;
    const visible = mcp ? { toolCallId: id, title: toolCall.title, kind: toolCall.kind, locations: toolCall.locations, rawInput: mcp } : toolCall;
    try { picked = await this.options.permissionPolicy?.({ sessionId: this.sessionId!, toolCall: visible, options,
      ...(mcp && { mcp }), ...(activity && { activity }) }, permission.abort.signal); }
    catch { /* A failed or dismissed policy never grants permission. */ }
    if (this.permissions.get(permission.id) !== permission) return;
    this.settlePermission(permission, picked !== undefined && offered.has(picked) ? picked : reject);
  }

  private settlePermission(permission: Permission, optionId?: string): void {
    if (this.permissions.get(permission.id) !== permission) return;
    this.permissions.delete(permission.id);
    permission.abort.abort();
    const selected = optionId !== undefined && this.isActiveTurn(permission.turn);
    this.send({ jsonrpc: '2.0', id: permission.id, result: { outcome: selected ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
    this.refreshPromptTimer();
  }

  private isActiveTurn(turn: Turn): boolean {
    // A terminal RPC receipt ends permission selection before prompt() resumes its asynchronous cleanup.
    return this.turn === turn && !turn.cancelled && !turn.idle && this.phase === 'prompting'
      && turn.requestId !== undefined && this.pending.has(turn.requestId);
  }

  private refreshPromptTimer(): void {
    const turn = this.turn;
    if (!turn || turn.cancelled || turn.requestId === undefined) return;
    const pending = this.pending.get(turn.requestId);
    if (!pending) return;
    clearTimeout(pending.timer); pending.timer = undefined;
    if (turn.idle || (turn.unobservable || turn.insertion && !turn.started) && !this.permissions.size) {
      this.arm(pending, this.options.requestTimeoutMs ?? 30000, () => this.fail(new AcpSessionError('request_timeout', 'ACP v2 did not confirm insertion and foreground state')));
      return;
    }
    if (!this.permissions.size && this.options.promptIdleTimeoutMs) this.arm(pending, this.options.promptIdleTimeoutMs, () => {
      turn.failure = new AcpSessionError('prompt_idle', 'ACP stopped reporting progress; cancellation requested');
      void this.beginCancel(turn, 'no_progress').catch(() => undefined);
    });
  }

  private arm(pending: Pending, timeoutMs: number, callback: () => void): void { clearTimeout(pending.timer); pending.timer = setTimeout(callback, timeoutMs); }
  private values(options?: JsonObject[]): string[] { return (options ?? []).flatMap(option => Array.isArray(option.options) ? this.values(option.options.map(object)) : typeof option.value === 'string' ? [option.value] : []); }
  private readConfig(value: unknown): AcpConfigOption[] {
    if (this.protocolVersion === 2 && Array.isArray(value)) {
      value = value.map(object).map(option => ({ ...option, id: option.configId ?? option.id }));
    }
    if (!Array.isArray(value) || value.some(option => typeof object(option).id !== 'string' || !object(option).id || !('currentValue' in object(option)))) throw new AcpSessionError('configuration_invalid', 'ACP must return complete configuration with current values');
    if (new Set(value.map(option => object(option).id)).size !== value.length) throw new AcpSessionError('configuration_invalid', 'ACP configuration IDs must be unique');
    return structuredClone(value) as AcpConfigOption[];
  }
  private assertValue(id: string, value: string | boolean): void {
    if (this.config.find(option => option.id === id)?.currentValue !== value) throw new AcpSessionError('configuration_mismatch', `ACP did not confirm ${id}=${value}`);
  }
  private requirePhase(phase: Phase): void {
    if (this.failure) throw this.failure;
    if (this.phase !== phase) throw new AcpSessionError('lifecycle', `Expected ACP ${phase}, got ${this.phase}`);
  }
  private send(message: RpcMessage): void { if (this.failure || this.phase === 'closed') return; try { this.options.transport.send(message); } catch (error) { this.fail(errorOf(error)); } }
  private fail(error: Error): Error {
    if (this.failure || this.phase === 'closed') return this.failure ?? error;
    const idle = this.phase === 'ready';
    this.failure = error;
    const revoke = this.turn ? this.beforeCancel(this.turn, 'connection_failure') : Promise.resolve();
    if (this.phase !== 'closing') this.phase = 'failed';
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    void revoke.catch(() => undefined).then(() => this.options.transport.close()).catch(() => undefined);
    if (idle) this.options.onIdleFailure?.();
    return error;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      const wasFailed = !!this.failure;
      this.phase = 'closing';
      if (this.turn) { try { await this.beginCancel(this.turn, 'close'); } catch { /* Still stop the owned process when domain revocation failed. */ } }
      if (!wasFailed && !this.failure && this.sessionId && declared(object(object(this.initialized.agentCapabilities).sessionCapabilities).close)) {
        try { await this.request('session/close', { sessionId: this.sessionId }, this.options.cancellationTimeoutMs ?? 3000); } catch { /* Close the owned transport below. */ }
      }
      this.fail(new AcpSessionError('closed', 'ACP session closed'));
      try { await this.options.transport.close(); }
      finally { this.phase = 'closed'; for (const off of this.unsubscribe) off(); }
    })();
    return this.closePromise;
  }
}

/** Stdio is the only transport this consumer currently needs. Own and stop only the launched process tree. */
export function createStdioAcpTransport(options: { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean; onStderr?: (text: string) => void }): AcpTransport {
  const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env ?? process.env, windowsVerbatimArguments: options.windowsVerbatimArguments, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const messages = new Set<(message: RpcMessage) => void>(), exits = new Set<(error: Error) => void>();
  let ended: Error | undefined, closing: Promise<void> | undefined;
  const lines = createInterface({ input: child.stdout });
  const finish = (error: Error) => { if (ended) return; ended = error; for (const listener of exits) listener(error); };
  child.stderr.on('data', data => options.onStderr?.(String(data)));
  child.stdin.on('error', error => finish(error));
  child.on('error', error => finish(error));
  child.on('close', (code, signal) => finish(new AcpSessionError('transport_closed', `ACP process closed (${code ?? signal ?? 'unknown'})`)));
  lines.on('line', line => {
    let message: unknown;
    try { message = JSON.parse(line); } catch { finish(new AcpSessionError('invalid_frame', 'ACP stdout contained a non-JSON frame')); return; }
    if (!message || object(message).jsonrpc !== '2.0') { finish(new AcpSessionError('invalid_frame', 'ACP stdout contained an invalid JSON-RPC frame')); return; }
    for (const listener of messages) listener(message as RpcMessage);
  });
  const waitClose = (ms: number) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); child.off('close', done); resolve(); };
    const timer = setTimeout(done, ms); child.once('close', done);
  });
  return {
    send(message) { if (ended) throw ended; child.stdin.write(JSON.stringify(message) + '\n'); },
    onMessage(listener) { messages.add(listener); return () => { messages.delete(listener); }; },
    onClose(listener) { exits.add(listener); if (ended) queueMicrotask(() => listener(ended!)); return () => { exits.delete(listener); }; },
    close() {
      return closing ??= (async () => {
        child.stdin.end(); await waitClose(1500);
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          if (process.platform === 'win32') await new Promise<void>(resolve => {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            const done = () => { clearTimeout(timer); resolve(); }, timer = setTimeout(done, 2000);
            killer.once('error', done); killer.once('close', done);
          }); else child.kill('SIGTERM');
          await waitClose(1000);
          if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await waitClose(1000); }
        }
        lines.close();
        if (child.pid && child.exitCode === null && child.signalCode === null) throw new AcpSessionError('cleanup_timeout', 'The owned ACP process did not exit during cleanup');
      })();
    },
  };
}
