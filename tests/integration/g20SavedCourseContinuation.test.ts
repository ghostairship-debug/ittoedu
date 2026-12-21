// @vitest-environment node
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { installDocumentSaveEvents } from '../../src/main/workbench/execution/DocumentSaveEvents'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDocumentReference, ExecutionSendResult } from '../../src/shared/workbench/executionDesktop'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0)) await cleanup() })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

async function fixture(mode: 'surface' | 'block' = 'surface', saveProjection = true,
  heldContinuation?: { next: ReturnType<typeof deferred>; finish: ReturnType<typeof deferred> }, automaticReference = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-saved-course-'))
  const documents = new DocumentHostService(path.join(root, 'documents'))
  const surfaceId = 'start', instanceId = randomUUID()
  const block = { id: instanceId, pageId: surfaceId, path: 'note.html', frame: { x: 0, y: 0, w: 360, h: 120, z: 1 } }
  const document = await documents.createGlx(createGlxModel({ title: 'Original work', entry: 'index.html', files: {
    'note.html': Buffer.from('<p>ABCDEF</p>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } }))
  const project = modelToProjectData(document.model).manifest
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString(),
  } })
  const connection = await settings.saveConnection({ apiKey: 'fixture-key', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unknown', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.connection.id, model: 'fixture-model' },
    vision: null, imageGenerate: null, imageEdit: null } })
  let calls = 0
  const localFetch: typeof fetch = async (_url, init) => {
    calls++
    if (calls === 1) return new Response('', { status: 401 })
    const chunk = { id: `response-${calls}`, model: 'fixture-model', choices: [{ index: 0,
      delta: { role: 'assistant', content: 'continued' }, finish_reason: 'stop' }] }
    if (heldContinuation && calls === 2) {
      const encode = (text: string, finish: string | null = null) => new TextEncoder().encode(`data: ${JSON.stringify({
        ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: finish }],
      })}\n\n`)
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(encode('first display'))
        void heldContinuation.next.promise.then(() => controller.enqueue(encode('second display')))
        void heldContinuation.finish.promise.then(() => {
          controller.enqueue(encode('', 'stop'))
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); controller.close()
        })
      } }), { headers: { 'Content-Type': 'text/event-stream' } })
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const createService = (host: DocumentHostService) => new ExecutionDesktopService({ directory: path.join(root, 'execution'), documents: host, settings,
    fetch: localFetch, authorizeWorkspaceRoot: async directory => ({ resolvedPath: await fs.realpath(directory) }) })
  const service = createService(documents)
  const opened = [{ documents, service }]
  const diagnostics: unknown[] = []
  const projection = saveProjection ? installDocumentSaveEvents({ documents, execution: service, onError: error => diagnostics.push(error) }) : undefined
  cleanups.push(async () => {
    await projection?.flush(); projection?.dispose()
    for (const pair of opened) { await pair.service.shutdown(); await closeTestDocuments(pair.documents) }
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'g20-saved-course-')) throw new Error('Unsafe fixture root')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  })
  const space = await service.operate({ type: 'workspace', root }) as { workspace: { workspaceId: string } }
  const conversation = await service.operate({ type: 'create-conversation', workspaceId: space.workspace.workspaceId }) as ConversationRecord
  const target = mode === 'block' ? { kind: 'course-instance' as const, surfaceId, instanceId }
    : { kind: 'course-surface' as const, surfaceId }
  const reference: ExecutionDocumentReference = { documentId: document.documentId, epoch: document.epoch,
    revision: document.revision, writable: [target], selection: [target], ...(automaticReference ? { pinned: false } : {}) }
  const send = { type: 'send', workspaceId: conversation.workspaceId, conversationId: conversation.conversationId,
    submissionId: randomUUID(), expectedRevision: conversation.revision, text: 'Continue the selected content', documents: [reference],
    attachments: [], permission: 'workspace' as const }
  const sent = await service.operate(send) as ExecutionSendResult
  const failed = await service.engine.wait(sent.run!.runId)
  expect(failed.status).toBe('failed')
  expect(failed.tools).toEqual([])
  const filename = path.join(root, 'lesson.glx')
  const edit = async (documentId: string, field: 'title' | 'page' | 'block' | 'remove', value = '') => {
    const port = createGlxProjectSession(documents.registry.get(documentId), { actor: 'human' })
    const next = port.snapshot()
    if (field === 'title') next.manifest.title = value
    if (field === 'page') next.deck.pages[0]!.title = value
    if (field === 'block') next.files['note.html'] = value
    if (field === 'remove') next.canvas.blocks = []
    await port.commit(next, port.revision)
  }
  const retry = async (submissionId = randomUUID(), retryOfRunId = failed.runId) => {
    await service.events.flushPending()
    const current = await service.operate({ type: 'conversation', workspaceId: send.workspaceId, conversationId: send.conversationId }) as ConversationRecord
    return service.operate({ ...send, submissionId, expectedRevision: current.revision, retryOfRunId }) as Promise<ExecutionSendResult>
  }
  const restart = () => {
    const documents = new DocumentHostService(path.join(root, 'documents'))
    const pair = { documents, service: createService(documents) }
    opened.push(pair)
    return pair
  }
  return { root, documents, document, project, service, projection, diagnostics, failed, send, reference, restart,
    filename, edit, retry, calls: () => calls, surfaceId, instanceId }
}

