// @vitest-environment node
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxFocusReferences } from '../../src/renderer/glx/glxAiFocus'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readEditableTargetContent } from '../../src/core/tools/ToolTargets'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import type { CredentialEncryptionPort } from '../../src/main/workbench/providers/providerCredentials'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { disclosedExecutionSettings, type ElementChangeView, type ExecutionSendInput, type ExecutionSendResult } from '../../src/shared/workbench/executionDesktop'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { AcpSessionSegment } from '../../src/shared/workbench/acp'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import { prepareSendDocuments } from '../../src/renderer/app/prepareSendDocuments'

const roots: string[] = [], servers: Server[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture root')
    // Timing marks are persisted asynchronously after the run-end projection.
    // Windows can report ENOTEMPTY while their final rename is still in flight.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { await fs.rm(root, { recursive: true, force: true }); break }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || attempt === 4) throw error
        await new Promise<void>(resolve => setTimeout(resolve, 20))
      }
    }
  }
})

function encryption(): CredentialEncryptionPort {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]) },
    decryptString(value) { const bytes = Buffer.from(value), cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8') },
  }
}
// Every run queries collaboration peers. Provide the same local job owner even
// for single-model tests, without allowing any external child processes.
async function fixture(fetch?: typeof globalThis.fetch, withDelegation = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-execution-desktop-')); roots.push(root)
  const workspace = path.join(root, 'workspace'), filename = path.join(workspace, 'draft.md')
  await fs.mkdir(workspace); await fs.writeFile(filename, 'before provider\n')
  const documents = new DocumentHostService(path.join(root, 'journals'))
  const document = await documents.open(filename)
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: encryption() })
  const authorizeWorkspaceRoot = vi.fn(async (input: string) => ({ resolvedPath: await fs.realpath(input) }))
  const delegation = withDelegation ? new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
    runner: { run: async () => { throw new Error('No external runner is permitted in this fixture') } } }) : undefined
  const service = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents, settings, authorizeWorkspaceRoot, fetch, delegation })
  return { root, workspace, filename, documents, document, settings, authorizeWorkspaceRoot, service, delegation }
}

describe('ACP unpersisted native session history', () => {
  async function history() {
    const { service } = await fixture()
    const conversationId = 'native-history'
    const segment: AcpSessionSegment = { id: 'codex-first', agentId: 'codex', nativeSessionId: 'codex-native', startedAt: new Date().toISOString() }
    const appendRun = (runId: string) => service.events.append({ eventId: randomUUID(), conversationId, runId, taskId: runId,
      itemId: 'state', time: Date.now(), source: 'external-mcp', type: 'run.state', update: 'snapshot', data: { status: 'running' } })
    const appendSegment = (value: AcpSessionSegment) => service.events.append({ eventId: randomUUID(), conversationId, runId: value.id, taskId: value.id,
      itemId: 'native-session', time: Date.now(), source: 'external-mcp', type: 'run.state', update: 'snapshot',
      data: { output: JSON.stringify({ kind: 'acp-session-segment', ...value }) } })
    const owner = service as unknown as {
      externalRunsPrecedeAcpSession(conversationId: string, acceptedRunIds: readonly string[], recovery: AcpSessionSegment): Promise<boolean>
    }
    return { service, segment, appendRun, appendSegment,
      empty: (acceptedRunIds: string[], recovery = segment) => owner.externalRunsPrecedeAcpSession(conversationId, acceptedRunIds, recovery) }
  }

  it('allows an empty Codex history when another Agent accepted its tasks before that native session existed', async () => {
    const h = await history()
    await h.appendSegment({ ...h.segment, id: 'claude-first', agentId: 'claude', nativeSessionId: 'claude-native' })
    await h.appendRun('older-claude-task')
    await h.appendSegment(h.segment)
    expect(await h.empty(['older-claude-task'])).toBe(true)
    await h.service.shutdown()
  })

  it('rejects a task accepted in an earlier segment of the same native session', async () => {
    const h = await history()
    await h.appendSegment(h.segment)
    await h.appendRun('codex-task')
    const resumed = { ...h.segment, id: 'codex-resumed' }
    await h.appendSegment(resumed)
    expect(await h.empty(['codex-task'], resumed)).toBe(false)
    await h.service.shutdown()
  })

  it('keeps missing task events or a missing native-session boundary unknown', async () => {
    const h = await history()
    await h.appendRun('older-claude-task')
    await h.appendSegment(h.segment)
    expect(await h.empty(['older-claude-task', 'missing-task'])).toBe(false)
    expect(await h.empty(['older-claude-task'], { ...h.segment, nativeSessionId: 'missing-native' })).toBe(false)
    await h.service.shutdown()
  })
})

it('retains only live timeline consumers and closes a stale sender without releasing an active run', async () => {
  const { service } = await fixture()
  const client = { id: 'window:1', isCurrent: () => true }
  const loaded = (service.events as unknown as { loaded: Map<string, unknown> }).loaded
  await service.operate({ type: 'timeline', conversationId: 'conversation', consumerId: 'first' }, client)
  await service.operate({ type: 'timeline', conversationId: 'conversation', consumerId: 'second' }, client)
  service.events.retain('conversation', 'run:actual')
  await service.operate({ type: 'release-timeline', conversationId: 'conversation', consumerId: 'first' }, client)
  expect(loaded.has('conversation')).toBe(true)
  await service.releaseTimelineClient(client.id)
  expect(loaded.has('conversation')).toBe(true)
  await service.events.release('conversation', 'run:actual')
  expect(loaded.has('conversation')).toBe(false)
  await service.shutdown()
})
it('does not register or revive a timeline lease after its renderer generation closes', async () => {
  const { service } = await fixture()
  let current = true, entered!: () => void, resume!: () => void
  const arrived = new Promise<void>(resolve => { entered = resolve })
  const blocked = new Promise<void>(resolve => { resume = resolve })
  const snapshot = service.events.snapshot.bind(service.events)
  vi.spyOn(service.events, 'snapshot').mockImplementation(async conversationId => { entered(); await blocked; return snapshot(conversationId) })
  const client = { id: 'window:old', isCurrent: () => current }
  const result = service.operate({ type: 'timeline', conversationId: 'conversation', consumerId: 'old-view' }, client)
  const rejected = expect(result).rejects.toThrow()
  await arrived
  current = false
  await service.releaseTimelineClient(client.id)
  resume(); await rejected
  const consumers = (service.events as unknown as { consumers: Map<string, unknown> }).consumers
  const loaded = (service.events as unknown as { loaded: Map<string, unknown> }).loaded
  expect(consumers.size).toBe(0)
  expect(loaded.size).toBe(0)
  await expect(service.operate({ type: 'timeline', conversationId: 'conversation', consumerId: 'late' }, client)).rejects.toThrow()
  expect(consumers.size).toBe(0)
  await service.shutdown()
})
function reference(document: DocumentSnapshot, writable: Array<{ kind: 'document' } | { kind: 'markdown-range'; from: number; to: number }> = [{ kind: 'document' }]) {
  return { documentId: document.documentId, epoch: document.epoch, revision: document.revision, writable }
}
async function waitForRun(service: ExecutionDesktopService, runId: string): Promise<ExecutionRunRecord> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const run = await service.operate({ type: 'run', runId }) as ExecutionRunRecord | null
    if (run && ['completed', 'partial', 'failed', 'stopped', 'interrupted'].includes(run.status)) return run
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  throw new Error('run did not settle')
}
async function waitForCompletedConversation(service: ExecutionDesktopService, workspaceId: string, conversationId: string, runId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const conversation = await service.operate({ type: 'conversation', workspaceId, conversationId }) as { revision: number; messages: Array<{ role: string; runId?: string; text: string }> }
    const events = await service.operate({ type: 'events', conversationId, limit: 100 }) as { events: Array<{ type: string }> }
    if (conversation.messages.some(message => message.role === 'assistant' && message.runId === runId)
      && events.events.some(event => event.type === 'run.end')) return { conversation, events }
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  throw new Error('conversation completion was not projected')
}
function sse(res: import('node:http').ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  res.end('data: [DONE]\n\n')
}

