// @vitest-environment node
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, expect, it, vi } from 'vitest'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { isExecutionInputError } from '../../src/shared/workbench/executionInputMessages'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ElementChangeView, ElementRevertResult, ExecutionDocumentReference, ExecutionSendResult } from '../../src/shared/workbench/executionDesktop'

const modelOperation = new AsyncLocalStorage<string>()
const operationActor = () => modelOperation.getStore() ? { actor: 'agent' as const, runId: modelOperation.getStore()! } : { actor: 'human' as const }
const failures: unknown[] = []
const hosts: DocumentHostService[] = []
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0)) await closeTestDocuments(host)
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  if (failures.length) throw failures.splice(0)[0]
})

const reply = () => new Response(`data: ${JSON.stringify({ id: randomUUID(), model: 'fixture-model', choices: [{ index: 0,
  delta: { role: 'assistant', content: '好的' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })


async function fixture(model: (request: { instruction: string }) => Promise<void> = async () => {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-m15-element-')); roots.push(root)
  const documents = new DocumentHostService(path.join(root, 'documents'))
  hosts.push(documents)
  const blocks = ['a', 'b', 'c'].map((id, i) => ({ id, pageId: 'start', path: id + '.html',
    frame: { x: 40, y: 40 + i * 120, w: 400, h: 80, z: i + 1 } }))
  const created = await documents.createGlx(createGlxModel({ title: '卡片课件', entry: 'index.html', files: {
    'a.html': Buffer.from('<p>标题</p>'),
    'b.html': Buffer.from('<p>要点</p>'),
    'c.html': Buffer.from('<p>结语</p>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } }))
  const opened = await documents.saveGlx(created.documentId, path.join(root, 'lesson.glx'))
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: { isEncryptionAvailable: () => true,
    encryptString: text => Buffer.from(text), decryptString: bytes => Buffer.from(bytes).toString() } })
  const connection = await settings.saveConnection({ apiKey: 'fixture', connection: { provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
    accountId: 'account', authKind: 'api-key', billing: { kind: 'token-plan' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unknown', reasoning: 'unknown' } } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.connection.id, model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } })
  // The model's turn: `model` may change the document the way a run's tools would, then the model replies.
  const respond = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: unknown }> }
    const requests = body.messages?.filter(message => message.role === 'user').map(message => JSON.stringify(message.content)).join('\n') ?? ''
    const activeRuns = (await service.runs.list()).filter(run => !['completed', 'failed', 'partial', 'stopped'].includes(run.status))
    const active = activeRuns.find(run => requests.includes(run.input.instruction))
    if (!active) throw new Error(JSON.stringify({ requests: requests.slice(0, 240), active: activeRuns.map(run => run.input.instruction.slice(0, 120)) }))
    const instruction = active.input.instruction
    await modelOperation.run(active.runId, () => model({ instruction }))
    return reply()
  }
  const options = { directory: path.join(root, 'execution'), documents, settings, fetch: (url: unknown, init?: RequestInit) => respond(url, init).catch(error => {
      failures.push(error)
      return new Response('Local fixture failed', { status: 400 })
    }),
    authorizeWorkspaceRoot: async (value: string) => ({ resolvedPath: value }) }
  const service = new ExecutionDesktopService(options)
  const space = await service.operate({ type: 'workspace', root }) as { workspace: { workspaceId: string } }
  const workspaceId = space.workspace.workspaceId
  const session = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  return { root, documents, opened, options, service, workspaceId, session }
}

/** The object an element card edits, as its reference: readable and the only writable target. */
function objectReference(snapshot: DocumentSnapshot, itemId: string): ExecutionDocumentReference {
  const target = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: itemId }
  return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, writable: [target], selection: [target] }
}

async function edit(documents: DocumentHostService, documentId: string, change: (project: ProjectData) => void) {
  const port = createGlxProjectSession(documents.registry.get(documentId), operationActor())
  const next = port.snapshot()
  change(next)
  await port.commit(next, port.revision)
}

it.each(['bottom', 'card'])('L04 %s document grant tracks all writes without making the first selected item the new target', async mode => {
  let f!: Awaited<ReturnType<typeof fixture>>
  f = await fixture(async () => edit(f.documents, f.opened.documentId, project => {
    project.canvas.blocks[0]!.frame.x = 420
    project.canvas.blocks[1]!.frame.y = 500
    project.files['c.html'] = '<p>按示范统一</p>'
  }))
  const conversation = mode === 'bottom' ? f.session : await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label: '多选' } }) as ConversationRecord
  const a = objectReference(f.opened, 'a'), b = objectReference(f.opened, 'b')
  const request = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: conversation.conversationId,
    submissionId: randomUUID(), expectedRevision: conversation.revision, text: '按两处示范统一其他内容',
    documents: [{ ...a, writable: [{ kind: 'document' }], selection: [...a.selection!, ...b.selection!] }], attachments: [] }) as ExecutionSendResult
  if (request.run) await f.service.engine.wait(request.run.runId)
  const { submissionId } = request.submission
  await vi.waitFor(async () => expect(await f.service.operate({ type: 'element-change', submissionId })).toMatchObject({ state: 'applied' }))
  expect(await f.service.operate({ type: 'element-change', submissionId })).not.toHaveProperty('target')
  await edit(f.documents, f.opened.documentId, project => { project.canvas.blocks[0]!.frame.x = 800 })
  expect(await f.service.operate({ type: 'element-revert', submissionId, direction: 'undo' })).toMatchObject({ status: 'applied' })
  const live = createGlxProjectSession(f.documents.registry.get(f.opened.documentId)).snapshot()
  expect(live.canvas.blocks[0]!.frame.x).toBe(800)
  expect(live.canvas.blocks[1]!.frame.y).toBe(160)
  expect(live.files['c.html']).toBe('<p>结语</p>')
})

it('R11 unsubmitted card input survives restart as a visible draft without sending or losing frozen references', async () => {
  const f = await fixture()
  const card = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label: '标题' } }) as ConversationRecord
  const refs = [objectReference(f.opened, 'a')]
  const saved = await f.service.operate({ type: 'draft', workspaceId: f.workspaceId, conversationId: card.conversationId,
    expectedRevision: card.revision, text: '保留这个尚未发送的问题', documents: refs, attachments: [] }) as ConversationRecord
  const restarted = new ExecutionDesktopService(f.options)
  const visible = await restarted.operate({ type: 'conversations', workspaceId: f.workspaceId }) as ConversationRecord[]
  const recovered = visible.find(value => value.conversationId === card.conversationId)
  expect(recovered?.inputDraft).toBe(saved.inputDraft)
  expect(recovered?.element).toBeUndefined()
  expect(recovered?.title).toBe('未发送的 AI 卡草稿 · 标题')
  expect(recovered?.frozenContextRefs).toEqual(saved.frozenContextRefs)
  expect(await restarted.runs.list()).toHaveLength(0)
  const restartedAgain = new ExecutionDesktopService(f.options)
  expect((await restartedAgain.operate({ type: 'conversations', workspaceId: f.workspaceId }) as ConversationRecord[])
    .find(value => value.conversationId === card.conversationId)?.revision).toBe(recovered?.revision)
})

it('M15 an element card conversation is not listed with the sessions and ends with its document and with the app', async () => {
  const f = await fixture()
  const element = { kind: 'element', documentId: f.opened.documentId, label: '标题' } as const
  const card = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId, title: '标题', element }) as ConversationRecord
  expect(card.element).toEqual(element)
  const other = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: 'another-document', label: '图片' } }) as ConversationRecord
  // The session list shows the ordinary session only; Main keeps all of them.
  const listed = await f.service.operate({ type: 'conversations', workspaceId: f.workspaceId }) as ConversationRecord[]
  expect(listed.map(record => record.conversationId)).toEqual([f.session.conversationId])
  const space = await f.service.operate({ type: 'workspace', root: f.root }) as { conversations: ConversationRecord[] }
  expect(space.conversations.map(record => record.conversationId)).toEqual([f.session.conversationId])
  expect((await f.service.conversations.listConversations(f.workspaceId)).length).toBe(3)
  await expect(f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label: '' } })).rejects.toThrow()

  // A queued request of a card is cancelled when its document closes, and nothing of the card remains.
  await f.service.operate({ type: 'pause-queue', workspaceId: f.workspaceId, conversationId: card.conversationId })
  const queued = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: card.conversationId, submissionId: randomUUID(),
    expectedRevision: card.revision, text: '改成红色', documents: [objectReference(f.opened, 'a')], attachments: [] }) as ExecutionSendResult
  expect(queued.submission.state).toBe('queued')
  await f.service.clearElementConversations(f.opened.documentId)
  expect(await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: card.conversationId })).toBeNull()
  expect(await f.service.submissions.read(queued.submission.submissionId)).toMatchObject({ state: 'cancelled', failure: { code: 'element-card-closed' } })
  expect(await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: other.conversationId })).not.toBeNull()

  // After a restart no card survives; ordinary sessions do.
  const restarted = new ExecutionDesktopService(f.options)
  await restarted.operate({ type: 'conversations', workspaceId: f.workspaceId })
  expect(await restarted.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: other.conversationId })).toBeNull()
  expect(await restarted.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: f.session.conversationId })).not.toBeNull()
})

it('M15 the document host tells its listeners when a document closes', async () => {
  const f = await fixture()
  const closed: string[] = []
  const stop = f.documents.subscribeClosed(documentId => closed.push(documentId))
  await f.documents.operate({ type: 'close', documentId: f.opened.documentId })
  expect(closed).toEqual([f.opened.documentId])
  stop()
})

it('M15 a request for an object is judged by that object: other edits do not refuse it, deleting it does', async () => {
  const f = await fixture()
  const card = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label: '标题' } }) as ConversationRecord
  const captured = await f.documents.registry.get(f.opened.documentId).drain()
  const reference = objectReference(captured, 'a')
  // Someone changes another object after the card captured "a"; the whole document's revision moves on.
  await edit(f.documents, f.opened.documentId, project => {
    project.files['b.html'] = '<p>要点（已改）</p>'
  })
  const accepted = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: card.conversationId, submissionId: randomUUID(),
    expectedRevision: card.revision, text: '改成红色', documents: [reference], attachments: [] }) as ExecutionSendResult
  expect(['accepted', 'queued']).toContain(accepted.submission.state)
  if (accepted.run) await f.service.engine.wait(accepted.run.runId)
  // Main records the reply in the conversation just after the run ends; the next send names the revision after it.
  await vi.waitFor(async () => expect((await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: card.conversationId }))!
    .messages.some(message => message.role === 'assistant')).toBe(true))

  // Once "a" is gone, a request captured before is refused as changed.
  await edit(f.documents, f.opened.documentId, project => {
    project.canvas.blocks = project.canvas.blocks.filter(block => block.id !== 'a')
  })
  const latest = await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: card.conversationId })
  const refused = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: card.conversationId, submissionId: randomUUID(),
    expectedRevision: latest!.revision, text: '再改大一点', documents: [reference], attachments: [] }).then(() => null, error => error)
  expect(isExecutionInputError(refused, 'document-range-changed')).toBe(true)
})

it('M15 a card undoes only what its request changed, preserves later edits to the same source, and every step is one ordinary edit', async () => {
  let releaseA!: () => void
  const aRunning = new Promise<void>(resolve => { releaseA = resolve })
  let f!: Awaited<ReturnType<typeof fixture>>
  const recolor = (id: string, color: string, text?: string) => edit(f.documents, f.opened.documentId, project => {
    project.files[id + '.html'] = `<p style="color:${color}">${text ?? '结语'}</p>`
  })
  // What each request's run does to the course while the model works.
  f = await fixture(async ({ instruction }) => {
    if (instruction.includes('A-慢')) await aRunning
    if (instruction.includes('B-改红')) await recolor('b', '#dc2626', '要点（AI）')
    if (instruction.includes('C-改蓝')) await recolor('c', '#2563eb')
  })
  const current = async (itemId: string) => {
    const session = f.documents.registry.get(f.opened.documentId)
    await session.drain()
    const project = createGlxProjectSession(session).snapshot()
    return { source: project.files[itemId + '.html'], x: project.canvas.blocks.find(b => b.id === itemId)!.frame.x }
  }
  const original = { b: await current('b'), c: await current('c') }
  const card = (label: string) => f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label } }) as Promise<ConversationRecord>
  const send = async (conversation: ConversationRecord, itemId: string, text: string) => {
    const snapshot = await f.documents.registry.get(f.opened.documentId).drain()
    const latest = await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: conversation.conversationId })
    return f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: conversation.conversationId, submissionId: randomUUID(),
      expectedRevision: latest!.revision, text, documents: [objectReference(snapshot, itemId)], attachments: [] }) as Promise<ExecutionSendResult>
  }
  const change = (result: ExecutionSendResult) => f.service.operate({ type: 'element-change', submissionId: result.submission.submissionId }) as Promise<ElementChangeView>
  const settle = async (result: ExecutionSendResult) => {
    if (result.run) await f.service.engine.wait(result.run.runId)
    if (result.run) await vi.waitFor(async () => expect((await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: result.submission.conversationId }))!.messages.some(message => message.role === 'assistant' && message.runId === result.run!.runId)).toBe(true))
    await vi.waitFor(async () => expect((await change(result)).state).not.toBe('pending'))
    return change(result)
  }
  const revert = (result: ExecutionSendResult, direction: 'undo' | 'redo', force?: boolean) => f.service.operate({ type: 'element-revert',
    submissionId: result.submission.submissionId, direction, ...(force ? { force } : {}) }) as Promise<ElementRevertResult>
  const [a, b, c] = [await card('标题'), await card('要点'), await card('结语')]

  // A is still working when B's request arrives; B runs beside it and is not refused.
  const slow = await send(a, 'a', 'A-慢')
  const toB = await send(b, 'b', 'B-改红')
  expect(toB.submission.state).toBe('accepted')
  expect(await settle(toB)).toMatchObject({ state: 'applied', fields: ['原件源码'] })
  releaseA()
  expect(await settle(slow)).toMatchObject({ state: 'none', fields: [] })

  // The teacher moves B; undoing B's request restores its words and colour and keeps the move. C stays.
  await edit(f.documents, f.opened.documentId, project => { project.canvas.blocks.find(block => block.id === 'b')!.frame.x = 300 })
  expect(await revert(toB, 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone' } })
  expect(await current('b')).toEqual({ ...original.b, x: 300 })
  expect(await current('c')).toEqual(original.c)
  expect(await revert(toB, 'undo')).toMatchObject({ status: 'unavailable' })
  // The card's undo is one ordinary edit: the document's undo takes it back and its redo repeats it.
  const session = f.documents.registry.get(f.opened.documentId)
  const history = async (type: 'undo' | 'redo') => {
    const snapshot = await session.drain()
    return session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision, operationId: randomUUID(), ...operationActor(), mutation: { type } })
  }
  expect((await history('undo')).status).toBe('applied')
  expect(await current('b')).toEqual({ source: '<p style="color:#dc2626">要点（AI）</p>', x: 300 })
  expect((await history('redo')).status).toBe('applied')
  expect(await current('b')).toEqual({ ...original.b, x: 300 })
  // The card redoes its request.
  expect(await revert(toB, 'redo')).toMatchObject({ status: 'applied', change: { state: 'applied' } })
  expect(await current('b')).toEqual({ source: '<p style="color:#dc2626">要点（AI）</p>', x: 300 })

  // C's colour is changed again by hand: the card's undo asks first and overwrites only when confirmed.
  const toC = await send(c, 'c', 'C-改蓝')
  expect(await settle(toC)).toMatchObject({ state: 'applied', fields: ['原件源码'] })
  await recolor('c', '#16a34a')
  expect(await revert(toC, 'undo')).toMatchObject({ status: 'unavailable' })
  expect(await revert(toC, 'undo', true)).toMatchObject({ status: 'unavailable' })
  expect((await current('c')).source).toBe('<p style="color:#16a34a">结语</p>')
  expect(await current('b')).toEqual({ source: '<p style="color:#dc2626">要点（AI）</p>', x: 300 })
})

it('M15 a Markdown text card follows its text through follow-ups and undoes and redoes it where the text is now', async () => {
  let f!: Awaited<ReturnType<typeof fixture>>
  let documentId = ''
  const splice = async (find: string, text: string) => {
    const session = f.documents.registry.get(documentId), snapshot = await session.drain()
    if (snapshot.model.kind !== 'markdown') throw new Error('markdown')
    const from = snapshot.model.source.indexOf(find)
    const result = await session.execute({ documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision, operationId: randomUUID(), ...operationActor(),
      mutation: { type: 'command', command: { type: 'markdown.splice', from, to: from + find.length, text } } })
    expect(result.status).toBe('applied')
  }
  f = await fixture(async ({ instruction }) => {
    if (instruction.includes('改写-1')) await splice('第二句。', '改写后的第二句。')
    if (instruction.includes('改写-2')) await splice('改写后的第二句。', '再改的第二句。')
  })
  const file = path.join(f.root, 'notes.md')
  await fs.writeFile(file, '# 标题\n\n第一句。第二句。第三句。\n')
  documentId = (await f.documents.open(file)).documentId
  const source = async () => { const snapshot = await f.documents.registry.get(documentId).drain(); if (snapshot.model.kind !== 'markdown') throw new Error('markdown'); return snapshot.model.source }
  const card = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId, element: { kind: 'element', documentId, label: '第二句' } }) as ConversationRecord
  const send = async (text: string, target: { kind: 'markdown-range'; from: number; to: number }) => {
    const snapshot = await f.documents.registry.get(documentId).drain()
    const latest = await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: card.conversationId })
    const sent = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: card.conversationId, submissionId: randomUUID(), expectedRevision: latest!.revision,
      text, documents: [{ documentId, epoch: snapshot.epoch, revision: snapshot.revision, writable: [target], selection: [target] }], attachments: [] }) as ExecutionSendResult
    if (sent.run) await f.service.engine.wait(sent.run.runId)
    if (sent.run) await vi.waitFor(async () => expect((await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: sent.submission.conversationId }))!.messages.some(message => message.role === 'assistant' && message.runId === sent.run!.runId)).toBe(true))
    const read = () => f.service.operate({ type: 'element-change', submissionId: sent.submission.submissionId }) as Promise<ElementChangeView>
    await vi.waitFor(async () => expect((await read()).state).not.toBe('pending'))
    return { submissionId: sent.submission.submissionId, change: await read() }
  }
  const start = (await source()).indexOf('第二句。')
  const first = await send('改写-1', { kind: 'markdown-range', from: start, to: start + 4 })
  expect(first.change).toMatchObject({ state: 'applied', fields: ['文字'], content: '改写后的第二句。', target: { kind: 'markdown-range', from: start, to: start + 8 } })
  // The follow-up goes to the text the first request left.
  const second = await send('改写-2', first.change.target as { kind: 'markdown-range'; from: number; to: number })
  expect(second.change).toMatchObject({ state: 'applied', content: '再改的第二句。', target: { from: start, to: start + 7 } })

  // Someone adds text before it; the card still finds its text, undoes and redoes it there.
  await splice('# 标题', '# 新的标题')
  const revert = (submissionId: string, direction: 'undo' | 'redo') => f.service.operate({ type: 'element-revert', submissionId, direction }) as Promise<ElementRevertResult>
  expect(await revert(second.submissionId, 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone', content: '改写后的第二句。', target: { from: start + 2, to: start + 10 } } })
  expect(await source()).toBe('# 新的标题\n\n第一句。改写后的第二句。第三句。\n')
  expect(await revert(second.submissionId, 'redo')).toMatchObject({ status: 'applied', change: { state: 'applied', content: '再改的第二句。' } })
  expect(await source()).toBe('# 新的标题\n\n第一句。再改的第二句。第三句。\n')
  // Once its text is gone, the card says so instead of guessing.
  await splice('再改的第二句。', '别的内容')
  expect(await revert(second.submissionId, 'undo')).toMatchObject({ status: 'unavailable' })
})

it('does not attribute human edits made during an AI request to that request', async () => {
  let f!: Awaited<ReturnType<typeof fixture>>
  f = await fixture(async () => {
    await modelOperation.run('', () => edit(f.documents, f.opened.documentId, project => {
      project.files['a.html'] = '<p>人工重要修改</p>'
    }))
  })
  const card = await f.service.operate({ type: 'create-conversation', workspaceId: f.workspaceId,
    element: { kind: 'element', documentId: f.opened.documentId, label: '标题' } }) as ConversationRecord
  const sent = await f.service.operate({ type: 'send', workspaceId: f.workspaceId, conversationId: card.conversationId,
    submissionId: randomUUID(), expectedRevision: card.revision, text: '只提供建议', documents: [objectReference(f.opened, 'a')], attachments: [] }) as ExecutionSendResult
  if (sent.run) await f.service.engine.wait(sent.run.runId)
    if (sent.run) await vi.waitFor(async () => expect((await f.service.conversations.readConversation({ workspaceId: f.workspaceId, conversationId: sent.submission.conversationId }))!.messages.some(message => message.role === 'assistant' && message.runId === sent.run!.runId)).toBe(true))
  const change = () => f.service.operate({ type: 'element-change', submissionId: sent.submission.submissionId }) as Promise<ElementChangeView>
  await vi.waitFor(async () => expect((await change()).state).not.toBe('pending'))
  expect(await change()).toMatchObject({ state: 'none', fields: [] })
  expect(await f.service.operate({ type: 'element-revert', submissionId: sent.submission.submissionId, direction: 'undo' })).toMatchObject({ status: 'unavailable' })
  const model = (await f.documents.registry.get(f.opened.documentId).drain()).model
  expect(Buffer.from(model.resources.assets['a.html']!).toString()).toBe('<p>人工重要修改</p>')
})
