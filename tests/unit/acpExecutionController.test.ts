// @vitest-environment node
import { afterEach, describe, it, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService';
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel';
import { AcpExecutionController, type AcpExecutionControllerOptions } from '../../src/main/workbench/external/acp/AcpExecutionController';
import { AcpSessionError, type AcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession';
import { receiveAcpImage } from '../../src/main/workbench/external/acp/AcpImageResult';
import { pathToFileURL } from 'node:url';
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp';
import type { AcpSendInput } from '../../src/shared/workbench/acpDesktop';
import type { ConversationRecord } from '../../src/shared/workbench/conversations';
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEventInput } from '../../src/shared/workbench/executionEvents';
import { executionDesktopRequestSchema } from '../../src/shared/workbench/executionDesktop';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  let record = { workspaceId: 'workspace', conversationId: 'conversation', revision: 1, title: '',
    inputDraft: 'Work', inputAttachments: [], frozenContextRefs: [], messages: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] } } as unknown as ConversationRecord;
  let gateUpdate: Promise<void> | undefined, afterUpdate: Promise<void> | undefined, startEvent: Promise<void> | undefined, rejectEvents = false;
  const events: ExecutionEventInput[] = [];
  const options: AcpExecutionControllerOptions = {
    workspaceId: record.workspaceId, conversationId: record.conversationId, cwd: process.cwd(),
    read: async () => structuredClone(record),
    update: async change => {
      await gateUpdate;
      const patch = change(structuredClone(record));
      if (patch) record = { ...record, ...patch, revision: record.revision + 1 };
      await afterUpdate;
      return structuredClone(record);
    },
    stopBuiltin: async () => undefined,
    append: async event => { if (rejectEvents) throw new Error('event storage unavailable'); events.push(event); if (event.type === 'run.state') await startEvent; },
    flush: async () => undefined, onSnapshot: () => undefined, openDocumentation: async () => undefined,
    artifactFacts: () => [], createBinding: async () => { throw new Error('native processes must not be launched in this test'); },
  };
  const controller = new AcpExecutionController(options);
  const state: AcpHostSnapshot = { selectedAgentId: 'codex', phase: 'ready', agents: [], configuration: [], authenticationMethods: [],
    pendingPermissions: [], segments: [], nativeDiskAccess: true };
  vi.spyOn(controller.host, 'snapshot', 'get').mockImplementation(() => structuredClone(state));
  vi.spyOn(controller.host, 'selectAgent').mockImplementation(async agentId => {
    controller.host['options'].onSwitchStarted?.();
    state.selectedAgentId = agentId; state.phase = agentId === 'builtin' ? 'idle' : 'ready';
    state.segment = agentId === 'builtin' ? undefined : { id: 'replacement-segment', agentId, nativeSessionId: 'replacement-native', startedAt: new Date().toISOString() };
    return structuredClone(state);
  });
  vi.spyOn(controller.host, 'cancel').mockImplementation(async () => { state.phase = 'error'; state.segment = undefined; return structuredClone(state); });
  const native = deferred<Record<string, unknown>>();
  const prompt = vi.spyOn(controller.host, 'prompt').mockImplementation(async () => {
    state.phase = 'prompting';
    try { return await native.promise; }
    finally { state.phase = 'ready'; }
  });
  const input: AcpSendInput = { workspaceId: record.workspaceId, conversationId: record.conversationId, submissionId: 'submission-1',
    expectedRevision: 1, text: 'Work', documents: [], permission: 'read-only' };
  return { controller, options, state, native, prompt, input, events, read: () => record,
    gate: (value?: Promise<void>) => { gateUpdate = value; }, failEvents: (value: boolean) => { rejectEvents = value; },
    gateAfterUpdate: (value?: Promise<void>) => { afterUpdate = value; }, gateStartEvent: (value?: Promise<void>) => { startEvent = value; },
    draft: (text: string) => { record = { ...record, inputDraft: text, revision: record.revision + 1 }; } };
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ['codex', 'read-only', 'full', 'read-only'],
  ['claude', 'plan', 'workspace', 'read-only'],
  ['codex', 'agent', 'ask', 'ask'],
  ['opencode', 'build', 'read-only', 'read-only'],
] as const)('limits the document grant for %s %s without treating a native label as authorization', async (agent, mode, grant, expected) => {
  const f = fixture();
  f.state.selectedAgentId = agent;
  f.state.configuration = [{ id: 'mode', name: 'Mode', type: 'select', currentValue: mode,
    options: [{ value: mode, name: 'Full access' }] }];
  f.input.permission = grant;
  f.input.documents = [{ documentId: 'doc', epoch: 'epoch', revision: 2, writable: [{ kind: 'document' }] }];
  await f.controller.send(f.input);
  assert.equal(f.controller['permission'], expected);
  const writable = expected === 'read-only' ? [] : [{ kind: 'document' }];
  assert.deepEqual(f.prompt.mock.calls[0]![1]?.documents?.[0].writable, writable);
  assert.deepEqual(JSON.parse(f.prompt.mock.calls[0]![0].split('\n').at(-1)!)[0].writable, writable);
  f.native.resolve({ stopReason: 'end_turn' });
  await f.controller['settlingTurn'];
});

it('consumes only the single-message text region after ACP accepts it', async () => {
  const f = fixture();
  const references = ['book:glx-focus:A3', 'book:glx-focus:region:r1'];
  f.read().frozenContextRefs = references.map(referenceId => ({ documentId: 'book', contextRefId: referenceId, referenceId,
    epoch: 'e', revision: 2, pinned: true }));
  f.input.documents = references.map((referenceId, i) => ({ documentId: 'book', epoch: 'e', revision: 2,
    writable: [], referenceId, displayLabel: i ? '选区定位（仅文字）' : '预算.xlsx · 一月!A3' }));
  await f.controller.send(f.input);
  assert.match(f.prompt.mock.calls[0]![0], /选区定位（仅文字）/);
  assert.deepEqual(f.read().frozenContextRefs.map(ref => ref.referenceId), [references[0]]);
  f.native.resolve({ stopReason: 'end_turn' });
  await f.controller['settlingTurn'];
});

