// @vitest-environment node
import { afterEach, describe, it, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService';
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel';
import { AcpExecutionController, type AcpExecutionControllerOptions } from '../../src/main/workbench/external/acp/AcpExecutionController';
import { receiveAcpImage } from '../../src/main/workbench/external/acp/AcpImageResult';
import { pathToFileURL } from 'node:url';
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp';
import type { AcpSendInput } from '../../src/shared/workbench/acpDesktop';
import type { ConversationRecord } from '../../src/shared/workbench/conversations';
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents';
import { executionDesktopRequestSchema } from '../../src/shared/workbench/executionDesktop';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  let record = { workspaceId: 'workspace', conversationId: 'conversation', revision: 1, title: '',
    inputDraft: 'Work', inputAttachments: [], messages: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] } } as unknown as ConversationRecord;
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

describe('ordinary HTML files from a native turn', () => {
  const page = '<!doctype html><html><body><h1>窗外的雨</h1><button onclick="this.textContent=1">开始</button></body></html>';
  async function files() {
    const f = fixture(), root = await mkdtemp(path.join(os.tmpdir(), 'acp-page-'));
    onTestFinished(async () => { await f.controller.dispose(); await rm(root, { recursive: true, force: true }); });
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
});

describe('ACP submission acceptance', () => {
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
    assert.ok(f.events.some(event => event.type === 'run.end' && event.data.status === 'failed'));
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