it('continues the original frozen task after cold reopen changes only the automatic current document', async () => {
  const f = await fixture('surface', true, undefined, true)
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  await f.service.engine.settleDocumentBindings()
  await f.service.events.flushPending()
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  const cold = f.restart(), reopened = await cold.documents.open(f.filename)
  const currentDocument = await cold.documents.createGlx(createGlxModel({ title: 'Another current document' }))
  const currentReference: ExecutionDocumentReference = { documentId: currentDocument.documentId, epoch: currentDocument.epoch,
    revision: currentDocument.revision, writable: [{ kind: 'document' }], pinned: false }
  const current = await cold.service.operate({ type: 'conversation', workspaceId: f.send.workspaceId,
    conversationId: f.send.conversationId }) as ConversationRecord
  const draft = await cold.service.operate({ type: 'draft', workspaceId: f.send.workspaceId, conversationId: f.send.conversationId,
    expectedRevision: current.revision, text: f.send.text, attachments: f.send.attachments, documents: [currentReference] }) as ConversationRecord
  const retryInput = { ...f.send, permission: undefined, submissionId: randomUUID(), expectedRevision: draft.revision,
    retryOfRunId: f.failed.runId }
  const retried = await cold.service.operate(retryInput) as ExecutionSendResult
  const completed = await cold.service.engine.wait(retried.run!.runId)
  const repeated = await cold.service.operate(retryInput) as ExecutionSendResult
  expect(repeated.submission.submissionId).toBe(retried.submission.submissionId)
  expect(repeated.run?.runId).toBe(retried.run?.runId)
  expect(completed.status, JSON.stringify(completed.failure)).toBe('completed')
  expect(completed.input.documents).toEqual([{ documentId: reopened.documentId, epoch: reopened.epoch,
    revision: reopened.revision, writable: f.reference.writable, selection: f.reference.selection }])
  expect(completed.input.permission).toBe(f.send.permission)
  expect(completed.input.inputContext?.attachments).toEqual(f.send.attachments)
  expect((await cold.service.submissions.read(retried.submission.submissionId))?.documents).toEqual(f.send.documents)
  expect(await cold.documents.internalAPI.read(currentDocument.documentId)).toMatchObject({ revision: currentDocument.revision,
    undoDepth: 0, model: { source: currentDocument.model.source } })
  expect(completed.tools).toEqual([])
  expect(f.calls()).toBe(2)
})