function finalReplyResponse(model: string, text = '修改已完成'): Response {
  return new Response(`data: ${JSON.stringify({ id: 'natural-reply', model, choices: [{ index: 0,
    delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } })
}

it('workflow Main refuses an empty goal, inconsistent intent, adjustment and ACP before accepting any run', async () => {
  const transport = vi.fn(async () => { throw new Error('No model call is permitted for these refusals') })
  const f = await fixture(transport)
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
  const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
  const draft = await f.service.operate({ type: 'draft', ...identity, expectedRevision: conversation.revision,
    text: '/workflow', documents: [reference(f.document)], attachments: [] }) as ConversationRecord
  const base = { ...identity, expectedRevision: draft.revision, documents: [reference(f.document)], permission: 'workspace' as const }
  await expect(f.service.operate({ type: 'send', ...base, submissionId: randomUUID(), text: '/workflow' })).rejects.toThrow('请在 /workflow 后填写任务目标')
  await expect(f.service.operate({ type: 'send', ...base, submissionId: randomUUID(), text: '普通文字', orchestration: 'workflow' })).rejects.toThrow('Workflow 意图与原始命令不一致')
  await expect(f.service.operate({ type: 'send', ...base, submissionId: randomUUID(), text: '/workflow 新任务', mode: 'adjust' })).rejects.toThrow('请使用“加入队列”')
  const acp = vi.spyOn(f.service as unknown as { acpController(input: unknown): Promise<unknown> }, 'acpController')
  await expect(f.service.operate({ type: 'acp-send', ...base, submissionId: randomUUID(), text: '/workflow 新任务' })).rejects.toThrow('请切回果铃内置')
  expect(acp).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled()
  expect(await f.service.submissions.list()).toEqual([]); expect(await f.service.runs.list()).toEqual([])
  expect(await f.service.operate({ type: 'conversation', ...identity })).toMatchObject({ inputDraft: '/workflow', inputAttachments: [],
    frozenContextRefs: [{ documentId: f.document.documentId }], runIndex: { builtinRunIds: [] } })
  await f.service.shutdown()
})

it('workflow freezes raw text and intent through Main queue, restart, lost ACK and one original root with cancellation', async () => {
  let entered!: () => void
  const arrived = new Promise<void>(resolve => { entered = resolve })
  const requests: unknown[] = []
  const transport: typeof fetch = async (_url, options) => {
    requests.push(JSON.parse(String(options?.body))); entered()
    return new Promise<Response>((_resolve, reject) => {
      const cancel = () => reject(options?.signal?.reason ?? new Error('fixture cancelled'))
      options?.signal?.addEventListener('abort', cancel, { once: true }); if (options?.signal?.aborted) cancel()
    })
  }
  const f = await fixture(transport, true)
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
  const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
  const material = await f.service.attachments.receiveBytes({ name: 'workflow-material.txt', bytes: Buffer.from('必须保留的原附件内容'), source: { kind: 'paste' } })
  const attachments = [{ attachmentId: material.id, representationId: material.representations[0]!.id, delivery: 'source' as const, role: 'reference' as const }]
  const documents = [{ ...reference(f.document, []), referenceId: 'fixed-document', pinned: true,
    selection: [{ kind: 'markdown-range' as const, from: 0, to: 6 }] }]
  const text = '  /workflow 根据原附件和选区整理教学方案  '
  await f.service.operate({ type: 'pause-queue', ...identity })
  const input: ExecutionSendInput = { ...identity, submissionId: randomUUID(), expectedRevision: conversation.revision,
    text, documents, attachments, permission: 'read-only' }
  // No renderer flag: Main must derive the same task-level intent from the original text.
  const accepted = await f.service.operate({ type: 'send', ...input }) as ExecutionSendResult
  expect(accepted.submission).toMatchObject({ state: 'queued', text, orchestration: 'workflow', documents, attachments, permission: 'read-only' })
  const frozen = await f.service.submissions.read(input.submissionId)
  expect(frozen?.start).toMatchObject({ orchestration: 'workflow', originalInstruction: text, instruction: '根据原附件和选区整理教学方案',
    permission: 'read-only', documents: [{ documentId: f.document.documentId, writable: [], selection: documents[0].selection }],
    inputContext: { instruction: '根据原附件和选区整理教学方案', attachments } })
  const confirmed = await f.service.operate({ type: 'send', ...input }) as ExecutionSendResult
  expect(confirmed.submission.submissionId).toBe(input.submissionId)
  expect(await f.service.runs.list()).toEqual([]); expect(requests).toEqual([])
  await expect(f.service.operate({ type: 'send', ...input, text: '/workflow 偷换目标' })).rejects.toThrow()
  await f.service.shutdown()

  const restored = new ExecutionDesktopService({ directory: path.join(f.root, 'desktop'), documents: f.documents, settings: f.settings,
    authorizeWorkspaceRoot: f.authorizeWorkspaceRoot, fetch: transport, delegation: f.delegation })
  try {
    const saved = await restored.operate({ type: 'submission', ...identity, submissionId: input.submissionId })
    expect(saved).toMatchObject({ state: 'queued', orchestration: 'workflow', text, documents, attachments })
    const current = await restored.operate({ type: 'conversation', ...identity }) as ConversationRecord
    await restored.operate({ type: 'draft', ...identity, expectedRevision: current.revision, text: '下一条独立草稿', documents: [], attachments: [] })
    const started = await restored.operate({ type: 'run-queued', ...identity, submissionId: input.submissionId }) as ExecutionSendResult
    expect(started.run?.input).toMatchObject({ orchestration: 'workflow', originalInstruction: text, instruction: '根据原附件和选区整理教学方案',
      permission: 'read-only', inputContext: { attachments } })
    const modelEntered = await Promise.race([arrived.then(() => ({ entered: true })), restored.engine.wait(started.run!.runId).then(run => ({
      status: run.status, failure: run.failure, requestFailures: run.requests.map(request => request.failure) }))])
    expect(modelEntered).toEqual({ entered: true })
    const repeat = await restored.operate({ type: 'send', ...input, orchestration: 'workflow' }) as ExecutionSendResult
    expect(repeat.run?.runId).toBe(started.run!.runId)
    expect((await restored.runs.list()).filter(run => run.input.taskId === input.submissionId)).toHaveLength(1)
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0])).not.toContain(text)
    await restored.operate({ type: 'stop', runId: started.run!.runId })
    await restored.engine.wait(started.run!.runId)
    expect(await restored.runs.read(started.run!.runId)).toMatchObject({ status: 'stopped', input: { orchestration: 'workflow', originalInstruction: text,
      instruction: '根据原附件和选区整理教学方案', permission: 'read-only' } })
    expect(await restored.operate({ type: 'conversation', ...identity })).toMatchObject({ inputDraft: '下一条独立草稿',
      messages: expect.arrayContaining([expect.objectContaining({ role: 'user', text, runId: started.run!.runId })]) })
  } finally { await restored.shutdown() }
})

it.each(['supported', 'unsupported'] as const)('sends a Studio object proposal without tools or a workspace grant (tools %s)', async tools => {
  const requests: { messages: unknown[]; tools?: unknown[] }[] = []
  const f = await fixture(async (_url, options) => {
    const request = JSON.parse(String(options?.body)); requests.push(request)
    return finalReplyResponse(request.model, '{"changes":[{"id":"title","patch":{"text":"潮汐"}}]}')
  }, true)
  try {
    await configureConversation(f.settings, 'http://127.0.0.1:1/v1', tools)
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId,
      element: { kind: 'element', documentId: 'studio:' + randomUUID(), label: '设计图层' } }) as ConversationRecord
    const sent = await f.service.operate({ type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: randomUUID(), expectedRevision: conversation.revision, text: '请修改选中对象。\n{"instruction":"/workflow 改标题","items":[{"id":"title"}]}',
      documents: [], permission: 'read-only' }) as ExecutionSendResult
    const run = await f.service.engine.wait(sent.run!.runId)
    expect(run.status).toBe('completed')
    expect(run.input).toMatchObject({ permission: 'read-only', studioProposal: true })
    expect(run.input.workspaceRoot).toBeUndefined()
    expect(run.workflow).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.tools ?? []).toEqual([])
    expect(JSON.stringify(requests[0]!.messages)).toContain('/workflow 改标题')
    expect(JSON.stringify(requests[0]!.messages)).not.toContain('currentWork')
    expect(run.messages.at(-1)?.content).toContain('潮汐')
  } finally { await f.service.shutdown() }
})

it('workflow intent without an executed graph stays partial after a real Engine natural reply', async () => {
  const requests: Array<{ model: string; tools: Array<{ function: { name: string } }>; messages: unknown[] }> = []
  const transport: typeof fetch = async (_url, options) => {
    const request = JSON.parse(String(options?.body)); requests.push(request)
    return finalReplyResponse(request.model, '这是直接说明，没有建立或执行工作图。')
  }
  const f = await fixture(transport, true)
  try {
    await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
    const sent = await f.service.operate({ type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: randomUUID(), expectedRevision: conversation.revision, text: '/workflow 说明已有材料',
      documents: [], permission: 'read-only' }) as ExecutionSendResult
    expect(sent.run?.runId).toBeTruthy()
    const ended = await f.service.engine.wait(sent.run!.runId)
    expect(ended.status).toBe('partial')
    expect(ended.workflow).toBeUndefined()
    expect(executionCompletionIssues(ended)).toContainEqual(expect.objectContaining({ code: 'workflow-intent-unfulfilled' }))
    expect(ended.tools).toEqual([])
    expect(requests).toHaveLength(1)
    expect(requests[0]!.tools.map(tool => tool.function.name)).toContain(modelToolWireName('workflow'))
    expect(requests[0]!.tools.map(tool => tool.function.name)).not.toContain(modelToolWireName('delegate.agent'))
    expect(requests[0]!.model).toBe('fixture-model')
    expect(ended.input).toMatchObject({ instruction: '说明已有材料', originalInstruction: '/workflow 说明已有材料', orchestration: 'workflow', documents: [], permission: 'read-only' })
    expect((await f.service.runs.list()).map(run => run.runId)).toEqual([sent.run!.runId])
    expect((await f.service.runs.read(sent.run!.runId))?.status).toBe('partial')
  } finally { await f.service.shutdown() }
})

it('workflow executes one real read tool in the original root and completes without a worker or GLX', async () => {
  const requests: Array<{ model: string; tools: Array<{ function: { name: string } }>; messages: unknown[] }> = []
  const definition = { schemaVersion: 1, name: '只读取当前文件', nodes: [{ id: 'read-original', kind: 'tool',
    call: { name: 'file.read', input: { path: 'draft.md' } } }] }
  const transport: typeof fetch = async (_url, options) => {
    const request = JSON.parse(String(options?.body)); requests.push(request)
    if (requests.length !== 1) return finalReplyResponse(request.model, '已通过本任务工作图读取原文件。')
    const chunk = { id: 'workflow-one-tool', model: request.model, choices: [{ index: 0, delta: { role: 'assistant',
      tool_calls: [{ index: 0, id: 'workflow-start', type: 'function', function: { name: modelToolWireName('workflow'),
        arguments: JSON.stringify({ action: 'start', definition }) } }] }, finish_reason: 'tool_calls' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  const f = await fixture(transport, true)
  try {
    await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
    const sent = await f.service.operate({ type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: randomUUID(), expectedRevision: conversation.revision, text: '/workflow 读取 draft.md 并说明内容',
      documents: [], permission: 'read-only' }) as ExecutionSendResult
    expect(sent.run?.runId).toBeTruthy()
    const ended = await f.service.engine.wait(sent.run!.runId)
    expect(ended.status).toBe('completed')
    expect(ended.workflow).toMatchObject({ status: 'completed', definition, nodes: { 'read-original': {
      status: 'succeeded', runId: ended.runId, callId: expect.any(String) } } })
    const node = ended.workflow!.nodes['read-original']!
    expect(ended.tools.find(tool => tool.callId === node.callId)).toMatchObject({ origin: 'host', state: 'returned',
      call: { name: 'file.read', input: { path: 'draft.md' } }, result: { kind: 'read', data: { text: 'before provider\n' } } })
    expect(executionCompletionIssues(ended)).toEqual([])
    expect(ended.tools.some(tool => tool.call.name.startsWith('delegate.'))).toBe(false)
    expect(ended.input.documents).toEqual([])
    expect(ended.input.selection.model).toBe('fixture-model')
    expect(requests).toHaveLength(2)
    expect(requests[0]!.tools.map(tool => tool.function.name)).toContain(modelToolWireName('workflow'))
    expect(requests[0]!.tools.map(tool => tool.function.name)).not.toContain(modelToolWireName('delegate.agent'))
    expect((await f.service.runs.list()).map(run => run.runId)).toEqual([ended.runId])
    expect((await f.service.runs.read(ended.runId))?.workflow).toEqual(ended.workflow)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('before provider\n')
  } finally { await f.service.shutdown() }
})

it.each([false, true])('NI01 startNext retains accepted selection baseline through a preceding queued insertion (review=%s)', async review => {
  let releaseFirst!: () => void, firstArrived!: () => void
  const blocked = new Promise<void>(resolve => { releaseFirst = resolve })
  const arrived = new Promise<void>(resolve => { firstArrived = resolve })
  let calls = 0, queuedPreview: string | undefined
  const server = createHttpServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const refs = JSON.parse(String(payload.messages[1].content).split('：')[1]!)
    const turn = ++calls
    if (turn === 1) { firstArrived(); await blocked }
    const firstTask = turn === 1
    if (turn === 3) {
      sse(response, [{ id: 'queue-read', model: payload.model, choices: [{ index: 0, delta: { role: 'assistant',
        tool_calls: [{ index: 0, id: 'read-original', type: 'function', function: { name: modelToolWireName('file.read'),
          arguments: JSON.stringify({ target: refs[0].selection[0].target }) } }] }, finish_reason: 'tool_calls' }] }])
      return
    }
    const queueTask = turn === 4
    const write = firstTask || queueTask
    if (write) {
      if (queueTask) {
        const read = JSON.parse(payload.messages.findLast((message: { role: string }) => message.role === 'tool').content)
        queuedPreview = read.data.text
      }
      sse(response, [{ id: `queue-${turn}`, model: payload.model, choices: [{ index: 0, delta: { role: 'assistant',
        tool_calls: [{ index: 0, id: `write-${turn}`, type: 'function', function: { name: modelToolWireName('file.patch'),
          arguments: JSON.stringify({ target: refs[0].writable[0]?.target ?? refs[0].selection[0].target, oldText: firstTask ? 'before' : 'provider', newText: firstTask ? '123 before' : 'DONE' }) } }] }, finish_reason: 'tool_calls' }] }])
    } else sse(response, [{ id: `done-${turn}`, model: payload.model, choices: [{ index: 0,
      delta: { role: 'assistant', content: '完成' }, finish_reason: 'stop' }] }])
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('server address')
  const h = await fixture(fetch)
  await configureConversation(h.settings, `http://127.0.0.1:${address.port}/v1`)
  const initialSettings = await h.settings.read(), connectionId = initialSettings.profile.roles.conversation!.connectionId
  await h.settings.saveProfile({ expectedRevision: initialSettings.profile.revision, roles: initialSettings.profile.roles,
    speech: { connectionId, model: 'gpt-4o-mini-tts', voice: 'coral', format: 'mp3' } })
  const grants = vi.spyOn(h.documents.tools, 'beginRun')
  const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
  const current = await h.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const first = await h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: current.conversationId,
    expectedRevision: current.revision, submissionId: '43333333-3333-4333-8333-111111111111', text: '插入前缀',
    documents: [reference(h.document, [{ kind: 'markdown-range', from: 0, to: 6 }])] }) as { run: ExecutionRunRecord }
  await arrived
  const latest = await h.service.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId: current.conversationId }) as { revision: number }
  const original = { kind: 'markdown-range' as const, from: 7, to: 15 }
  await h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: current.conversationId,
    expectedRevision: latest.revision, submissionId: '43333333-3333-4333-8333-222222222222', text: review ? '只替换原选区，等我确认再改。' : '只替换原选区',
    // Main freezes the explicit grant. Review wording alone does not change it.
    ...(review && { permission: 'read-only' }),
    documents: [{ ...reference(h.document, [original]), selection: [original] }], mode: 'queue' }) as { submission: { start: ExecutionRunRecord['input'] } }
  const queued = await h.service.submissions.read('43333333-3333-4333-8333-222222222222')
  expect(queued!.start.documents[0]).toMatchObject({ epoch: h.document.epoch, revision: h.document.revision })
  expect(queued!.start.speechSelection).toMatchObject({ selection: { model: 'gpt-4o-mini-tts' }, connection: { id: connectionId, revision: 1 } })
  const currentSettings = await h.settings.read(), oldConnection = currentSettings.connections.find(value => value.connection.id === connectionId)!.connection
  await h.settings.saveConnection({ id: connectionId, expectedRevision: oldConnection.revision, apiKey: 'fixture-secret-new', connection: {
    provider: oldConnection.provider, protocol: oldConnection.protocol, baseURL: oldConnection.baseURL, accountId: oldConnection.accountId,
    authKind: oldConnection.auth.kind, billing: oldConnection.billing, capabilities: oldConnection.capabilities,
  } })
  await h.settings.saveProfile({ expectedRevision: currentSettings.profile.revision, roles: currentSettings.profile.roles,
    speech: { connectionId, model: 'gpt-4o-mini-tts-2025-03-20', voice: 'nova', format: 'wav' } })
  releaseFirst()
  expect((await waitForRun(h.service, first.run.runId)).status).toBe('completed')
  let next: { runId?: string; state: string } | undefined
  for (let attempt = 0; attempt < 100; attempt++) {
    next = await h.service.submissions.read('43333333-3333-4333-8333-222222222222') ?? undefined
    if (next?.runId || next?.state === 'failed') break
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  expect(next?.state).toBe('accepted')
  const queuedRun = await waitForRun(h.service, next!.runId!)
  expect(queuedRun.status).toBe('completed')
  expect(queuedRun.input.speechSelection).toEqual(queued!.start.speechSelection)
  expect(grants.mock.calls.find(([grant]) => grant.runId === queuedRun.runId)?.[0].speechSelection).toEqual(queued!.start.speechSelection)
  expect((await h.settings.read()).connections.find(value => value.connection.id === connectionId)?.connection.revision).toBe(2)
  expect(queuedPreview).toBe('provider')
  expect((await h.documents.internalAPI.read(h.document.documentId)).model).toMatchObject({ source: review ? '123 before provider\n' : '123 before DONE\n' })
  if (review) expect(queuedRun.input).toMatchObject({ permission: 'read-only', documents: [{ writable: [] }] })
})
async function configureConversation(settings: ExecutionSettingsStore, baseURL: string, tools: 'supported' | 'unsupported' = 'supported') {
  const saved = await settings.saveConnection({ apiKey: 'fixture-secret', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL, accountId: 'fixture-account', authKind: 'api-key', billing: { kind: 'unknown' },
    capabilities: { tools, vision: 'unknown', stream: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ expectedRevision: 0, roles: {
    conversation: { connectionId: saved.connection.id, model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null,
  } })
}

describe('G20 execution desktop integration', () => {
  it('keeps an already saved file visible and settles the undispatched preparation when stopped during target binding', async () => {
    const names = ['甲组.md', '乙组.md']
    const fetch = vi.fn(async () => {
      const delta = { role: 'assistant', tool_calls: names.map((name, index) => ({
        index, type: 'function', id: 'write-' + index, function: { name: modelToolWireName('file.write'),
          arguments: JSON.stringify({ mode: 'create', kind: 'markdown', name, content: '观察记录' }) },
      })) }
      const chunk = { id: 'pair', model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    })
    const { service, documents, document, workspace, settings } = await fixture(fetch)
    try {
      await configureConversation(settings, 'http://127.0.0.1:1/v1')
      const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
      const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
      const bind = documents.tools.completeOpenedDocument.bind(documents.tools)
      let stopping: Promise<ExecutionRunRecord | null> | undefined
      vi.spyOn(documents.tools, 'completeOpenedDocument').mockImplementationOnce((...args) => {
        const pending = bind(...args)
        stopping = service.engine.stop(args[0])
        return pending
      })
      const sent = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(),
        permission: 'workspace', expectedRevision: revision, text: '新建甲乙两组的观察记录。', documents: [reference(document)] }) as ExecutionSendResult
      const run = await service.engine.wait(sent.run!.runId)
      await stopping
      expect(run.status).toBe('stopped')
      expect(fetch).toHaveBeenCalledOnce()
      const first = path.join(workspace, names[0]!)
      expect(await fs.readFile(first, 'utf8')).toBe('观察记录')
      await expect(fs.stat(path.join(workspace, names[1]!))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(run.tools[0]?.result).toMatchObject({ kind: 'read', data: { saved: true, path: first } })
      const { items } = await service.events.snapshot(conversationId)
      expect(items.filter(item => item.type === 'tool').map(item => item.data)).toMatchObject([
        { documentName: names[0], saveStatus: 'saved' }, { status: 'not-started' },
      ])
    } finally { await service.shutdown() }
  })

  it('uses the chosen conversation model for image input when vision is unconfigured and capability is unknown', async () => {
    const requests: Array<{ url: string; model: string; content: unknown }> = []
    const server = createHttpServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; messages: Array<{ role: string; content: unknown }> }
      // Host working notes may follow the user message. Select its exact multimodal turn.
      const turn = payload.messages.find(message => message.role === 'user' && Array.isArray(message.content)
        && message.content.some(part => part.type === 'text' && part.text === '这张图是什么？'))
      requests.push({ url: request.url ?? '', model: payload.model, content: turn?.content })
      sse(response, [{ id: 'image-answer', object: 'chat.completion.chunk', model: payload.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '看到了图片' }, finish_reason: 'stop' }] }])
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('server address')
    const { workspace, settings, service } = await fixture(fetch)
    await configureConversation(settings, `http://127.0.0.1:${address.port}/v1`)
    const space = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const conversation = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
    const pictureBytes = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#123456' } }).png().toBuffer()
    const picture = await service.attachments.receiveBytes({ name: 'picture.png', bytes: pictureBytes, source: { kind: 'paste' } })
    const sent = await service.operate({ type: 'send', workspaceId: space.workspace.workspaceId,
      conversationId: conversation.conversationId, submissionId: '43333333-3333-4333-8333-444444444444',
      expectedRevision: conversation.revision, text: '这张图是什么？', documents: [],
      attachments: [{ attachmentId: picture.id, representationId: 'original-image', role: 'reference' }] }) as { run: ExecutionRunRecord }
    expect(sent).toMatchObject({ run: { runId: expect.any(String) } })
    const run = await waitForRun(service, sent.run.runId)
    expect(run.status).toBe('completed')
    await waitForCompletedConversation(service, space.workspace.workspaceId, conversation.conversationId, sent.run.runId)
    expect(run.initialPayload?.selectionSource).toMatchObject({ role: 'conversation' })
    expect(run.input.selection.connection.capabilities.vision).toBe('unknown')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ url: '/v1/chat/completions', model: 'fixture-model' })
    expect(requests[0]?.content).toContainEqual(expect.objectContaining({
      type: 'image_url', image_url: expect.objectContaining({ url: 'data:image/png;base64,' + pictureBytes.toString('base64') }),
    }))

    const selected = (await settings.read()).profile.roles
    const original = await settings.read()
    const connection = original.connections.find(item => item.connection.id === selected.conversation?.connectionId)?.connection
    if (!connection) throw new Error('Missing connection')
    await settings.saveConnection({ id: connection.id, expectedRevision: connection.revision, apiKey: 'fixture-secret',
      connection: { provider: connection.provider, protocol: connection.protocol, baseURL: connection.baseURL,
        accountId: connection.accountId, authKind: 'api-key', billing: connection.billing,
        capabilities: { ...connection.capabilities, vision: 'unsupported' } } })
    const next = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
    await expect(service.operate({ type: 'send', workspaceId: space.workspace.workspaceId,
      conversationId: next.conversationId, submissionId: '43333333-3333-4333-8333-555555555555',
      expectedRevision: next.revision, text: '这张图是什么？', documents: [],
      attachments: [{ attachmentId: picture.id, representationId: 'original-image', role: 'reference' }] }))
      .rejects.toThrow('已确认不支持图片输入')
    expect(requests).toHaveLength(1)
  })
  it('keeps a file conversation home as organization without implicitly referencing its file', async () => {
    const server = createHttpServer(async (_request, response) => {
      for await (const _chunk of _request) { /* consume the deterministic local request */ }
      sse(response, [
        { id: 'home-answer', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '已看到文件' }, finish_reason: null }] },
        { id: 'home-answer', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ])
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('server address')
    const { workspace, filename, documents, settings, service } = await fixture(fetch)
    await configureConversation(settings, `http://127.0.0.1:${address.port}/v1`)
    const space = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const created = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId,
      home: { kind: 'file', path: path.basename(filename) } }) as { conversationId: string; revision: number; home: { path: string } }
    expect(created.home.path).toBe('draft.md')
    const other = path.join(workspace, 'other.md')
    await fs.writeFile(other, 'other file\n')
    await documents.internalAPI.open(other) // The user has not explicitly referenced either file.
    const sent = await service.operate({ type: 'send', workspaceId: space.workspace.workspaceId,
      conversationId: created.conversationId, submissionId: '43333333-3333-4333-8333-333333333333',
      expectedRevision: created.revision, text: '这份文件说了什么？', documents: [], permission: 'read-only' }) as { run: ExecutionRunRecord; submission: { documents: Array<{ documentId: string; writable: unknown[] }> } }
    const run = await waitForRun(service, sent.run.runId)
    expect(run.input.documents).toEqual([])
    await waitForCompletedConversation(service, space.workspace.workspaceId, created.conversationId, sent.run.runId)
    // The conversation retains its organizational metadata. New runs start at
    // the workspace root without acquiring a file grant or a home directory.
    expect(await service.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId: created.conversationId }))
      .toMatchObject({ home: { kind: 'file', path: 'draft.md' }, workspaceId: space.workspace.workspaceId })
    expect(run.input.workspaceRoot).toBe(await fs.realpath(workspace))
    expect(run.input.conversationHome).toBeUndefined()
    expect(run.input.conversationHomeRoot).toBeUndefined()
    expect(run.input.boundReadPaths).toEqual([])
    expect(sent.submission.documents).toEqual([])
    await expect(service.operate({ type: 'set-conversation-home', workspaceId: space.workspace.workspaceId,
      conversationId: created.conversationId, home: { kind: 'file', path: 'other.md' } })).rejects.toThrow()
  })

  it('keeps authorized workspace identity and conversation drafts orthogonal, including a revision-zero document ref and missing-role send failure', async () => {
    const { workspace, document, authorizeWorkspaceRoot, service } = await fixture()
    const first = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string }; conversations: unknown[] }
    const second = await service.operate({ type: 'workspace', root: workspace }) as typeof first
    expect(first.workspace.workspaceId).toBe(second.workspace.workspaceId)
    expect(second.conversations).toEqual([])
    expect(authorizeWorkspaceRoot).toHaveBeenCalledTimes(2)
    const conversation = await service.operate({ type: 'create-conversation', workspaceId: first.workspace.workspaceId, title: '独立会话' }) as { conversationId: string; revision: number }
    expect(document.revision).toBe(0)
    const drafted = await service.operate({ type: 'draft', workspaceId: first.workspace.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, text: '保留的输入', documents: [reference(document)] }) as { revision: number; inputDraft: string; frozenContextRefs: Array<{ revision: number }> }
    expect(drafted).toMatchObject({ inputDraft: '保留的输入', frozenContextRefs: [{ revision: 0 }] })
    await expect(service.operate({ type: 'draft', workspaceId: first.workspace.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, text: '过期输入', documents: [reference(document)] })).rejects.toThrow('本条消息的草稿已在另一处更新')
    await expect(service.operate({ type: 'send', workspaceId: first.workspace.workspaceId, conversationId: conversation.conversationId,
      submissionId: '41111111-1111-4111-8111-111111111111', expectedRevision: drafted.revision, text: '不能发送', documents: [reference(document)] })).rejects.toThrow('尚未配置可用的对话与规划模型')
    expect(await service.operate({ type: 'conversation', workspaceId: first.workspace.workspaceId, conversationId: conversation.conversationId }))
      .toMatchObject({ inputDraft: '保留的输入', frozenContextRefs: [{ documentId: document.documentId, revision: 0 }] })
  })

  it('resumes whole pinned sources after restart without replacing unsaved work or extending selected ranges', async () => {
    const f = await fixture()
    const { workspace } = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
    const chat = { workspaceId: workspace.workspaceId, conversationId: conversation.conversationId }
    const open = async (name: string) => {
      const file = path.join(f.workspace, name)
      await fs.writeFile(file, '磁盘内容')
      return f.documents.open(file)
    }
    const notes = await open('值班条.txt'), selected = await open('选区.md'), closed = await open('关闭.md')
    const moved = await open('原位置.md'), page = await open('页面.html')
    const quotedPage = { ...reference(page, []), htmlFocus: { page: { index: 1, count: 3, title: '路线', text: '下一站' } } }
    const refs = [reference(f.document), reference(notes, []), quotedPage, {
      ...reference(selected, []), selection: [{ kind: 'markdown-range', from: 0, to: 2 }],
    }, reference(closed), reference(moved)].map(ref => ({ ...ref, pinned: true }))
    await f.service.operate({ type: 'draft', ...chat, expectedRevision: conversation.revision, text: '继续写课件', documents: refs })
    await f.documents.internalAPI.dispatch({ documentId: notes.documentId, epoch: notes.epoch, baseRevision: notes.revision,
      actor: 'human', operationId: 'hand-edit', mutation: { type: 'command', command: { type: 'markdown.replace', source: '未保存的新内容' } } })
    await f.documents.operate({ type: 'close', documentId: closed.documentId })
    await f.documents.saveToPath(moved.documentId, path.join(f.workspace, '改动后另存.md'))
    await f.service.shutdown()
    const documents = new DocumentHostService(path.join(f.root, 'journals'))
    const cold = new ExecutionDesktopService({ directory: path.join(f.root, 'desktop'), documents, settings: f.settings,
      authorizeWorkspaceRoot: f.authorizeWorkspaceRoot, delegation: f.delegation })
    try {
      await cold.operate({ type: 'workspace', root: f.workspace })
      const restored = await cold.operate({ type: 'prepare-documents', ...chat, documents: refs, restorePins: true }) as ExecutionSendInput['documents']
      expect(restored[0].epoch).not.toBe(f.document.epoch)
      expect(restored[1]).toMatchObject({ documentId: notes.documentId, writable: [], revision: 1 })
      expect(await documents.internalAPI.read(notes.documentId)).toMatchObject({ dirty: true, model: { source: '未保存的新内容' } })
      expect(await fs.readFile(path.join(f.workspace, '值班条.txt'), 'utf8')).toBe('磁盘内容')
      expect(restored[2]).toMatchObject({ documentId: page.documentId, writable: [], htmlFocus: quotedPage.htmlFocus })
      expect(restored[2].epoch).not.toBe(page.epoch)
      expect(restored.slice(3)).toEqual(refs.slice(3))
      expect(documents.registry.has(selected.documentId)).toBe(false)
      expect(documents.registry.has(closed.documentId)).toBe(false)
      expect(documents.registry.has(moved.documentId)).toBe(false)
      const pins = restored.slice(0, 3)
      expect(await prepareSendDocuments(pins, { read: id => documents.internalAPI.read(id), drainDocuments: async () => true })).toBe(true)
      expect(await cold.operate({ type: 'prepare-documents', ...chat, documents: pins })).toEqual(pins)
    } finally {
      await cold.shutdown()
      await closeTestDocuments(documents)
    }
  })

  it('rejects a closed frozen document with a specific error and preserves its unsent draft', async () => {
    const { workspace, documents, document, service } = await fixture()
    const space = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const conversation = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
    const frozen = reference(document)
    const drafted = await service.operate({ type: 'draft', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, text: '关闭文件后保留的草稿', documents: [frozen] }) as { revision: number }
    await documents.registry.close(document.documentId)
    await expect(service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
      submissionId: '42222222-2222-4222-8222-222222222222', expectedRevision: drafted.revision,
      text: '关闭文件后保留的草稿', documents: [frozen] })).rejects.toThrow('目标文档已关闭或重新打开')
    expect(await service.submissions.list()).toHaveLength(0)
    expect(await service.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }))
      .toMatchObject({ inputDraft: '关闭文件后保留的草稿', frozenContextRefs: [{ documentId: document.documentId }] })
  })

  it('runs a real HTTP provider tool continuation into an unsaved Markdown session and deletes only its conversation', async () => {
    let requests = 0, firstTarget = '', firstToolWireName = ''
    let firstToolReceipt: unknown
    const server = createHttpServer(async (request, response) => {
      expect(request.method).toBe('POST'); expect(request.url).toBe('/v1/chat/completions'); expect(request.headers.authorization).toBe('Bearer fixture-secret')
      let body = ''
      for await (const chunk of request) body += chunk
      const payload = JSON.parse(body) as { messages: Array<{ role: string; content?: string; tool_call_id?: string }>; tools: Array<{ function: { name: string; description: string } }> }
      requests += 1
      if (requests === 1) {
        const fixed = payload.messages.find(message => message.role === 'system' && message.content?.startsWith('本次固定文档与权限'))!.content!
        const references = JSON.parse(fixed.slice(fixed.indexOf('：') + 1)) as Array<{ writable: Array<{ target: string }> }>
        firstTarget = references[0]!.writable[0]!.target
        firstToolWireName = payload.tools.find(tool => tool.function.name === modelToolWireName('file.patch'))!.function.name
        sse(response, [
          { id: 'fixture-response-1', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-call-1', type: 'function', function: { name: firstToolWireName, arguments: JSON.stringify({ target: firstTarget, oldText: 'before provider\n', newText: 'after provider\n' }) } }] }, finish_reason: null }] },
          { id: 'fixture-response-1', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        ])
      } else {
        const toolMessage = payload.messages.find(message => message.role === 'tool' && message.tool_call_id === 'fixture-call-1')
        expect(toolMessage).toBeDefined()
        firstToolReceipt = JSON.parse(toolMessage!.content!)
        sse(response, [
          { id: 'fixture-response-2', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '修改已完成' }, finish_reason: null }] },
          { id: 'fixture-response-2', object: 'chat.completion.chunk', model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ])
      }
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('server address')
    const { root, workspace, filename, documents, document, settings, service } = await fixture(fetch)
    await configureConversation(settings, `http://127.0.0.1:${address.port}/v1`)
    const opened = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const conversation = await service.operate({ type: 'create-conversation', workspaceId: opened.workspace.workspaceId }) as { conversationId: string; revision: number }
    const input = await service.operate({ type: 'draft', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, text: '请替换全文', documents: [reference(document)] }) as { revision: number }
    const sent = await service.operate({ type: 'send', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId,
      submissionId: '42222222-2222-4222-8222-222222222222', expectedRevision: input.revision, text: '请替换全文', documents: [reference(document, [{ kind: 'markdown-range', from: 0, to: 'before provider\n'.length }])] }) as { run: ExecutionRunRecord; conversation: { revision: number; inputDraft: string; runIndex: { builtinRunIds: string[] } } }
    expect(sent.conversation).toMatchObject({ inputDraft: '', runIndex: { builtinRunIds: [sent.run.runId] } })
    const run = await waitForRun(service, sent.run.runId)
    expect(run.status).toBe('completed'); expect(requests).toBe(2); expect(firstTarget).toMatch(/^t/); expect(firstToolWireName).toBe(modelToolWireName('file.patch'))
    expect(firstToolReceipt).toMatchObject({ kind: 'document-operation', result: { status: 'applied', revision: 1 } })
    expect((await fs.readdir(root, { recursive: true })).filter(entry => path.basename(entry) === 'candidate.json')).toEqual([])
    expect(await documents.internalAPI.read(document.documentId)).toMatchObject({ dirty: true, revision: 1, model: { source: 'after provider\n' } })
    expect(await fs.readFile(filename, 'utf8')).toBe('before provider\n')
    const completed = await waitForCompletedConversation(service, opened.workspace.workspaceId, conversation.conversationId, sent.run.runId)
    expect(completed.conversation.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'assistant', text: '修改已完成', runId: sent.run.runId })]))
    expect(completed.events.events.map(event => event.type)).toEqual(expect.arrayContaining(['document.commit', 'run.end']))
    // S07-T05: reopening history is a read-only projection, even when it contains a
    // successful tool call and a committed document edit.
    const beforeReplay = await documents.internalAPI.read(document.documentId)
    const beforeTimeline = await service.operate({ type: 'timeline', conversationId: conversation.conversationId })
    const forbiddenFetch = vi.fn(async () => { throw new Error('历史回放不应请求模型') })
    const execute = vi.spyOn(documents.tools, 'execute')
    const reopened = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents, settings,
      authorizeWorkspaceRoot: async input => ({ resolvedPath: await fs.realpath(input) }), fetch: forbiddenFetch })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await reopened.operate({ type: 'conversation', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId }))
        .toEqual(completed.conversation)
      expect(await reopened.operate({ type: 'timeline', conversationId: conversation.conversationId })).toEqual(beforeTimeline)
      expect((await reopened.operate({ type: 'events', conversationId: conversation.conversationId, limit: 100 }) as { events: unknown[] }).events)
        .toEqual(completed.events.events)
    }
    expect(await documents.internalAPI.read(document.documentId)).toEqual(beforeReplay)
    expect(execute).not.toHaveBeenCalled()
    expect(forbiddenFetch).not.toHaveBeenCalled()
    expect(requests).toBe(2)
    const nextDraft = await service.operate({ type: 'draft', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: completed.conversation.revision, text: '下一条未发送输入', documents: [] }) as { revision: number; inputDraft: string }
    expect(nextDraft.inputDraft).toBe('下一条未发送输入')
    const stop = vi.spyOn(service.engine, 'stop')
    await service.operate({ type: 'delete-conversation', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId, expectedRevision: nextDraft.revision })
    expect(stop).toHaveBeenCalledWith(sent.run.runId)
    expect(await service.operate({ type: 'conversation', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId })).toBeNull()
    expect(await documents.internalAPI.read(document.documentId)).toMatchObject({ model: { source: 'after provider\n' } })
    expect(await fs.readFile(filename, 'utf8')).toBe('before provider\n')
    const afterDelete = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents, settings,
      authorizeWorkspaceRoot: async input => ({ resolvedPath: await fs.realpath(input) }), fetch: forbiddenFetch })
    expect(await afterDelete.operate({ type: 'conversation', workspaceId: opened.workspace.workspaceId, conversationId: conversation.conversationId })).toBeNull()
    expect(await afterDelete.submissions.read(sent.run.input.taskId)).toMatchObject({ state: 'accepted', runId: sent.run.runId, failure: { code: 'conversation-deleted' } })
    expect((await afterDelete.engine.read(sent.run.runId))?.status).toBe('completed')
    expect(await afterDelete.writableTasksForDocument(document.documentId)).toEqual({ runIds: [], submissionIds: [] })
    expect(forbiddenFetch).not.toHaveBeenCalled()
    expect(await documents.internalAPI.read(document.documentId)).toMatchObject({ dirty: true, model: { source: 'after provider\n' } })
  })
})


