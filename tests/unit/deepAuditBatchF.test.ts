// @vitest-environment node
import assert from 'node:assert/strict';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpAgentHost, type AcpDomainBinding } from '../../src/main/workbench/external/acp/AcpAgentHost';
import type { AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession';
import { emptyAcpHandoff } from '../../src/main/workbench/external/acp/AcpHandoff';
import { AcpExecutionController, type AcpExecutionControllerOptions } from '../../src/main/workbench/external/acp/AcpExecutionController';
import type { ConversationRecord } from '../../src/shared/workbench/conversations';
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents';
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp';
import { buildToc, parseProject } from '../../src/core/v2/guolingProject';
import { prepareProjectEdit, ProjectEditSession, sourceEditor } from '../../src/core/v2/projectEdit';

type Message = Parameters<AcpTransport['send']>[0];
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class FakeTransport implements AcpTransport {
  sent: Message[] = [];
  closed = false;
  listeners = new Set<(message: Message) => void>();
  exits = new Set<(error: Error) => void>();
  onInitialize?: (reply: () => void) => void;
  send(message: Message): void {
    this.sent.push(message);
    if (message.method === 'session/cancel') {
      const prompt = this.sent.findLast(item => item.method === 'session/prompt');
      if (prompt?.id !== undefined) this.reply(prompt.id, { stopReason: 'cancelled' });
      return;
    }
    if (message.id === undefined || !message.method) return;
    if (message.method === 'initialize') {
      const reply = () => this.reply(message.id!, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } }, authMethods: [] });
      if (this.onInitialize) this.onInitialize(reply);
      else reply();
    } else if (message.method === 'session/new') {
      this.reply(message.id, { sessionId: 'native-f', configOptions: [] });
    }
  }
  reply(id: string | number, result: unknown) { queueMicrotask(() => this.emit({ jsonrpc: '2.0', id, result })); }
  emit(message: Message) { for (const listener of this.listeners) listener(message); }
  onMessage(listener: (message: Message) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onClose(listener: (error: Error) => void) { this.exits.add(listener); return () => { this.exits.delete(listener); }; }
  async close() { this.closed = true; }
}

function makeBinding(events: string[]): AcpDomainBinding {
  return {
    cwd: process.cwd(),
    mcpServers: [{ type: 'http', name: 'guoling', url: 'http://127.0.0.1:12345/mcp', headers: [] }],
    handoff: emptyAcpHandoff(),
    activate: async () => { events.push('activate'); },
    revoke: async reason => { events.push(`revoke:${reason}`); },
    settle: async () => { events.push('settle'); },
    dispose: async () => { events.push('dispose'); },
  };
}