it.each(['text', 'attachment', 'pinned reference'] as const)('preserves a newer %s draft when continuing the original task', async change => {
  const f = await fixture('surface', true, undefined, true)
  await f.service.events.flushPending()
  const current = await f.service.operate({ type: 'conversation', workspaceId: f.send.workspaceId,
    conversationId: f.send.conversationId }) as ConversationRecord
  const added = change === 'attachment' ? await f.service.attachments.receiveBytes({ name: 'new-draft.txt',
    bytes: Buffer.from('New draft attachment'), source: { kind: 'paste' } }) : null
  const draft = await f.service.operate({ type: 'draft', workspaceId: f.send.workspaceId, conversationId: f.send.conversationId,
    expectedRevision: current.revision, text: change === 'text' ? 'A different task' : f.send.text,
    attachments: added ? [{ attachmentId: added.id, representationId: 'original-text' }] : f.send.attachments,
    documents: [{ ...f.reference, ...(change === 'pinned reference' ? { pinned: true } : {}) }] }) as ConversationRecord
  const submissionId = randomUUID()
  await expect(f.service.operate({ ...f.send, submissionId, expectedRevision: draft.revision,
    retryOfRunId: f.failed.runId })).rejects.toThrow('输入框已有另一份草稿')
  expect(await f.service.operate({ type: 'conversation', workspaceId: f.send.workspaceId,
    conversationId: f.send.conversationId })).toEqual(draft)
  expect(await f.service.submissions.read(submissionId)).toBeNull()
  expect((await f.service.submissions.read(f.send.submissionId))?.documents).toEqual(f.send.documents)
  expect(await f.documents.internalAPI.read(f.document.documentId)).toMatchObject({ revision: f.document.revision, undoDepth: 0 })
  expect(f.calls()).toBe(1)
})

it('retries a normally saved and reopened GLX work with the original scope and fresh session, waiting for the emitted save binding', async () => {
  const f = await fixture(), entered = deferred(), release = deferred()
  const persist = f.service.engine.recordDocumentBinding.bind(f.service.engine)
  vi.spyOn(f.service.engine, 'recordDocumentBinding').mockImplementation(async (...args) => {
    entered.resolve(); await release.promise; return persist(...args)
  })
  await f.edit(f.document.documentId, 'title', 'Saved human edit')
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await entered.promise
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  const reopened = await f.documents.open(f.filename)
  expect(reopened.documentId).not.toBe(f.document.documentId)
  expect(reopened.epoch).not.toBe(f.document.epoch)
  await f.edit(reopened.documentId, 'page', 'Later unsaved human edit')
  const waiting = deferred(), settle = f.documents.settleSaveObservations.bind(f.documents)
  vi.spyOn(f.documents, 'settleSaveObservations').mockImplementation(() => { waiting.resolve(); return settle() })
  const submissionId = randomUUID(), continuing = f.retry(submissionId)
  try { await waiting.promise; expect(f.calls()).toBe(1) } finally { release.resolve() }
  const sent = await continuing, completed = await f.service.engine.wait(sent.run!.runId)
  expect(completed.status).toBe('completed')
  expect(f.calls()).toBe(2)
  expect(completed.input.documents).toEqual([{ documentId: reopened.documentId, epoch: reopened.epoch,
    revision: reopened.revision + 1, writable: f.reference.writable, selection: f.reference.selection }])
  expect((await f.service.submissions.read(submissionId))?.documents).toEqual(f.send.documents)
  expect((await f.service.engine.read(f.failed.runId))?.documentBindings?.[f.document.documentId])
    .toMatchObject({ path: f.filename, kind: 'glx-v2', projectId: f.project.projectId, epoch: f.document.epoch, savedRevision: 1 })
  const continued = await f.documents.internalAPI.read(reopened.documentId)
  expect(continued.dirty).toBe(true)
  expect(modelToProjectData(continued.model)).toMatchObject({ manifest: { title: 'Saved human edit' }, deck: { pages: [{ title: 'Later unsaved human edit' }] } })
  expect((await f.service.events.snapshot(f.send.conversationId)).items.filter(item => item.type === 'document.save')).toEqual([])
})