it('M25 retries a failed initialization on the next explicit operation; document close queries never initialize history', async () => {
  const { service, workspace, document } = await fixture()
  const recover = vi.spyOn(service.engine, 'recover')
  expect(await service.writableTasksForDocument(document.documentId)).toEqual({ runIds: [], submissionIds: [] })
  expect(recover).not.toHaveBeenCalled()
  vi.spyOn(service.runs, 'list').mockRejectedValueOnce(new Error('temporary read failure'))
  await expect(service.operate({ type: 'workspace', root: workspace })).rejects.toThrow()
  const result = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { rootPath: string } }
  expect(result.workspace.rootPath).toBe(await fs.realpath(workspace))
  expect(recover).toHaveBeenCalledTimes(1)
})

it('closes clean documents without reading historical runs or waiting for unrelated background recovery', async () => {
  const { service, workspace, document } = await fixture()
  let finishRecovery!: () => void
  const pendingRecovery = new Promise<void>(resolve => { finishRecovery = resolve })
  const recover = vi.spyOn(service.engine, 'recover').mockImplementation(async () => { await pendingRecovery; return [] })
  try {
    await service.operate({ type: 'workspace', root: workspace })
    expect(recover).toHaveBeenCalledTimes(1)
    const listRuns = vi.spyOn(service.runs, 'list')
    expect(await service.writableTasksForDocument(document.documentId)).toEqual({ runIds: [], submissionIds: [] })
    expect(await service.stopTasksForDocuments([document.documentId, 'another-open-document'])).toEqual({ runIds: [], submissionIds: [] })
    expect(listRuns).not.toHaveBeenCalled()
  } finally {
    finishRecovery()
    await service.shutdown()
  }
})

