import { afterEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { AcpAgentHost, acpTurnOutcome, type AcpAgentHostOptions, type AcpDomainBinding } from '../../src/main/workbench/external/acp/AcpAgentHost';
import type { AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession';
import * as runtime from '../../src/main/workbench/external/acp/AcpAgentRuntime';
import { AcpDelegationRunner } from '../../src/main/workbench/delegation/AcpDelegationRunner';
import { emptyAcpHandoff } from '../../src/main/workbench/external/acp/AcpHandoff';
import type { AcpSessionSegment } from '../../src/shared/workbench/acp';

type Message = Parameters<AcpTransport['send']>[0];
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
class NativeAgent implements AcpTransport {
  sent: Message[] = [];
  closed = false;
  authenticated = true;
  structuredErrors = true;
  capabilities: Record<string, unknown> = { mcpCapabilities: { http: true } };
  restoreError?: string;
  restoreRpcError?: { code: number; message: string; data?: Record<string, unknown> };
  config: Array<Record<string, unknown>> = [];
  onConfigure?: (id: string, value: unknown) => void;
  listeners = new Set<(message: Message) => void>();
  exits = new Set<(error: Error) => void>();
  send(message: Message): void {
    this.sent.push(message);
    if (message.method === 'session/cancel') { this.finish('cancelled'); return; }
    if (message.id === undefined || !message.method) return;
    if (message.method === 'initialize') this.reply(message.id, { protocolVersion: 1, agentCapabilities: this.capabilities, authMethods: [{ id: 'native', name: '原生登录' }],
      ...(this.structuredErrors && { _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } }) });
    if (message.method === 'authenticate') { this.authenticated = true; this.reply(message.id, {}); }
    if (message.method === 'session/new') {
      if (this.authenticated) this.reply(message.id, { sessionId: 'native-1', configOptions: this.config });
      else queueMicrotask(() => this.emit({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required' } }));
    }
    if (message.method === 'session/resume' || message.method === 'session/load') {
      if (this.restoreRpcError) queueMicrotask(() => this.emit({ jsonrpc: '2.0', id: message.id, error: this.restoreRpcError }));
      else if (this.restoreError) queueMicrotask(() => this.emit({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: this.restoreError } }));
      else this.reply(message.id, { sessionId: message.params?.sessionId, configOptions: this.config });
    }
    if (message.method === 'session/set_config_option') {
      this.config = this.config.map(option => option.id === message.params?.configId ? { ...option, currentValue: message.params?.value } : option);
      this.onConfigure?.(String(message.params?.configId), message.params?.value);
      this.reply(message.id, { configOptions: this.config });
    }
  }
  reply(id: string | number, result: unknown) { queueMicrotask(() => this.emit({ jsonrpc: '2.0', id, result })); }
  emit(message: Message) { for (const listener of this.listeners) listener(message); }
  finish(stopReason = 'end_turn') {
    const prompt = this.sent.findLast(message => message.method === 'session/prompt');
    if (prompt) this.reply(prompt.id!, { stopReason });
  }
  onMessage(listener: (message: Message) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onClose(listener: (error: Error) => void) { this.exits.add(listener); return () => { this.exits.delete(listener); }; }
  async close() { this.closed = true; }
}

function fixture(agent = new NativeAgent(), overrides: Partial<AcpDomainBinding> = {}, hostOptions: Partial<AcpAgentHostOptions> = {}) {
  const order: string[] = [];
  const binding: AcpDomainBinding = { cwd: process.cwd(), mcpServers: [{ type: 'http', name: 'guoling', url: 'http://127.0.0.1:12345/mcp', headers: [] }], handoff: emptyAcpHandoff(),
    activate: async () => { order.push('activate'); }, revoke: async () => { order.push('revoke'); }, settle: async () => { order.push('settle'); }, dispose: async () => { order.push('dispose'); }, ...overrides };
  const host = new AcpAgentHost({ cwd: process.cwd(), beforeSwitch: async () => { order.push('builtin-stopped'); },
    discover: async () => ({ agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true, readiness: 'unverified', documentationUrl: 'https://github.com/zed-industries/codex-acp', nativeLoginHint: 'codex login' }],
      launches: [{ id: 'codex', command: 'unused', args: [] }] }),
    createBinding: async () => { order.push('binding'); return binding; }, createTransport: () => agent, ...hostOptions,
  });
  return { host, agent, binding, order };
}

describe('ACP product host', () => {
  afterEach(() => vi.restoreAllMocks());
  it('keeps built-in as default and does not confuse discovered installation with readiness', async () => {
    const { host, agent, order } = fixture();
    assert.equal(host.snapshot.selectedAgentId, 'builtin');
    await host.discover(); assert.equal(host.snapshot.agents[0].readiness, 'unverified'); assert.equal(agent.sent.length, 0);
    await host.selectAgent('codex');
    assert.equal(host.snapshot.phase, 'ready'); assert.equal(host.snapshot.segment?.nativeSessionId, 'native-1');
    assert.deepEqual(host.snapshot.configuration, []); assert.equal(order.includes('activate'), false);
    const prompt = host.prompt('Fixed protocol probe'); await tick();
    assert.equal(order.includes('activate'), true); agent.finish(); await prompt;
    assert.deepEqual(order.slice(-3), ['activate', 'revoke', 'settle']);
    await host.selectAgent('builtin'); assert.equal(agent.closed, true); assert.equal(host.snapshot.selectedAgentId, 'builtin');
  });

  it('counts cached input exactly once when the ACP total confirms a separate cache breakdown', async () => {
    const measure = async (usage: Record<string, number | null>) => {
      const result = await acpTurnOutcome(Promise.resolve({ stopReason: 'end_turn', usage }));
      assert.deepEqual(result.raw, usage);
      return result.usage;
    };
    const split = { inputTokens: 27_453, cachedReadTokens: 27_353, cachedWriteTokens: 0, outputTokens: 87, totalTokens: 54_893 };
    const expected = { inputTokens: 54_806, cachedInputTokens: 27_353, cacheWriteInputTokens: 0, outputTokens: 87, totalTokens: 54_893 };
    assert.deepEqual(await measure(split), expected);
    assert.deepEqual(await measure({ ...split, inputTokens: 54_806 }), expected);
    assert.deepEqual(await measure({ inputTokens: 18, outputTokens: 5, cachedReadTokens: 6, cachedWriteTokens: 4, totalTokens: 33 }),
      { inputTokens: 28, outputTokens: 5, cachedInputTokens: 6, cacheWriteInputTokens: 4, totalTokens: 33 });
    assert.deepEqual(await measure({ inputTokens: null, cachedReadTokens: 10 }), { cachedInputTokens: 10 });
    assert.deepEqual(await measure({ inputTokens: 18, cachedReadTokens: 6 }), { inputTokens: 18, cachedInputTokens: 6 });
  });

  it('attributes an MCP question only to the matching live tool call without carrying document bodies', async () => {
    const { host, agent } = fixture();
    await host.selectAgent('codex');
    const pending = host.prompt('Check the current file'); await tick();
    const sessionId = 'native-1';
    for (const toolCallId of ['one','two']) agent.emit({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'tool_call', status: 'pending', toolCallId,
      rawInput: { server: 'guoling', tool: 'tools.call', arguments: { name: 'file.patch',
        input: { path: toolCallId + '.html', newText: 'body not for the label' } } } } } });
    const ask = (id: number, toolCallId: string) => agent.emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId, toolCall: { title: 'Run MCP tool?', toolCallId, kind: 'execute' },
        options: [{ optionId: 'no', kind: 'reject_once' }] } });
    ask(401, 'one'); await tick();
    const [first] = host.snapshot.pendingPermissions;
    assert.equal(first.activity, 'guoling · tools.call · file.patch · one.html');
    assert.deepEqual(first.mcp, { server: 'guoling', tool: 'tools.call', innerTool: 'file.patch', path: 'one.html' });
    assert.ok(!JSON.stringify(first).includes('body not for the label'));
    host.respondPermission(first.id, 'no'); await tick();
    agent.finish(); await pending;
    const next = host.prompt('Next turn'); await tick();
    ask(402, 'one'); await tick();
    const [second] = host.snapshot.pendingPermissions;
    assert.equal(second.activity, undefined);
    assert.equal(second.mcp, undefined);
    host.respondPermission(second.id, 'no'); await tick();
    agent.finish(); await next; await host.dispose();
  });

  it('returns native permission IDs per card and never reuses a session or permanent choice', async () => {
    const { host, agent } = fixture();
    await host.selectAgent('codex');
    const options = [
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'allow_session', kind: 'allow_always', name: 'Allow for this session' },
      { optionId: 'allow_always', kind: 'allow_always', name: 'Always allow' },
      { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' },
    ];
    const ask = (id: number, path: string, offered = options) => agent.emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId: 'native-1', toolCall: { title: 'Run MCP tool?', toolCallId: String(id), kind: 'execute',
        rawInput: { server: 'guoling', tool: 'file.read', arguments: { path } } }, options: offered } });
    const replies = (id: number) => agent.sent.filter(message => message.id === id).map(message => message.result);
    const selected = (optionId: string) => [{ outcome: { outcome: 'selected', optionId } }];
    const pending = host.prompt('Read two files'); await tick();
    ask(601, '甲.html'); ask(602, '乙.html'); await tick();
    const [first, second] = host.snapshot.pendingPermissions;
    assert.deepEqual(first.options, options);
    assert.deepEqual(second.options, options);
    assert.deepEqual([first.mcp?.path, second.mcp?.path], ['甲.html', '乙.html']);
    host.respondPermission(second.id, 'allow_session'); await tick();
    assert.deepEqual(replies(602), selected('allow_session'));
    assert.deepEqual(replies(601), []);
    assert.deepEqual(host.snapshot.pendingPermissions, [first]);
    host.respondPermission(first.id, 'allow_always'); await tick();
    assert.deepEqual(replies(601), selected('allow_always'));
    agent.finish(); await pending;

    const next = host.prompt('Read the same files again'); await tick();
    ask(603, '甲.html'); ask(604, '乙.html', [options[0], options[3]]); await tick();
    const [third, fourth] = host.snapshot.pendingPermissions;
    assert.deepEqual(replies(603), []);
    assert.deepEqual(replies(604), []);
    assert.deepEqual(fourth.options, [options[0], options[3]]);
    assert.throws(() => host.respondPermission(fourth.id, 'allow_session'));
    host.respondPermission(third.id, 'allow_once'); await tick();
    assert.deepEqual(replies(603), selected('allow_once'));
    ask(605, '甲.html'); await tick();
    const [, withdrawn] = host.snapshot.pendingPermissions;
    assert.equal(withdrawn.mcp?.path, '甲.html');
    assert.deepEqual(replies(605), []);
    agent.emit({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: 605 } }); await tick();
    assert.throws(() => host.respondPermission(withdrawn.id, 'allow_once'));
    assert.deepEqual(host.snapshot.pendingPermissions, [fourth]);
    host.respondPermission(fourth.id, 'cancel'); await tick();
    assert.deepEqual(replies(604), selected('cancel'));
    assert.deepEqual(replies(605), [{ outcome: { outcome: 'cancelled' } }]);
    assert.deepEqual(host.snapshot.pendingPermissions, []);
    agent.finish(); await next; await host.dispose();
  });

  it('carries the exact paths from each permission without copying targets or decisions across calls', async () => {
    const { host, agent } = fixture();
    await host.selectAgent('codex');
    const pending = host.prompt('Move one file'); await tick();
    const ask = (id: number, locations?: unknown[]) => agent.emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId: 'native-1', toolCall: { title: 'Edit files', toolCallId: String(id), kind: 'edit', locations },
        options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    ask(501, [{ path: '原件/甲.html' }, { path: '副本/甲.html' }, { path: '原件/甲.html' }, {}, null]);
    await tick();
    const [first] = host.snapshot.pendingPermissions;
    assert.deepEqual(first.paths, ['原件/甲.html', '副本/甲.html']);
    assert(!agent.sent.some(message => message.id === 501));
    host.respondPermission(first.id, 'yes'); await tick();
    ask(502); await tick();
    const [second] = host.snapshot.pendingPermissions;
    assert.equal(second.paths, undefined);
    assert(!agent.sent.some(message => message.id === 502));
    host.respondPermission(second.id, 'no'); await tick();
    assert.deepEqual(agent.sent.filter(message => [501, 502].includes(Number(message.id))).map(message => message.result),
      ['yes', 'no'].map(optionId => ({ outcome: { outcome: 'selected', optionId } })));
    agent.finish(); await pending; await host.dispose();
  });

  it('keeps a healthy selected Agent and its native session when selecting it again', async () => {
    const { host, agent, order } = fixture();
    await host.selectAgent('codex');
    const segment = host.snapshot.segment;
    await host.selectAgent('codex');
    assert.deepEqual(host.snapshot.segment, segment); assert.equal(agent.closed, false);
    assert.equal(order.filter(item => item === 'builtin-stopped').length, 1);
    assert.equal(agent.sent.filter(message => message.method === 'initialize').length, 1);
    assert.equal(agent.sent.filter(message => message.method === 'session/new').length, 1);
    await host.dispose();
  });

  it('treats the same v1 Codex text and end_turn as unknown without a structured failure channel', async () => {
    for (const structuredErrors of [false, true]) {
      const { host, agent, order } = fixture();
      agent.structuredErrors = structuredErrors;
      await host.selectAgent('codex');
      assert.equal(host.snapshot.segment?.protocolVersion, 1);
      const outcome = acpTurnOutcome(host.prompt('test')); await tick();
      agent.emit({ method: 'session/update', params: { sessionId: 'native-1', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'An unexpected error occurred' } } } });
      agent.finish();
      assert.equal((await outcome).status, structuredErrors ? 'completed' : 'unknown');
      assert.deepEqual(order.slice(-2), ['revoke', 'settle']);
      assert.equal(agent.sent.filter(message => message.method === 'session/prompt').length, 1);
      await host.dispose();
    }
  });

  it('carries only the live prepared page handle on each native turn', async () => {
    const targets = ['first-handle', 'fresh-handle', undefined];
    const { host, agent } = fixture(new NativeAgent(), { activate: async () =>
      ({ taskSkills: [], capabilityContext: '工具权限按当前文档', pageTarget: targets.shift() }) });
    await host.selectAgent('codex');
    for (const expected of ['first-handle', 'fresh-handle', undefined]) {
      const pending = host.prompt('继续修改'); await tick();
      const prompt = agent.sent.findLast(message => message.method === 'session/prompt')?.params?.prompt as Array<{ text: string }>;
      assert.equal(prompt.at(-1)?.text, '继续修改');
      assert.match(prompt[0]!.text, /工具权限/);
      assert.deepEqual(JSON.stringify(prompt).match(/(first|fresh)-handle/g), expected ? [expected] : null);
      agent.finish(); await pending;
    }
    assert.equal(agent.sent.filter(message => message.method === 'session/new').length, 1);
    await host.dispose();
  });

  it('delivers the prepared task methods before the first native prompt without a client discovery call', async () => {
    const ready = deferred();
    const task = { taskId: 'task-methods', documents: [], capabilityProfile: 'glx' as const,
      skills: ['orchestrate-courseware#references/production.md', 'user/long-method', 'workspace/missing'] };
    const taskSkills = [
      { skill: 'orchestrate-courseware', path: 'references/production.md', result: { kind: 'read' as const,
        data: { path: 'references/production.md', version: 'production-v1', content: '当前单元的制作方法', truncated: false } } },
      { skill: 'user/long-method', result: { kind: 'read' as const,
        data: { path: 'SKILL.md', version: 'custom-v2', content: '已读取的首页', truncated: true, nextOffset: 64000 } } },
      { skill: 'workspace/missing', result: { kind: 'error' as const, code: 'skill-not-found', message: '正文不存在' } },
    ];
    let activatedTask: unknown;
    const { host, agent } = fixture(new NativeAgent(), { activate: async input => {
      activatedTask = structuredClone(input); await ready.promise;
      return { taskSkills, capabilityContext: '当前任务能力：glx。tools.load 发现；tools.call 调用。' };
    } });
    await host.selectAgent('codex');
    const prompting = host.prompt('制作当前单元', task); await tick();
    assert.deepEqual(activatedTask, task);
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
    ready.resolve(); await tick();
    const content = agent.sent.find(message => message.method === 'session/prompt')?.params?.prompt as Array<{ text: string }>;
    const methods = content.filter(block => block.text.startsWith('本任务明确指定的 Skill'))
      .map(block => JSON.parse(block.text.slice(block.text.indexOf('\n') + 1)));
    assert.deepEqual(methods, taskSkills);
    assert.equal(content.at(-1)?.text, '制作当前单元');
    assert.equal(content.filter(block => block.text.includes('当前任务能力：glx')).length, 1);
    agent.finish(); await prompting; await host.dispose();
  });

  it('waits for revocation before cancellation and for settlement before activating the replacement', async () => {
    const revoke = deferred(), settle = deferred(); let gated = false;
    const { host, agent, order } = fixture(new NativeAgent(), {
      revoke: async () => { if (gated) await revoke.promise; }, settle: async () => { if (gated) await settle.promise; },
    });
    await host.selectAgent('codex');
    const prompt = host.prompt('Work'); await tick(); gated = true;
    const switching = host.selectAgent('builtin'); await tick();
    assert.equal(agent.sent.some(message => message.method === 'session/cancel'), false);
    assert.equal(host.snapshot.selectedAgentId, 'codex');
    revoke.resolve(); await tick(); await tick();
    assert.equal(agent.sent.some(message => message.method === 'session/cancel'), true);
    assert.equal(order.filter(value => value === 'builtin-stopped').length, 1);
    settle.resolve(); await prompt; await switching;
    assert.equal(agent.closed, true); assert.equal(host.snapshot.selectedAgentId, 'builtin');
    assert.equal(order.filter(value => value === 'builtin-stopped').length, 2);
  });

  it('stops the owned process but refuses replacement when domain revocation fails', async () => {
    let fail = false;
    const { host, agent, order } = fixture(new NativeAgent(), { revoke: async () => { if (fail) throw new Error('revocation failed'); } });
    await host.selectAgent('codex'); fail = true;
    await assert.rejects(host.selectAgent('builtin'), /revocation failed/);
    assert.equal(agent.closed, true); assert.equal(host.snapshot.selectedAgentId, 'codex');
    assert.equal(host.snapshot.phase, 'error'); assert.equal(order.filter(value => value === 'builtin-stopped').length, 1);
    fail = false; await host.dispose();
  });

  it('uses native advertised authentication without installing a CLI or selecting another Agent', async () => {
    const agent = new NativeAgent(); agent.authenticated = false;
    const { host } = fixture(agent);
    await assert.rejects(host.selectAgent('codex'), /Authentication required/);
    assert.equal(host.snapshot.agents[0].readiness, 'authentication_required');
    assert.equal(host.snapshot.selectedAgentId, 'codex');
    await host.authenticate('native'); assert.equal(host.snapshot.phase, 'ready');
    assert.equal(agent.sent.filter(message => message.method === 'session/prompt').length, 0);
    await host.dispose();
  });

  it('does not fall back when a selected Agent has no installed ACP entry', async () => {
    const { host } = fixture();
    await assert.rejects(host.selectAgent('claude'), /尚未发现/);
    assert.equal(host.snapshot.selectedAgentId, 'claude'); assert.equal(host.snapshot.phase, 'error');
    await assert.rejects(host.prompt('Work'), /尚未就绪/);
    await host.selectAgent('builtin'); assert.equal(host.snapshot.phase, 'idle');
  });

  it('refreshes discovery for a newly installed adapter even when another Agent was already found', async () => {
    let installed = false, discoveries = 0;
    const { host, agent } = fixture(new NativeAgent(), {}, { discover: async () => {
      discoveries++;
      return { agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: installed,
        readiness: installed ? 'unverified' : 'adapter_missing', documentationUrl: '', nativeLoginHint: 'codex login' }],
      launches: [{ id: 'opencode', command: 'opencode', args: ['acp'] },
        ...(installed ? [{ id: 'codex' as const, command: 'codex-acp', args: [] }] : [])] };
    } });
    await host.discover(); installed = true;
    await host.selectAgent('codex');
    assert.equal(discoveries, 2); assert.equal(host.snapshot.phase, 'ready');
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
    await host.dispose();
  });

  it('reports the discovered missing adapter detail instead of a generic connection error', async () => {
    const { host } = fixture(new NativeAgent(), {}, { discover: async () => ({
      agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: false, readiness: 'adapter_missing',
        detail: '尚未发现 ACP 适配器 codex-acp（@agentclientprotocol/codex-acp）', documentationUrl: '', nativeLoginHint: 'codex login' }], launches: [],
    }) });
    await assert.rejects(host.selectAgent('codex'), /@agentclientprotocol\/codex-acp/);
    assert.match(host.snapshot.error ?? '', /codex-acp/);
    await host.dispose();
  });

  it('installs the selected adapter and connects automatically without sending a model prompt', async () => {
    let installed = false;
    const phases: string[] = [];
    const installationOwners: string[] = [];
    const { host, agent, order } = fixture(new NativeAgent(), {}, {
      discover: async () => ({ agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: installed,
        readiness: installed ? 'unverified' : 'adapter_missing', documentationUrl: '', nativeLoginHint: 'codex login' }],
      launches: installed ? [{ id: 'codex', command: 'codex-acp', args: [] }] : [] }),
      install: async id => { assert.equal(id, 'codex'); order.push('install'); installed = true; },
      onEvent: event => { if (event.snapshot) {
        phases.push(event.snapshot.phase);
        if (event.snapshot.phase === 'installing') installationOwners.push(event.snapshot.selectedAgentId);
      } },
    });
    await host.discover();
    await host.installAgent('codex');
    assert.equal(host.snapshot.phase, 'ready'); assert.equal(host.snapshot.selectedAgentId, 'codex');
    assert.ok(phases.includes('installing')); assert.ok(order.indexOf('builtin-stopped') < order.indexOf('install'));
    assert.ok(installationOwners.every(id => id === 'codex'));
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
    await host.dispose();
  });

  it('keeps a failed installation actionable and does not try to start an absent adapter', async () => {
    const { host, agent } = fixture(new NativeAgent(), {}, { install: async () => { throw new Error('npm unavailable'); } });
    await host.discover();
    await assert.rejects(host.installAgent('codex'), /npm unavailable/);
    assert.equal(host.snapshot.phase, 'error'); assert.match(host.snapshot.error ?? '', /npm unavailable/);
    assert.equal(agent.sent.length, 0);
    await host.dispose();
  });

  it('cancels only the blocking setup, preserves the old connection and retries without a prompt', async () => {
    const active = new NativeAgent(), replacement = new NativeAgent(), waiting = deferred();
    const stages: string[] = [];
    let attempt = 0;
    vi.spyOn(runtime, 'prepareAcpAgent').mockImplementation(async (id, options) => {
      if (id === 'claude') {
        assert.equal(options.repair, true);
        options.onProgress?.('download', 'update');
        if (++attempt === 1) {
          waiting.resolve();
          await new Promise(resolve => options.signal!.addEventListener('abort', resolve, { once: true }));
          options.onProgress?.('late', 'update');
        } else options.onProgress?.('verify', 'update');
      }
      return { launch: { id, command: 'fixture', args: [] }, agents: [] };
    });
    const { host } = fixture(active, {}, { discover: undefined, runtimeDirectory: 'isolated',
      createTransport: launch => launch.id === 'codex' ? active : replacement,
      onEvent: event => { if (event.snapshot?.setup?.status === 'running') stages.push(event.snapshot.setup.detail); } });
    await host.selectAgent('codex');
    const original = host.snapshot.segment;
    const switching = host.selectAgent('claude');
    await waiting.promise;
    assert.equal(host.snapshot.phase, 'installing');
    assert.equal((await host.cancelSetup('opencode')).setup?.status, 'running');
    await host.cancelSetup('claude'); await switching;
    assert.equal(host.snapshot.setup?.status, 'cancelled');
    assert.equal(host.snapshot.phase, 'ready');
    assert.deepEqual(host.snapshot.segment, original);
    assert.equal(active.closed, false);
    assert.equal(replacement.sent.length, 0);
    await host.selectAgent('codex');
    assert.equal(host.snapshot.setup, undefined);
    await host.installAgent('claude');
    assert.deepEqual(stages, ['download', 'download', 'verify']);
    assert.equal(active.closed, true);
    assert.equal(host.snapshot.selectedAgentId, 'claude');
    assert.equal(host.snapshot.phase, 'ready');
    assert.equal(host.snapshot.setup, undefined);
    assert.equal(replacement.sent.some(message => message.method === 'session/prompt'), false);
    await host.dispose();
  });

  it('reports original-channel repairs and network failures separately without launching a replacement', async () => {
    vi.spyOn(runtime, 'prepareAcpAgent')
      .mockRejectedValueOnce(new runtime.AcpRepairRequired('manual', '指定程序无法启动'))
      .mockImplementationOnce(async (_id, options) => {
        options.onProgress?.('fetch', 'install');
        throw Object.assign(new Error('下载失败', { cause: { code: 1 } }), { code: 'ENOTFOUND' });
      });
    const { host, agent } = fixture(new NativeAgent(), {}, { discover: undefined });
    await assert.rejects(host.selectAgent('opencode'), /指定程序/);
    assert.equal(host.snapshot.setup?.action, 'manual');
    await assert.rejects(host.selectAgent('opencode'), /下载失败/);
    assert.equal(host.snapshot.setup?.status, 'failed');
    assert.match(host.snapshot.setup!.detail, /网络.*下载失败/);
    assert.doesNotMatch(host.snapshot.setup!.detail, /原生 Agent/);
    assert.equal(agent.sent.length, 0);
    await host.dispose();
  });

  it('rolls back an incompatible initialize only, not an accepted turn reporting a limit', async () => {
    const incompatible = new NativeAgent(), previous = new NativeAgent();
    incompatible.send = message => { incompatible.sent.push(message); incompatible.reply(message.id!, { protocolVersion: 3 }); };
    const prepare = vi.spyOn(runtime, 'prepareAcpAgent').mockResolvedValue({
      agents: [], launch: { id: 'codex', command: 'new', args: [], nativeVersion: '2.0' } });
    const rollback = vi.spyOn(runtime, 'rollbackAcpAgent').mockResolvedValue({
      id: 'codex', command: 'prior', args: [], nativeVersion: '1.0' });
    const { host } = fixture(incompatible, {}, { discover: undefined, runtimeDirectory: 'isolated',
      createTransport: launch => launch.command === 'new' ? incompatible : previous });
    await host.selectAgent('codex');
    assert.deepEqual(incompatible.sent.map(message => message.method), ['initialize']);
    assert.equal(incompatible.closed, true);
    assert.equal(host.snapshot.segment?.nativeVersion, '1.0');
    const outcome = acpTurnOutcome(host.prompt('explicit request')); await tick();
    await host.cancelSetup('codex');
    assert.equal(host.snapshot.phase, 'prompting');
    const prompt = previous.sent.find(message => message.method === 'session/prompt')!;
    previous.reply(prompt.id!, { stopReason: 'end_turn', _meta: { jetbrains: { air: { sessionFailure: {
      severity: 'error', category: 'limit', title: 'Native limit' } } } } });
    assert.equal((await outcome).status, 'failed');
    assert.match(host.snapshot.error!, /限制/);
    assert.equal(host.snapshot.setup, undefined);
    assert.equal(rollback.mock.calls.length, 1); assert.equal(prepare.mock.calls.length, 1);
    assert.equal(previous.sent.filter(message => message.method === 'session/prompt').length, 1);
    await host.dispose();
  });

  it('repairs a proven protocol mismatch once and then leaves native authentication to the same connection', async () => {
    const broken = new NativeAgent(), repaired = new NativeAgent();
    broken.send = message => { broken.sent.push(message); broken.reply(message.id!, { protocolVersion: 3 }); };
    repaired.authenticated = false;
    const prepare = vi.spyOn(runtime, 'prepareAcpAgent').mockImplementation(async (id, options) => {
      if (options.incompatible) {
        assert.equal(options.incompatible.command, 'broken');
        options.onProgress?.('replacement', 'update');
      }
      return { agents: [], launch: { id, command: options.incompatible ? 'repaired' : 'broken', args: [] } };
    });
    vi.spyOn(runtime, 'rollbackAcpAgent').mockResolvedValue(undefined);
    const { host } = fixture(broken, {}, { discover: undefined, runtimeDirectory: 'isolated',
      createTransport: launch => launch.command === 'broken' ? broken : repaired });
    await assert.rejects(host.selectAgent('claude'), /Authentication required/);
    assert.match(host.snapshot.error!, /登录/); assert.equal(host.snapshot.setup, undefined);
    assert.deepEqual(broken.sent.map(message => message.method), ['initialize']);
    await host.authenticate('native');
    assert.equal(host.snapshot.phase, 'ready');
    assert.equal(prepare.mock.calls.length, 2);
    assert.deepEqual(repaired.sent.map(message => message.method), ['initialize', 'session/new', 'authenticate', 'session/new']);
    await host.dispose();
  });

  it('delivers setup progress to the original Job and stops before the worker launch when cancelled', async () => {
    const controller = new AbortController(), events: string[] = [], transport = vi.fn(() => new NativeAgent());
    vi.spyOn(runtime, 'prepareAcpAgent').mockImplementation(async (id, options) => {
      assert.equal(options.signal, controller.signal); assert.equal(options.repair, true);
      options.onProgress?.('worker-install', 'install');
      return { launch: { id, command: 'unused', args: [] }, agents: [] };
    });
    const runner = new AcpDelegationRunner({ runtimeDirectory: 'isolated', createTransport: transport });
    const result = await runner.run({ taskId: 'worker', runId: 'parent', jobId: 'job', goal: 'Work',
      executor: { kind: 'acp', agentId: 'opencode' }, copyRoot: process.cwd(), expectedArtifacts: [], permission: 'read-only' },
    { signal: controller.signal, onEvent: event => { events.push(event.detail); if (event.kind === 'activity') controller.abort(); }, verify: vi.fn() });
    assert.equal(result.status, 'cancelled'); assert.equal(result.externalChangesPossible, false);
    assert.equal(events[0], 'worker-install'); assert.equal(transport.mock.calls.length, 0);
  });

  it('does not send a prompt whose task preparation finishes after the user stops it', async () => {
    const activated = deferred();
    const { host, agent } = fixture(new NativeAgent(), { activate: async () => {
      await activated.promise;
      return { taskSkills: [{ skill: 'user/method', result: { kind: 'read', data: { content: '迟到的正文' } } }], capabilityContext: '' };
    } });
    await host.selectAgent('codex');
    const prompt = host.prompt('Work');
    const failed = assert.rejects(prompt, /会话已被停止/);
    const stop = host.cancel(); await tick(); activated.resolve();
    await Promise.all([failed, stop]);
    assert.equal(host.snapshot.nativeDiskAccess, false);
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false); assert.equal(agent.closed, true);
  });

  it('restores the same native history after a switch and sends fresh document facts only on a new user prompt', async () => {
    const first = new NativeAgent(), resumed = new NativeAgent();
    resumed.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} }, loadSession: true };
    const transports = [first, resumed];
    const recorded: AcpSessionSegment[] = [];
    const { host, binding, order } = fixture(first, {}, { createTransport: () => transports.shift()!, onSegment: segment => { recorded.push(structuredClone(segment)); } });
    await host.selectAgent('codex');
    const original = host.snapshot.segment!;
    await host.selectAgent('builtin');
    binding.handoff.artifacts = [{ path: 'teacher.glx', revision: 'epoch:9' }];
    await host.selectAgent('codex');
    const request = resumed.sent.find(message => message.method === 'session/resume');
    assert.equal(request?.params?.sessionId, original.nativeSessionId);
    assert.equal(resumed.sent.some(message => message.method === 'session/new' || message.method === 'session/prompt'), false);
    assert.notEqual(host.snapshot.segment?.id, original.id);
    assert.equal(host.snapshot.segment?.nativeSessionId, original.nativeSessionId);
    assert.ok(recorded.some(segment => segment.id === original.id && segment.endedAt));
    assert.equal(order.includes('activate'), false);
    const prompt = host.prompt('Continue after my edit'); await tick();
    const content = resumed.sent.find(message => message.method === 'session/prompt')?.params?.prompt as Array<{ text: string }>;
    assert.match(content[0].text, /epoch:9/);
    resumed.finish(); await prompt; await host.dispose();
  });

  it('loads the latest persisted segment for this Agent after a product restart without granting a prompt lease', async () => {
    const agent = new NativeAgent(); agent.capabilities = { mcpCapabilities: { http: true }, loadSession: true };
    const segments: AcpSessionSegment[] = [
      { id: 'codex-old', agentId: 'codex', nativeSessionId: 'native-old', startedAt: '2026-10-30T00:00:00.000Z' },
      { id: 'codex-latest', agentId: 'codex', nativeSessionId: 'native-saved', startedAt: '2026-10-31T00:00:00.000Z' },
      { id: 'other-agent', agentId: 'claude', nativeSessionId: 'unrelated', startedAt: '2026-11-01T00:00:00.000Z' },
    ];
    const { host, order } = fixture(agent, {}, { readSegments: async () => segments });
    assert.equal(host.snapshot.selectedAgentId, 'builtin');
    await host.selectAgent('codex');
    assert.equal(agent.sent.find(message => message.method === 'session/load')?.params?.sessionId, 'native-saved');
    assert.equal(host.snapshot.segment?.nativeSessionId, 'native-saved');
    assert.equal(agent.sent.some(message => message.method === 'session/new' || message.method === 'session/prompt'), false);
    assert.equal(order.includes('activate'), false);
    assert.equal(segments.length, 3); await host.dispose();
  });

  it('opens a new segment with an explicit explanation when the Agent declares no recovery capability', async () => {
    const { host, agent } = fixture(new NativeAgent(), {}, { readSegments: async () => [
      { id: 'prior', agentId: 'codex', nativeSessionId: 'old-native', startedAt: '2026-10-30T00:00:00.000Z' },
    ] });
    await host.selectAgent('codex');
    assert.ok(agent.sent.some(message => message.method === 'session/new'));
    assert.match(host.snapshot.agents[0].detail!, /未声明原生恢复能力/);
    assert.equal(host.snapshot.segments[0].nativeSessionId, 'old-native'); await host.dispose();
  });

  it('preserves a failed native recovery and creates another history only when the user explicitly requests it', async () => {
    const failed = new NativeAgent(), fresh = new NativeAgent();
    failed.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } };
    failed.restoreError = 'Native history is unavailable';
    const transports = [failed, fresh];
    const { host, order } = fixture(failed, {}, { createTransport: () => transports.shift()!, readSegments: async () => [
      { id: 'prior', agentId: 'codex', nativeSessionId: 'old-native', startedAt: '2026-10-30T00:00:00.000Z' },
    ] });
    await assert.rejects(host.selectAgent('codex'), /Native history is unavailable/);
    assert.equal(host.snapshot.phase, 'error');
    assert.equal(failed.sent.some(message => message.method === 'session/new' || message.method === 'session/prompt'), false);
    assert.equal(order.includes('activate'), false);
    await host.selectAgent('codex', { fresh: true });
    assert.equal(failed.closed, true);
    assert.ok(fresh.sent.some(message => message.method === 'session/new'));
    assert.equal(host.snapshot.segments[0].nativeSessionId, 'old-native'); await host.dispose();
  });

  it('replaces a proven unaccepted Codex empty session while retaining explicit native choices', async () => {
    const agent = new NativeAgent();
    agent.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } };
    agent.restoreRpcError = { code: -32603, message: 'Internal error', data: { details: '未返回此前会话' } };
    agent.config = [
      { id: 'model', category: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }, { value: 'model-b' }] },
      { id: 'reasoning_effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
      { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }, { value: 'agent' }] },
    ];
    const choices = { model: 'model-b', reasoning_effort: 'high', mode: 'agent' };
    const { host, order } = fixture(agent, {}, { canReplaceUnpersistedSession: async segment => {
      assert.equal(segment.nativeSessionId, 'old-native'); return true;
    }, readSegments: async () => [
      { id: 'prior', agentId: 'codex', nativeSessionId: 'old-native', startedAt: '2026-10-30T00:00:00.000Z', configurationChoices: choices },
    ] });
    await host.selectAgent('codex');
    assert.equal(host.snapshot.phase, 'ready'); assert.equal(host.snapshot.segment?.nativeSessionId, 'native-1');
    assert.deepEqual(host.snapshot.segment?.configurationChoices, choices);
    assert.equal(host.snapshot.segment?.modelId, 'model-b'); assert.equal(host.snapshot.segment?.effort, 'high');
    assert.match(host.snapshot.agents[0].detail ?? '', /空会话/);
    assert.match(host.snapshot.segment?.recoveryFailure ?? '', /未返回此前会话/);
    assert.equal(agent.sent.filter(message => message.method === 'session/new').length, 1);
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
    assert.equal(order.includes('activate'), false);
    await host.dispose();
  });

  it('preserves missing history for accepted or unknown tasks and does not mask another recovery failure', async () => {
    for (const [empty, code] of [[false, -32603], [undefined, -32603], [true, -32000]] as const) {
      const agent = new NativeAgent();
      agent.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } };
      agent.restoreRpcError = { code, message: 'Internal error', data: { details: 'no rollout found for thread id old-native' } };
      const { host } = fixture(agent, {}, { canReplaceUnpersistedSession: empty === undefined ? undefined : async () => empty, readSegments: async () => [
        { id: 'prior', agentId: 'codex', nativeSessionId: 'old-native', startedAt: '2026-10-30T00:00:00.000Z' },
      ] });
      await assert.rejects(host.selectAgent('codex'), /Internal error/);
      assert.equal(host.snapshot.phase, 'error'); assert.equal(host.snapshot.segments[0].nativeSessionId, 'old-native');
      assert.equal(agent.sent.some(message => message.method === 'session/new' || message.method === 'session/prompt'), false);
      await host.dispose();
    }
  });

  it('uses the private stdio transport only when the Agent does not advertise the existing HTTP transport', async () => {
    for (const http of [false, true]) {
      const agent = new NativeAgent(); agent.capabilities = { mcpCapabilities: { http } };
      const stdio = { name: 'guoling-private-segment', command: 'owned-bridge', args: [], env: [] };
      const { host } = fixture(agent, { stdioMcpServers: [stdio] });
      await host.selectAgent('codex');
      const servers = agent.sent.find(message => message.method === 'session/new')?.params?.mcpServers as Array<Record<string, unknown>>;
      assert.equal(servers.length, 1);
      if (http) assert.equal(servers[0].type, 'http');
      else assert.deepEqual(servers[0], stdio);
      assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
      await host.dispose();
    }
  });

  it('persists only explicit still-confirmed configuration and restores it through the native readback', async () => {
    const first = new NativeAgent(), resumed = new NativeAgent();
    const model = { id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a' }, { value: 'model-b' }] };
    first.config = [model, { id: 'reasoning_effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
      { id: 'mode', currentValue: 'safe', options: [{ value: 'safe' }] }];
    first.onConfigure = id => { if (id === 'model') first.config = first.config.filter(option => option.id !== 'reasoning_effort'); };
    resumed.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } };
    resumed.config = [structuredClone(model)];
    const transports = [first, resumed];
    const { host } = fixture(first, {}, { createTransport: () => transports.shift()! });
    await host.selectAgent('codex');
    assert.equal(host.snapshot.segment?.configurationChoices, undefined);
    await host.configure({ reasoning_effort: 'high' });
    await host.configure({ model: 'model-b' });
    assert.deepEqual(host.snapshot.segment?.configurationChoices, { model: 'model-b' });
    await host.selectAgent('builtin'); await host.selectAgent('codex');
    assert.equal(host.snapshot.segment?.modelId, 'model-b');
    assert.deepEqual(host.snapshot.segment?.configurationChoices, { model: 'model-b' });
    assert.deepEqual(resumed.sent.filter(message => message.method === 'session/set_config_option').map(message => message.params?.configId), ['model']);
    await host.dispose();
  });

  it('publishes a non-ready state while configuring and rejects overlapping choices or prompts without poisoning the session', async () => {
    const agent = new NativeAgent(), configured = deferred();
    agent.config = [{ id: 'model', category: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }, { value: 'model-b' }] }];
    const send = agent.send.bind(agent);
    agent.send = message => {
      if (message.method === 'session/set_config_option') void configured.promise.then(() => send(message));
      else send(message);
    };
    const phases: string[] = [];
    const { host } = fixture(agent, {}, { onEvent: event => { if (event.snapshot) phases.push(event.snapshot.phase); } });
    await host.selectAgent('codex');
    const changing = host.configure({ model: 'model-b' });
    assert.equal(host.snapshot.phase, 'switching'); assert.equal(phases.at(-1), 'switching');
    await assert.rejects(host.configure({ model: 'model-a' }), /就绪且空闲/);
    await assert.rejects(host.prompt('Work while model is changing'), /尚未就绪/);
    assert.equal(host.snapshot.phase, 'switching'); assert.equal(host.snapshot.error, undefined);
    assert.equal(agent.sent.some(message => message.method === 'session/prompt'), false);
    configured.resolve(); await changing;
    assert.equal(host.snapshot.phase, 'ready'); assert.equal(host.snapshot.segment?.modelId, 'model-b');
    const prompt = host.prompt('Work after model changed'); await tick(); agent.finish(); await prompt;
    await host.dispose();
  });

  it('does not silently accept a native recovery that no longer supports the explicitly selected model', async () => {
    const agent = new NativeAgent(); agent.capabilities = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } };
    agent.config = [{ id: 'model', category: 'model', currentValue: 'other-model', options: [{ value: 'other-model' }] }];
    const { host } = fixture(agent, {}, { readSegments: async () => [
      { id: 'prior', agentId: 'codex', nativeSessionId: 'old-native', startedAt: '2026-10-30T00:00:00.000Z', configurationChoices: { model: 'exact-model' } },
    ] });
    await assert.rejects(host.selectAgent('codex'), /not advertised/);
    assert.equal(host.snapshot.phase, 'error');
    assert.equal(agent.sent.some(message => message.method === 'session/new' || message.method === 'session/prompt'), false);
    await host.dispose();
  });

  it('keeps receiving session updates from the live agent when preparing another agent fails', async () => {
    const first = new NativeAgent();
    const events: string[] = [];
    let discoverCount = 0;
    const { host } = fixture(first, {}, {
      discover: async () => ({
        agents: [
          { id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true, readiness: 'unverified', documentationUrl: 'https://example.invalid/codex', nativeLoginHint: 'codex login' },
          { id: 'claude', name: 'Claude', nativeInstalled: false, adapterInstalled: false, readiness: 'unverified', documentationUrl: 'https://example.invalid/claude', nativeLoginHint: 'claude login' },
        ],
        launches: discoverCount++ === 0 ? [{ id: 'codex', command: 'unused', args: [] }] : [{ id: 'codex', command: 'unused', args: [] }],
      }),
      onEvent: event => {
        if (event.type === 'update') {
          const text = (event.update?.content as { text?: string } | undefined)?.text;
          if (text) events.push(text);
        }
      },
    });
    await host.selectAgent('codex');
    await assert.rejects(host.selectAgent('claude'));
    assert.equal(host.snapshot.phase, 'ready');
    assert.equal(host.snapshot.selectedAgentId, 'codex');
    const prompt = host.prompt('Reply after failed switch'); await tick();
    first.emit({ method: 'session/update', params: { sessionId: 'native-1', update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still alive' },
    } } });
    first.emit({ method: 'session/update', params: { sessionId: 'native-1', update: {
      sessionUpdate: 'tool_call', status: 'completed', toolCallId: 't-1',
    } } });
    await tick();
    assert.deepEqual(events, ['still alive']);
    first.finish(); await prompt;
    await host.dispose();
  });
});