it('passes two GLX workbook references to ACP without adding write scopes or modifying the instruction', async () => {
  const f = fixture();
  f.input.documents = ['A3', 'C8'].map(address => ({ documentId: 'book', epoch: 'e', revision: 2,
    writable: [], referenceId: 'book:glx-focus:' + address, displayLabel: '预算.xlsx · 一月!' + address }));
  await f.controller.send(f.input);
  const references = JSON.parse(f.prompt.mock.calls[0]![0].split('\n').at(-1)!);
  assert.deepEqual(references.map((value: { glxReference: string }) => value.glxReference), ['预算.xlsx · 一月!A3', '预算.xlsx · 一月!C8']);
  assert.deepEqual(references[0].writable, []);
  assert.equal(f.read().messages[0]?.text, 'Work');
  f.native.resolve({ stopReason: 'end_turn' });
  await f.controller['settlingTurn'];
});

it('passes a current page click to ACP without making it writable or moving it across revisions', async () => {
  const f = fixture();
  const canvasPoint = { surfaceId: 'scene', stateId: null, epoch: 'epoch', revision: 2, x: 14, y: 39 };
  f.input.documents = [2, 3].map(revision => ({ documentId: 'doc' + revision, epoch: 'epoch', revision,
    selection: [{ kind: 'course-surface', surfaceId: 'scene' }], writable: [], canvasPoint }));
  await f.controller.send(f.input);
  const [current, advanced] = JSON.parse(f.prompt.mock.calls[0]![0].split('\n').at(-1)!);
  assert.deepEqual(current.canvasPoint, canvasPoint);
  assert.deepEqual(current.writable, []);
  assert.equal(advanced.canvasPoint, undefined);
  f.native.resolve({ stopReason: 'end_turn' });
  await f.controller['settlingTurn'];
});