it('retires queued references as soon as their conversation is deleted, without dispatch or restart', async () => {
  const fetcher = vi.fn(async () => { throw new Error('Deleted work must not be sent') })
  const { workspace, service, settings, documents, document } = await fixture(fetcher)
  try {
    await configureConversation(settings, 'http://127.0.0.1:1/v1')
    const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
    const identity = { workspaceId, conversationId }, submissionId = randomUUID()
    await service.operate({ type: 'pause-queue', ...identity })
    const sent = await service.operate({ type: 'send', ...identity, submissionId, expectedRevision: revision,
      text: '稍后修改原稿', documents: [reference(document)] }) as ExecutionSendResult
    expect(sent.submission.state).toBe('queued')
    documents.detachTab(document.documentId)
    await expect(service.operate({ type: 'delete-conversation', ...identity, expectedRevision: revision })).rejects.toThrow()
    expect((await service.submissions.read(submissionId))?.state).toBe('queued')
    expect(service.hasDocumentTaskReferences(document.documentId)).toBe(true)
    await service.operate({ type: 'delete-conversation', ...identity, expectedRevision: sent.conversation.revision })
    expect(service.hasDocumentTaskReferences(document.documentId)).toBe(false)
    expect(await service.submissions.read(submissionId)).toMatchObject({ state: 'cancelled', failure: { code: 'conversation-deleted' } })
    expect(await service.submissions.pausedReason(conversationId)).toBeUndefined()
    await expect.poll(() => documents.registry.has(document.documentId)).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  } finally { await service.shutdown() }
})