it('continues the original saved scope after a formal file rename and cold reopen without replay', async () => {
  const f = await fixture()
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  const root = await f.documents.files.registerRoot(f.root)
  const children = await f.documents.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = children.entries.find(entry => entry.status === 'accessible' && entry.name === 'lesson.glx')!
  if (source.status !== 'accessible') throw new Error('Expected saved fixture entry')
  const renamedPath = path.join(f.root, 'renamed.glx')
  expect(await f.documents.files.rename({ operationId: randomUUID(), workspaceId: root.workspaceId,
    sourceEntryId: source.entryId, name: 'renamed.glx' })).toMatchObject({ status: 'success' })
  expect(await f.documents.internalAPI.read(f.document.documentId)).toMatchObject({
    dirty: false, binding: { path: renamedPath }, model: { source: expect.stringContaining(f.project.projectId) },
  })
  await f.service.engine.settleDocumentBindings()
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  const cold = f.restart(), reopened = await cold.documents.open(renamedPath)
  const current = await cold.service.operate({ type: 'conversation', workspaceId: f.send.workspaceId,
    conversationId: f.send.conversationId }) as ConversationRecord
  const retried = await cold.service.operate({ ...f.send, submissionId: randomUUID(), expectedRevision: current.revision,
    retryOfRunId: f.failed.runId }) as ExecutionSendResult
  const completed = await cold.service.engine.wait(retried.run!.runId)
  expect(completed.status, JSON.stringify(completed.failure)).toBe('completed')
  expect(completed.input.documents).toEqual([{ documentId: reopened.documentId, epoch: reopened.epoch,
    revision: reopened.revision, writable: f.reference.writable, selection: f.reference.selection }])
  expect((await cold.service.runs.read(f.failed.runId))?.documentBindings?.[f.document.documentId])
    .toMatchObject({ path: renamedPath, projectId: f.project.projectId })
  expect((await cold.service.submissions.read(retried.submission.submissionId))?.documents).toEqual(f.send.documents)
  expect(completed.tools).toEqual([])
  expect(f.calls()).toBe(2)
  expect(await cold.documents.internalAPI.read(reopened.documentId)).toMatchObject({
    dirty: false, undoDepth: 0, model: { source: expect.stringContaining(f.project.projectId) },
  })
})

it('continues a clean closed saved target after a formal rename without manual reopen', async () => {
  const f = await fixture()
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  await f.service.engine.settleDocumentBindings()
  const savedBinding = (await f.service.runs.read(f.failed.runId))!.documentBindings![f.document.documentId]!
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  expect(f.documents.registry.list()).toEqual([])
  const root = await f.documents.files.registerRoot(f.root)
  const children = await f.documents.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = children.entries.find(entry => entry.status === 'accessible' && entry.name === 'lesson.glx')!
  if (source.status !== 'accessible') throw new Error('Expected saved fixture entry')
  const renamedPath = path.join(f.root, 'renamed.glx')
  expect(await f.documents.files.rename({ operationId: randomUUID(), workspaceId: root.workspaceId,
    sourceEntryId: source.entryId, name: 'renamed.glx' })).toMatchObject({ status: 'success' })
  expect(f.documents.registry.list()).toEqual([])
  const retried = await f.retry()
  const completed = await f.service.engine.wait(retried.run!.runId)
  expect(completed.status, JSON.stringify(completed.failure)).toBe('completed')
  const reopened = f.documents.registry.list().find(snapshot => snapshot.binding.kind === 'file' && snapshot.binding.path === renamedPath)!
  expect(reopened).toMatchObject({ dirty: false, undoDepth: 0, model: { source: expect.stringContaining(f.project.projectId) } })
  expect(reopened.documentId).not.toBe(f.document.documentId)
  expect(completed.input.documents).toEqual([{ documentId: reopened.documentId, epoch: reopened.epoch,
    revision: reopened.revision, writable: f.reference.writable, selection: f.reference.selection }])
  expect((await f.service.runs.read(f.failed.runId))?.documentBindings?.[f.document.documentId])
    .toEqual({ ...savedBinding, path: renamedPath })
  expect((await f.service.submissions.read(retried.submission.submissionId))?.documents).toEqual(f.send.documents)
  expect(completed.tools).toEqual([])
  expect(f.calls()).toBe(2)
})