function makeProject() {
  const pages = [
    { id: 'p1', title: '一', path: 'p1.html', width: 800, height: 600 },
    { id: 'p2', title: '二', path: 'p2.html', width: 800, height: 600 },
  ];
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'batch-f', title: 'Batch F', entry: 'p1.html', encryption: 'device' },
    deck: { pages, toc: buildToc(pages), navigation: 'linear' },
    canvas: {
      blocks: [
        { id: 'b1', pageId: 'p1', path: 'data/sheet.xlsx', frame: { x: 10, y: 10, w: 100, h: 100, z: 1 } },
      ],
      cameras: [],
      states: [
        { id: 's1', pageId: 'p1', name: '初始', background: { color: '#112233' }, visibleBlockIds: ['b1'], initial: true },
      ],
    },
    bindings: {
      links: [],
      publicCells: [
        { path: 'data/sheet.xlsx', sheet: 'Sheet1', cells: ['A1'], pages: ['p1.html'] },
      ],
    },
    files: {
      'p1.html': '<p>one</p>',
      'p2.html': '<p>two</p>',
      'data/sheet.xlsx': new Uint8Array([1, 2, 3]),
    },
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Batch F: ACP authorityGeneration & startup cleanup', () => {
  it('does not bump authorityGeneration when select or install fails before switch starts', async () => {
    let record = {
      workspaceId: 'ws', conversationId: 'conv', revision: 1, title: '',
      inputDraft: 'Hello', inputAttachments: [], frozenContextRefs: [], messages: [],
      runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] },
    } as unknown as ConversationRecord;
    const events: ExecutionEventInput[] = [];
    const options: AcpExecutionControllerOptions = {
      workspaceId: 'ws', conversationId: 'conv', cwd: process.cwd(),
      read: async () => structuredClone(record),
      update: async change => {
        const patch = change(structuredClone(record));
        if (patch) record = { ...record, ...patch, revision: record.revision + 1 };
        return structuredClone(record);
      },
      stopBuiltin: async () => undefined,
      append: async event => { events.push(event); },
      flush: async () => undefined,
      onSnapshot: () => undefined,
      openDocumentation: async () => undefined,
      artifactFacts: () => [],
      createBinding: async () => { throw new Error('unused'); },
    };
    const controller = new AcpExecutionController(options);
    const state: AcpHostSnapshot = {
      selectedAgentId: 'codex', phase: 'ready', agents: [], configuration: [],
      authenticationMethods: [], pendingPermissions: [], segments: [], nativeDiskAccess: true,
    };
    vi.spyOn(controller.host, 'snapshot', 'get').mockImplementation(() => structuredClone(state));
    vi.spyOn(controller.host, 'selectAgent').mockRejectedValueOnce(new Error('preparation failed'));
    vi.spyOn(controller.host, 'installAgent').mockRejectedValueOnce(new Error('install failed'));

    await assert.rejects(controller.operate({ action: 'install', workspaceId: 'ws', conversationId: 'conv', agentId: 'codex' }), /install failed/);
    assert.equal(controller['authorityGeneration'], 0);

    const native = deferred<Record<string, unknown>>();
    vi.spyOn(controller.host, 'prompt').mockImplementation(async () => native.promise);
    await controller.send({
      workspaceId: 'ws', conversationId: 'conv', submissionId: 'sub-1',
      expectedRevision: 1, text: 'Hello', documents: [], permission: 'read-only',
    });
    controller['onEvent']({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still active' } } });

    await assert.rejects(controller.operate({ action: 'select', workspaceId: 'ws', conversationId: 'conv', agentId: 'claude' }), /preparation failed/);
    assert.equal(controller['authorityGeneration'], 0);

    native.resolve({ stopReason: 'end_turn' });
    await controller['settlingTurn'];
    assert.equal(record.messages.at(-1)?.role, 'assistant');
    assert.equal(record.messages.at(-1)?.text, 'still active');
    assert.equal(events.findLast(e => e.type === 'run.end')?.data.status, 'completed');
    await controller.dispose();
  });

  it('cleans up created binding when setup is cancelled during createBinding', async () => {
    const events: string[] = [];
    const bindingReady = deferred();
    let initialized = 0;
    const host = new AcpAgentHost({
      cwd: process.cwd(),
      beforeSwitch: async () => { events.push('beforeSwitch'); },
      discover: async () => ({
        agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true, readiness: 'unverified', documentationUrl: '', nativeLoginHint: '' }],
        launches: [{ id: 'codex', command: 'unused', args: [] }],
      }),
      createBinding: async () => {
        events.push('createBinding:start');
        await bindingReady.promise;
        return makeBinding(events);
      },
      createTransport: () => { initialized++; return new FakeTransport(); },
    });

    const selecting = host.selectAgent('codex');
    await tick();
    // Simulate abort directly via setupController (no active running setup status while connecting).
    host['setupController']?.abort();
    bindingReady.resolve();
    const snapshot = await selecting;
    assert.equal(initialized, 0);
    assert.equal(snapshot.phase, 'error');
    assert.equal(host['binding'], undefined);
    assert.ok(events.includes('revoke:startup_cancelled'));
    assert.ok(events.includes('settle'));
    assert.ok(events.includes('dispose'));
  });

  it('closes created session and cleans up binding when generation changes during initialize', async () => {
    const events: string[] = [];
    const transport = new FakeTransport();
    const initStarted = deferred();
    let finishInit!: () => void;
    transport.onInitialize = reply => {
      finishInit = reply;
      initStarted.resolve();
    };
    const host = new AcpAgentHost({
      cwd: process.cwd(),
      beforeSwitch: async () => {},
      discover: async () => ({
        agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true, readiness: 'unverified', documentationUrl: '', nativeLoginHint: '' }],
        launches: [{ id: 'codex', command: 'unused', args: [] }],
      }),
      createBinding: async () => makeBinding(events),
      createTransport: () => transport,
    });

    const selecting = host.selectAgent('codex').catch(() => undefined);
    await initStarted.promise;
    // Simulate concurrent dispose() bumping generation while initialize is still in flight.
    host['generation']++;
    finishInit();
    await selecting;
    assert.equal(transport.closed, true);
    assert.equal(host['session'], undefined);
    assert.equal(host['binding'], undefined);
    assert.ok(events.includes('revoke:switch'));
    assert.ok(events.includes('settle'));
    assert.ok(events.includes('dispose'));
  });

  it('bumps authorityGeneration via onSwitchStarted when real host switch begins', async () => {
    let record = {
      workspaceId: 'ws', conversationId: 'conv', revision: 1, title: '',
      inputDraft: 'Hello', inputAttachments: [], frozenContextRefs: [], messages: [],
      runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] },
    } as unknown as ConversationRecord;
    const controller = new AcpExecutionController({
      workspaceId: 'ws', conversationId: 'conv', cwd: process.cwd(),
      read: async () => structuredClone(record),
      update: async change => {
        const patch = change(structuredClone(record));
        if (patch) record = { ...record, ...patch, revision: record.revision + 1 };
        return structuredClone(record);
      },
      stopBuiltin: async () => undefined,
      append: async () => undefined,
      flush: async () => undefined,
      onSnapshot: () => undefined,
      openDocumentation: async () => undefined,
      artifactFacts: () => [],
      createBinding: async () => { throw new Error('unused'); },
    });
    controller.host['options'].discover = async () => ({ agents: [], launches: [] });
    assert.equal(controller['authorityGeneration'], 0);
    await controller.host.selectAgent('builtin');
    assert.equal(controller['authorityGeneration'], 0);
    await assert.rejects(controller.host.selectAgent('codex'), /尚未发现/);
    assert.equal(controller['authorityGeneration'], 1);
    await controller.dispose();
  });
});