it.each(['accepted', 'starting'] as const)('M25 retires an orphan active submission (%s) without resurrecting its conversation or replaying its unknown request', async state => {
  const forbiddenFetch = vi.fn(async () => { throw new Error('No model call during recovery') })
  const { root, workspace, filename, documents, document, settings, service } = await fixture(forbiddenFetch)
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  const space = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const now = Date.now(), taskId = 'orphan-active-submission', runId = 'orphan-active-run', conversationId = 'deleted-conversation'
  const input = { conversationId, taskId, instruction: '保留未知请求', selection: await settings.snapshot('conversation'),
    documents: [{ documentId: document.documentId, writable: [{ kind: 'document' as const }] }] }
  await service.runs.save({ schemaVersion: 1, runId, version: 1, input,
    status: 'running', createdAt: now, updatedAt: now, messages: [], initialMessageCount: 0,
    requests: [{ requestId: 'dispatched-before-interruption', state: 'sending' }], tools: [] })
  await service.submissions.create({ schemaVersion: 1, submissionId: taskId, workspaceId: space.workspace.workspaceId, conversationId,
    state, mode: 'queue', text: input.instruction, documents: [reference(document)], attachments: [], attachmentIds: [],
    model: { provider: 'fixture', model: 'fixture-model', accountId: 'fixture-account', billing: 'unknown' },
    createdAt: now, updatedAt: now, digest: 'fixture-orphan-active', start: input, ...(state === 'accepted' ? { runId } : {}) })
  const afterCrash = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents: new DocumentHostService(path.join(root, 'journals')),
    settings, authorizeWorkspaceRoot: async selected => ({ resolvedPath: selected }), fetch: forbiddenFetch })
  await afterCrash.operate({ type: 'workspace', root: workspace })
  expect(await afterCrash.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId })).toBeNull()
  expect(await afterCrash.engine.read(runId)).toMatchObject({ status: 'interrupted',
    requests: [{ state: 'failed', failure: { outcome: 'unknown', code: 'interrupted-request' } }] })
  expect(await afterCrash.submissions.read(taskId)).toMatchObject({ state: 'accepted', runId, failure: { code: 'conversation-deleted' } })
  expect(await afterCrash.writableTasksForDocument(document.documentId)).toEqual({ runIds: [], submissionIds: [] })
  expect(forbiddenFetch).not.toHaveBeenCalled()
  expect(await fs.readFile(filename, 'utf8')).toBe('before provider\n')
  expect((await documents.internalAPI.read(document.documentId)).dirty).toBe(false)
})

it('M25 stops the live writer of a dynamically attached document and blocks attachment across its closing barrier', async () => {
  const pendingFetch = vi.fn((_request: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
  }))
  const { service, workspace, documents, document, settings } = await fixture(pendingFetch, true)
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  const space = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const conversation = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const sent = await service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
    submissionId: '43333333-3333-4333-8333-666666666666', expectedRevision: conversation.revision, text: '等待测试', documents: [] }) as { run: ExecutionRunRecord }
  await vi.waitFor(() => expect(pendingFetch).toHaveBeenCalledTimes(1))
  await documents.tools.withWriteTaskBarrier([document.documentId], async () => {
    await expect(documents.tools.attachRunDocument(sent.run.runId, document.documentId, true)).rejects.toThrow('正在关闭')
  })
  await documents.tools.attachRunDocument(sent.run.runId, document.documentId, true)
  expect(await service.writableTasksForDocument(document.documentId)).toEqual({ runIds: [sent.run.runId], submissionIds: [] })
  expect(await service.stopTasksForDocument(document.documentId)).toEqual({ runIds: [sent.run.runId], submissionIds: [] })
  expect(await service.engine.read(sent.run.runId)).toMatchObject({ status: 'stopped' })
  await expect(documents.tools.issueTarget(sent.run.runId, document.documentId, { kind: 'document' })).rejects.toThrow('已停止')
})

it('revokes a preparing writer before document close and prevents its first model request', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { service, documents, document, settings } = await fixture(fetch, true)
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  let releasePreparation!: () => void
  const hold = new Promise<void>(resolve => { releasePreparation = resolve })
  let reportRun!: (runId: string) => void
  const prepared = new Promise<string>(resolve => { reportRun = resolve })
  const starting = service.engine.start({ conversationId: 'preparing-close', taskId: 'preparing-close',
    instruction: '编辑测试', selection: await settings.snapshot('conversation'), documents: [reference(document)] },
  undefined, async run => { reportRun(run.runId); await hold })
  const rejected = expect(starting).rejects.toThrow('准备期间已停止')
  try {
    const runId = await prepared
    expect(await service.writableTasksForDocument(document.documentId)).toEqual({ runIds: [runId], submissionIds: [] })
    const stopping = documents.tools.withWriteTaskBarrier([document.documentId], () => service.stopTasksForDocument(document.documentId))
    await vi.waitFor(() => expect(documents.tools.writableRunIdsForDocument(document.documentId)).toEqual([]))
    releasePreparation()
    await rejected
    expect(await stopping).toEqual({ runIds: [runId], submissionIds: [] })
    expect(await service.engine.read(runId)).toMatchObject({ status: 'stopped', requests: [] })
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    releasePreparation()
    await service.shutdown()
  }
})