it('keeps saved binding durable when display persistence fails and idempotently restores its completed child after cold reopen', async () => {
  const held = { next: deferred(), finish: deferred() }, f = await fixture('surface', true, held)
  const firstDisplayed = deferred(), displayRejected = deferred()
  const append = f.service.events.batchAppend.bind(f.service.events)
  let rejectDisplay = false, rejectedDisplay = false, displayFailures = 0
  vi.spyOn(f.service.events, 'batchAppend').mockImplementation(async inputs => {
    const display = inputs.some(input => input.type === 'text' && input.data.status === 'running')
    if (display && rejectDisplay && !rejectedDisplay) {
      rejectedDisplay = true; displayFailures++; displayRejected.resolve()
      throw new Error('display persistence failed')
    }
    const events = await append(inputs)
    if (display) firstDisplayed.resolve()
    return events
  })
  await f.edit(f.document.documentId, 'title', 'Saved despite display failure')
  const streamed = await f.retry()
  try {
    await firstDisplayed.promise
    rejectDisplay = true; held.next.resolve()
    await displayRejected.promise
    // Display persistence is allowed to fail while the provider stream remains held.
    await f.documents.saveToPath(f.document.documentId, f.filename)
    await f.documents.settleSaveObservations()
    const stored = await f.service.runs.read(streamed.run!.runId)
    const expected = { path: f.filename, kind: 'glx-v2', projectId: f.project.projectId,
      epoch: f.document.epoch, savedRevision: 1 }
    expect(stored?.documentBindings?.[f.document.documentId]).toMatchObject(expected)
    expect((await f.service.runs.read(f.failed.runId))?.documentBindings?.[f.document.documentId]).toMatchObject(expected)
    expect((await f.documents.internalAPI.read(f.document.documentId)).dirty).toBe(false)
  } finally { held.next.resolve(); held.finish.resolve() }
  const streamedResult = await f.service.engine.wait(streamed.run!.runId)
  expect(displayFailures).toBe(1)
  expect(streamedResult.status).toBe('completed')
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  const reopened = await f.documents.open(f.filename)
  expect(reopened.documentId).not.toBe(f.document.documentId)
  expect(reopened.epoch).not.toBe(f.document.epoch)
  await expect(f.retry(randomUUID(), streamed.run!.runId)).rejects.toThrow('原任务尚不可继续')
  expect(f.calls()).toBe(2)
  const retried = await f.retry()
  expect(retried.run!.runId).toBe(streamed.run!.runId)
  expect(retried.submission.submissionId).toBe(streamed.submission.submissionId)
  const completed = await f.service.engine.wait(retried.run!.runId)
  expect(completed.status).toBe('completed')
  expect(completed.input.documents).toEqual(streamedResult.input.documents)
  expect(completed.tools).toEqual([])
  expect(f.calls()).toBe(2)
  expect((await f.service.submissions.read(retried.submission.submissionId))?.documents).toEqual(f.send.documents)
  const snapshot = await f.documents.internalAPI.read(reopened.documentId)
  expect(snapshot).toMatchObject({ undoDepth: 0, model: { source: expect.stringContaining(f.project.projectId) } })
  expect(modelToProjectData(snapshot.model).manifest.title).toBe('Saved despite display failure')
})

it.each(['missing-binding', 'different-project'] as const)('refuses %s without inferring authority from a path or calling the provider again', async reason => {
  const f = await fixture('surface')
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  if (reason === 'missing-binding') {
    // Save identity is independent of timeline display. Model an old/incomplete run
    // record that really lacks its host association, rather than removing a UI observer.
    const record = (await f.service.runs.read(f.failed.runId))!
    delete record.documentBindings
    await f.service.runs.save(record)
  }
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  if (reason === 'different-project') {
    const other = await f.documents.createGlx(createGlxModel({ title: 'Different work' }))
    await f.documents.saveToPath(other.documentId, f.filename, true)
  }
  await f.documents.open(f.filename)
  await expect(f.retry()).rejects.toMatchObject({ code: 'execution-operation-refused' })
  expect(f.calls()).toBe(1)
})

it('continues the selected GLX block after reopening with a human edit in that block', async () => {
  const f = await fixture('block')
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  const reopened = await f.documents.open(f.filename)
  await f.edit(reopened.documentId, 'block', '<p>XXABCDEF</p>')
  const sent = await f.retry(), completed = await f.service.engine.wait(sent.run!.runId)
  expect(completed.status).toBe('completed')
  expect(completed.input.documents).toMatchObject([{ documentId: reopened.documentId, epoch: reopened.epoch,
    writable: f.reference.writable, selection: f.reference.selection }])
  expect((await f.service.submissions.read(sent.submission.submissionId))?.documents).toEqual(f.send.documents)
  const latest = await f.documents.internalAPI.read(reopened.documentId)
  expect(modelToProjectData(latest.model).files['note.html']).toBe('<p>XXABCDEF</p>')
})

it('refuses continuation after the selected GLX block was deleted', async () => {
  const f = await fixture('block')
  await f.edit(f.document.documentId, 'remove')
  await f.documents.saveToPath(f.document.documentId, f.filename)
  await f.documents.settleSaveObservations()
  await f.documents.operate({ type: 'close', documentId: f.document.documentId })
  await expect(f.retry()).rejects.toMatchObject({ code: 'execution-document-range-changed' })
  expect(f.calls()).toBe(1)
})
