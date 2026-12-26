import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { AcpAgentSession, createStdioAcpTransport, type AcpPermissionRequest, type AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession';

type Message = Parameters<AcpTransport['send']>[0];
const modelId = 'gpt-6.1-terra';
const configuration = () => [
  { id: 'model', category: 'model', currentValue: modelId, options: [{ value: modelId }, { value: 'gpt-6-luna' }] },
  { id: 'reasoning_effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'medium' }] },
];
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

class FakeTransport implements AcpTransport {
  sent: Message[] = [];
  listeners = new Set<(message: Message) => void>();
  exits = new Set<(error: Error) => void>();
  closed = false;
  config: Array<{ id: string; category?: string; type?: string; currentValue: string | boolean; options?: Array<Record<string, unknown>> }> = configuration();
  capabilities: Record<string, unknown> = { mcpCapabilities: { http: true }, loadSession: true, sessionCapabilities: { resume: {} } };
  intercept?: (message: Message) => boolean;
  send(message: Message) {
    if (this.closed) throw new Error('transport disconnected');
    this.sent.push(structuredClone(message));
    if (!message.method || message.id === undefined || this.intercept?.(message)) return;
    let result: unknown;
    if (message.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: this.capabilities };
    else if (message.method === 'session/new') result = { sessionId: 'session-1', configOptions: this.config };
    else if (message.method === 'session/resume' || message.method === 'session/load') result = { configOptions: this.config };
    else if (message.method === 'session/set_config_option') {
      this.config = this.config.map(option => option.id === message.params?.configId ? { ...option, currentValue: message.params.value as string | boolean } : option);
      result = { configOptions: this.config };
    } else if (message.method === 'session/close') result = {};
    else return;
    queueMicrotask(() => this.reply(message.id!, result));
  }
  reply(id: string | number, result: unknown) { this.emit({ jsonrpc: '2.0', id, result }); }
  update(update: Record<string, unknown>, sessionId = 'session-1') {
    this.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
  }
  emit(message: Message) { for (const listener of this.listeners) listener(message); }
  onMessage(listener: (message: Message) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onClose(listener: (error: Error) => void) { this.exits.add(listener); return () => { this.exits.delete(listener); }; }
  disconnect() { this.closed = true; for (const listener of this.exits) listener(new Error('transport disconnected')); }
  async close() { if (!this.closed) this.disconnect(); }
  permission(id: number, sessionId = 'session-1') {
    this.emit({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId,
      toolCall: { kind: 'edit', rawInput: { server: 'guoling', tool: 'text.replace' } },
      options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  }
  promptId() { return this.sent.filter(message => message.method === 'session/prompt').at(-1)!.id!; }
}

const extensions = (...capabilities: string[]) => ({ jetbrains: { air: { version: 1, capabilities } } });
const agentInfo = { name: '@agentclientprotocol/codex-acp', version: '2.5.0' };
const content = [{ type: 'text', text: 'edit' }];
const started = { sessionUpdate: 'state_update', state: 'running' };
const ended = { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' };
const user = { sessionUpdate: 'user_message_chunk', messageId: 'u', content: content[0] };
const answer = { sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: 'partial' } };
const usage = { inputTokens: 8, outputTokens: 10, cachedReadTokens: 5, totalTokens: 18 };

function preview() {
  const transport = new FakeTransport();
  const configOptions = configuration().map(({ id, ...option }) => ({ ...option, configId: id, type: 'select', name: id }));
  transport.intercept = message => {
    const result = message.method === 'initialize'
      ? { protocolVersion: 2, info: agentInfo, capabilities: { session: { mcp: { stdio: {}, http: {} }, prompt: { image: {} } } },
        authMethods: [{ methodId: 'native', type: 'agent' }], _meta: extensions('sessionFailure', 'sessionIndex', 'sessionRename') }
      : message.method === 'session/new' ? { sessionId: 'session-1', configOptions }
      : message.method === 'session/resume' || message.method === 'session/set_config_option' ? { configOptions }
      : message.method === '_session/rename' || message.method === 'auth/login' ? {} : undefined;
    if (!result) return false;
    transport.reply(message.id!, result);
    return true;
  };
  return transport;
}

async function ready(transport: FakeTransport, options: Omit<ConstructorParameters<typeof AcpAgentSession>[0], 'transport'> = {}) {
  const session = new AcpAgentSession({ transport, ...options });
  await session.initialize();
  await session.open({ cwd: process.cwd(), mcpServers: [{ type: 'http', name: 'guoling', url: 'http://127.0.0.1:13084/mcp', headers: [] }] });
  await session.configure({ modelId, effort: 'medium' });
  return session;
}

describe('AcpAgentSession lifecycle', () => {
  it('uses Codex v1 so a correlated MCP approval reaches the permission owner', async () => {
    const transport = new FakeTransport(), requests: AcpPermissionRequest[] = [];
    let decide!: (option: string) => void;
    transport.intercept = message => {
      if (message.method !== 'initialize') return false;
      assert.equal(message.params?.protocolVersion, 1);
      assert.deepEqual(message.params?.clientCapabilities, {
        _meta: extensions('sessionFailure', 'sessionIndex'), session: { configOptions: { boolean: {} } },
      });
      transport.reply(message.id!, { protocolVersion: 1, agentInfo,
        agentCapabilities: transport.capabilities, _meta: extensions('sessionFailure', 'sessionIndex') });
      return true;
    };
    const session = new AcpAgentSession({ agentId: 'codex', transport,
      permissionPolicy: request => { requests.push(request); return new Promise(resolve => { decide = resolve; }); } });
    await session.initialize();
    await session.open({ cwd: process.cwd(), mcpServers: [{ type: 'http', name: 'guoling', url: 'http://127.0.0.1:13084/mcp', headers: [] }] });
    await session.configure({ modelId, effort: 'medium' });
    const running = session.prompt(content);
    transport.update({ sessionUpdate: 'tool_call', toolCallId: 'mcp-1', kind: 'execute', status: 'pending',
      rawInput: { server: 'guoling', tool: 'file.read', arguments: { path: 'notes.txt' } } });
    // Codex's correlated v1 permission may omit the title and input here.
    transport.emit({ jsonrpc: '2.0', id: 701, method: 'session/request_permission', params: {
      sessionId: 'session-1', toolCall: { toolCallId: 'mcp-1', kind: 'execute', status: 'pending' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'cancel', kind: 'reject_once' }],
    } });
    await tick();
    assert.deepEqual(requests[0].mcp, { server: 'guoling', tool: 'file.read', path: 'notes.txt' });
    assert.equal(session.snapshot.pendingPermissions, 1);
    assert.equal(transport.sent.some(message => message.id === 701), false);
    decide('allow'); await tick();
    assert.deepEqual(transport.sent.find(message => message.id === 701)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
    transport.reply(transport.promptId(), { stopReason: 'end_turn' });
    assert.equal((await running).protocolVersion, 1);
    await session.close();
  });

  it('continues to offer v2 to other agents', async () => {
    const transport = preview(), session = new AcpAgentSession({ agentId: 'claude', transport });
    assert.equal((await session.initialize()).protocolVersion, 2);
    assert.equal(transport.sent[0].params?.protocolVersion, 2);
    await session.close();
  });

  it('offers v2 with v1 capabilities, reads native config IDs, names only new sessions and preserves stdio, login and resume', async () => {
    for (const restore of [false, true]) {
      const transport = preview(), session = new AcpAgentSession({ transport });
      const initialized = await session.initialize();
      const request = transport.sent[0].params!;
      assert.equal(request.protocolVersion, 2);
      assert.deepEqual(request.capabilities, { _meta: extensions('sessionFailure', 'sessionIndex') });
      assert.deepEqual(request.info, request.clientInfo);
      assert.equal(initialized.protocolVersion, 2);
      assert.equal(session.snapshot.protocolVersion, 2);
      assert.equal(session.recoveryMethod, 'session/resume');
      await session.authenticate('native');
      const server = { name: 'guoling', command: 'node', args: ['bridge'], env: [] };
      const input = { cwd: process.cwd(), mcpServers: [server] };
      if (restore) await session.restore({ ...input, sessionId: 'session-1' });
      else await session.open(input);
      const setup = transport.sent.find(message => message.method === (restore ? 'session/resume' : 'session/new'));
      assert.deepEqual(setup?.params?.mcpServers, [{ ...server, type: 'stdio' }]);
      assert.equal(transport.sent.filter(message => message.method === '_session/rename').length, restore ? 0 : 1);
      await session.configure({ modelId, effort: 'medium' });
      assert.equal(session.configuration[0].id, 'model');
      assert.deepEqual(transport.sent.find(message => message.params?.configId === 'model')?.params,
        { sessionId: 'session-1', configId: 'model', value: modelId, type: 'id' });
      await session.close();
      assert.equal(transport.sent.at(-1)?.method, 'session/close');
      assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    }
  });

  it('retains MCP targets across v2 status upserts for an otherwise opaque native approval', async () => {
    const transport = preview(), requests: AcpPermissionRequest[] = [];
    const session = await ready(transport, { permissionPolicy: request => { requests.push(request); return 'once'; } });
    const running = session.prompt(content);
    transport.update(user);
    transport.reply(transport.promptId(), { messageId: 'u' });
    transport.update(started);
    const call = { sessionUpdate: 'tool_call', toolCallId: 'exec-1', kind: 'execute', status: 'pending' };
    transport.update({ ...call, rawInput: { server: 'guoling', tool: 'file.read', arguments: { path: '草稿.html' } } });
    transport.update(call);
    transport.update({ ...started, state: 'requires_action' });
    transport.emit({ jsonrpc: '2.0', method: 'session/request_permission', id: 204, params: {
      sessionId: 'session-1', title: 'Run MCP tool?', subject: { type: 'tool_call', toolCall: { toolCallId: 'exec-1', kind: 'execute' } },
      options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }] } });
    await tick();
    assert.equal(requests[0].activity, 'guoling · file.read · 草稿.html');
    assert.deepEqual(requests[0].mcp, { server: 'guoling', tool: 'file.read', path: '草稿.html' });
    assert.deepEqual(transport.sent.find(message => message.id === 204)?.result, { outcome: { outcome: 'selected', optionId: 'once' } });
    transport.update(ended);
    await running;
    await session.close();
  });

  it('keeps the original session option ID and the outer MCP scope for the matching live call only', async () => {
    const transport = new FakeTransport(), requests: AcpPermissionRequest[] = [];
    const session = await ready(transport, { permissionPolicy: request => { requests.push(request); return 'allow_session'; } });
    const running = session.prompt(content);
    const options = [
      { optionId: 'allow_always', kind: 'allow_always', name: 'Always allow' },
      { optionId: 'allow_session', kind: 'allow_always', name: 'Allow for this session' },
      { optionId: 'deny', kind: 'reject_once', name: 'Decline' },
    ];
    const ask = (id: number, toolCallId: string, offered = options) => transport.emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId: 'session-1', toolCall: { toolCallId, title: 'Run MCP tool?' }, options: offered } });
    for (const toolCallId of ['one', 'two']) transport.update({ sessionUpdate: 'tool_call', toolCallId,
      rawInput: { server: 'guoling', tool: 'tools.call', arguments: { name: 'file.patch',
        input: { path: toolCallId + '.html', newText: 'private draft' } } } });
    ask(801, 'one');
    ask(802, 'two', [options[0], options[2]]);
    transport.emit({ jsonrpc: '2.0', id: 804, method: 'session/request_permission', params: { sessionId: 'session-1', options,
      toolCall: { kind: 'edit', locations: [{ path: 'report.md' }],
        rawInput: { server: 'guoling', tool: 'file.write', arguments: { path: 'report.md', content: 'private draft' } } } } });
    await tick();
    assert.deepEqual(requests[0].mcp, { server: 'guoling', tool: 'tools.call', innerTool: 'file.patch', path: 'one.html' });
    assert.equal(requests[1].mcp?.path, 'two.html');
    assert.deepEqual(requests[2].mcp, { server: 'guoling', tool: 'file.write', path: 'report.md' });
    assert.deepEqual(requests[2].toolCall.locations, [{ path: 'report.md' }]);
    assert.ok(!JSON.stringify(requests).includes('private draft'));
    const reply = (id: number) => transport.sent.find(message => message.id === id)?.result;
    assert.deepEqual(reply(801), { outcome: { outcome: 'selected', optionId: 'allow_session' } });
    assert.deepEqual(reply(802), { outcome: { outcome: 'selected', optionId: 'deny' } });
    transport.reply(transport.promptId(), { stopReason: 'end_turn' }); await running;
    const next = session.prompt(content);
    ask(803, 'one'); await tick();
    assert.equal(requests[3].mcp, undefined);
    transport.reply(transport.promptId(), { stopReason: 'end_turn' }); await next;
    await session.close();
  });

  it('does not forward a conflicting MCP scope, ambiguous options or stale RPC decisions', async () => {
    const transport = new FakeTransport();
    let prompts = 0, decide!: (option: string) => void;
    const session = await ready(transport, { permissionPolicy: () => { prompts++; return new Promise(resolve => { decide = resolve; }); } });
    const running = session.prompt(content);
    const option = { optionId: 'yes', kind: 'allow_once' };
    const ask = (id: number, rawInput: unknown, options = [option]) => transport.emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId: 'session-1', toolCall: { toolCallId: 'op', rawInput }, options } });
    const raw = { server: 'guoling', tool: 'file.read', arguments: { path: 'a.txt' } };
    transport.update({ sessionUpdate: 'tool_call', toolCallId: 'op', rawInput: raw });
    ask(901, { ...raw, tool: 'file.write' });
    ask(902, { ...raw, arguments: 'not an object' });
    ask(903, raw, [option, { ...option, kind: 'allow_always' }]);
    assert.equal(prompts, 0);
    ask(904, raw); ask(904, raw); decide('yes'); await tick();
    assert.equal(prompts, 1);
    ask(905, raw);
    transport.emit({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: 904 } });
    assert.equal(session.snapshot.pendingPermissions, 1);
    transport.emit({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: 905 } });
    decide('yes'); await tick();
    for (const id of [901, 902, 903, 904, 905])
      assert.deepEqual(transport.sent.filter(message => message.id === id).map(message => message.result), [{ outcome: { outcome: 'cancelled' } }]);
    transport.reply(transport.promptId(), { stopReason: 'end_turn' }); await running;
    await session.close();
  });

  it('keeps v2 permission and streaming alive after insertion, waits for matching foreground idle and ignores late writes', async () => {
    const transport = preview(), updates: Record<string, unknown>[] = [], approvals: unknown[] = [];
    const session = await ready(transport, { onSessionUpdate: event => updates.push(event.update),
      permissionPolicy: request => { approvals.push(request.toolCall); return 'yes'; } });
    const running = session.prompt(content);
    transport.update(ended); // stale snapshot before insertion
    transport.update(user);
    transport.reply(transport.promptId(), { messageId: 'u' });
    transport.update(started);
    transport.update(ended, 'other');
    transport.update({ ...started, state: 'requires_action' });
    const permission = { jsonrpc: '2.0', method: 'session/request_permission', params: { sessionId: 'session-1',
      title: 'Make edits?', subject: { type: 'tool_call', toolCall: { toolCallId: 'edit', kind: 'edit', locations: [{ path: 'source.html' }] } },
      options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }] } };
    transport.emit({ ...permission, id: 201 });
    await tick();
    assert.equal(session.snapshot.phase, 'prompting');
    assert.deepEqual(transport.sent.find(message => message.id === 201)?.result, { outcome: { outcome: 'selected', optionId: 'yes' } });
    assert.deepEqual(approvals, [{ title: 'Make edits?', description: undefined, ...permission.params.subject.toolCall }]);
    transport.update(started);
    transport.update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', kind: 'edit', status: 'in_progress' });
    transport.update({ sessionUpdate: 'tool_call_content_chunk', toolCallId: 'edit', content: { type: 'diff', path: 'source.html' } });
    transport.update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed' });
    transport.update(answer);
    transport.update({ ...ended, usage });
    transport.emit({ ...permission, id: 202 });
    transport.update({ ...answer, messageId: 'late' });
    const receipt = await running;
    assert.equal(receipt.messageId, 'u');
    assert.equal(receipt.protocolVersion, 2);
    assert.equal(receipt.stopReason, 'end_turn');
    assert.deepEqual(receipt.usage, usage);
    assert.deepEqual(transport.sent.find(message => message.id === 202)?.result, { outcome: { outcome: 'cancelled' } });
    assert.deepEqual(updates.filter(update => update.toolCallId).map(update => update.sessionUpdate),
      ['tool_call', 'tool_call_update', 'tool_call_update']);
    assert.deepEqual(updates.filter(update => update.sessionUpdate === 'agent_message_chunk'), [answer]);
    await session.close();
  });

  it('retains v2 structured failure, usage and partial output when idle races ahead of the insertion reply', async () => {
    const transport = preview(), updates: unknown[] = [];
    const session = await ready(transport, { onSessionUpdate: event => updates.push(event.update) });
    const running = session.prompt(content);
    const error = { code: -32603, message: 'opaque service failure', data: { reason: 13 } };
    transport.update(started);
    transport.update({ sessionUpdate: 'user_message', messageId: 'u', content });
    transport.update(answer);
    transport.update({ ...ended, usage, stopReason: 'error', error });
    transport.update(ended);
    assert.equal(session.snapshot.phase, 'prompting');
    transport.reply(transport.promptId(), { messageId: 'u' });
    await assert.rejects(running, { turnStatus: 'failed', stopReason: 'error', rpcError: error, usage, messageId: 'u' });
    assert.ok(updates.includes(answer));
    assert.equal(transport.sent.filter(message => message.method === 'session/prompt').length, 1);
    await session.close();
  });

  it('cannot turn missing, unrelated or truncated v2 receipts into success, even with text and a valid RPC response', async () => {
    for (const issue of ['unrelated', 'missing-id', 'missing-stop', 'unobservable', 'disconnect', 'limit']) {
      const transport = preview(), session = await ready(transport);
      const running = session.prompt(content);
      transport.reply(transport.promptId(), issue === 'missing-id' ? { stopReason: 'end_turn' } : { messageId: 'u' });
      transport.update({ ...user, messageId: issue === 'unrelated' ? 'other' : 'u' });
      transport.update(started);
      transport.update(answer);
      if (issue === 'unobservable') transport.update({ ...started, state: 'unknown' });
      if (issue === 'disconnect') transport.disconnect();
      else transport.update({ ...ended, stopReason: issue === 'missing-stop' ? undefined : issue === 'limit' ? 'max_tokens' : 'end_turn' });
      await assert.rejects(running, issue === 'limit' ? { turnStatus: 'failed', stopReason: 'max_tokens' } : { turnStatus: 'unknown' });
      assert.equal(transport.sent.filter(message => message.method === 'session/prompt').length, 1);
      await session.close();
    }
  });

  it('distinguishes v2 cancellation before insertion from cancellation of active work', async () => {
    for (const accepted of [false, true]) {
      const transport = preview(), session = await ready(transport);
      const running = session.prompt(content);
      if (accepted) {
        transport.reply(transport.promptId(), { messageId: 'u' });
        transport.update(user); transport.update(started);
      }
      const cancelling = session.cancel();
      await tick();
      assert.equal(transport.sent.at(-1)?.method, 'session/cancel');
      if (accepted) transport.update({ ...ended, stopReason: 'cancelled' });
      else transport.emit({ jsonrpc: '2.0', id: transport.promptId(), error: { code: -32800, message: 'interrupted' } });
      assert.equal((await running).stopReason, 'cancelled');
      await cancelling;
      await session.close();
    }
  });

  it('ignores prior cancellation and stale updates after a new insertion, then accepts requires_action as the first live state', async () => {
    const transport = preview(), updates: Record<string, unknown>[] = [];
    let dismissed = false;
    const session = await ready(transport, { onSessionUpdate: event => updates.push(event.update),
      permissionPolicy: (_request, signal) => new Promise(resolve => {
        signal.addEventListener('abort', () => { dismissed = true; resolve('yes'); });
      }) });
    const prior = session.prompt(content);
    transport.update(started);
    transport.update(answer);
    const cancelling = session.cancel();
    await tick();
    transport.emit({ jsonrpc: '2.0', id: transport.promptId(), error: { code: -32800, message: 'closed' } });
    await Promise.all([prior, cancelling]);
    updates.length = 0;
    const next = session.prompt(content);
    transport.update(user);
    transport.reply(transport.promptId(), { messageId: 'u' });
    transport.update(started); // a repeated snapshot of the previous foreground
    transport.update({ ...ended, stopReason: 'cancelled' });
    transport.update(ended);
    transport.update({ ...started, state: 'requires_action' });
    transport.emit({ jsonrpc: '2.0', method: 'session/request_permission', id: 301, params: { sessionId: 'session-1',
      title: 'Run?', subject: { type: 'command', command: 'node', cwd: process.cwd() }, options: [{ optionId: 'yes', kind: 'allow_once' }] } });
    transport.emit({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: 301 } });
    await tick();
    assert.equal(dismissed, true);
    assert.equal(session.snapshot.phase, 'prompting');
    assert.deepEqual(transport.sent.filter(message => message.id === 301).map(message => message.result), [{ outcome: { outcome: 'cancelled' } }]);
    transport.update(answer); // delayed patch belonging to the prior prompt
    transport.update({ ...answer, messageId: 'new' });
    transport.update(ended);
    assert.equal((await next).stopReason, 'end_turn');
    assert.deepEqual(updates.filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => update.messageId), ['new']);
    await session.close();
  });

  it('reports native connection loss as unknown even when the adapter survived to send an idle error', async () => {
    const transport = preview(), session = await ready(transport);
    const running = session.prompt(content);
    transport.update(started); transport.update(user);
    transport.reply(transport.promptId(), { messageId: 'u' });
    const error = { code: 1001, message: 'opaque' };
    transport.update({ ...ended, stopReason: 'error', error,
      _meta: { jetbrains: { air: { version: 1, sessionFailure: { category: 'connection', severity: 'error' } } } } });
    await assert.rejects(running, { turnStatus: 'unknown', rpcError: error, messageId: 'u' });
    await session.close();
  });

  it('uses negotiated v1 failure metadata for Codex and never classifies a text chunk by its words', async () => {
    for (const outcome of ['failure', 'success', 'unknown']) {
      const transport = new FakeTransport();
      transport.intercept = message => {
        if (message.method !== 'initialize') return false;
        transport.reply(message.id!, { protocolVersion: 1, agentCapabilities: transport.capabilities,
          ...(outcome !== 'unknown' ? { agentInfo, _meta: extensions('sessionFailure') } : {}) });
        return true;
      };
      const session = await ready(transport, { agentId: 'codex' });
      const running = session.prompt(content);
      transport.update({ ...answer, content: { type: 'text', text: 'Internal error: Unsupported model' } });
      const failure = { severity: 'error', category: 'service', title: 'denied' };
      transport.reply(transport.promptId(), { stopReason: 'end_turn', ...(outcome === 'failure'
        ? { _meta: { jetbrains: { air: { version: 1, sessionFailure: failure } } } } : {}) });
      if (outcome === 'success') assert.equal((await running).stopReason, 'end_turn');
      else await assert.rejects(running, outcome === 'failure' ? { turnStatus: 'failed', rpcError: failure } : { turnStatus: 'unknown' });
      await session.close();
    }
  });

  it('can negotiate with a strict v1 agent without replaying a rejected prompt', async () => {
    const transport = new FakeTransport();
    transport.intercept = message => {
      if (message.method === 'initialize' && message.params?.protocolVersion === 2) {
        transport.emit({ jsonrpc: '2.0', id: message.id, error: { code: -32022, data: { requested: 2, supported: [1] } } });
        return true;
      }
      return false;
    };
    const session = await ready(transport);
    assert.deepEqual(transport.sent.filter(message => message.method === 'initialize').map(message => message.params?.protocolVersion), [2, 1]);
    const running = session.prompt(content);
    const error = { code: -32602, message: 'opaque' };
    transport.emit({ jsonrpc: '2.0', id: transport.promptId(), error });
    await assert.rejects(running, { turnStatus: 'failed', rpcError: error, protocolVersion: 1 });
    assert.equal(transport.sent.filter(message => message.method === 'session/prompt').length, 1);
    await session.close();
  });
  it('preserves an Agent RPC failure detail while leaving failed recovery initialized', async () => {
    const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
    const rpcError = { code: -32603, message: 'Internal error', data: { details: 'no rollout found for thread id native-empty' } };
    transport.intercept = message => {
      if (message.method !== 'session/resume') return false;
      transport.emit({ jsonrpc: '2.0', id: message.id, error: rpcError }); return true;
    };
    await session.initialize();
    await assert.rejects(session.restore({ sessionId: 'native-empty', cwd: process.cwd(), mcpServers: [] }), error => {
      assert.match((error as Error).message, /no rollout found/);
      assert.deepEqual((error as Error & { rpcError?: unknown }).rpcError, rpcError); return true;
    });
    assert.equal(session.snapshot.phase, 'initialized');
    await session.close();
  });

  it('does not report initialization or recovery after a reply races with disconnect', async () => {
    for (const method of ['initialize', 'session/new', 'session/resume']) {
      const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
      if (method !== 'initialize') await session.initialize();
      transport.intercept = message => {
        if (message.method !== method) return false;
        transport.reply(message.id!, method === 'initialize'
          ? { protocolVersion: 1, agentCapabilities: transport.capabilities }
          : { sessionId: 'session-1', configOptions: configuration() });
        transport.disconnect(); return true;
      };
      const opening = method === 'initialize' ? session.initialize()
        : method === 'session/new' ? session.open({ cwd: process.cwd(), mcpServers: [] })
        : session.restore({ sessionId: 'session-1', cwd: process.cwd(), mcpServers: [] });
      await assert.rejects(opening, /transport disconnected/);
      assert.equal(session.snapshot.phase, 'failed');
      assert.equal(session.snapshot.pendingRequests, 0);
      await session.close();
    }
  });

  it('requires a live connection when confirming configuration after recovery', async () => {
    const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
    await session.initialize();
    await session.restore({ sessionId: 'session-1', cwd: process.cwd(), mcpServers: [], configOptions: configuration() });
    await assert.rejects(session.prompt([{ type: 'text', text: 'continue' }]), /Verify the Agent configuration/);
    transport.intercept = message => {
      if (message.params?.configId !== 'reasoning_effort') return false;
      transport.reply(message.id!, { configOptions: configuration() }); transport.disconnect(); return true;
    };
    await assert.rejects(session.configure({ modelId, effort: 'medium' }), /transport disconnected/);
    assert.equal(session.snapshot.phase, 'failed');
    assert.equal(session.snapshot.modelId, undefined);
    assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    await session.close();
  });

  it('rejects a stale model setting even when the requested model was advertised', async () => {
    const transport = new FakeTransport();
    transport.config[0].currentValue = 'gpt-6-luna';
    transport.intercept = message => {
      if (message.method !== 'session/set_config_option') return false;
      transport.reply(message.id!, { configOptions: transport.config }); return true;
    };
    const session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
    await assert.rejects(session.configure({ modelId, effort: 'medium' }), /did not confirm model/);
    await assert.rejects(session.prompt([{ type: 'text', text: 'edit' }]), /Verify the Agent configuration/);
    assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    await session.close();
  });

  it('rechecks the model after configuring effort, without falling back to previous config', async () => {
    const transport = new FakeTransport();
    transport.intercept = message => {
      if (message.params?.configId !== 'reasoning_effort') return false;
      transport.config[0].currentValue = 'gpt-6-luna';
      transport.reply(message.id!, { configOptions: transport.config }); return true;
    };
    const session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
    await assert.rejects(session.configure({ modelId, effort: 'medium' }), /did not confirm model/);
    await session.close();
  });

  it('keeps a later configuration update authoritative over an earlier acknowledgement', async () => {
    const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
    transport.intercept = message => {
      if (message.params?.configId !== 'reasoning_effort') return false;
      transport.reply(message.id!, { configOptions: configuration() });
      const changed = configuration(); changed[0].currentValue = 'gpt-6-luna';
      transport.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1',
        update: { sessionUpdate: 'config_option_update', configOptions: changed } } });
      return true;
    };
    await assert.rejects(session.configure({ modelId, effort: 'medium' }), /did not confirm model/);
    assert.equal(session.configuration[0].currentValue, 'gpt-6-luna');
    await assert.rejects(session.prompt([{ type: 'text', text: 'edit' }]), /Verify the Agent configuration/);
    assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    await session.close();
  });

  it('cancels pending and late permission requests exactly once, then allows a new turn', async () => {
    const transport = new FakeTransport();
    let decide!: (option: string) => void, aborted = false;
    const session = await ready(transport, { permissionPolicy: (_request, signal) => {
      signal.addEventListener('abort', () => { aborted = true; });
      return new Promise(resolve => { decide = resolve; });
    } });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    transport.permission(101);
    const cancelling = session.cancel();
    assert.equal(aborted, true);
    transport.permission(102);
    decide('yes'); await tick();
    for (const id of [101, 102]) {
      const answers = transport.sent.filter(message => message.id === id && !message.method);
      assert.equal(answers.length, 1);
      assert.deepEqual(answers[0].result, { outcome: { outcome: 'cancelled' } });
    }
    transport.reply(transport.promptId(), { stopReason: 'cancelled' });
    assert.equal((await running).stopReason, 'cancelled'); await cancelling;
    assert.equal(session.snapshot.pendingPermissions, 0);
    const next = session.prompt([{ type: 'text', text: 'continue' }]);
    transport.reply(transport.promptId(), { stopReason: 'end_turn' });
    assert.equal((await next).stopReason, 'end_turn');
    await session.close();
  });

  it('revokes permission at the terminal prompt receipt before asynchronous cleanup', async () => {
    const transport = new FakeTransport();
    let decisions = 0;
    const session = await ready(transport, { permissionPolicy: () => { decisions++; return 'yes'; } });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    transport.permission(101);
    transport.reply(transport.promptId(), { stopReason: 'end_turn' });
    transport.permission(102);
    assert.equal((await running).stopReason, 'end_turn'); await tick();
    assert.equal(decisions, 1);
    for (const id of [101, 102]) {
      const answers = transport.sent.filter(message => message.id === id && !message.method);
      assert.equal(answers.length, 1);
      assert.deepEqual(answers[0].result, { outcome: { outcome: 'cancelled' } });
    }
    assert.equal(session.snapshot.pendingPermissions, 0);
    await session.close();
  });

  it('does not treat an end_turn racing with cancellation as a successful turn', async () => {
    const transport = new FakeTransport(), session = await ready(transport);
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    const rejected = assert.rejects(running, /inspect domain receipts/);
    const cancelled = session.cancel();
    transport.reply(transport.promptId(), { stopReason: 'end_turn' });
    await Promise.all([rejected, cancelled]);
    await session.close();
  });

  it('denies permission immediately but waits for domain revocation before cancelling ACP', async () => {
    const transport = new FakeTransport();
    let finishRevoke!: () => void, revokeCalls = 0;
    const session = await ready(transport, { onBeforeCancel: () => { revokeCalls++; return new Promise(resolve => { finishRevoke = resolve; }); } });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    const cancelling = session.cancel();
    transport.permission(101); await tick();
    assert.equal(session.snapshot.cancelling, true);
    assert.deepEqual(transport.sent.find(message => message.id === 101)?.result, { outcome: { outcome: 'cancelled' } });
    assert.equal(transport.sent.some(message => message.method === 'session/cancel'), false);
    finishRevoke(); await tick();
    assert.equal(transport.sent.some(message => message.method === 'session/cancel'), true);
    transport.reply(transport.promptId(), { stopReason: 'cancelled' });
    await Promise.all([running, cancelling]); assert.equal(revokeCalls, 1); await session.close();
  });

  it('revokes and cancels once when a permission abort callback reenters cancellation', async () => {
    const transport = new FakeTransport();
    let revokeCalls = 0, reentrant: Promise<void> | undefined;
    const session = await ready(transport, {
      onBeforeCancel: () => { revokeCalls++; },
      permissionPolicy: (_request, signal) => {
        signal.addEventListener('abort', () => { reentrant = session.cancel(); });
        return new Promise<string | undefined>(() => undefined);
      },
    });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    transport.permission(101);
    const cancelling = session.cancel(); await tick();
    const cancelMessages = transport.sent.filter(message => message.method === 'session/cancel').length;
    transport.reply(transport.promptId(), { stopReason: 'cancelled' });
    await Promise.all([running, cancelling, reentrant]);
    assert.equal(revokeCalls, 1);
    assert.equal(cancelMessages, 1);
    assert.equal(transport.sent.filter(message => message.id === 101 && !message.method).length, 1);
    await session.close();
  });

  it('reports failed domain revocation and still stops the owned transport', async () => {
    const transport = new FakeTransport();
    const session = await ready(transport, { onBeforeCancel: () => { throw new Error('scope stop failed'); } });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    const rejected = assert.rejects(running, /Domain cancellation hook failed/);
    const cancelling = assert.rejects(session.cancel(), /Domain cancellation hook failed/);
    await Promise.all([rejected, cancelling]); await tick();
    assert.equal(session.snapshot.pendingRequests, 0); assert.equal(transport.closed, true);
    assert.equal(transport.sent.some(message => message.method === 'session/cancel'), false);
    await session.close();
  });

  it('bounds missing cancellation acknowledgement and rejects all pending work', async () => {
    const transport = new FakeTransport(), session = await ready(transport, { cancellationTimeoutMs: 15 });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    const rejected = assert.rejects(running, /acknowledge cancellation/);
    const cancelled = assert.rejects(session.cancel(), /acknowledge cancellation/);
    await Promise.all([rejected, cancelled]);
    assert.equal(transport.closed, true);
    assert.equal(session.snapshot.pendingRequests, 0);
    assert.equal(session.snapshot.phase, 'failed');
    assert.equal(transport.sent.filter(message => message.method === 'session/prompt').length, 1);
    await session.close();
  });

  it('settles a disconnected prompt and prevents a stale permission decision from being sent', async () => {
    const transport = new FakeTransport();
    let decide!: (option: string) => void;
    const session = await ready(transport, { permissionPolicy: () => new Promise(resolve => { decide = resolve; }) });
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    const rejected = assert.rejects(running, /disconnected/);
    transport.permission(101); transport.disconnect(); decide('yes'); await rejected; await tick();
    assert.equal(session.snapshot.pendingRequests, 0);
    assert.equal(session.snapshot.pendingPermissions, 0);
    assert.equal(transport.sent.some(message => message.id === 101 && JSON.stringify(message.result).includes('yes')), false);
    await session.close();
  });

  it('rejects unknown permissions by default and rejects another session', async () => {
    const transport = new FakeTransport(), session = await ready(transport);
    const running = session.prompt([{ type: 'text', text: 'edit' }]);
    transport.permission(101); transport.permission(102, 'unrelated'); await tick();
    assert.deepEqual(transport.sent.find(message => message.id === 101)?.result, { outcome: { outcome: 'selected', optionId: 'no' } });
    assert.equal((transport.sent.find(message => message.id === 102)?.error as { code: number }).code, -32602);
    transport.reply(transport.promptId(), { stopReason: 'end_turn' }); await running; await session.close();
  });

  it('checks transport capability before opening and recovers only the requested native session', async () => {
    const transport = new FakeTransport(); transport.capabilities.mcpCapabilities = {};
    const session = new AcpAgentSession({ transport }); await session.initialize();
    await assert.rejects(session.open({ cwd: process.cwd(), mcpServers: [{ type: 'http' }] }), /did not advertise http/);
    assert.equal(transport.sent.some(message => message.method === 'session/new'), false);
    transport.intercept = message => {
      if (message.method !== 'session/resume') return false;
      transport.reply(message.id!, { sessionId: 'wrong-session', configOptions: configuration() }); return true;
    };
    await assert.rejects(session.restore({ sessionId: 'session-1', cwd: process.cwd(), mcpServers: [] }), /changed native session ID/);
    assert.equal(session.snapshot.phase, 'failed'); await session.close();
  });

  it('marks load history as replay and resumes live updates without executing them', async () => {
    const transport = new FakeTransport(); transport.capabilities.sessionCapabilities = {};
    const updates: Array<{ replay: boolean; update: Record<string, unknown> }> = [];
    transport.intercept = message => {
      if (message.method !== 'session/load') return false;
      transport.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1', update: { sessionUpdate: 'tool_call', toolCallId: 'previous-edit' } } });
      transport.reply(message.id!, { configOptions: configuration() }); return true;
    };
    const session = new AcpAgentSession({ transport, onSessionUpdate: update => updates.push(update) });
    await session.initialize();
    const restored = await session.restore({ sessionId: 'session-1', cwd: process.cwd(), mcpServers: [] });
    assert.equal(restored.recoveryMethod, 'session/load');
    assert.equal(updates[0].replay, true);
    assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    await session.configure({ modelId, effort: 'medium' });
    transport.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1', update: { sessionUpdate: 'available_commands_update', availableCommands: [] } } });
    assert.equal(updates[1].replay, false); await session.close();
  });

  it('accepts an Agent without effort or any config options, without inventing a selection', async () => {
    for (const config of [configuration().slice(0, 1), []]) {
      const transport = new FakeTransport(); transport.config = config;
      const session = new AcpAgentSession({ transport });
      await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
      await session.configure();
      assert.equal(session.snapshot.effort, undefined);
      assert.equal(session.snapshot.modelId, config.length ? modelId : undefined);
      assert.equal(transport.sent.some(message => message.method === 'session/set_config_option'), false);
      const running = session.prompt([{ type: 'text', text: 'hello' }]);
      transport.reply(transport.promptId(), { stopReason: 'end_turn' });
      await running; await session.close();
    }
  });

  it('accepts grouped and boolean choices by their advertised IDs, including unknown categories', async () => {
    const transport = new FakeTransport();
    transport.config = [
      { id: 'speed', category: '_custom', type: 'select', currentValue: 'normal', options: [{ group: 'g', options: [{ value: 'normal' }, { value: 'fast' }] }] },
      { id: 'safe', type: 'boolean', currentValue: true },
    ];
    const session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
    await session.configureOptions({ speed: 'fast', safe: false });
    assert.equal(session.configuration[0].currentValue, 'fast');
    assert.equal(session.configuration[1].currentValue, false);
    assert.equal(transport.sent.find(message => message.params?.configId === 'safe')?.params?.type, 'boolean');
    await assert.rejects(session.configureOptions({ speed: 'invented' }), /not advertised/);
    await session.close();
  });

  it('does not replace an unavailable explicitly requested effort with a fabricated level', async () => {
    const transport = new FakeTransport(); transport.config = configuration().slice(0, 1);
    const session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] });
    await assert.rejects(session.configure({ modelId, effort: 'high' }), /not advertised/);
    assert.equal(transport.sent.some(message => message.method === 'session/prompt'), false);
    await session.close();
  });

  it('cancels if an Agent silently changes a confirmed default model while prompting', async () => {
    const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
    await session.initialize(); await session.open({ cwd: process.cwd(), mcpServers: [] }); await session.configure();
    const running = session.prompt([{ type: 'text', text: 'hello' }]);
    const rejected = assert.rejects(running, /did not confirm model/);
    transport.config[0].currentValue = 'gpt-6-luna';
    transport.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1', update: { sessionUpdate: 'config_option_update', configOptions: transport.config } } });
    await tick();
    assert.equal(transport.sent.some(message => message.method === 'session/cancel'), true);
    transport.reply(transport.promptId(), { stopReason: 'cancelled' });
    await rejected; await session.close();
  });

  it('refuses an implicit model change when the user only selected another configuration option', async () => {
    const transport = new FakeTransport(), session = await ready(transport);
    transport.intercept = message => {
      if (message.params?.configId !== 'reasoning_effort') return false;
      transport.config[0].currentValue = 'gpt-6-luna';
      transport.reply(message.id!, { configOptions: transport.config }); return true;
    };
    await assert.rejects(session.configureOptions({ reasoning_effort: 'medium' }), /did not confirm model/);
    await assert.rejects(session.prompt([{ type: 'text', text: 'hello' }]), /Verify the Agent configuration/);
    await session.close();
  });

  it('retains the initialized connection for native authentication after an open error', async () => {
    const transport = new FakeTransport(), session = new AcpAgentSession({ transport });
    let authenticated = false;
    transport.intercept = message => {
      if (message.method === 'initialize') { transport.reply(message.id!, { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'native', name: 'Sign in' }] }); return true; }
      if (message.method === 'session/new' && !authenticated) { transport.emit({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required' } }); return true; }
      if (message.method === 'authenticate') { authenticated = true; transport.reply(message.id!, {}); return true; }
      return false;
    };
    await session.initialize();
    await assert.rejects(session.open({ cwd: process.cwd(), mcpServers: [] }), /Authentication required/);
    assert.equal(session.snapshot.phase, 'initialized');
    await assert.rejects(session.authenticate('invented'), /did not advertise/);
    await session.authenticate('native');
    await session.open({ cwd: process.cwd(), mcpServers: [] });
    assert.equal(session.snapshot.phase, 'ready'); await session.close();
  });

  it('uses the real stdio transport for a zero-model handshake and clean shutdown', async () => {
    const program = `const r=require('node:readline').createInterface({input:process.stdin});r.on('line',s=>{const m=JSON.parse(s);if(m.method==='session/prompt')process.exit(8);if(m.id!==undefined)console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{protocolVersion:1,agentCapabilities:{}}:{}}));});r.on('close',()=>process.exit(0));`;
    const session = new AcpAgentSession({ transport: createStdioAcpTransport({ command: process.execPath, args: ['-e', program], cwd: process.cwd() }) });
    assert.equal((await session.initialize()).protocolVersion, 1);
    await session.close(); assert.equal(session.snapshot.phase, 'closed');
  });
});