it.each(['pdf', 'pptx', 'png'])('keeps a material-home conversation from implicitly reading or opening %s', async extension => {
  const requests: unknown[] = []
  const fetcher: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return new Response(`data: ${JSON.stringify({ id: 'material-home', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '材料目录可用' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  const f = await fixture(fetcher)
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const bytes = extension === 'png' ? await sharp({ create: { width: 2, height: 2, channels: 4, background: '#168844' } }).png().toBuffer()
    : extension === 'pdf' ? Buffer.from('%PDF-1.7 source registration fixture, not a parsing test')
      : Buffer.from([80, 75, 3, 4, 1, 2, 3, 4])
  const file = path.join(f.workspace, `source.${extension}`)
  await fs.writeFile(file, bytes)
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const current = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId,
    home: { kind: 'file', path: path.basename(file) } }) as { conversationId: string; revision: number }
  const identity = { workspaceId: space.workspace.workspaceId, conversationId: current.conversationId }
  expect(await f.service.operate({ type: 'prepare-documents', ...identity, documents: [] })).toEqual([])
  const sent = await f.service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: current.revision,
    text: '先列出材料目录', documents: [], permission: 'read-only' }) as { run: ExecutionRunRecord }
  const run = await f.service.engine.wait(sent.run.runId)
  expect(run.status).toBe('completed')
  expect(run.input.documents).toEqual([])
  expect(run.initialPayload?.explicitAttachments).toHaveLength(0)
  expect(run.initialPayload?.totals.imageBytes).toBe(0)
  expect(JSON.stringify(requests)).not.toContain(path.basename(file))
  expect(JSON.stringify(requests)).not.toContain(bytes.toString('base64'))
  expect(f.documents.registry.list()).toHaveLength(1) // Only the existing draft.md session.
  await waitForCompletedConversation(f.service, identity.workspaceId, identity.conversationId, run.runId)
})


it('keeps direct submissions tool-free and rejects a late change to the disclosed visual fallback', async () => {
  const { service, settings, workspace } = await fixture(async () => { throw new Error('Unexpected model request') })
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  const { profile } = await settings.read()
  const vision = { connectionId: profile.roles.conversation!.connectionId, model: 'original-vision' }
  await settings.saveProfile({ roles: { ...profile.roles, vision } })
  const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  const identity = { workspaceId, conversationId }
  await service.operate({ type: 'pause-queue', ...identity })
  const input = { type: 'send', ...identity, documents: [], disclosedSettings: disclosedExecutionSettings(await settings.read()) }
  const snapshot = settings.snapshot.bind(settings)
  vi.spyOn(settings, 'snapshot').mockImplementation(async role => {
    if (role === 'vision') await settings.saveProfile({ roles: { ...profile.roles, vision: { ...vision, model: 'changed-vision' } } })
    return snapshot(role)
  })
  const id = randomUUID()
  const direct = await service.operate({ ...input, submissionId: id, expectedRevision: revision, text: '制作网页', directOutput: 'html' }) as ExecutionSendResult
  expect((await service.submissions.read(id))?.start.toolSelections).toMatchObject({
    search: { settings: { mode: 'off' }, openai: null, deepseek: null },
    images: { imageGenerate: null, imageEdit: null },
  })
  await expect(service.operate({ ...input, submissionId: randomUUID(), expectedRevision: direct.conversation.revision,
    text: '聊聊上次的作品' })).rejects.toThrow('模型或服务配置在发送时已变化')
  expect(await service.submissions.list()).toHaveLength(1)
})

it('shows a queued startup failure on the first list read after run.end without waiting for a live response', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const fetcher = vi.fn(async () => { await held; return finalReplyResponse('fixture-model') })
  const { service, settings, workspace } = await fixture(fetcher)
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  const identity = { workspaceId, conversationId }
  const first = await service.operate({ type: 'send', ...identity, submissionId: randomUUID(), expectedRevision: revision,
    text: '给观察日记起个题目', documents: [] }) as ExecutionSendResult
  const submissionId = randomUUID()
  await service.operate({ type: 'send', ...identity, submissionId, expectedRevision: first.conversation.revision,
    text: '再推荐一种当地鸟类', documents: [] })
  const list = () => service.operate({ type: 'submissions', ...identity })
  expect(await list()).toContainEqual(expect.objectContaining({ submissionId, state: 'queued' }))
  vi.spyOn(service.engine, 'start').mockRejectedValueOnce(new Error('排队配置不可用'))
  const refreshed = new Promise<unknown>(resolve => service.setSinks(event => {
    if (event.type === 'run.end') resolve(list())
  }))
  release()
  const rows = await refreshed
  await service.operate({ type: 'conversation', ...identity })
  expect(rows).toContainEqual(expect.objectContaining({ submissionId, state: 'failed',
    failure: { code: 'submission-start-failed', message: '排队配置不可用' } }))
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['run-queued', 'document-close'])('allows task.setMode to settle while %s stops its run', async operation => {
  let requests = 0
  const { service, settings, workspace, documents, document } = await fixture(async () => {
    if (++requests > 1) return finalReplyResponse('fixture-model')
    const delta = { role: 'assistant', tool_calls: [{ index: 0, type: 'function', id: 'mode',
      function: { name: modelToolWireName('task.setMode'), arguments: '{"advancementMode":"automatic","sourceRef":"task:instruction"}' } }] }
    const chunk = { id: 'decide', model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  await configureConversation(settings, 'http://127.0.0.1:1/v1')
  const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  const identity = { workspaceId, conversationId }
  const engine = service.engine, start = engine.start.bind(engine), stop = engine.stop.bind(engine)
  // Use the candidate tool menu for the first turn so it actually offers task.setMode.
  vi.spyOn(engine, 'start').mockImplementationOnce((input, previous, prepared, options) =>
    start(input, previous, prepared, { ...options, userInitiatedCandidate: true }))
  let entered!: () => void, release!: () => void
  const persisting = new Promise<void>(resolve => { entered = resolve })
  const stopping = new Promise<void>(resolve => { release = resolve })
  const setMode = engine['options'].setAdvancementMode!
  vi.spyOn(engine['options'], 'setAdvancementMode').mockImplementationOnce(async (...args) => {
    entered(); await stopping
    return setMode(...args)
  })
  vi.spyOn(engine, 'stop').mockImplementationOnce(id => { release(); return stop(id) })
  try {
    const first = await service.operate({ type: 'send', ...identity, submissionId: randomUUID(), expectedRevision: revision,
      permission: 'workspace', text: '自动推进', documents: [] }) as ExecutionSendResult
    await persisting
    const runId = first.run!.runId
    await documents.tools.attachRunDocument(runId, document.documentId, true)
    const submissionId = randomUUID()
    const next = await service.operate({ type: 'send', ...identity, submissionId, expectedRevision: first.conversation.revision,
      permission: 'workspace', text: '下一项', documents: [reference(document)] }) as ExecutionSendResult
    expect(next.submission.state).toBe('queued')
    if (operation === 'run-queued') {
      const sent = await service.operate({ type: operation, ...identity, submissionId }) as ExecutionSendResult
      expect(sent.submission).toMatchObject({ submissionId, state: 'accepted' })
      expect((await engine.wait(sent.run!.runId)).status).toBe('completed')
      expect((await service.runs.list()).filter(run => run.input.taskId === submissionId)).toHaveLength(1)
    } else {
      expect(await service.stopTasksForDocument(document.documentId)).toEqual({ runIds: [runId], submissionIds: [submissionId] })
      expect((await service.submissions.read(submissionId))?.state).toBe('cancelled')
    }
    expect((await engine.read(runId))?.status).toBe('stopped')
    expect(documents.tools.writableRunIdsForDocument(document.documentId)).toEqual([])
    expect((await service.operate({ type: 'conversation', ...identity }) as ConversationRecord).advancementMode).toBeUndefined()
    expect(requests).toBe(operation === 'run-queued' ? 2 : 1)
  } finally { release(); await service.shutdown() }
})

it.each([false, true])('respects the queue pause after run-queued fails locally without a run.end (paused: %s)', async paused => {
  let entered!: () => void, requests = 0
  const busy = new Promise<void>(resolve => { entered = resolve })
  const { service, settings, workspace } = await fixture(async (_url, options) => {
    if (++requests > 1) return finalReplyResponse('fixture-model')
    entered()
    return new Promise<Response>((_, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true }))
  })
  try {
    await configureConversation(settings, 'http://127.0.0.1:1/v1')
    const { workspace: { workspaceId } } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const { conversationId, revision } = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
    const identity = { workspaceId, conversationId }
    const send = (expectedRevision: number, text: string) => service.operate({ type: 'send', ...identity,
      submissionId: randomUUID(), expectedRevision, text, documents: [] }) as Promise<ExecutionSendResult>
    const first = await send(revision, '当前任务')
    await busy
    const chosen = await send(first.conversation.revision, '优先执行')
    const next = await send(chosen.conversation.revision, '保留在队列中的任务')
    if (paused) await service.operate({ type: 'pause-queue', ...identity })
    vi.spyOn(service.engine, 'start').mockRejectedValueOnce(new Error('排队配置不可用'))
    const result = await service.operate({ type: 'run-queued', ...identity, submissionId: chosen.submission.submissionId }) as ExecutionSendResult
    expect(result.submission).toMatchObject({ state: 'failed', failure: { code: 'submission-start-failed' } })
    expect(result.conversation.inputDraft).toBe('优先执行')
    const following = await service.submissions.read(next.submission.submissionId)
    if (paused) {
      expect(following?.state).toBe('queued')
      expect(requests).toBe(1)
      return
    }
    expect(following?.state).toBe('accepted')
    expect(await service.engine.wait(following!.runId!)).toMatchObject({ continuedFrom: first.run!.runId, status: 'completed' })
    expect(requests).toBe(2)
  } finally { await service.shutdown() }
})

it('runs an accepted queued item with the original identity without replacing a newer composer draft', async () => {
  const f = await fixture(async () => new Response(`data: ${JSON.stringify({ id: 'queued', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '队列完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const identity = { workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }
  await f.service.operate({ type: 'pause-queue', ...identity })
  const id = crypto.randomUUID()
  const settings = await f.settings.read(), { profile } = settings
  const accepted = await f.service.operate({ type: 'send', ...identity, submissionId: id, expectedRevision: conversation.revision,
    text: '排队的要求', documents: [], disclosedSettings: disclosedExecutionSettings(settings) }) as ExecutionSendResult
  expect(accepted.submission.state).toBe('queued')
  await f.settings.saveProfile({ expectedRevision: profile.revision, roles: { ...profile.roles,
    conversation: { ...profile.roles.conversation!, model: 'another-model' } }, search: { ...profile.search!, mode: 'off' } })
  const grants = vi.spyOn(f.documents.tools, 'beginRun')
  const draft = await f.service.operate({ type: 'draft', ...identity, expectedRevision: accepted.conversation.revision,
    text: '下一条未发送的人工要求', documents: [], attachments: [] }) as { revision: number }
  expect(draft.revision).toBeGreaterThan(accepted.conversation.revision)
  const started = await f.service.operate({ type: 'run-queued', ...identity, submissionId: id }) as { run: ExecutionRunRecord; submission: { submissionId: string } }
  expect(started.submission.submissionId).toBe(id)
  expect(started.run.input.selection.model).toBe('fixture-model')
  expect(grants.mock.calls[0]![0].toolSelections).toMatchObject({
    search: { settings: { mode: 'auto' }, profileRevision: profile.revision },
    images: { imageGenerate: null, imageEdit: null },
  })
  await f.service.engine.wait(started.run.runId)
  const repeated = await f.service.operate({ type: 'run-queued', ...identity, submissionId: id }) as { run: ExecutionRunRecord }
  expect(repeated.run.runId).toBe(started.run.runId)
  expect(await f.service.operate({ type: 'conversation', ...identity })).toMatchObject({ inputDraft: '下一条未发送的人工要求' })
  expect((await f.service.runs.list()).filter(run => run.input.taskId === id)).toHaveLength(1)
  await waitForCompletedConversation(f.service, identity.workspaceId, identity.conversationId, started.run.runId)
})


it('stops current work after durably pausing its queue, and starts nothing until explicit resume', async () => {
  let requests = 0, entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const f = await fixture(async (_url, options) => {
    requests++
    if (requests === 1) { entered(); await new Promise<never>((_resolve, reject) => {
      const cancel = () => reject(options?.signal?.reason ?? new Error('stopped'))
      options?.signal?.addEventListener('abort', cancel, { once: true }); if (options?.signal?.aborted) cancel()
    }) }
    return new Response(`data: ${JSON.stringify({ id: 'after-pause', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: 'finished after user resume' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const identity = { workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }
  const first = await f.service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: conversation.revision,
    text: 'hold current', documents: [] }) as { run: ExecutionRunRecord; conversation: { revision: number } }
  await started
  const second = await f.service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: first.conversation.revision,
    text: 'queued next', documents: [] }) as { submission: { submissionId: string; state: string } }
  expect(second.submission.state).toBe('queued')
  await f.service.operate({ type: 'pause-queue', ...identity, reason: 'user' })
  await f.service.operate({ type: 'stop', runId: first.run.runId })
  await new Promise(resolve => setTimeout(resolve, 80))
  expect(requests).toBe(1)
  expect(await f.service.operate({ type: 'submission', ...identity, submissionId: second.submission.submissionId }))
    .toMatchObject({ state: 'queued', queuePausedReason: 'user' })
  await f.service.operate({ type: 'resume-queue', ...identity })
  await expect.poll(() => requests).toBe(2)
  const after = await f.service.operate({ type: 'submission', ...identity, submissionId: second.submission.submissionId }) as { runId: string }
  expect((await f.service.engine.wait(after.runId)).continuedFrom).toBe(first.run.runId)
  await waitForCompletedConversation(f.service, identity.workspaceId, identity.conversationId, after.runId)
})

it.each([false, true])('retains an unknown write across a paused queue and restart (writer itself queued: %s)', async queuedWriter => {
  let release!: () => void, write = !queuedWriter, sequence = 0
  const firstRequest = new Promise<void>(resolve => { release = resolve })
  const fetchFixture = async () => {
    if (++sequence === 1) await firstRequest
    const direct = sequence === 1
    const tool = { index: 0, id: 'call-' + sequence, type: 'function', function: { name: modelToolWireName(direct ? 'write' : 'file.write'),
      arguments: JSON.stringify(direct ? { to: 'once.txt', body: 'once' } : { path: 'once.txt', mode: 'create', content: 'once' }) } }
    const delta = { role: 'assistant', ...(write ? { tool_calls: [tool] } : { content: '保留回执。' }) }
    const body = { id: 'reply-' + sequence, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: write ? 'tool_calls' : 'stop' }] }
    write = false
    return new Response('data: ' + JSON.stringify(body) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }
  const f = await fixture(fetchFixture)
  const execute = vi.spyOn(f.documents.agentFiles, 'execute').mockRejectedValueOnce(new AgentFileOutcomeUnknown('lost write acknowledgement'))
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const { workspace: { workspaceId } } = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const { conversationId, revision } = await f.service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  const send = (expectedRevision: number, text: string) => f.service.operate({ type: 'send', workspaceId, conversationId,
    submissionId: crypto.randomUUID(), expectedRevision, text, documents: [] }) as Promise<ExecutionSendResult>
  const first = await send(revision, queuedWriter ? '先说明' : '创建文件')
  const writer = queuedWriter ? await send(first.conversation.revision, '创建文件') : first
  const next = await send(writer.conversation.revision, '继续处理')
  await f.service.operate({ type: 'pause-queue', workspaceId, conversationId, reason: 'user' })
  release()
  let prior = await f.service.engine.wait(first.run!.runId)
  if (queuedWriter) {
    write = true
    const launched = await f.service.operate({ type: 'run-queued', workspaceId, conversationId,
      submissionId: writer.submission.submissionId }) as ExecutionSendResult
    prior = await f.service.engine.wait(launched.run!.runId)
  }
  await f.service.shutdown()
  expect(prior.tools[0]?.effectPaths).toEqual([path.join(f.workspace, 'once.txt')])
  expect(prior.tools[0]?.result).toMatchObject({ kind: 'error', code: 'file-create-outcome-unknown' })
  expect(execute).toHaveBeenCalledOnce()
  write = true
  const restored = new ExecutionDesktopService({ directory: path.join(f.root, 'desktop'), documents: f.documents, settings: f.settings,
    authorizeWorkspaceRoot: f.authorizeWorkspaceRoot, delegation: f.delegation, fetch: fetchFixture })
  try {
    const input = { workspaceId, conversationId, submissionId: next.submission.submissionId }
    expect(await restored.operate({ type: 'submission', ...input })).toMatchObject({ state: 'queued', queuePausedReason: 'user' })
    const started = await restored.operate({ type: 'run-queued', ...input }) as ExecutionSendResult
    const final = await restored.engine.wait(started.run!.runId)
    expect.soft(execute).toHaveBeenCalledOnce()
    expect.soft(await fs.readdir(f.workspace)).not.toContain('once.txt')
    expect.soft(final.continuedFrom).toBe(prior.runId)
    expect(final.tools[0]?.result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
  } finally { await restored.shutdown() }
})

it('answers a conversation read made on seeing run.end with the record Main writes after the task ends', async () => {
  const f = await fixture(async () => new Response(`data: ${JSON.stringify({ id: 'reply', model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '任务回复' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
  await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
  const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const identity = { workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }
  // A view reads the record as soon as it sees the end, before Main has written the reply.
  let read: Promise<unknown> | undefined
  f.service.setSinks(event => { if (event.type === 'run.end') read ??= f.service.operate({ type: 'conversation', ...identity }) })
  const sent = await f.service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: conversation.revision,
    text: '请回复', documents: [] }) as { run: ExecutionRunRecord }
  await f.service.engine.wait(sent.run.runId)
  await expect.poll(() => read).toBeDefined()
  expect(await read).toMatchObject({ messages: [{ role: 'user', text: '请回复' }, { role: 'assistant', runId: sent.run.runId, text: '任务回复' }] })
  await waitForCompletedConversation(f.service, identity.workspaceId, identity.conversationId, sent.run.runId)
})


it('NI01 sends captured aggregate ranges after a human insertion, returns a current card receipt, follows it and undoes once', async () => {
  let calls = 0
  const transport: typeof fetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body))
    if (payload.messages.some((message: { role: string }) => message.role === 'tool')) return finalReplyResponse(payload.model)
    const content = ++calls === 1 ? '新甲\n新乙' : '更甲\n更乙'
    expect(payload.messages.some((message: { content: unknown }) => String(message.content).includes(calls === 1 ? '甲\n乙' : '新甲\n新乙'))).toBe(true)
    const raw = JSON.stringify({ oldText: calls === 1 ? '甲\n乙' : '新甲\n新乙', newText: content })
    const split = raw.length - 2
    const chunks = [
      { id: `aggregate-${calls}`, model: payload.model, choices: [{ index: 0, delta: { role: 'assistant', content: '修改已完成', tool_calls: [{ index: 0, id: `replace-${calls}`, type: 'function', function: { name: modelToolWireName('file.patch'), arguments: raw.slice(0, split) } }] }, finish_reason: null }] },
      { id: `aggregate-${calls}`, model: payload.model, choices: [{ index: 0, delta: { tool_calls: [
        { index: 0, function: { arguments: raw.slice(split) } },
      ] }, finish_reason: 'tool_calls' }] },
    ]
    return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }
  const h = await fixture(transport); await configureConversation(h.settings, 'http://127.0.0.1:1/v1')
  const session = h.documents.registry.get(h.document.documentId), initial = session.read()
  await session.execute({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '- 甲\n- 乙' } } })
  const captured = session.read(), target: Extract<ToolTarget, { kind: 'text-selection' }> = { kind: 'text-selection', fragments: [
    { target: { kind: 'markdown-range', from: 2, to: 3 } }, { target: { kind: 'markdown-range', from: 6, to: 7 }, separatorBefore: '\n' },
  ] }
  // The caller keeps the original receipt. Main follows these committed disjoint edits.
  await session.execute({ documentId: captured.documentId, epoch: captured.epoch, baseRevision: captured.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.splice', from: 0, to: 0, text: 'OWNER\n' } } })
  let snapshot = session.read()
  await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.splice', from: 10, to: 11, text: '+' } } })
  const before = session.read()
  const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await h.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId, element: { kind: 'element', documentId: captured.documentId, label: '选中正文' } }) as { conversationId: string; revision: number }
  const firstId = '57777777-7777-4777-8777-111111111111'
  const first = await h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
    expectedRevision: conversation.revision, submissionId: firstId, text: '改选中的两段', documents: [{ documentId: captured.documentId, epoch: captured.epoch,
      revision: captured.revision, writable: [target], selection: [target] }], contentOutput: { kind: 'content', documentId: captured.documentId, target } }) as { run: ExecutionRunRecord }
  const firstRun = await waitForRun(h.service, first.run.runId)
  expect(firstRun.status, JSON.stringify(firstRun.tools)).toBe('completed')
  await waitForCompletedConversation(h.service, space.workspace.workspaceId, conversation.conversationId, first.run.runId)
  expect(session.read(), JSON.stringify(firstRun.tools)).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1, model: { source: 'OWNER\n- 新甲\n+ 新乙' } })
  const receipt = await h.service.operate({ type: 'element-change', submissionId: firstId }) as ElementChangeView
  expect(receipt).toMatchObject({ state: 'applied', epoch: session.read().epoch, revision: session.read().revision, content: '新甲\n新乙', target: { kind: 'text-selection' } })
  const current = await h.service.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }) as { revision: number }
  const secondId = '57777777-7777-4777-8777-222222222222'
  const second = await h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
    expectedRevision: current.revision, submissionId: secondId, text: '继续改这两段', documents: [{ documentId: captured.documentId, epoch: receipt.epoch!,
      revision: receipt.revision!, writable: [receipt.target!], selection: [receipt.target!] }], contentOutput: { kind: 'content', documentId: captured.documentId, target: receipt.target! } }) as { run: ExecutionRunRecord }
  expect((await waitForRun(h.service, second.run.runId)).status).toBe('completed')
  await waitForCompletedConversation(h.service, space.workspace.workspaceId, conversation.conversationId, second.run.runId)
  expect(session.read().model).toMatchObject({ source: 'OWNER\n- 更甲\n+ 更乙' })
  snapshot = session.read()
  expect(await h.service.operate({ type: 'element-revert', submissionId: secondId, direction: 'undo' })).toMatchObject({ status: 'applied', change: { content: '新甲\n新乙' } })
  expect(session.read()).toMatchObject({ revision: snapshot.revision + 1, undoDepth: snapshot.undoDepth + 1, model: { source: 'OWNER\n- 新甲\n+ 新乙' } })
  expect(calls).toBe(2)
  await h.service.shutdown()
})


