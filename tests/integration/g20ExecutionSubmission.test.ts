// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ExecutionSendResult, ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import { closeDocumentFlow } from '../../src/main/workbench/documentCloseFlow'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { projectModel } from '../helpers/glxOfficeSession'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) {
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

const completed = (sequence: number) => new Response(`data: ${JSON.stringify({ id: `response-${sequence}`, model: 'fixture-model', choices: [{ index: 0,
  delta: { role: 'assistant', content: `完成 ${sequence}` }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })

async function fixture(fetch: typeof globalThis.fetch) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-submission-')); directories.push(directory)
  const documents = new DocumentHostService(path.join(directory, 'documents'))
  const settings = new ExecutionSettingsStore({ directory: path.join(directory, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString(),
  } })
  const connection = await settings.saveConnection({ apiKey: 'fixture', connection: { provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1',
    accountId: 'account', authKind: 'api-key', billing: { kind: 'token-plan' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unknown', reasoning: 'unknown' } } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.connection.id, model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } })
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') })
  const open = () => new ExecutionDesktopService({ directory: path.join(directory, 'desktop'), documents, settings, delegation, fetch,
    authorizeWorkspaceRoot: async root => ({ resolvedPath: root }) })
  const service = open()
  const opened = await service.operate({ type: 'workspace', root: null }) as { workspace: { workspaceId: string } }
  const conversation = await service.operate({ type: 'create-conversation', workspaceId: opened.workspace.workspaceId }) as ConversationRecord
  const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
  const send = (expectedRevision: number, text: string) => service.operate({ type: 'send', ...identity,
    submissionId: crypto.randomUUID(), expectedRevision, text, documents: [] }) as Promise<ExecutionSendResult>
  return { directory, documents, service, conversation, identity, send, open }
}

async function waitUntil(read: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt += 1) { if (await read()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw new Error('condition did not settle')
}

describe('durable execution submissions', () => {
  it('keeps a GLX Office selection limit on restart and failure, refusing a missing or different selection', async () => {
    const fetch = vi.fn(async () => new Response('not authorized', { status: 401 }))
    const { service, documents, conversation, identity, open } = await fixture(fetch)
    const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
      sheets: [{ name: 'Scores', rows: [[42], [78]] }] })
    const { documentId, epoch, revision } = await documents.createGlx(projectModel({ 'scores.xlsx': bytes }))
    const officeOnly = { path: 'project:scores.xlsx', selection: { format: 'xlsx' as const, sheet: 'Scores', range: 'A1' } }
    const reference = { documentId, epoch, revision, writable: [{ kind: 'document' as const }], pinned: true, officeOnly,
      referenceId: documentId + ':glx-focus:office', displayLabel: 'Office · scores.xlsx · 仅修改选区 · Scores!A1' }
    const input = { ...identity, text: '只把第一格改成 45', documents: [reference] }
    try {
      await service.operate({ ...input, type: 'draft', expectedRevision: conversation.revision,
        draftTarget: { held: 'draft', files: [] } })
    } finally { await service.shutdown() }
    const restored = open()
    try {
      const read = () => restored.operate({ type: 'conversation', ...identity }) as Promise<ConversationRecord>
      const draft = await read()
      expect(draft.frozenContextRefs[0].officeOnly).toEqual(officeOnly)
      const send = (range?: string) => restored.operate({ ...input, type: 'send', submissionId: crypto.randomUUID(),
        expectedRevision: draft.revision, permission: 'workspace',
        fileContext: { references: [], openFiles: [], ...(range && { officeCard: {
          path: officeOnly.path, project: { documentId, epoch, revision }, bindingVersion: 1,
          fileVersion: resourceContentSha256(bytes), restrictToSelection: true, selection: { ...officeOnly.selection, range },
        } }) } }) as Promise<ExecutionSendResult>
      await expect(send()).rejects.toThrow('仅修改选区')
      await expect(send('A2')).rejects.toThrow('仅修改选区')
      expect(await read()).toEqual(draft)
      expect(fetch).not.toHaveBeenCalled()
      const result = await send('A1')
      expect((await restored.engine.wait(result.run!.runId)).status).toBe('failed')
      await waitUntil(async () => (await read()).inputDraft === input.text)
      const failed = await read()
      expect(failed.frozenContextRefs[0].officeOnly).toEqual(officeOnly)
      expect(fetch).toHaveBeenCalledOnce()
      const retry = await restored.operate({ ...input, type: 'send', submissionId: crypto.randomUUID(),
        expectedRevision: failed.revision, permission: 'workspace', retryOfRunId: result.run!.runId,
        fileContext: result.submission.fileContext }) as ExecutionSendResult
      expect(retry.submission.documents[0].officeOnly).toEqual(officeOnly)
      expect(retry.submission.fileContext?.officeCard).toMatchObject({ ...officeOnly, restrictToSelection: true })
      await restored.engine.wait(retry.run!.runId)
    } finally {
      await restored.shutdown()
      await closeTestDocuments(documents)
    }
  }, 30000)

  it('restores the original unpinned sheet after failure without reusing open tabs or resending', async () => {
    const fetch = vi.fn(async () => new Response('not authorized', { status: 401 }))
    const { service, directory, documents, conversation, identity, open } = await fixture(fetch)
    const filename = path.join(directory, 'A.xlsx')
    await fs.writeFile(filename, 'original')
    const binding = await documents.artifacts.bind(filename)
    const focus = { sheet: 'S1', range: 'B2' }
    const references = [{ ...binding, scope: 'range' as const, pinned: false, focus }]
    const text = '只检查这个单元格'
    try {
      const draft = await service.operate({ type: 'draft', ...identity, expectedRevision: conversation.revision, text,
        documents: [], draftTarget: { held: 'draft', files: references } }) as ConversationRecord
      expect(draft.draftTarget).toEqual({ held: 'draft', files: references })
      const result = await service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(),
        expectedRevision: draft.revision, text, documents: [], permission: 'read-only',
        fileContext: { references, openFiles: [{ ...binding, format: 'xlsx', active: true, focus }] } }) as ExecutionSendResult
      expect((await service.engine.wait(result.run!.runId)).status).toBe('failed')
      await waitUntil(async () => (await service.operate({ type: 'conversation', ...identity }) as ConversationRecord).inputDraft === text)
    } finally { await service.shutdown() }
    const reopened = open()
    try {
      const recovered = await reopened.operate({ type: 'conversation', ...identity }) as ConversationRecord
      expect(recovered.draftTarget).toEqual({ held: 'withdrawn', files: references })
      const cleared = await reopened.operate({ type: 'draft', ...identity, expectedRevision: recovered.revision,
        text: '', documents: [] }) as ConversationRecord
      expect(cleared.draftTarget).toBeUndefined()
      expect(fetch).toHaveBeenCalledOnce()
    } finally { await reopened.shutdown() }
  })

  it('keeps a text region in the queued submission but only normal pins in the next draft', async () => {
    const { service, directory, documents, conversation, identity } = await fixture(async () => completed(1))
    try {
      const filename = path.join(directory, 'target.md')
      await fs.writeFile(filename, '保留原稿')
      const { documentId, epoch, revision } = await documents.open(filename)
      const refs = [':glx-focus:page', ':glx-focus:region:r1'].map(suffix => ({
        documentId, epoch, revision, writable: [], referenceId: documentId + suffix, pinned: true, displayLabel: '定位参考',
      }))
      await service.operate({ type: 'pause-queue', ...identity, reason: 'user' })
      const result = await service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(),
        expectedRevision: conversation.revision, text: '看看这里', documents: refs, permission: 'read-only' }) as ExecutionSendResult
      expect(result.submission.documents.map(ref => ref.referenceId)).toEqual(refs.map(ref => ref.referenceId))
      const next = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      expect(next.frozenContextRefs.map(ref => ref.referenceId)).toEqual([refs[0]!.referenceId])
    } finally { await service.shutdown() }
  })

  it('does not pause a new message when stop-and-pause arrives after the waiting turn started', async () => {
    let finishFirst!: () => void, finishNext!: () => void, calls = 0
    const firstResponse = new Promise<void>(resolve => { finishFirst = resolve })
    const nextResponse = new Promise<void>(resolve => { finishNext = resolve })
    const { service, conversation, identity, send } = await fixture(async () => {
      if (++calls === 1) await firstResponse
      else if (calls === 2) await nextResponse
      return completed(calls)
    })
    try {
      const first = await send(conversation.revision, '第一条')
      const next = await send(first.conversation.revision, '已排队')
      expect(next.submission.state).toBe('queued')
      const pause = { type: 'pause-queue', ...identity, reason: 'user', onlyIfPending: true }
      finishFirst()
      await service.engine.wait(first.run!.runId)
      await service.operate({ type: 'conversation', ...identity }) // Wait for the serialized handoff.
      const started = await service.submissions.read(next.submission.submissionId)
      expect(started?.state).toBe('accepted')
      await service.operate(pause)
      await service.operate({ type: 'stop', runId: first.run!.runId })
      finishNext()
      expect((await service.engine.wait(started!.runId!)).status).toBe('completed')
      const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      const last = await send(current.revision, '完成后新发')
      expect(last.submission.state).toBe('accepted')
      await service.engine.wait(last.run!.runId)
      expect(calls).toBe(3)
    } finally { finishFirst(); finishNext(); await service.shutdown() }
  })

  it('starts the next message after a completed turn and selecting builtin with an empty queue', async () => {
    const fetch = vi.fn(async () => completed(1))
    const { service, conversation, identity, send } = await fixture(fetch)
    try {
      const first = await send(conversation.revision, '第一条')
      expect((await service.engine.wait(first.run!.runId)).status).toBe('completed')
      const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      await service.operate({ type: 'acp', request: { ...identity, action: 'select', agentId: 'builtin' } })
      const next = await send(current.revision, '第二条')
      expect(next.submission.state).toBe('accepted')
      expect(next.run!.continuedFrom).toBeUndefined()
      expect((await service.engine.wait(next.run!.runId)).status).toBe('completed')
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { await service.shutdown() }
  })

  it('discards only an empty legacy pause on restart without sending another conversation’s paused work', async () => {
    const fetch = vi.fn(async () => completed(1))
    const { service, conversation, identity, send, open } = await fixture(fetch)
    const other = await service.operate({ type: 'create-conversation', workspaceId: identity.workspaceId }) as ConversationRecord
    const empty = { workspaceId: identity.workspaceId, conversationId: other.conversationId }
    await service.submissions.pause(empty.conversationId) // Legacy switch, no work to resume.
    await service.operate({ type: 'pause-queue', ...identity, reason: 'user' })
    const held = await send(conversation.revision, '暂不执行')
    await service.shutdown()
    const restored = open()
    try {
      const result = await restored.operate({ type: 'send', ...empty, submissionId: crypto.randomUUID(),
        expectedRevision: other.revision, text: '新消息', documents: [] }) as ExecutionSendResult
      expect(result.submission.state).toBe('accepted')
      await restored.engine.wait(result.run!.runId)
      expect(await restored.operate({ type: 'submission', ...identity, submissionId: held.submission.submissionId }))
        .toMatchObject({ state: 'queued', queuePausedReason: 'user' })
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally { await restored.shutdown() }
  })

  it('settles the reply and runs waiting work even when run.end cannot be recorded in the timeline', async () => {
    let release!: () => void, calls = 0
    const gate = new Promise<void>(resolve => { release = resolve })
    const { service, conversation, identity, send } = await fixture(async () => {
      if (++calls === 1) await gate
      return completed(calls)
    })
    // Display logging is best effort. A dropped display event cannot hold the conversation open.
    const enqueue = service.events.enqueue.bind(service.events)
    vi.spyOn(service.events, 'enqueue').mockImplementation(event => { if (event.type !== 'run.end') enqueue(event) })
    try {
      const first = await send(conversation.revision, '第一条')
      const next = await send(first.conversation.revision, '第二条')
      expect(next.submission.state).toBe('queued')
      release()
      await service.engine.wait(first.run!.runId)
      const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      expect(current.messages.slice(0, 3).map(message => message.text)).toEqual(['第一条', '完成 1', '第二条'])
      const receipt = await service.submissions.read(next.submission.submissionId)
      expect(receipt?.state).toBe('accepted')
      expect(await service.engine.wait(receipt!.runId!)).toMatchObject({ status: 'completed' })
      expect(calls).toBe(2)
    } finally { release(); await service.shutdown() }
  })

  it('retains a queued message behind the turn that finishes while its submission is being accepted', async () => {
    let release!: () => void, calls = 0
    const firstResponse = new Promise<void>(resolve => { release = resolve })
    const { service, conversation, identity, send } = await fixture(async () => {
      if (++calls === 1) await firstResponse
      return completed(calls)
    })
    try {
      const first = await send(conversation.revision, '第一条')
      const create = service.submissions.create.bind(service.submissions)
      vi.spyOn(service.submissions, 'create').mockImplementationOnce(async record => {
        release()
        await service.engine.wait(first.run!.runId)
        return create(record)
      })
      const next = await send(first.conversation.revision, '第二条')
      const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      expect(current.messages.slice(0, 3).map(message => message.text)).toEqual(['第一条', '完成 1', '第二条'])
      const receipt = await service.submissions.read(next.submission.submissionId)
      expect(receipt?.state).toBe('accepted')
      expect(await service.engine.wait(receipt!.runId!)).toMatchObject({ status: 'completed', continuedFrom: first.run!.runId })
      expect(calls).toBe(2)
    } finally { release(); await service.shutdown() }
  })

  it.each(['run-queued', 'delete-submission'])('keeps other messages paused until the last is handled via %s', async type => {
    const fetch = vi.fn(async () => completed(1))
    const { service, conversation, identity, send } = await fixture(fetch)
    try {
      await service.operate({ type: 'pause-queue', ...identity, reason: 'user' })
      const first = await send(conversation.revision, '第一条')
      const second = await send(first.conversation.revision, '第二条')
      const started = await service.operate({ type: 'run-queued', ...identity, submissionId: first.submission.submissionId }) as ExecutionSendResult
      await service.engine.wait(started.run!.runId)
      await service.operate({ type: 'conversation', ...identity })
      expect(await service.operate({ type: 'submission', ...identity, submissionId: second.submission.submissionId }))
        .toMatchObject({ state: 'queued', queuePausedReason: 'user' })
      const last = await service.operate({ type, ...identity, submissionId: second.submission.submissionId })
      if (type === 'run-queued') await service.engine.wait((last as ExecutionSendResult).run!.runId)
      const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
      const third = await send(current.revision, '第三条')
      expect(third.submission.state).toBe('accepted')
      await service.engine.wait(third.run!.runId)
      expect(fetch).toHaveBeenCalledTimes(type === 'run-queued' ? 3 : 2)
    } finally { await service.shutdown() }
  })

  it('releases the pause when closing a document cancels the last queued write', async () => {
    const fetch = vi.fn(async () => completed(1))
    const { service, directory, documents, conversation, identity, send } = await fixture(fetch)
    try {
      const filename = path.join(directory, 'target.md')
      await fs.writeFile(filename, '保留原稿')
      const { documentId, epoch, revision } = await documents.open(filename)
      await service.operate({ type: 'pause-queue', ...identity, reason: 'user' })
      const held = await service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(),
        expectedRevision: conversation.revision, text: '只改本稿', documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
      }) as ExecutionSendResult
      expect(await service.stopTasksForDocument(documentId)).toEqual({ runIds: [], submissionIds: [held.submission.submissionId] })
      const next = await send(held.conversation.revision, '独立新消息')
      expect(next.submission.state).toBe('accepted')
      await service.engine.wait(next.run!.runId)
      expect(fetch).toHaveBeenCalledOnce()
      expect(await fs.readFile(filename, 'utf8')).toBe('保留原稿')
    } finally { await service.shutdown() }
  })

  it('keeps the newly selected document and an independent direct output when resuming queued turns', async () => {
    let release!: () => void, calls = 0
    const gate = new Promise<void>(resolve => { release = resolve })
    const { service, directory, documents, conversation, identity } = await fixture(async () => {
      if (++calls === 1) await gate
      return completed(calls)
    })
    try {
      const submit = async (expectedRevision: number, name: string) => {
        const filename = path.join(directory, name)
        await fs.writeFile(filename, name)
        const { documentId, epoch, revision } = await documents.open(filename)
        return service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision,
          text: name, documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
        }) as Promise<ExecutionSendResult>
      }
      const first = await submit(conversation.revision, 'first.md')
      const next = await submit(first.conversation.revision, 'second.md')
      const direct = await service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(),
        expectedRevision: next.conversation.revision, text: '另起一页', documents: [], directOutput: 'html', permission: 'workspace',
      }) as ExecutionSendResult
      expect(direct.submission.state).toBe('queued')
      expect((await service.submissions.read(direct.submission.submissionId))!.continuation).toBeUndefined()
      await service.operate({ type: 'pause-queue', ...identity, reason: 'user', onlyIfPending: true })
      release()
      await service.engine.wait(first.run!.runId)
      const launched = await service.operate({ type: 'run-queued', ...identity, submissionId: next.submission.submissionId }) as ExecutionSendResult
      const resumed = await service.engine.wait(launched.run!.runId)
      expect(resumed.continuedFrom).toBe(first.run!.runId)
      expect(resumed.input.documents.map(item => item.documentId)).toEqual([next.submission.documents[0].documentId])
      expect(resumed.input.documents[0].documentId).not.toBe(first.run!.input.documents[0].documentId)
      expect(calls).toBe(2)
    } finally { release(); await service.shutdown() }
  })

  it('retains a read-only document while its submit is preparing and still only queued', async () => {
    const { service, documents, conversation, directory } = await fixture(async () => completed(1))
    const file = path.join(directory, 'reference.md')
    await fs.writeFile(file, '任务引用的原稿')
    const document = await documents.open(file)
    const identity = { workspaceId: conversation.workspaceId, conversationId: conversation.conversationId }
    await service.operate({ type: 'pause-queue', ...identity })
    try {
      const originalCreate = service.submissions.create.bind(service.submissions)
      let enterCreate!: () => void, continueCreate!: () => void
      const entered = new Promise<void>(resolve => { enterCreate = resolve }), canCreate = new Promise<void>(resolve => { continueCreate = resolve })
      vi.spyOn(service.submissions, 'create').mockImplementationOnce(async record => { enterCreate(); await canCreate; return originalCreate(record) })
      const later = service.operate({ type: 'send', ...identity, submissionId: crypto.randomUUID(), expectedRevision: conversation.revision,
        text: '处理引用', documents: [{ documentId: document.documentId, epoch: document.epoch, revision: document.revision, writable: [] }], permission: 'read-only',
      }) as Promise<ExecutionSendResult>
      await Promise.race([entered, later.then(() => { throw new Error('Submission returned before reaching the durable queue') })])
      const refs = () => service.hasDocumentTaskReferences(document.documentId)
      try {
        expect(await closeDocumentFlow({ read: () => documents.registry.get(document.documentId).drainIdentity(), hasTaskReferences: refs,
          prepareRenderer: async () => true, chooseDirty: async () => 'cancel', save: async () => null,
          closeIfIdle: (snapshot, discard) => documents.closeIdleDocument(document.documentId, snapshot, discard, refs),
        })).toBe(true)
        documents.detachTab(document.documentId)
        expect(documents.registry.get(document.documentId).readIdentity().epoch).toBe(document.epoch)
      } finally { continueCreate() }
      const queued = await later
      expect(queued.submission.state).toBe('queued')
      expect(refs()).toBe(true)
      expect((await service.submissions.read(queued.submission.submissionId))?.start.documents)
        .toMatchObject([{ documentId: document.documentId, epoch: document.epoch, writable: [] }])
      await service.operate({ type: 'delete-submission', ...identity, submissionId: queued.submission.submissionId })
      await waitUntil(async () => !documents.registry.has(document.documentId))
    } finally { await service.shutdown() }
  }, 15_000)
  it.each([undefined, 'workspace'] as const)('M07-T03 queries an attachment submission after lost ACK with %s permission then retries its frozen receipt without creating another task', async permission => {
    let calls = 0
    const payloads: unknown[] = []
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => { payloads.push(JSON.parse(String(init?.body))); return completed(++calls) })
    const { service, conversation } = await fixture(fetchMock as unknown as typeof globalThis.fetch)
    const attachment = await service.attachments.receiveBytes({ name: 'note.txt', bytes: Buffer.from('附件正文'), source: { kind: 'paste' } })
    const attachments = [{ attachmentId: attachment.id, representationId: 'original-text' }]
    const draft = await service.operate({ type: 'draft', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      expectedRevision: conversation.revision, text: '只执行一次', documents: [], attachments }) as ConversationRecord
    const input = { type: 'send' as const, workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: '11111111-1111-4111-8111-111111111111', expectedRevision: draft.revision, text: '只执行一次', documents: [], attachments, permission }
    const first = await service.operate(input) as ExecutionSendResult
    await service.engine.wait(first.run!.runId)
    // The transport can lose the ACK after Main accepted it. Receipt queries are read-only.
    const receipt = await service.operate({ type: 'submission', workspaceId: input.workspaceId, conversationId: input.conversationId, submissionId: input.submissionId }) as ExecutionSubmissionRecord
    expect(receipt).toMatchObject({ state: 'accepted', text: input.text, attachments, runId: first.run!.runId })
    expect(JSON.stringify(payloads)).toContain('附件正文')
    expect((await service.runs.read(receipt.runId!))?.input.inputContext?.attachments).toEqual(attachments)
    const originalBytes = await service.attachments.readRepresentation(attachment.id, 'original-text')
    expect(Buffer.from(originalBytes.bytes).toString()).toBe('附件正文')
    // Simulate the renderer losing the first return value and retrying the exact submission with its stale CAS revision.
    const retried = await service.operate({ ...input, permission: undefined }) as ExecutionSendResult
    expect(retried.run!.runId).toBe(first.run!.runId)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(retried.submission).toMatchObject({ state: 'accepted', attachments, runId: first.run!.runId,
      model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' } })
    await expect(service.operate({ ...input, text: '另一条消息' })).rejects.toThrow('同一提交编号已用于不同消息')
    const current = await service.operate({ type: 'conversation', workspaceId: input.workspaceId, conversationId: input.conversationId }) as ConversationRecord
    expect(current.runIndex.builtinRunIds).toEqual([first.run!.runId])
    expect(current.messages.filter(message => message.role === 'user')).toHaveLength(1)
    expect(current.messages.find(message => message.role === 'user')?.attachmentIds).toEqual([attachment.id])
  })

  it('M07-T04 keeps queue order, deletes one message and absorbs same-run steering before unstarted old writes without renewing stopped authority', async () => {
    let calls = 0
    const instructions: string[] = []
    let releaseFirst!: () => void, oldTarget = ''
    let firstAborted = false
    const fetchMock = vi.fn((_: string | URL | Request, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body))
      instructions.push(JSON.stringify(body.messages.filter((message: { role: string }) => message.role === 'user').map((message: { content: unknown }) => message.content)))
      if (calls > 1) return Promise.resolve(completed(calls))
      return new Promise<Response>((resolve, reject) => {
        releaseFirst = () => resolve(new Response(`data: ${JSON.stringify({ id: 'old-operation', model: 'fixture-model', choices: [{ index: 0,
          delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'old-write', type: 'function', function: {
            name: modelToolWireName('file.patch'), arguments: JSON.stringify({ target: oldTarget, oldText: '保持原文', newText: '迟到写入' }),
          } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }))
        const abort = () => { firstAborted = true; reject(new DOMException('stopped', 'AbortError')) }
        if (init?.signal?.aborted) abort(); else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const { directory, documents, service, conversation } = await fixture(fetchMock as unknown as typeof globalThis.fetch)
    const filename = path.join(directory, '停止屏障.md'); await fs.writeFile(filename, '保持原文')
    const document = await documents.open(filename)
    const refs = [{ documentId: document.documentId, epoch: document.epoch, revision: document.revision, writable: [{ kind: 'document' as const }] }]
    const send = (submissionId: string, expectedRevision: number, text: string, mode: 'queue' | 'adjust' = 'queue') => service.operate({
      type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId, expectedRevision, text, documents: refs, attachments: [], mode,
    }) as Promise<ExecutionSendResult>
    const first = await send('21111111-1111-4111-8111-111111111111', conversation.revision, '原目标')
    await waitUntil(async () => fetchMock.mock.calls.length === 1)
    oldTarget = await documents.tools.issueTarget(first.run!.runId, document.documentId, { kind: 'markdown-range', from: 0, to: 4 })
    const queuedA = await send('22222222-2222-4222-8222-222222222222', first.conversation.revision, '稍后继续 A')
    const queuedB = await send('23333333-3333-4333-8333-333333333333', queuedA.conversation.revision, '稍后继续 B')
    expect(queuedA.submission).toMatchObject({ state: 'queued', position: 1 })
    expect(queuedB.submission).toMatchObject({ state: 'queued', position: 2 })
    const removed = await service.operate({ type: 'delete-submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: queuedB.submission.submissionId }) as ExecutionSubmissionRecord
    expect(removed.state).toBe('cancelled')
    const adjusted = await send('24444444-4444-4444-8444-444444444444', queuedB.conversation.revision, '先停止，改按新范围继续', 'adjust')
    expect(adjusted.run).toMatchObject({ runId: first.run!.runId, input: { instruction: '原目标', documents: first.run!.input.documents },
      steering: [{ submissionId: adjusted.submission.submissionId, text: '先停止，改按新范围继续' }] })
    expect(adjusted.run!.input.selection).toEqual(first.run!.input.selection)
    expect(firstAborted).toBe(false)
    releaseFirst()
    const settled = await service.engine.wait(adjusted.run!.runId)
    expect(settled.tools[0]).toMatchObject({ call: { name: 'file.patch' }, state: 'returned', notInvokedReason: 'steering' })
    const lateResult = await documents.tools.execute(first.run!.runId, 'late-after-terminal', { name: 'file.patch', input: { target: oldTarget, oldText: '保持原文', newText: '迟到写入' } })
    await waitUntil(async () => (await service.operate({ type: 'submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: queuedA.submission.submissionId }) as ExecutionSubmissionRecord).state === 'accepted')
    await waitUntil(async () => fetchMock.mock.calls.length === 3)
    const original = await service.operate({ type: 'run', runId: first.run!.runId }) as ExecutionRunRecord
    expect(original.status).toBe('completed')
    expect(original.steering?.[0].appliedAt).toEqual(expect.any(Number))
    expect(lateResult).toMatchObject({ kind: 'error', code: 'run-stopped' })
    expect(documents.registry.get(document.documentId).read()).toMatchObject({ model: { source: '保持原文' }, revision: document.revision, undoDepth: 0 })
    expect(instructions).toHaveLength(3)
    expect(instructions[0]).toContain('原目标')
    expect(instructions[0]).not.toContain('先停止，改按新范围继续')
    expect(instructions[1]).toContain('先停止，改按新范围继续')
    expect(instructions[1]).not.toContain('稍后继续 A')
    expect(instructions[2]).toContain('稍后继续 A')
    expect(instructions.join('\n')).not.toContain('稍后继续 B')
    const next = await service.operate({ type: 'submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId, submissionId: queuedA.submission.submissionId }) as ExecutionSubmissionRecord
    await service.engine.wait(next.runId!)
    expect((await service.runs.read(next.runId!))?.continuedFrom).toBe(adjusted.run!.runId)
    expect(fetchMock.mock.calls.length).toBe(3)
  })

  it('persists a user queue pause and cancels only writable document work before close without a late run', async () => {
    let calls = 0
    const fetchMock = vi.fn((_: string | URL | Request, init?: RequestInit) => {
      calls += 1
      if (calls > 1) return Promise.resolve(completed(calls))
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('stopped', 'AbortError'))
        if (init?.signal?.aborted) abort(); else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const { directory, documents, service, conversation } = await fixture(fetchMock as unknown as typeof globalThis.fetch)
    const filename = path.join(directory, 'target.md'); await fs.writeFile(filename, '正文')
    const document = await documents.open(filename)
    const writable = [{ documentId: document.documentId, epoch: document.epoch, revision: document.revision, writable: [{ kind: 'document' as const }] }]
    const readOnly = [{ documentId: document.documentId, epoch: document.epoch, revision: document.revision, writable: [] }]
    const send = (submissionId: string, expectedRevision: number, text: string, refs: typeof writable | typeof readOnly) => service.operate({
      type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId, expectedRevision, text, documents: refs, attachments: [], mode: 'queue',
    }) as Promise<ExecutionSendResult>
    const running = await send('31111111-1111-4111-8111-111111111111', conversation.revision, '可写任务', writable)
    await waitUntil(async () => fetchMock.mock.calls.length === 1)
    const queuedWrite = await send('32222222-2222-4222-8222-222222222222', running.conversation.revision, '排队可写', writable)
    const queuedRead = await send('33333333-3333-4333-8333-333333333333', queuedWrite.conversation.revision, '排队只读', readOnly)
    await service.operate({ type: 'pause-queue', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId, reason: 'user' })
    expect(await service.writableTasksForDocument(document.documentId)).toEqual({ runIds: [running.run!.runId], submissionIds: [queuedWrite.submission.submissionId] })
    expect(await service.stopTasksForDocument(document.documentId)).toEqual({ runIds: [running.run!.runId], submissionIds: [queuedWrite.submission.submissionId] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const paused = await service.operate({ type: 'submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: queuedRead.submission.submissionId }) as ExecutionSubmissionRecord
    expect(paused).toMatchObject({ state: 'queued', queuePausedReason: 'user' })
    await service.operate({ type: 'resume-queue', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId })
    await waitUntil(async () => (await service.operate({ type: 'submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: queuedRead.submission.submissionId }) as ExecutionSubmissionRecord).state === 'accepted')
    await waitUntil(async () => fetchMock.mock.calls.length === 2)
    const accepted = await service.operate({ type: 'submission', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
      submissionId: queuedRead.submission.submissionId }) as ExecutionSubmissionRecord
    await service.engine.wait(accepted.runId!)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