describe('Batch F: projectEdit integrity fixes', () => {
  it('deep-clones duplicated page state backgrounds so edits do not alias the original state', () => {
    const session = new ProjectEditSession(makeProject());
    session.edit({
      operationId: 'dup-p1',
      expectedRevision: 0,
      operations: [{ op: 'page.duplicate', pageId: 'p1', newPageId: 'p1-copy', path: 'p1-copy.html' }],
    });
    const afterDup = session.snapshot();
    const copyState = afterDup.canvas.states.find(s => s.pageId === 'p1-copy')!;
    expect(copyState).toBeTruthy();
    session.edit({
      operationId: 'recolor-copy',
      expectedRevision: 1,
      operations: [{ op: 'state.update', stateId: copyState.id, patch: { background: { color: '#abcdef' } } }],
    });
    // Also verify direct mutation safety on returned copy from prepareProjectEdit (without full structuredClone).
    const base = makeProject();
    const { next } = prepareProjectEdit(base, 0, {
      operationId: 'dup-direct',
      expectedRevision: 0,
      operations: [{ op: 'page.duplicate', pageId: 'p1', newPageId: 'p1-copy', path: 'p1-copy.html' }],
    });
    const orig = next.canvas.states.find(s => s.id === 's1')!;
    const dup = next.canvas.states.find(s => s.pageId === 'p1-copy')!;
    dup.background!.color = '#999999';
    expect(orig.background!.color).toBe('#112233');
    expect(session.snapshot().canvas.states.find(s => s.id === 's1')!.background!.color).toBe('#112233');
  });

  it('duplicates publicCells case-insensitively and clones pages array in sourceEditor.copy', () => {
    const project = makeProject();
    const editor = sourceEditor(project);
    editor.copy('DATA/SHEET.XLSX', 'data/sheet-copy.xlsx');
    const copied = project.bindings.publicCells!.find(v => v.path === 'data/sheet-copy.xlsx');
    expect(copied).toEqual({ path: 'data/sheet-copy.xlsx', sheet: 'Sheet1', cells: ['A1'], pages: ['p1.html'] });
    copied!.pages!.push('extra.html');
    expect(project.bindings.publicCells![0].pages).toEqual(['p1.html']);
  });

  it('rejects block.copy with unknown pageId before copying files', () => {
    const project = makeProject();
    const fileCount = Object.keys(project.files).length;
    expect(() => prepareProjectEdit(project, 0, {
      operationId: 'bad-copy',
      expectedRevision: 0,
      operations: [{ op: 'block.copy', copies: [{ blockId: 'b1', newBlockId: 'b2' }], pageId: 'missing-page' }],
    })).toThrow('not-found: missing-page');
    expect(Object.keys(project.files).length).toBe(fileCount);
    expect(project.canvas.blocks.some(b => b.id === 'b2')).toBe(false);
  });

  it('detects case-insensitive publicCells drift when rebasing block.copy', () => {
    const base = makeProject();
    const current = structuredClone(base);
    current.bindings.publicCells![0].path = 'DATA/SHEET.XLSX';
    current.bindings.publicCells![0].cells = ['A1', 'B2'];
    expect(() => prepareProjectEdit(current, 1, {
      operationId: 'rebase-copy',
      expectedRevision: 0,
      operations: [{ op: 'block.copy', copies: [{ blockId: 'b1', newBlockId: 'b2' }] }],
    }, version => version === 0 ? base : undefined)).toThrow('project-edit-conflict');
  });
});