it.each([
  { source: '**甲**\n\n**乙**', replacement: '甲乙', first: '**甲乙**' },
  { source: '> 甲[](https://example.org)', replacement: '', first: '> [](https://example.org)' },
  { source: '**甲**[](https://example.org)\n\n**乙**', replacement: '甲乙', first: '**甲**[](https://example.org)**乙**' },
])('F02 keeps committed aggregate ACK through cross-run card Undo and cold Session continuation: $source', async ({ source, replacement, first }) => {
  let calls = 0
  const transport: typeof fetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body))
    if (payload.messages.some((message: { role: string }) => message.role === 'tool')) return finalReplyResponse(payload.model)
    const content = ++calls === 1 ? replacement : '续'
    const oldText = calls === 1 ? (source.includes('乙') ? '甲\n\n乙' : '甲') : replacement
    // Deleting the selection leaves a zero-length insertion point. A patch needs an old value.
    const target = String(payload.messages[1].content).match(/target="([^"]+)"/)?.[1]
    const call = oldText ? { name: modelToolWireName('file.patch'), arguments: JSON.stringify({ oldText, newText: content }) }
      : { name: modelToolWireName('file.write'), arguments: JSON.stringify({ target, mode: 'replace', content }) }
    const chunk = { id: `f02-${calls}`, model: payload.model, choices: [{ index: 0, delta: { role: 'assistant', content: '已修改', tool_calls: [
      { index: 0, id: `replace-${calls}`, type: 'function', function: call },
    ] }, finish_reason: 'tool_calls' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const h = await fixture(transport); await configureConversation(h.settings, 'http://127.0.0.1:1/v1')
  let session = h.documents.registry.get(h.document.documentId)
  const initial = session.read(), original = `OWNER\n${source}\n\nUNSELECTED`
  await session.execute({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: original } } })
  const captured = session.read(), target: Extract<ToolTarget, { kind: 'text-selection' }> = { kind: 'text-selection', fragments: ['甲', '乙'].filter(text => source.includes(text)).map((text, index) => ({
    target: { kind: 'markdown-range', from: original.indexOf(text), to: original.indexOf(text) + 1 }, ...(index ? { separatorBefore: '\n\n' } : {}),
  })) }
  const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await h.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId,
    element: { kind: 'element', documentId: captured.documentId, label: '聚合正文' } }) as { conversationId: string; revision: number }
  const send = async (submissionId: string, revision: number, reference = { documentId: captured.documentId, epoch: captured.epoch, revision: captured.revision, writable: [target], selection: [target] }) => h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId,
    conversationId: conversation.conversationId, expectedRevision: revision, submissionId, text: '修改原选区',
    documents: [reference], contentOutput: { kind: 'content', documentId: captured.documentId, target: reference.selection[0] } }) as Promise<{ run: ExecutionRunRecord }>
  const firstId = crypto.randomUUID(), sent = await send(firstId, conversation.revision)
  expect((await waitForRun(h.service, sent.run.runId)).status).toBe('completed')
  await waitForCompletedConversation(h.service, space.workspace.workspaceId, conversation.conversationId, sent.run.runId)
  expect(session.read().model, JSON.stringify((await h.service.runs.read(sent.run.runId))?.tools)).toMatchObject({ source: `OWNER\n${first}\n\nUNSELECTED` })
  const firstReceipt = await h.service.operate({ type: 'element-change', submissionId: firstId }) as ElementChangeView
  expect(firstReceipt).toMatchObject({ state: 'applied', content: replacement })
  // A restored host owns its journal. Recover a copy so it cannot replace the
  // live host's epoch while that host continues the separate card/Undo journey.
  const coldJournals = path.join(h.root, 'cold-journals')
  await fs.cp(path.join(h.root, 'journals'), coldJournals, { recursive: true })
  const cold = new DocumentHostService(coldJournals)
  await cold.internalAPI.restore(captured.documentId)
  const recovered = cold.registry.get(captured.documentId)
  expect(recovered.committedChangesSince(captured.revision).at(-1)?.textChanges?.aggregateMappings).toHaveLength(1)
  const stale = { documentId: captured.documentId, epoch: captured.epoch, revision: captured.revision, writable: [target], selection: [target] }
  await expect(continueDocumentTargets(recovered, stale, new Set([sent.run.runId]))).rejects.toThrow('原文档会话已改变')
  // Restoration creates a new epoch. Authorize that Session explicitly while retaining
  // the original logical selection and the verified same-task committed run.
  const frozen = { ...stale, epoch: recovered.read().epoch }
  const mapped = await continueDocumentTargets(recovered, frozen, new Set([sent.run.runId]))
  expect(readEditableTargetContent(recovered.read().model, mapped.selection![0]).text).toBe(replacement)
  await expect(continueDocumentTargets(recovered, frozen, new Set())).rejects.toThrow('原选区')
  const current = await h.service.operate({ type: 'conversation', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }) as { revision: number }
  const secondId = crypto.randomUUID(), second = await send(secondId, current.revision, { documentId: captured.documentId,
    epoch: firstReceipt.epoch!, revision: firstReceipt.revision!, writable: [firstReceipt.target! as typeof target], selection: [firstReceipt.target! as typeof target] })
  expect((await waitForRun(h.service, second.run.runId)).status).toBe('completed')
  await waitForCompletedConversation(h.service, space.workspace.workspaceId, conversation.conversationId, second.run.runId)
  const receipt = await h.service.operate({ type: 'element-change', submissionId: secondId }) as ElementChangeView
  expect(receipt).toMatchObject({ state: 'applied', content: '续' })
  expect(receipt.unavailable).toBeUndefined()
  expect(session.read().model).toMatchObject({ source: expect.stringContaining('UNSELECTED') })
  expect(await h.service.operate({ type: 'element-revert', submissionId: secondId, direction: 'undo' })).toMatchObject({ status: 'applied', change: { content: replacement } })
  expect(session.read().model).toMatchObject({ source: `OWNER\n${first}\n\nUNSELECTED` })
  expect(calls).toBe(2)
  await h.service.shutdown()
})