describe('ordinary HTML files from a native turn', () => {
  const page = '<!doctype html><html><body><h1>窗外的雨</h1><button onclick="this.textContent=1">开始</button></body></html>';
  async function files() {
    const f = fixture(), root = await mkdtemp(path.join(os.tmpdir(), 'acp-page-'));
    // A journal binding index can be renamed during cleanup on Windows.
    onTestFinished(async () => { await f.controller.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
    const cwd = path.join(root, 'workspace'), documents = new DocumentHostService(path.join(root, 'journals'));
    await mkdir(cwd);
    f.options.cwd = cwd; f.options.htmlDocuments = documents; f.input.permission = 'workspace';
    const emit = (update: Record<string, unknown>) => f.controller['onEvent']({ type: 'update', update });
    const end = async (reply = '', stopReason = 'end_turn') => {
      if (reply) emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
      f.native.resolve({ stopReason }); await f.controller['settlingTurn'];
      return f.events.filter(event => event.type === 'edit');
    };
    return { ...f, cwd, documents, emit, end };
  }

  it('locates the bound current page and reports manual changes across native turns without resending the source', async () => {
    const f = await files(), file = path.join(f.cwd, 'events.html');
    const original = '<!doctype html><title>北馆日程</title>\n<script>/*' + 'distant_code '.repeat(3900)
      + '*/</script>\n<h1>北馆日程</h1><button>开场</button>';
    await f.controller.send(f.input);
    await writeFile(file, original);
    f.emit({ sessionUpdate: 'tool_call', toolCallId: 'create', kind: 'edit', status: 'completed', locations: [{ path: file }] });
    const [receipt] = await f.end('已交件。');
    const documentId = htmlDraftDocumentId(receipt)!;
    const { epoch, revision } = await f.documents.internalAPI.read(documentId);
    const edited = original.replaceAll('北馆日程', '东馆沙龙');
    const change = await f.documents.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch,
      baseRevision: revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } });
    assert.equal(change.status, 'applied');
    const from = edited.indexOf('开场'), selection = [{ kind: 'markdown-range' as const, from, to: from + 2 }];
    const documents = [{ documentId, epoch, revision: revision + 1, selection, writable: [{ kind: 'document' as const }] }];
    const send = async (id: string, permission: AcpSendInput['permission']) => {
      f.draft('更新排期');
      await f.controller.send({ ...f.input, text: f.read().inputDraft, submissionId: id, expectedRevision: f.read().revision,
        permission, documents, fileContext: { openFiles: [{ path: file, documentId, epoch, revision: revision + 1, active: true, format: 'html' }], references: [] } });
      await f.controller['settlingTurn'];
      return f.prompt.mock.calls.at(-1)![0];
    };
    const first = await send('second', 'workspace');
    assert.match(first, /events.html/);
    assert.match(first, /"dirty":true/);
    assert.match(first, /"value":"开场"/);
    assert.equal(first.match(/东馆沙龙/g)?.length, 2);
    assert.doesNotMatch(first, /北馆日程|调用领域工具前重新读取/);
    assert.ok(Buffer.byteLength(first) < 2300);
    const second = await send('third', 'read-only');
    assert.match(second, /与上轮结束稿相同/);
    assert.match(second, /"writable":\[\]/);
    assert.doesNotMatch(second, /东馆沙龙/);
    await f.controller.operate({ action: 'select', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId, agentId: 'codex', fresh: true });
    const fresh = await send('fourth', 'workspace');
    assert.doesNotMatch(fresh, /上轮结束/);
    assert.match(fresh, /未保存.*file\.read.*file\.patch/);
    assert.doesNotMatch(second, /file\.patch/);
    assert.equal(await readFile(file, 'utf8'), original);
  });

  it('uses the real edit path once and preserves a human edit made before a duplicate pasted reply', async () => {
    const f = await files(), entry = path.join(f.cwd, '新页面.html');
    await writeFile(path.join(f.cwd, 'existing.html'), page);
    await f.controller.send(f.input);
    f.emit({ sessionUpdate: 'tool_call', toolCallId: 'save', kind: 'edit', locations: [{ path: entry }] });
    await writeFile(entry, page);
    f.emit({ sessionUpdate: 'tool_call_update', toolCallId: 'save', status: 'completed' });
    const opened = await f.documents.open(entry);
    const modified = page.replace('窗外的雨', '第一滴雨');
    await f.documents.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: modified } } });
    const receipts = await f.end('做好了。\n```html\n' + page + '\n```');
    await f.controller.send(f.input);
    assert.equal(receipts.length, 1);
    assert.equal(htmlDraftDocumentId(receipts[0]), opened.documentId);
    assert.match(receipts[0].data.text!, /保留当前未保存/);
    assert.equal(f.read().messages.at(-1)?.text, '做好了。\n```html\n' + page + '\n```');
    assert.equal(f.prompt.mock.calls.length, 1);
    assert.equal(f.documents.registry.size, 1);
    const current = await f.documents.internalAPI.read(opened.documentId);
    assert.equal(current.model.kind === 'text' && current.model.source, modified);
    assert.equal(current.undoDepth, 1);
    assert.equal(await readFile(entry, 'utf8'), page);
  });

  it('finds a new nested entry without tool paths and keeps a different late answer in chat', async () => {
    const f = await files(), folder = path.join(f.cwd, '现场'), entry = path.join(folder, 'index.html');
    await f.controller.send(f.input);
    f.emit({ sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', status: 'completed' });
    await mkdir(folder); await writeFile(entry, page);
    const older = page.replace('窗外的雨', '草图');
    const [receipt] = await f.end(older);
    assert.equal(receipt.data.text, path.relative(f.cwd, entry));
    assert.equal(f.read().messages.at(-1)?.text, older);
    const current = await f.documents.internalAPI.read(htmlDraftDocumentId(receipt)!);
    assert.equal(current.binding.kind === 'file' && current.binding.path, await realpath(entry));
    assert.equal(current.model.kind === 'text' && current.model.source, page);
    assert.equal(current.undoDepth, 0);
  });

  it('follows a completed ACP diff with or without a different page pasted in chat', async () => {
    for (const reply of ['', page.replace('窗外的雨', '草图')]) {
      const f = await files(), entry = path.join(f.cwd, 'station.html');
      await f.controller.send(f.input);
      f.emit({ sessionUpdate: 'tool_call', toolCallId: 'diff', kind: 'other' });
      await writeFile(entry, page);
      await writeFile(path.join(f.cwd, 'unrelated.html'), reply || page);
      f.emit({ sessionUpdate: 'tool_call_update', toolCallId: 'diff', status: 'completed',
        content: [{ type: 'diff', path: 'station.html', newText: page }] });
      const [receipt] = await f.end(reply);
      const current = await f.documents.internalAPI.read(htmlDraftDocumentId(receipt)!);
      assert.equal(current.binding.kind === 'file' && current.binding.path, await realpath(entry));
      assert.equal(current.model.kind === 'text' && current.model.source, page);
      assert.equal(f.documents.registry.size, 1);
      assert.equal(current.undoDepth, 0);
    }
  });

  it('discovers a shell-created entry beside an older page or in an existing empty site folder', async () => {
    for (const nested of [false, true]) {
      const f = await files(), folder = nested ? path.join(f.cwd, 'site') : f.cwd;
      const entry = path.join(folder, 'index.html');
      if (nested) await mkdir(folder); else await writeFile(path.join(f.cwd, 'old.html'), page);
      await f.controller.send(f.input);
      f.emit({ sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute' });
      await writeFile(entry, page);
      f.emit({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed' });
      const [receipt] = await f.end();
      const current = await f.documents.internalAPI.read(htmlDraftDocumentId(receipt)!);
      assert.equal(current.binding.kind === 'file' && current.binding.path, await realpath(entry));
      assert.equal(f.documents.registry.size, 1);
    }
  });

  it('does not attribute concurrent saves to a plain answer, read-only task or unrelated shell command', async () => {
    for (const mode of ['answer', 'read-only', 'shell']) {
      const f = await files(), entry = path.join(f.cwd, 'index.html');
      f.draft('2+2'); f.input.text = '2+2'; f.input.expectedRevision = f.read().revision;
      if (mode === 'read-only') f.input.permission = 'read-only';
      await f.controller.send(f.input);
      if (mode !== 'answer') f.emit({ sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', status: 'completed' });
      if (mode === 'shell') {
        const draft = await f.documents.createHtmlDraft(page, { assets: {}, components: {} }, undefined, () => true);
        await f.documents.saveToPath(draft.documentId, entry);
      } else await writeFile(entry, page);
      assert.deepEqual(await f.end('4'), []);
    }
  });

  it('does not attribute an unreported file to a matching reply, read or edit elsewhere', async () => {
    for (const mode of ['answer', 'read', 'elsewhere', 'outside', 'failed']) {
      const f = await files();
      await f.controller.send(f.input);
      const entry = path.join(f.cwd, 'index.html');
      await writeFile(entry, page);
      if (mode !== 'answer') {
        const location = mode === 'outside' ? '../outside.html' : mode === 'elsewhere' ? 'notes.txt' : entry;
        f.emit({ sessionUpdate: 'tool_call', toolCallId: 'op', kind: mode === 'read' ? 'read' : 'edit',
          status: mode === 'failed' ? 'failed' : 'completed', locations: [{ path: location }] });
      }
      assert.deepEqual(await f.end(page), []);
      assert.equal(f.documents.registry.size, 0);
      assert.equal(f.read().messages.at(-1)?.text, page);
      assert.equal(await readFile(entry, 'utf8'), page);
    }
  });

  it('leaves ambiguous, cancelled and pre-existing pages in place without selecting a document', async () => {
    for (const mode of ['ambiguous', 'cancelled', 'existing']) {
      const f = await files(), entry = path.join(f.cwd, 'index.html');
      if (mode === 'existing') await writeFile(entry, page);
      await f.controller.send(f.input);
      f.emit({ sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', status: 'completed' });
      if (mode !== 'existing') await writeFile(entry, page);
      if (mode === 'ambiguous') await writeFile(path.join(f.cwd, 'other.html'), page);
      const receipts = await f.end('', mode === 'cancelled' ? 'cancelled' : 'end_turn');
      if (mode === 'ambiguous') assert.match(receipts[0].data.text!, /other\.html/);
      assert.equal(receipts.some(htmlDraftDocumentId), false);
      assert.equal(f.documents.registry.size, 0);
    }
  });

  it('keeps partial text, original tool facts and bytes without publishing failed, unknown or cancelled turns', async () => {
    for (const status of ['failed', 'unknown', 'stopped'] as const) {
      const f = await files(), entry = path.join(f.cwd, '伴奏.html');
      await f.controller.send(f.input);
      await writeFile(entry, page);
      f.emit({ sessionUpdate: 'tool_call', toolCallId: 'written', kind: 'edit', status: 'completed', locations: [{ path: entry }] });
      f.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '本轮的部分输出' } });
      if (status === 'stopped') f.native.resolve({ stopReason: 'cancelled' });
      else f.native.reject(Object.assign(new AcpSessionError('turn_' + status, 'Native result'), {
        turnStatus: status, stopReason: 'error', messageId: 'received', rpcError: { code: 912 },
        usage: { inputTokens: null, cachedReadTokens: 9, thoughtTokens: 5, outputTokens: 24 } }));
      await f.controller['settlingTurn'];
      const end = f.events.find(event => event.type === 'run.end')!;
      assert.equal(end.data.status, status);
      if (status !== 'stopped') {
        assert.deepEqual(JSON.parse(end.data.output!), { messageId: 'received', stopReason: 'error', errorCode: 'turn_' + status, rpcCode: 912 });
        assert.deepEqual(end.data.usage, { cachedInputTokens: 9, reasoningTokens: 5, outputTokens: 24 });
      }
      assert.ok(f.events.some(event => event.type === 'text' && event.data.text === '本轮的部分输出'));
      assert.ok(f.events.some(event => event.type === 'text' && event.data.status === status && event.update === 'append'));
      assert.ok(f.events.some(event => event.type === 'tool' && event.data.status === 'completed'));
      assert.equal(f.events.some(event => event.type === 'edit'), false);
      assert.equal(f.read().messages.length, 1);
      assert.equal(f.read().messages[0].role, 'user');
      assert.equal((await f.controller['handoff']()).latestPublicReply, undefined);
      assert.equal(f.documents.registry.size, 0);
      assert.equal(await readFile(entry, 'utf8'), page);
      await f.controller.send(f.input);
      assert.equal(f.prompt.mock.calls.length, 1);
    }
  });

  it('uses the final value of each v2 message without appending snapshots to the earlier chunks', async () => {
    const f = await files();
    await f.controller.send(f.input);
    f.emit({ sessionUpdate: 'agent_message_chunk', messageId: 'first', content: { type: 'text', text: '原值' } });
    f.emit({ sessionUpdate: 'agent_message', messageId: 'second', content: [{ type: 'text', text: '完成' }] });
    f.emit({ sessionUpdate: 'agent_message', messageId: 'first', content: [{ type: 'text', text: '更新' }] });
    f.emit({ sessionUpdate: 'agent_message', messageId: 'first' });
    f.emit({ sessionUpdate: 'agent_message_chunk', messageId: 'second', content: { type: 'text', text: '！' } });
    f.emit({ sessionUpdate: 'agent_message', messageId: 'third', content: [{ type: 'text', text: '多余' }] });
    f.emit({ sessionUpdate: 'agent_message', messageId: 'third', content: null });
    await f.end();
    assert.equal(f.read().messages.at(-1)?.text, '更新完成！');
    assert.equal(f.events.find(event => event.data.text === '更新')?.update, 'snapshot');
    assert.equal(f.events.at(-1)?.data.status, 'completed');
  });
});

describe('ACP submission acceptance', () => {
  it('routes setup cancellation separately from a native prompt cancellation', async () => {
    const f = fixture(), cancelSetup = vi.spyOn(f.controller.host, 'cancelSetup');
    const request = { action: 'cancelSetup', agentId: 'claude', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId } as const;
    assert.deepEqual(executionDesktopRequestSchema.parse({ type: 'acp', request }), { type: 'acp', request });
    await f.controller.operate(request);
    assert.deepEqual(cancelSetup.mock.calls, [['claude']]);
    assert.equal(vi.mocked(f.controller.host.cancel).mock.calls.length, 0);
    await f.controller.dispose();
  });

  it('preserves an unaccepted draft when the native adapter exits while idle and resumes only on explicit reconnect', async () => {
    const f = fixture(), methods: string[] = [], snapshots: AcpHostSnapshot[] = [];
    let disconnect!: (error: Error) => void;
    f.options.onSnapshot = snapshot => snapshots.push(snapshot);
    f.options.createBinding = async ({ handoff }) => ({ cwd: process.cwd(), mcpServers: [], handoff,
      activate: async () => {}, revoke: async () => {}, settle: async () => {}, dispose: async () => {} });
    const controller = new AcpExecutionController(f.options);
    controller.host['options'].discover = async () => ({ agents: [], launches: [{ id: 'claude', command: 'fixture', args: [] }] });
    controller.host['options'].createTransport = () => {
      let emit!: Parameters<AcpTransport['onMessage']>[0];
      return { onMessage(listener) { emit = listener; return () => {}; },
        onClose(listener) { disconnect = listener; return () => {}; }, close: async () => {},
        send({ method, id }) {
          methods.push(method!);
          const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true } }
            : method === 'session/prompt' ? { stopReason: 'end_turn' } : { sessionId: 'native-1' };
          emit({ id, result });
        } };
    };
    await controller.host.selectAgent('claude');
    disconnect(new Error('adapter exited'));
    await assert.rejects(controller.send(f.input), /尚未就绪/);
    assert.equal(f.read().inputDraft, 'Work');
    assert.deepEqual(f.read().messages, []);
    assert.equal(snapshots.at(-1)?.phase, 'error');
    assert.equal(snapshots.at(-1)?.nativeDiskAccess, false);
    await controller.host.selectAgent('claude');
    assert.deepEqual(methods, ['initialize', 'session/new', 'initialize', 'session/load']);
    await controller.send(f.input); await controller['settlingTurn'];
    assert.equal(methods.filter(method => method === 'session/prompt').length, 1);
    assert.equal(f.read().messages[0].text, 'Work');
    await controller.dispose();
  });

  it('reopens the original v2 session after a failed turn and keeps its replay out of the next reply', async () => {
    const f = fixture(), sessionId = 'native-history', methods: string[] = [], prompts: unknown[] = [];
    f.options.createBinding = async ({ handoff }) => ({ cwd: process.cwd(), mcpServers: [], handoff,
      activate: async () => {}, revoke: async () => {}, settle: async () => {}, dispose: async () => {} });
    f.options.readSegments = async () => f.events.filter(event => event.itemId === 'native-session').map(event => JSON.parse(event.data.output!));
    f.options.readExecution = async () => foldExecutionEvents(emptyExecutionProjection(f.input.conversationId),
      f.events.map((event, index) => ({ ...event, sequence: index + 1 })));
    function connect(version: string) {
      const controller = new AcpExecutionController(f.options);
      controller.host['options'].discover = async () => ({ agents: [], launches: [{ id: 'codex', command: 'fixture',
        args: [], nativeCommand: 'isolated', nativeVersion: version, adapterVersion: '2.5.0' }] });
      controller.host['options'].createTransport = () => {
        type Message = Parameters<AcpTransport['send']>[0];
        let emit!: (value: Message) => void;
        const update = (value: Record<string, unknown>) => emit({ method: 'session/update', params: { sessionId, update: value } });
        const old = { sessionUpdate: 'agent_message', messageId: 'old', content: [{ type: 'text', text: '旧轮残答' }] };
        return { onMessage(listener) { emit = listener; return () => {}; }, onClose: () => () => {}, close: async () => {},
          send({ method, id, params }) {
            methods.push(method!);
            if (method === 'initialize') return emit({ id, result: { protocolVersion: 2, capabilities: { session: {} } } });
            if (method === 'session/resume') {
              assert.equal(params?.sessionId, sessionId);
              update(old); update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'error' });
            }
            if (method !== 'session/prompt') return emit({ id, result: { sessionId, configOptions: [] } });
            prompts.push(params?.prompt);
            const first = prompts.length === 1, messageId = 'request-' + prompts.length;
            emit({ id, result: { messageId } });
            update({ sessionUpdate: 'state_update', state: 'running' });
            update({ sessionUpdate: 'user_message_chunk', messageId, content: { type: 'text', text: 'request' } });
            update(old);
            if (!first) update({ sessionUpdate: 'agent_message_chunk', messageId: 'new', content: { type: 'text', text: '新轮回答' } });
            update({ sessionUpdate: 'state_update', state: 'idle', stopReason: first ? 'error' : 'end_turn',
              ...(first && { error: { code: -32603, message: 'native failure' } }) });
          } };
      };
      return controller;
    }
    const first = connect('1.0');
    await first.host.selectAgent('codex');
    await first.send(f.input); await first['settlingTurn'];
    assert.equal(f.read().messages.length, 1);
    await first.dispose();
    const resumed = connect('1.1');
    await resumed.host.selectAgent('codex');
    const handoff = await resumed['handoff']();
    assert.equal(handoff.latestPublicReply, undefined);
    assert.match(handoff.unfinishedWork.join(''), /failed/);
    assert.equal(resumed.host.snapshot.segment?.nativeVersion, '1.1');
    assert.equal(resumed.host.snapshot.segment?.nativeSessionId, sessionId);
    await resumed.send(f.input);
    assert.equal(prompts.length, 1);
    f.draft('新问题');
    await resumed.send({ ...f.input, expectedRevision: f.read().revision, submissionId: 'second', text: f.read().inputDraft });
    await resumed['settlingTurn']; await resumed.dispose();
    assert.deepEqual(methods.filter(method => ['session/new', 'session/resume', 'session/prompt'].includes(method)),
      ['session/new', 'session/prompt', 'session/resume', 'session/prompt']);
    assert.ok(!JSON.stringify(prompts[1]).includes('旧轮残答'));
    assert.deepEqual(f.read().messages.map(message => message.text), ['Work', '新问题', '新轮回答']);
    assert.deepEqual(f.events.filter(event => event.type === 'run.end').map(event => event.data.status), ['failed', 'completed']);
  });

  it('retains only explicitly delivered Agent pictures and settles receipt before the turn ends', async () => {
    const f = fixture(), result = deferred<string>();
    const receive = vi.fn(() => result.promise);
    f.options.receiveImage = receive;
    await f.controller.send(f.input);
    const content = { type: 'image', data: 'controlled-image', mimeType: 'image/png' };
    const update = { sessionUpdate: 'agent_message_chunk', content };
    f.controller['onEvent']({ type: 'update', update, replay: true });
    f.controller['onEvent']({ type: 'update', update: { ...update, sessionUpdate: 'agent_thought_chunk' } });
    f.controller['onEvent']({ type: 'update', update });
    f.native.resolve({ stopReason: 'end_turn' });
    await tick();
    assert.equal(receive.mock.calls.length, 1);
    assert.equal(f.events.some(event => event.type === 'run.end'), false);
    result.resolve('workspace-image:reference');
    await f.controller.dispose();
    assert.deepEqual(f.events.map(event => event.type), ['run.state', 'image', 'run.end']);
    assert.deepEqual(f.events[1]?.data.resourceIds, ['workspace-image:reference']);
    assert.equal(JSON.stringify(f.events).includes(content.data), false);
  });

  it('keeps received images but stops queued file reads and new picture messages on cancel', async () => {
    const f = fixture(), waiting = deferred<void>();
    const registerWorkspaceResource = vi.fn(async () => 'workspace-image:first');
    const readFile = vi.fn(async (path: string) => { await waiting.promise; return { path, bytes: Uint8Array.of(1) }; });
    const cwd = process.cwd();
    f.options.receiveImage = (_run, image, assertActive) => receiveAcpImage(image,
      { root: cwd, cwd, assertActive, images: { registerWorkspaceResource }, readFile });
    await f.controller.send(f.input);
    const deliver = (content: unknown) => f.controller['onEvent']({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content } });
    deliver({ type: 'image', mimeType: 'image/png', data: 'AQ==' });
    await tick();
    const file = { type: 'resource_link', uri: pathToFileURL(cwd + '/map.png').href };
    deliver(file);
    const cancelled = f.controller.operate({ action: 'cancel', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId });
    deliver(file);
    waiting.resolve(); f.native.resolve({ stopReason: 'cancelled' });
    await cancelled;
    assert.equal(readFile.mock.calls.length, 1);
    assert.equal(registerWorkspaceResource.mock.calls.length, 1);
    assert.deepEqual(f.events.filter(event => event.type === 'image').map(event => event.data.resourceIds), [['workspace-image:first']]);
    await f.controller.dispose();
  });

  it('passes frozen task choices and the prepared references to the native host', async () => {
    const f = fixture(), preparing = deferred<void>();
    const documents = [{ documentId: 'task-document', epoch: 'epoch', revision: 4, writable: [],
      selection: [{ kind: 'markdown-range' as const, from: 2, to: 5 }] }];
    const fileContext = { openFiles: [{ path: 'unrelated.glx', format: 'glx', active: true }],
      references: [{ path: 'notes.md', scope: 'file' as const, pinned: true }] };
    const skills = ['orchestrate-courseware#references/creation-plan.md'];
    const input: AcpSendInput = { ...f.input, documents: [], fileContext, capabilityProfile: 'general', skills };
    f.options.prepareDocuments = async () => { await preparing.promise; return documents; };
    const sending = f.controller.send(input); await tick();
    skills[0] = 'orchestrate-courseware#references/production.md';
    fileContext.references[0].path = 'later-selection.glx';
    preparing.resolve(); await sending;
    assert.deepEqual(f.prompt.mock.calls[0]?.[1], { taskId: input.submissionId, documents,
      fileContext: { openFiles: [{ path: 'unrelated.glx', format: 'glx', active: true }],
        references: [{ path: 'notes.md', scope: 'file', pinned: true }] },
      capabilityProfile: 'general', skills: ['orchestrate-courseware#references/creation-plan.md'] });
    assert.match(f.prompt.mock.calls[0]?.[0] ?? '', /task-document/);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('accepts explicit task capability choices through the existing strict ACP IPC contract', () => {
    const input = { type: 'acp-send', workspaceId: 'workspace', conversationId: 'conversation',
      submissionId: '00000000-0000-4000-8000-000000000001', expectedRevision: 1, text: 'Work', documents: [], permission: 'read-only',
      capabilityProfile: 'general', skills: ['orchestrate-courseware#references/presentation-script.md'] };
    assert.deepEqual(executionDesktopRequestSchema.parse(input), input);
    assert.equal(executionDesktopRequestSchema.safeParse({ ...input, capabilityProfile: 'unrestricted' }).success, false);
  });

  it('confirms an accepted submission while its original native turn is still running', async () => {
    const f = fixture();
    let preparations = 0;
    f.options.prepareDocuments = async input => { preparations++; if (preparations > 1) throw new Error('document was closed after acceptance'); return input.documents; };
    const accepted = await f.controller.send(f.input);
    assert.equal(accepted.snapshot.phase, 'prompting');
    const confirmed = await f.controller.send(f.input);
    assert.equal(confirmed.conversation.messages.length, 1);
    assert.equal(confirmed.conversation.messages[0].runId, accepted.conversation.messages[0].runId);
    assert.equal(f.prompt.mock.calls.length, 1);
    assert.equal(preparations, 1);
    assert.equal(f.read().inputDraft, '');
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('keeps the composer busy until the previous reply is durable, including confirmation and live updates', async () => {
    const f = fixture(), flush = deferred<void>(), flushing = deferred<void>();
    const phases: string[] = [];
    f.options.onSnapshot = snapshot => phases.push(snapshot.phase);
    f.options.flush = async () => { flushing.resolve(); await flush.promise; };
    await f.controller.send(f.input);
    f.native.resolve({ stopReason: 'end_turn' });
    await flushing.promise;
    try {
      assert.equal(f.state.phase, 'ready');
      f.controller.host['options'].onEvent?.({ type: 'state', snapshot: f.controller.host.snapshot });
      f.draft('Second');
      const confirm = await f.controller.operate({ action: 'confirm', workspaceId: f.input.workspaceId,
        conversationId: f.input.conversationId, submissionId: f.input.submissionId });
      const duplicate = await f.controller.send(f.input);
      await assert.rejects(f.controller.send({ ...f.input, text: 'Second', expectedRevision: f.read().revision,
        submissionId: 'submission-2' }), /上一条任务仍在处理中/);
      assert.equal(f.read().inputDraft, 'Second');
      assert.deepEqual([phases.at(-1), confirm.snapshot.phase, duplicate.snapshot.phase], ['prompting', 'prompting', 'prompting']);
    } finally { flush.resolve(); await f.controller['settlingTurn']; }
    assert.equal(phases.at(-1), 'ready');
    await f.controller.send({ ...f.input, text: 'Second', expectedRevision: f.read().revision, submissionId: 'submission-2' });
    await f.controller['settlingTurn'];
    assert.deepEqual(f.read().messages.filter(message => message.role === 'user').map(message => message.text), ['Work', 'Second']);
    assert.equal(f.prompt.mock.calls.length, 2);
    await f.controller.dispose();
  });

  it('reads durable acceptance after a cold controller starts with the built-in default', async () => {
    const f = fixture(); await f.controller.send(f.input);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
    const restarted = new AcpExecutionController(f.options);
    const prompt = vi.spyOn(restarted.host, 'prompt');
    const result = await restarted.send(f.input);
    assert.equal(result.snapshot.selectedAgentId, 'builtin');
    assert.equal(result.conversation.messages.length, 1);
    assert.equal(prompt.mock.calls.length, 0); await restarted.dispose();
  });

  it('shares one pending acceptance for simultaneous confirmations of the same identity', async () => {
    const f = fixture(), gate = deferred<void>(); f.gate(gate.promise);
    const first = f.controller.send(f.input), second = f.controller.send(f.input);
    assert.equal(first, second);
    await tick(); assert.equal(f.prompt.mock.calls.length, 0);
    gate.resolve(); await Promise.all([first, second]);
    assert.equal(f.prompt.mock.calls.length, 1); assert.equal(f.read().messages.length, 1);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('does not accept another identity while the first conversation CAS is still pending', async () => {
    const f = fixture(), gate = deferred<void>(); f.gate(gate.promise);
    const first = f.controller.send(f.input); await tick();
    await assert.rejects(f.controller.send({ ...f.input, submissionId: 'different-submission' }), /上一条任务仍在处理中/);
    gate.resolve(); await first;
    assert.equal(f.read().messages.length, 1); assert.equal(f.prompt.mock.calls.length, 1);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('never rebinds an accepted identity to different text or overwrites a newer human draft', async () => {
    const f = fixture(); await f.controller.send(f.input); f.draft('New human draft');
    await assert.rejects(f.controller.send({ ...f.input, text: 'Different work' }), /相同提交身份已绑定不同消息/);
    const confirmed = await f.controller.send(f.input);
    assert.equal(confirmed.conversation.inputDraft, 'New human draft');
    assert.equal(f.prompt.mock.calls.length, 1);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('keeps an uncertain failed turn in history without placing it back into the composer as new work', async () => {
    const f = fixture(); await f.controller.send(f.input);
    f.native.reject(new Error('native connection dropped after a tool may have committed'));
    await tick(); await tick();
    assert.equal(f.read().inputDraft, ''); assert.equal(f.read().messages[0].text, 'Work');
    assert.ok(f.events.some(event => event.type === 'run.end' && event.data.status === 'unknown'));
    await f.controller.send(f.input); assert.equal(f.prompt.mock.calls.length, 1);
    await f.controller.dispose();
  });

  it('does not replay an accepted message when recording the start event fails', async () => {
    const f = fixture(); f.failEvents(true);
    await assert.rejects(f.controller.send(f.input), /event storage unavailable/);
    f.failEvents(false);
    const confirmed = await f.controller.send(f.input);
    assert.equal(confirmed.conversation.messages.length, 1);
    assert.equal(f.prompt.mock.calls.length, 0);
    f.draft('A separate explicit message');
    await f.controller.send({ ...f.input, submissionId: 'new-submission', expectedRevision: f.read().revision, text: f.read().inputDraft });
    assert.equal(f.prompt.mock.calls.length, 1);
    f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
  });

  it('confirms only after pending acceptance settles and lets a definitively unaccepted input leave ACK recovery', async () => {
    for (const fail of [false, true]) {
      const f = fixture(), preparation = deferred<void>();
      f.options.prepareDocuments = async input => { await preparation.promise; if (fail) throw new Error('document preparation failed'); return input.documents; };
      const sending = f.controller.send(f.input);
      const expected = fail ? assert.rejects(sending, /document preparation failed/) : sending;
      await tick();
      let finished = false;
      const confirmation = f.controller.operate({ action: 'confirm', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId,
        submissionId: f.input.submissionId }).then(result => { finished = true; return result; });
      await tick(); assert.equal(finished, false);
      preparation.resolve(); await expected;
      const result = await confirmation;
      assert.equal(result.conversation.messages.some(message => message.messageId === f.input.submissionId), !fail);
      assert.equal(f.prompt.mock.calls.length, fail ? 0 : 1);
      assert.equal(result.conversation.inputDraft, fail ? 'Work' : '');
      f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
    }
  });

  it('returns the settled phase when reselecting a busy Agent overlaps the final history read', async () => {
    const f = fixture(), reading = deferred<void>(), resume = deferred<void>();
    await f.controller.send(f.input);
    assert.equal(f.state.phase, 'prompting');
    vi.spyOn(f.controller.host, 'retainSelection').mockImplementation(id => id === f.state.selectedAgentId);
    vi.spyOn(f.options, 'read').mockImplementationOnce(async () => {
      reading.resolve(); await resume.promise;
      return structuredClone(f.read());
    });
    const result = f.controller.operate({ action: 'select', workspaceId: f.input.workspaceId,
      conversationId: f.input.conversationId, agentId: 'codex' });
    await reading.promise;
    f.native.resolve({ stopReason: 'end_turn' });
    await f.controller['settlingTurn'];
    resume.resolve();
    assert.equal((await result).snapshot.phase, 'ready');
    assert.equal(f.prompt.mock.calls.length, 1);
    assert.equal(vi.mocked(f.controller.host.selectAgent).mock.calls.length, 0);
    await f.controller.dispose();
  });

  it('preserves the draft when the selected Agent changes during document preparation', async () => {
    const f = fixture(), preparation = deferred<void>();
    f.options.prepareDocuments = async input => { await preparation.promise; return input.documents; };
    const rejected = assert.rejects(f.controller.send(f.input), /消息尚未接受/); await tick();
    await f.controller.operate({ action: 'select', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId, agentId: 'claude' });
    preparation.resolve(); await rejected;
    assert.equal(f.prompt.mock.calls.length, 0); assert.equal(f.read().messages.length, 0); assert.equal(f.read().inputDraft, 'Work');
    await f.controller.dispose();
  });

  it('preserves an unaccepted draft while native configuration is changing, including a delayed conversation CAS', async () => {
    for (const boundary of ['before-send', 'during-cas'] as const) {
      const f = fixture(), writing = deferred<void>();
      if (boundary === 'before-send') f.state.phase = 'switching'; else f.gate(writing.promise);
      const rejected = assert.rejects(f.controller.send(f.input), boundary === 'before-send' ? /尚未就绪/ : /消息尚未接受/);
      if (boundary === 'during-cas') { await tick(); f.state.phase = 'switching'; writing.resolve(); }
      await rejected;
      assert.equal(f.read().inputDraft, 'Work'); assert.equal(f.read().messages.length, 0); assert.equal(f.prompt.mock.calls.length, 0);
      await f.controller.dispose();
    }
  });

  it('does not change native configuration after submission acceptance has reserved the next turn', async () => {
    for (const boundary of ['document-preparation', 'start-event'] as const) {
      const f = fixture(), pending = deferred<void>();
      if (boundary === 'document-preparation') f.options.prepareDocuments = async input => { await pending.promise; return input.documents; };
      else f.gateStartEvent(pending.promise);
      const configure = vi.spyOn(f.controller.host, 'configure').mockImplementation(async () => structuredClone(f.state));
      const sending = f.controller.send(f.input); await tick();
      await assert.rejects(f.controller.operate({ action: 'configure', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId,
        values: { model: 'different-model' } }), /当前任务处理结束/);
      assert.equal(configure.mock.calls.length, 0);
      pending.resolve(); await sending;
      assert.equal(f.prompt.mock.calls.length, 1); assert.equal(f.read().messages.length, 1);
      f.native.resolve({ stopReason: 'end_turn' }); await f.controller.dispose();
    }
  });

  it('rechecks authority inside the delayed conversation CAS after cancellation', async () => {
    const f = fixture(), writing = deferred<void>(); f.gate(writing.promise);
    const rejected = assert.rejects(f.controller.send(f.input), /消息尚未接受/); await tick();
    await f.controller.operate({ action: 'cancel', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId });
    writing.resolve(); await rejected;
    assert.equal(f.prompt.mock.calls.length, 0); assert.equal(f.read().messages.length, 0); assert.equal(f.read().inputDraft, 'Work');
    await f.controller.dispose();
  });

  it('records a stopped accepted message when a switch races with the durable acceptance receipt or start event', async () => {
    for (const boundary of ['accepted-update', 'start-event'] as const) {
      const f = fixture(), gate = deferred<void>();
      if (boundary === 'accepted-update') f.gateAfterUpdate(gate.promise); else f.gateStartEvent(gate.promise);
      const sending = f.controller.send(f.input); await tick();
      assert.equal(f.read().messages.length, 1);
      await f.controller.operate({ action: 'select', workspaceId: f.input.workspaceId, conversationId: f.input.conversationId, agentId: 'claude' });
      f.draft('New draft for the selected Agent');
      gate.resolve(); const result = await sending;
      assert.equal(f.prompt.mock.calls.length, 0); assert.equal(result.conversation.messages.length, 1);
      assert.equal(result.conversation.inputDraft, 'New draft for the selected Agent');
      assert.ok(f.events.some(event => event.type === 'run.end' && event.data.status === 'stopped'));
      assert.equal((await f.controller.send(f.input)).conversation.messages.length, 1);
      assert.equal(f.prompt.mock.calls.length, 0); await f.controller.dispose();
    }
  });

  it('never launches accepted work whose start-event receipt arrives after controller disposal', async () => {
    const f = fixture(), recording = deferred<void>(); f.gateStartEvent(recording.promise);
    const sending = f.controller.send(f.input); await tick();
    await f.controller.dispose(); recording.resolve(); await sending;
    assert.equal(f.prompt.mock.calls.length, 0);
    assert.ok(f.events.some(event => event.type === 'run.end' && event.data.status === 'stopped'));
    assert.equal(f.read().inputDraft, '');
  });
});