it('freezes the selected GLX page and block as context without granting writes on send', async () => {
  let prompt = ''
  const h = await fixture(async (_url, init) => {
    const payload = JSON.parse(String(init?.body))
    prompt = JSON.stringify(payload.messages)
    return finalReplyResponse(payload.model, '已读取指定原件。')
  })
  try {
    await configureConversation(h.settings, 'http://127.0.0.1:1/v1')
    const block = { id: 'notice', pageId: 'start', path: 'note.html', frame: { x: 40, y: 30, w: 200, h: 80, z: 1 } }
    const document = await h.documents.createGlx(createGlxModel({ title: '原件选区', entry: 'index.html', files: {
      'note.html': Buffer.from('<p>本周教学计划</p>'),
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
    } }))
    const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
    const workspaceId = space.workspace.workspaceId
    const conversation = await h.service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
    const glxSelection = { pageId: 'start', blockIds: ['notice'] }
    const project = modelToProjectData(document.model)
    const motion = glxFocusReferences(project, reference(document, []), {
      kind: 'timeline', pageId: 'start', blockId: 'notice', source: '教学计划', action: '淡入', triggerLabel: '与上一项同时',
    })
    const edge = glxFocusReferences(project, reference(document, []), {
      kind: 'trigger', pageId: 'start', blockId: 'notice', source: '教学计划', triggerLabel: '向左滑动', back: true,
    })
    const sent = await h.service.operate({ type: 'send', workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, submissionId: randomUUID(), text: '读取所选内容',
      documents: [{ ...reference(document, []), glxSelection }, ...motion, ...edge] }) as ExecutionSendResult
    const run = await h.service.engine.wait(sent.run!.runId)
    expect(run.input.documents).toMatchObject([{ documentId: document.documentId, writable: [], glxSelection }])
    expect(run.input.documents[0]?.glxReferences).toEqual([motion[0]!.displayLabel, edge[0]!.displayLabel])
    expect(prompt).toContain('与上一项同时')
    expect(prompt).toContain('向左滑动')
    expect(h.documents.registry.get(document.documentId).read().revision).toBe(document.revision)
  } finally { await h.service.shutdown(); await closeTestDocuments(h.documents) }
})

it('refreshes pinned current content and merges multiple composer refs to the same document only for the frozen run', async () => {
  const requests: Array<{ messages: Array<{ content: unknown }> }> = []
  const h = await fixture(async (_url, init) => {
    const payload = JSON.parse(String(init?.body)); requests.push(payload)
    return finalReplyResponse(payload.model, '已读取当前固定引用。')
  })
  await configureConversation(h.settings, 'http://127.0.0.1:1/v1')
  const session = h.documents.registry.get(h.document.documentId), captured = session.read()
  const first = { ...reference(captured, [{ kind: 'markdown-range' as const, from: 0, to: 6 }]),
    selection: [{ kind: 'markdown-range' as const, from: 0, to: 6 }], referenceId: 'pinned-first', pinned: true, displayLabel: '固定正文' }
  await session.execute({ documentId: captured.documentId, epoch: captured.epoch, baseRevision: captured.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.splice', from: 0, to: 6, text: 'OWNER FIRST' } } })
  const current = session.read()
  const second = { ...reference(current, []), referenceId: 'same-doc-read', pinned: true, displayLabel: '同文档参考' }
  const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await h.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const identity = { workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId }
  const prepared = await h.service.operate({ type: 'prepare-documents', ...identity, documents: [first, second] }) as Array<typeof first>
  expect(prepared[0]).toMatchObject({ referenceId: first.referenceId, pinned: true, epoch: current.epoch, revision: current.revision })
  expect(readEditableTargetContent(current.model, prepared[0].selection[0]).text).toBe('OWNER FIRST')
  // Sending the original pinned identity must still use today's content; updating only the renderer is insufficient.
  const sent = await h.service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: conversation.revision,
    text: '阅读固定正文', documents: [first, second] }) as { run: ExecutionRunRecord }
  const final = await h.service.engine.wait(sent.run.runId)
  expect(final.input.documents).toHaveLength(1)
  expect(final.input.documents[0]).toMatchObject({ revision: current.revision, writable: prepared[0].writable })
  expect(JSON.stringify(requests)).toContain('OWNER FIRST')
  await waitForCompletedConversation(h.service, identity.workspaceId, identity.conversationId, final.runId)
  const projected = await h.service.operate({ type: 'conversation', ...identity }) as ConversationRecord
  expect(projected.frozenContextRefs).toEqual(expect.arrayContaining([
    expect.objectContaining({ contextRefId: 'pinned-first', referenceId: 'pinned-first', pinned: true, displayLabel: '固定正文' }),
    expect.objectContaining({ contextRefId: 'same-doc-read', referenceId: 'same-doc-read', pinned: true }),
  ]))
  expect(session.read().revision).toBe(current.revision)
})

it('passes an outside bound HTML exact-file grant through the real Engine file reader without granting a sibling', async () => {
  let requests = 0, outside = '', sibling = ''
  const h = await fixture(async (_url, init) => {
    const payload = JSON.parse(String(init?.body)); requests++
    if (requests > 2) return finalReplyResponse(payload.model, '已读当前 HTML；相邻文件没有授权。')
    const chunk = { id: `bound-${requests}`, model: payload.model, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [
      { index: 0, id: `read-${requests}`, type: 'function', function: { name: modelToolWireName('file.read'), arguments: JSON.stringify({ path: requests === 1 ? outside : sibling }) } },
    ] }, finish_reason: 'tool_calls' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  await configureConversation(h.settings, 'http://127.0.0.1:1/v1')
  const outsideRoot = path.join(h.root, 'outside'); await fs.mkdir(outsideRoot)
  outside = path.join(outsideRoot, 'bound.html'); sibling = path.join(outsideRoot, 'secret.txt')
  await fs.writeFile(outside, '<p>disk HTML</p>'); await fs.writeFile(sibling, 'Sibling is not granted')
  const opened = await h.documents.open(outside), session = h.documents.registry.get(opened.documentId)
  await session.execute({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '<p>unsaved human HTML</p>' } } })
  const current = session.read()
  const space = await h.service.operate({ type: 'workspace', root: h.workspace }) as { workspace: { workspaceId: string } }
  const conversation = await h.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as { conversationId: string; revision: number }
  const sent = await h.service.operate({ type: 'send', workspaceId: space.workspace.workspaceId, conversationId: conversation.conversationId,
    submissionId: crypto.randomUUID(), expectedRevision: conversation.revision, text: '读取明确引用的HTML', permission: 'read-only',
    documents: [reference(current, [])] }) as { run: ExecutionRunRecord }
  const final = await h.service.engine.wait(sent.run.runId)
  const reads = final.tools.filter(tool => tool.call.name === 'file.read')
  expect(reads[0].result?.kind).toBe('read')
  expect(JSON.stringify(reads[0].result)).toContain('unsaved human HTML')
  expect(reads[1].result).toMatchObject({ kind: 'error', code: 'file-tool-failed' })
  expect(JSON.stringify(reads[1].result)).not.toContain('Sibling is not granted')
  expect(final.input.boundReadPaths).toEqual([await fs.realpath(outside)])
  expect(requests).toBe(3)
  expect(session.read().revision).toBe(current.revision)
  expect(await fs.readFile(outside, 'utf8')).toBe('<p>disk HTML</p>')
})

it('studio binds a reviewed graph to one submission and runs both host searches without model-generated tool calls', async () => {
  const { studioInstruction, compileStudioPlan } = await import('../../src/shared/workbench/studioPlan')
  const f = await fixture(async (_url, options) => finalReplyResponse(JSON.parse(String(options?.body)).model, '检索已结束。'), true)
  try {
    await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
    const studioPlan = { name: '并行搜索', brief: '', nodes: ['draft','missing'].map((task, i) => ({
      id: 'n' + i, label: task, kind: 'files' as const, task, needs: [] as string[],
    })) }
    const input = { type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId, studioPlan,
      submissionId: randomUUID(), expectedRevision: conversation.revision, text: studioInstruction(studioPlan), documents: [], permission: 'read-only' }
    await expect(f.service.operate({ ...input, text: '/workflow 变更' })).rejects.toThrow('不一致')
    const sent = await f.service.operate(input) as ExecutionSendResult
    expect(sent.run?.runId).toBeTruthy()
    const ended = await f.service.engine.wait(sent.run!.runId)
    expect(ended.workflow).toMatchObject({ definition: compileStudioPlan(studioPlan), status: 'completed',
      nodes: { n0: { status: 'succeeded' }, n1: { status: 'succeeded' } } })
    expect(ended.tools.filter(item => item.call.name === 'file.list').map(item => item.call.input))
      .toEqual(expect.arrayContaining([{ query: 'draft' }, { query: 'missing' }]))
    const repeated = await f.service.operate(input) as ExecutionSendResult
    expect(repeated.submission.runId).toBe(ended.runId)
    expect((await f.service.submissions.read(input.submissionId))?.start.workflow).toEqual(ended.workflow!.definition)
    expect((await f.service.runs.list()).map(record => record.runId)).toEqual([ended.runId])
  } finally { await f.service.shutdown() }
})

it('studio rejects read-only graphs containing any write node before consuming drafts or running a search', async () => {
  const { studioInstruction } = await import('../../src/shared/workbench/studioPlan')
  const transport = vi.fn(async () => { throw new Error('A refused graph must not contact the provider') })
  const f = await fixture(transport, true)
  try {
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
    const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
    const draft = await f.service.operate({ type: 'draft', ...identity, expectedRevision: conversation.revision,
      text: '保留这份草稿', documents: [reference(f.document)], attachments: [] }) as ConversationRecord
    for (const kind of ['worker', 'image', 'html', 'docx', 'xlsx', 'pptx'] as const) {
      const studioPlan = { name: '先查找再创作', brief: '', nodes: [
        { id: 'n1', kind: 'files' as const, label: '查找', task: 'draft', needs: [] },
        { id: 'n2', kind, label: '创作', task: '制作新内容', needs: kind === 'image' ? [] : ['n1'] },
      ] }
      await expect(f.service.operate({ type: 'send', ...identity, submissionId: randomUUID(), expectedRevision: draft.revision,
        text: studioInstruction(studioPlan), studioPlan, documents: [], permission: 'read-only' })).rejects.toThrow('只读模式')
    }
    expect(await f.service.operate({ type: 'conversation', ...identity })).toMatchObject({
      revision: draft.revision, inputDraft: draft.inputDraft, frozenContextRefs: draft.frozenContextRefs,
    })
    expect(await f.service.submissions.list()).toEqual([])
    expect(await f.service.runs.list()).toEqual([])
    expect(transport).not.toHaveBeenCalled()
  } finally { await f.service.shutdown() }
})

it('studio recovery isolates orphaned graphs, mismatched permissions and incomplete plans without dispatching', async () => {
  const { studioInstruction } = await import('../../src/shared/workbench/studioPlan')
  const transport = vi.fn(async () => { throw new Error('A damaged graph must not contact the provider') })
  const f = await fixture(transport, true)
  try {
    await configureConversation(f.settings, 'http://127.0.0.1:1/v1')
    const space = await f.service.operate({ type: 'workspace', root: f.workspace }) as { workspace: { workspaceId: string } }
    const conversation = await f.service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
    const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
    await f.service.operate({ type: 'pause-queue', ...identity })
    const studioPlan = { name: '生成文档', brief: '', nodes: [{ id: 'n1', label: '撰写', task: '撰写讲义', kind: 'docx' as const, needs: [] }] }
    const submissionId = randomUUID()
    await f.service.operate({ type: 'send', ...identity, submissionId, expectedRevision: conversation.revision,
      text: studioInstruction(studioPlan), studioPlan, documents: [], permission: 'workspace' })
    const original = (await f.service.submissions.read(submissionId))!
    expect(original.state).toBe('queued')
    const directory = path.join(f.root, 'desktop', 'submissions')
    const filename = path.join(directory, (await fs.readdir(directory)).find(name => /^[a-f0-9]{64}\.json$/.test(name))!)
    for (const invalid of [
      { ...original, studioPlan: undefined },
      { ...original, start: { ...original.start, workflow: undefined } },
      { ...original, start: { ...original.start, permission: 'full' } },
      { ...original, permission: 'read-only', start: { ...original.start, permission: 'read-only' } },
    ]) {
      await fs.writeFile(filename, JSON.stringify(invalid))
      await expect(f.service.submissions.read(submissionId)).rejects.toThrow(/画布|执行图/)
      expect(await f.service.submissions.list()).toEqual([])
      expect(f.service.submissions.recoveryIssues).toHaveLength(1)
    }
    await fs.writeFile(filename, JSON.stringify(original))
    expect(await f.service.submissions.list()).toMatchObject([{ submissionId, studioPlan }])
    expect(f.service.submissions.recoveryIssues).toEqual([])
    expect(await f.service.runs.list()).toEqual([])
    expect(transport).not.toHaveBeenCalled()
  } finally { await f.service.shutdown() }
})
