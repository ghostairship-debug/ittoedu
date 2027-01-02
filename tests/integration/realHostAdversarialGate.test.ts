// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { CHATGPT_RESPONSES_BASE_URL, ChatGPTResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { CodexAppServerExecutor } from '../../src/main/workbench/execution/executors/CodexAppServerExecutor'
import { normalizeWorkspacePath } from '../../src/shared/workspaceIdentity'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { FrameSampler } from '../../src/main/workbench/execution/hostObserveService'
import { AppServer } from '../fixtures/ControlledAppServer'

import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { AuthorSessionStore, HostNodeTools, ThinExecutionGraph, type ThinHost } from '../../src/main/workbench/execution/thin'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { authorFile, humanChanges, type AuthorSession } from '../../src/main/workbench/execution/thin/AuthorSessionStore'
import { savedFile } from '../../src/shared/workbench/executionTimelineReadModel'
import { currentSave, currentExport, saveFact, exportFact, savedFilePath } from '../../src/core/tools/modelToolResult'
import { insertLibraryItem, libraryPlan } from '../../src/shared/workbench/workflowComposition'
import type { WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'
import { freezeStudioSubmission, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import { workflowSaveNode } from '../../src/shared/workbench/workflow'
import type { ModelProvider, ModelSelection, ModelRequest } from '../../src/shared/workbench/modelProvider'

const page = '<!doctype html>\n<body>\n原文\n作者行\n</body>'
const to = 'index.html'
const call = (name: string, input: object) => ({ name, input })
const produce = (options = {}) => call('produce', { action: 'create', to, ...options })
const write = (text = page, file = to) => call('write', { to: file, text })
const finalWrite = () => call('write', { to, text: page, done: true })
const authorTools = ['read', 'write', 'patch', 'speak', 'sound', 'image']
const encrypted = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque+/=signature', summary: [] }
type Packet = { input: { type?: string; content?: { type: string; image_url?: string }[] }[]; tools?: { name: string }[] }
type Step = string | ReturnType<typeof call>[] | ((p: Packet) => Promise<string | ReturnType<typeof call>[]>)

async function fixture(steps: Step[], samplePageFrames?: FrameSampler, server?: AppServer) {
  const root = await mkdtemp(path.join(tmpdir(), 'thin-desktop-'))
  const directory = path.join(root, 'desktop')
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString(),
  } })
  if (!server) {
    const { connection } = await settings.saveConnection({ connection: { provider: 'openai', protocol: 'chatgpt-responses',
      baseURL: CHATGPT_RESPONSES_BASE_URL, accountId: 'fixture', authKind: 'oauth', billing: { kind: 'subscription' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' } } })
    const target = await settings.reserveOAuthLogin(connection.id, connection.revision)
    await settings.compareAndSetOAuthCredential(target.credentialRef, 0, { connectionId: target.connectionId,
      revision: target.revision, accountId: 'fixture', accessToken: 'test-token', refreshToken: 'unused', expiresAt: Date.now() + 3600000 })
    const image = { connectionId: connection.id, model: 'gpt-image-2' }
    await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'gpt-5.4' },
      vision: null, imageGenerate: image, imageEdit: image } })
  }
  const packets: Packet[] = [], images: string[] = [], headers: string[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    headers.push(new Headers(init?.headers).get('authorization') ?? '')
    if (String(url).includes('/images/')) {
      images.push(String(url))
      const canvas = createCanvas(12, 12)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = images.length === 1 ? 'red' : 'blue'
      ctx.fillRect(0, 0, 12, 12)
      return Response.json({ created: 1, data: [{ b64_json: canvas.toBuffer('image/png').toString('base64') }] })
    }
    const p: Packet = JSON.parse(String(init?.body))
    packets.push(p)
    const step = steps.shift()
    if (step === undefined) throw new Error('多余请求 ' + packets.length)
    const answer = typeof step === 'function' ? await step(p) : step
    const id = randomUUID()
    const output = typeof answer === 'string'
      ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }]
      : [encrypted, ...answer.map(c => ({ type: 'function_call', call_id: randomUUID(), name: modelToolWireName(c.name),
        arguments: JSON.stringify(c.input) }))]
    const events = [{ type: 'response.created', response: { id } },
      { type: 'response.reasoning_summary_text.delta', delta: '核对中' },
      ...(typeof answer === 'string' ? [{ type: 'response.output_text.delta', delta: answer }] : []),
      { type: 'response.completed', response: { id, status: 'completed', output,
        usage: { input_tokens: 101, output_tokens: 41, total_tokens: 142 } } }]
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const open = () => {
    const documents = new DocumentHostService(path.join(root, 'docs'))
    const service = new ExecutionDesktopService({ directory, documents, settings, fetch, samplePageFrames,
      authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
      brainExecutors: server && { 'codex-cli': new CodexAppServerExecutor({ spawn: server.spawn }) },
      oauthCredentialResolver: async c => (await settings.readOAuthCredential(c.auth.credentialRef)).credential! })
    return { service, documents }
  }
  let owner = open()
  const close = async () => {
    await owner.service.shutdown()
    for (const { documentId } of owner.documents.registry.list())
      await owner.documents.operate({ type: 'close', documentId, discardDirty: true })
  }
  onTestFinished(async () => { await close(); await rm(root, { recursive: true, force: true, maxRetries: 5 }) })
  const { workspace } = await owner.service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await owner.service.operate({
    type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (extra: Partial<ExecutionSendInput> = {}) => {
    const current = await owner.service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    return await owner.service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(),
      expectedRevision: current.revision, text: '按当前要求处理', mode: 'queue', permission: 'workspace',
      documents: [], attachments: [], ...extra }) as ExecutionSendResult
  }
  const submit = async (extra: Partial<ExecutionSendInput> = {}) => {
    const sent = await send(extra)
    expect(sent.run, sent.submission.failure?.message).toBeDefined()
    return sent.run!.runId
  }
  const run = async (extra?: Partial<ExecutionSendInput>) => owner.service.engine.wait(await submit(extra))
  const file = (name = to) => path.join(workspace.rootPath!, name)
  return { packets, images, headers, file, run, send, submit, conversationId, workspaceId, get host() { return owner.documents },
    get service() { return owner.service }, async restart() { await close(); owner = open() },
    history: (name = to) => new AuthorSessionStore(path.join(directory, 'runs', 'author-sessions'))
      .load(conversationId, normalizeWorkspacePath(file(name))) }
}

function completed(run: ExecutionRunRecord) {
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools.filter(t => t.result?.kind === 'error')])).toBe('completed')
}
const names = (p: Packet) => p.tools?.map(t => t.name) ?? []

it('creates a native XLSX and GLX from blank conversations with author-only capabilities', async () => {
  const book = 'native.xlsx', course = 'native.glx'
  const office = await fixture([[produce({ to: book })], [call('office.create', {
    name: book, content: { format: 'xlsx', sheets: [{ name: '学生', rows: [['分数'], [95]] }] },
  })], '已创建', [produce({ action: 'edit', to: book, save: false })],
  [call('office.inspect', { path: book })], [call('office.edit', { path: book, content: {
    format: 'xlsx', edits: [{ sheet: '学生', cell: 'A2', value: 96 }] } })], '只改草稿',
  [produce({ action: 'edit', to: book })], [call('office.inspect', { path: book })],
  [call('office.edit', { path: book, content: {
    format: 'xlsx', edits: [{ sheet: '学生', cell: 'A2', value: 97 }] } })], '保存'])
  const saved = await office.run()
  completed(saved)
  expect(names(office.packets[0])).not.toContain(modelToolWireName('office.create'))
  expect(names(office.packets[1]).sort()).toEqual(['file.read', 'office.create', 'office.inspect', 'office.edit', 'office.deepEdit']
    .map(modelToolWireName).sort())
  expect(saved.tools.map(t => t.call.name)).toEqual(['produce', 'office.create'])
  completed(await office.run({ text: '把分数改成96，先别保存' }))
  const files = new OfficeFileService(office.host)
  const binding = await files.bindWorking(office.file(book))
  expect(inspectOfficeContent(await files.readWorking(binding), 'xlsx')).toMatchObject({
    sheets: [{ name: '学生', cells: [{ cell: 'A1', value: '分数' }, { cell: 'A2', value: 96 }] }] })
  expect(inspectOfficeContent(await readFile(office.file(book)), 'xlsx')).toMatchObject({
    sheets: [{ name: '学生', cells: [{ cell: 'A1', value: '分数' }, { cell: 'A2', value: 95 }] }] })
  const edited = await office.run({ text: '改成97并保存原件' })
  completed(edited)
  expect(edited.tools.find(t => t.call.name === 'office.save')).toMatchObject({
    origin: 'host', result: { kind: 'read', data: { status: 'saved', saved: true, path: office.file(book) } } })
  expect(inspectOfficeContent(await readFile(office.file(book)), 'xlsx')).toMatchObject({
    sheets: [{ name: '学生', cells: [{ cell: 'A1', value: '分数' }, { cell: 'A2', value: 97 }] }] })

  const glx = await fixture([[produce({ mode: 'glx', to: course })],
    [call('project.edit', { operationId: 'title', expectedRevision: 0,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title: '我的首页' } }] })],
    [call('file.patch', { path: 'index.html', oldText: '<!doctype html><meta charset="utf-8">', newText: '<main>展板</main>' })], '已制作'])
  const result = await glx.run()
  completed(result)
  expect(names(glx.packets[0])).not.toContain(modelToolWireName('project.edit'))
  expect(names(glx.packets[1])).toContain(modelToolWireName('project.edit'))
  expect(names(glx.packets[1])).not.toContain('write')
  const data = modelToProjectData(await readGlxModel(glx.file(course)))
  expect(data.deck.pages[0].title).toBe('我的首页')
  expect(data.files['index.html']).toBe('<main>展板</main>')
}, 15000)

it('rejects GLX export when a human edits the project after explicit save', async () => {
  const course = 'draft.glx', offline = 'draft.html'
  const f = await fixture([[produce({ to: course, offline })],
    [call('project.edit', { operationId: 'title', expectedRevision: 0,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title: '已保存' } }] })],
    [call('file.save', {})], async () => {
      const doc = await f.host.open(f.file(course))
      expect(doc).toMatchObject({ revision: 1, dirty: false })
      const session = createGlxProjectSession(f.host.registry.get(doc.documentId), { actor: 'human' })
      const project = session.snapshot()
      project.deck.pages[0].title = '人工草稿'
      expect(await session.commit(project, 1)).toBe(2)
      return '已保存'
    }])
  const run = await f.run()
  expect(run.status, JSON.stringify(run.failure)).toBe('partial')
  expect(run.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({ kind: 'error', code: 'write-conflict' })
  expect(modelToProjectData(await readGlxModel(f.file(course))).deck.pages[0].title).toBe('已保存')
  expect(await f.host.open(f.file(course))).toMatchObject({ revision: 2, dirty: true })
  await expect(readFile(f.file(offline))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['changed', 'switched', 'deleted'])('does not reuse an obsolete export after restart (%s)', async mode => {
  const offline = 'ready.html', other = 'other.html'
  const f = await fixture([[call('patch', { to: 'missing.md', changes: [{ old: 'a', text: 'b' }] })],
    [call('deliver', { to, offline })], [call('deliver', { to: mode === 'switched' ? other : to, offline })]])
  await writeFile(f.file(), page)
  const first = await f.run()
  expect(first.status).toBe('partial')
  expect(await readFile(f.file(offline), 'utf8')).toContain('原文')
  await f.restart()
  if (mode === 'changed') await writeFile(f.file(), page.replace('原文', '新内容'))
  if (mode === 'switched') await writeFile(f.file(other), page)
  if (mode === 'deleted') await rm(f.file(offline))
  const send = vi.spyOn(DocumentDeliveryService.prototype, 'export')
  onTestFinished(() => send.mockRestore())
  const retry = await f.run({ retryOfRunId: first.runId })
  expect(send).toHaveBeenCalledTimes(1)
  if (mode === 'deleted') {
    completed(retry)
    expect(await readFile(f.file(offline), 'utf8')).toContain('原文')
  } else if (retry.status === 'completed') {
    const receipt = retry.tools.find(t => t.call.name === 'document.export')!
    expect(currentExport(exportFact(receipt.call.name, receipt.result))).toBe(true)
    if (mode === 'changed') expect(await readFile(exportFact(receipt.call.name, receipt.result)!.path!, 'utf8')).toContain('新内容')
  }
})

it.each(['unknown', 'lost-receipt', 'saved'] as const)('retryOfRunId reconciles the original export (%s) without reissuing it', async mode => {
  const plan = call('deliver', { to, offline: 'ready.html' })
  const f = await fixture([...(mode === 'saved' ? [[call('patch', { to: 'b.md', changes: [{ old: 'b', text: 'c' }] })]] : []), [plan], [plan]])
  await writeFile(f.file(), page)
  const original = DocumentDeliveryService.prototype.export
  const send = vi.spyOn(DocumentDeliveryService.prototype, 'export').mockImplementation(async function (this: DocumentDeliveryService, request) {
    if (mode === 'unknown') throw new Error('中断')
    const receipt = await original.call(this, request)
    if (mode === 'lost-receipt') throw new Error('写盘回执丢失')
    return receipt
  })
  onTestFinished(() => send.mockRestore())
  const first = await f.run()
  expect(first.status).toBe('partial')
  const previous = first.tools.find(t => t.call.name === 'document.export')!
  expect(previous.call.input).toMatchObject({ requestDigest: expect.any(String), destination: f.file('ready.html') })
  await f.restart()
  const retry = await f.run({ retryOfRunId: first.runId })
  expect(send).toHaveBeenCalledTimes(1)
  if (mode === 'unknown') {
    expect(retry.status).toBe('partial')
    expect(retry.remainingGoal?.join(' ')).toContain('须先核对原目标，未重放')
  } else {
    completed(retry)
    expect(await readFile(f.file('ready.html'), 'utf8')).toContain('原文')
  }
})

it('requires explicit approval before submitting an existing local reference to image edits', async () => {
  const f = await fixture([[produce()], [call('image', { to: 'edited.png', references: ['mine.png'], prompt: '变蓝' })], '未提交'])
  await writeFile(f.file('mine.png'), createCanvas(12, 12).toBuffer('image/png'))
  const runId = await f.submit()
  const approval = await vi.waitFor(async () => {
    const { events } = await f.service.events.readPage({ conversationId: f.conversationId, after: 0, limit: 80 })
    const card = events.find(e => e.data.status === 'approval')
    expect(card?.data.approval?.documents).toEqual([f.file('mine.png')])
    return card!
  })
  expect(approval.data.approval?.summary).toContain('在线改图')
  expect(f.images).toHaveLength(0)
  await f.service.operate({ type: 'approve', runId, callId: approval.itemId, decision: 'deny' })
  expect((await f.service.engine.wait(runId)).status).toBe('partial')
  expect(f.images).toHaveLength(0)
})

it('1 rejects a main whole write and seals the accepted batch before a sibling patch, then replies without tools', async () => {
  const model = vi.spyOn(ChatGPTResponsesProvider.prototype, 'stream')
  onTestFinished(() => model.mockRestore())
  const f = await fixture([[call('patch', { to, text: '越权' })],
    [produce({ needReply: true }), call('patch', { to: 'late.txt', text: '越权' })], [finalWrite()], '已交付'])
  const run = await f.run()
  completed(run)
  expect(JSON.stringify(f.packets[1].input)).toContain('主会话禁止整写')
  expect(model.mock.calls.at(-1)![0].tools).toHaveLength(0)
  expect(names(f.packets[2])).toEqual(authorTools)
  expect(await readFile(f.file(), 'utf8')).toBe(page)
  await expect(readFile(f.file('late.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  const stored = await f.service.runs.read(run.runId)
  expect(stored!.initialPayload?.delivery).toMatchObject({ status: 'sent', requestId: stored!.requests[0].requestId })
  expect(stored!.initialPayload?.tools.map(t => t.name)).toEqual(names(f.packets[0]))
  expect(stored!.requests.map(r => r.usage?.totalTokens)).toEqual([142, 142, 142, 142])
  expect(Object.values(stored!.documentPaths!)).toContain(f.file())
  const { events } = await f.service.events.readPage({ conversationId: f.conversationId, after: 0, limit: 100 })
  expect(events.map(e => e.type)).toEqual(expect.arrayContaining(['run.state', 'reasoning', 'text', 'tool', 'document.commit', 'usage', 'run.end']))
})

it('2 rejects aliasing before dispatch and settles distinct source and standalone destinations', async () => {
  const offline = 'dist/standalone.html'
  const f = await fixture([[produce({ offline: to })], [produce({ offline })], [finalWrite()]])
  const run = await f.run()
  completed(run)
  expect(JSON.stringify(f.packets[1])).toContain('不能指向同一文件')
  expect(f.packets.filter(p => names(p).includes('write'))).toHaveLength(1)
  expect(await readFile(f.file(offline), 'utf8')).toContain('原文')
  expect(run.tools.filter(t => t.origin === 'host').map(t => t.call.name)).toEqual(['document.save', 'document.export'])
})

it('reports rejected calls without a committed change as partial even after an affirmative reply', async () => {
  const f = await fixture([[call('office.edit', { path: 'book.xlsx', content: {} })], [call('patch', { to, text: page })], '已完成'])
  const run = await f.run()
  expect(run.status).toBe('partial')
  expect(run.tools.map(t => t.result)).toMatchObject([{ kind: 'error' }, { kind: 'error' }])
  expect(run.remainingGoal?.join(' ')).toContain('主会话禁止整写')
  await expect(readFile(f.file())).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps the requested offline copy pending when an edit ends with only a success claim', async () => {
  const f = await fixture([[produce({ action: 'edit', offline: 'offline.html' })], '已修改且已导出'])
  await writeFile(f.file(), page)
  const run = await f.run()
  expect(run.status).toBe('partial')
  expect(run.remainingGoal?.join(' ')).toContain('offline.html')
  expect(await readFile(f.file(), 'utf8')).toBe(page)
  await expect(readFile(f.file('offline.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.packets).toHaveLength(2)
})

it('3 bypasses author on deliver and skips every provider on direct delivery', async () => {
  const f = await fixture([[call('deliver', { to, offline: 'out.html' })]])
  await writeFile(f.file(), page)
  completed(await f.run())
  expect(f.packets).toHaveLength(1)
  expect(names(f.packets[0])).not.toContain('write')
  completed(await f.run({ directOutput: { action: 'deliver', to, offline: 'second.html' } }))
  expect(f.packets).toHaveLength(1)
  for (const file of ['out.html', 'second.html']) expect(await readFile(f.file(file), 'utf8')).toContain('原文')
})

it('4 observes the current animation at four real clock positions without hidden-text repairs', async () => {
  const times = [1, 15, 35, 58]
  const draw = (ctx: import('@napi-rs/canvas').SKRSContext2D, t: number) => {
    ctx.fillStyle = '#dc3322'
    ctx.fillRect(t, 2, 4, 6)
  }
  const film = '<body><span hidden>The End</span><canvas></canvas><script>const draw=' + draw.toString()
    + ';const ctx=document.querySelector("canvas").getContext("2d");function frame(t){ctx.clearRect(0,0,300,150);'
    + 'draw(ctx,t/1000);requestAnimationFrame(frame)}requestAnimationFrame(frame)</script></body>'
  const sample: FrameSampler = async (snapshot, seconds) => {
    expect(snapshot.model.source).toBe(film)
    expect(seconds).toEqual(times)
    return { duration: 60, warnings: [], frames: seconds.map(s => {
      const canvas = createCanvas(64, 12)
      draw(canvas.getContext('2d'), s)
      const bytes = canvas.toBuffer('image/png')
      return { seconds: s, width: 64, height: 12, pixelHash: createHash('sha256').update(bytes).digest('hex'),
        url: 'data:image/png;base64,' + bytes.toString('base64') }
    }) }
  }
  const f = await fixture([[call('review_visual', { from: to, times, question: '物体有遮挡吗' })],
    [call('observe', {})], '未见遮挡', '核查完成'], sample)
  await writeFile(f.file(), film)
  const run = await f.run({ permission: 'read-only' })
  completed(run)
  expect(names(f.packets[0])).toEqual(['read', 'review_visual'])
  expect(names(f.packets[1])).toEqual(['read', 'observe'])
  expect(names(f.packets[3])).toEqual(names(f.packets[0]))
  expect(JSON.stringify(f.packets[3])).toContain('未见遮挡')
  expect(f.packets).toHaveLength(4)
  const frames = Array.from(JSON.stringify(f.packets[2]).matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g), m => m[1])
  expect(new Set(frames).size).toBe(4)
  for (const frame of frames) {
    expect(Buffer.from(frame, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(JSON.stringify(f.packets.at(-1))).not.toContain(frame)
  }
  expect((await f.history()).messages).toEqual([])
  expect(await readFile(f.file(), 'utf8')).toBe(film)
})


it('5 restores native encrypted history and the exact author prefix after desktop restart, appending only changed lines', async () => {
  const original = '<body>\n' + '保留正文\n'.repeat(150) + '人改前\n作者行\n</body>'
  const f = await fixture([[produce({ mode: 'project' })], [write(original)], '完成',
    [produce({ action: 'edit' })], [call('patch', { to, changes: [{ old: '作者行', text: '作者改后' }] })], '修改完成'])
  completed(await f.run())
  const saved = await f.history()
  const prefix = f.packets[2]
  await f.restart()
  await writeFile(f.file(), original.replace('人改前', '人改后'))
  completed(await f.run({ text: '修改作者行' }))
  const resumed = f.packets[4]
  expect(JSON.stringify(resumed.input.slice(0, prefix.input.length))).toBe(JSON.stringify(prefix.input))
  expect(JSON.stringify(resumed.tools)).toBe(JSON.stringify(prefix.tools))
  expect(resumed.input).toContainEqual(encrypted)
  const history = await f.history()
  expect(JSON.stringify(history.messages.slice(0, saved.messages.length))).toBe(JSON.stringify(saved.messages))
  expect(JSON.stringify(saved.messages)).toContain('guolingNativeResponses')
  const diff = JSON.stringify(resumed.input.slice(prefix.input.length))
  expect(diff).toContain('@@')
  expect(diff).toContain('-人改前')
  expect(diff).toContain('+人改后')
  expect(diff).not.toContain('保留正文')
  expect(await readFile(f.file(), 'utf8')).toBe(original.replace('人改前', '人改后').replace('作者行', '作者改后'))
})

it('6 routes text and image generation/edit through frozen OAuth, then uses controlled Codex without any connection', async () => {
  const f = await fixture([[produce()], [call('image', { to: 'red.png', prompt: 'red' })],
    [call('image', { to: 'edit.png', references: ['red.png'], prompt: 'blue' })], [finalWrite()]])
  const imageRun = await f.run()
  completed(imageRun)
  expect(imageRun.tools.filter(t => t.result?.kind === 'error')).toEqual([])
  expect(f.images.map(s => s.split('/').at(-1))).toEqual(['generations', 'edits'])
  expect(new Set(f.headers)).toEqual(new Set(['Bearer test-token']))
  expect((await readFile(f.file('edit.png'))).subarray(1, 4).toString()).toBe('PNG')
  const server = new AppServer()
  const cli = await fixture([], undefined, server)
  for (const kind of ['antigravity-cli', 'claude-cli'] as const)
    await expect(cli.submit({ brainExecutor: { kind } })).rejects.toMatchObject({ code: 'execution-executor-unavailable' })
  expect(server.frames).toHaveLength(0)
  const id = await cli.submit({ brainExecutor: { kind: 'codex-cli' } })
  const turn = await server.turn()
  const thread = await server.sent('thread/start')
  expect(thread.isolatedDynamicTools).toBe(true)
  expect(thread.dynamicTools.map((t: { name: string }) => t.name)).toEqual(['read', 'review_visual', 'produce', 'deliver', 'ask_user'])
  expect(await turn.call('produce', { action: 'create', to, needReply: true })).toMatchObject({ success: true })
  expect(await turn.call('patch', { to: 'later.txt', text: '越权' })).toMatchObject({ success: false })
  turn.finish('已交接')
  const author = await server.turn(1)
  expect((await server.sent('thread/start', 1)).dynamicTools.map((t: { name: string }) => t.name)).toEqual(authorTools)
  expect(await author.call('write', { to, text: page })).toMatchObject({ success: true })
  author.finish('已写入')
  const final = await server.turn(2)
  expect((await server.sent('thread/start', 2)).dynamicTools).toEqual([])
  expect(JSON.stringify(final.input)).toContain('delivered')
  final.finish('完成')
  completed(await cli.service.engine.wait(id))
  expect(await readFile(cli.file(), 'utf8')).toBe(page)
  await expect(readFile(cli.file('later.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(cli.packets).toHaveLength(0)
})

it('keeps controlled CLI chat, bound selections and explicit workflow workers on their own projections', async () => {
  const server = new AppServer()
  const f = await fixture([], undefined, server)
  const brainExecutor = { kind: 'codex-cli' as const, model: 'cli-test', effort: 'high' }
  const chat = await f.submit({ brainExecutor, text: '只回答' })
  const first = await server.turn()
  first.finish('只回答')
  completed(await f.service.engine.wait(chat))
  expect(f.host.registry.list()).toHaveLength(0)

  await writeFile(f.file('draft.md'), '前文 原句 后文')
  const { documentId, epoch, revision } = await f.host.internalAPI.open(f.file('draft.md'))
  const target = { kind: 'markdown-range' as const, from: 3, to: 5 }
  const bound = await f.submit({ brainExecutor, documents: [{ documentId, epoch, revision, writable: [target], selection: [target] }],
    contentOutput: { kind: 'content', documentId, target } })
  const selection = await server.turn(1)
  const selected = (await server.sent('thread/start', 1)).dynamicTools.map((t: { name: string }) => t.name)
  expect(selected).toContain('text.replace')
  expect(selected).not.toContain('produce')
  expect(await selection.call('text.replace', { content: '新句' })).toMatchObject({ success: true })
  selection.finish('已修改')
  completed(await f.service.engine.wait(bound))
  expect((await f.host.internalAPI.read(documentId)).model.source).toBe('前文 新句 后文')

  const workflow = await f.submit({ brainExecutor, text: '/workflow 新建网页', orchestration: 'workflow' })
  const plan = await server.turn(2)
  expect(await plan.call('plan', { tasks: [{ name: '网页', task: '新建网页', output: { path: to } }] })).toMatchObject({ success: true })
  plan.finish('已规划')
  const worker = await server.turn(3)
  expect((await server.sent('thread/start', 3)).dynamicTools).toEqual([])
  worker.finish(page)
  completed(await f.service.engine.wait(workflow))
  expect(await readFile(f.file(), 'utf8')).toBe(page)
  const direct = await f.submit({ brainExecutor, directOutput: 'html' })
  const blank = await server.turn(4)
  expect((await server.sent('thread/start', 4)).dynamicTools).toEqual([])
  blank.finish(page)
  completed(await f.service.engine.wait(direct))
  expect(f.packets).toHaveLength(0)
})

it('7 closes a single write in two requests, and makes a project member editable before the second batch', async () => {
  const f = await fixture([[produce()], [finalWrite()]])
  const run = await f.run()
  completed(run)
  expect(run.requests).toHaveLength(2)
  expect(f.packets).toHaveLength(2)
  let atSecondBatch = false
  const project = await fixture([[produce({ mode: 'project' })], [write('const x = 1', 'app.js')], async () => {
    const doc = await project.host.readOpenedSource(project.file('app.js'))
    expect(doc?.model.source).toBe('const x = 1')
    const applied = await project.host.internalAPI.dispatch({ actor: 'human', documentId: doc!.documentId,
      epoch: doc!.epoch, operationId: randomUUID(), baseRevision: doc!.revision, mutation: { type: 'command',
        command: { type: 'markdown.replace', source: 'const x = 2' } } })
    atSecondBatch = applied.status === 'applied'
    return [call('patch', { to: 'app.js', changes: [{ old: 'const x', text: 'let x' }] }), write()]
  }, '已完成'])
  const result = await project.run()
  expect(atSecondBatch).toBe(true)
  completed(result)
  expect((await project.host.readOpenedSource(project.file('app.js')))!.model.source).toBe('let x = 2')
})


it('routes a selected element through the granted live target and preserves the surrounding text', async () => {
  const f = await fixture([[call('text.replace', { content: '新句' })], '已改'])
  await writeFile(f.file('draft.md'), '前文 原句 后文')
  const { documentId, epoch, revision } = await f.host.internalAPI.open(f.file('draft.md'))
  const target = { kind: 'markdown-range' as const, from: 3, to: 5 }
  const run = await f.run({ documents: [{ documentId, epoch, revision, writable: [target], selection: [target] }],
    contentOutput: { kind: 'content', documentId, target } })
  completed(run)
  expect(names(f.packets[0])).toContain(modelToolWireName('text.replace'))
  expect(JSON.stringify(f.packets[0].input)).toContain('原句')
  expect((await f.host.internalAPI.read(documentId)).model).toMatchObject({ source: '前文 新句 后文' })
})

it('accepts a live adjustment and answer, waits for approval, drains the queue and stops an unanswered turn', async () => {
  const ask = call('ask_user', { question: '需要继续吗？', options: [{ label: '继续' }] })
  const f = await fixture([[ask], [produce({ to: 'note.txt' })],
    [call('write', { to: 'note.txt', text: '已同意', done: true })], '排队回复', [ask]])
  async function waitCard(runId: string, status: string) {
    return vi.waitFor(async () => {
      const { events } = await f.service.events.readPage({ conversationId: f.conversationId, after: 0, limit: 250 })
      const event = events.find(e => e.runId === runId && e.type === 'tool' && e.data.status === status)
      expect(event).toBeDefined()
      return event!.itemId
    }, { timeout: 3000 })
  }
  const runId = await f.submit({ permission: 'ask' })
  const callId = await waitCard(runId, 'waiting')
  await f.send({ text: '附加要求', mode: 'adjust', permission: 'ask', steeringRunId: runId })
  const queued = await f.send({ text: '稍后答复' })
  expect(queued.submission.state).toBe('queued')
  await f.service.operate({ type: 'answer', runId, callId, answer: { choices: [0] } })
  const approval = await waitCard(runId, 'approval')
  expect(JSON.stringify(f.packets[1].input)).toContain('附加要求')
  expect(JSON.stringify(f.packets[1].input)).toContain('继续')
  await expect(readFile(f.file('note.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  await f.service.operate({ type: 'approve', runId, callId: approval, decision: 'allow' })
  completed(await f.service.engine.wait(runId))
  expect(await readFile(f.file('note.txt'), 'utf8')).toBe('已同意')
  await vi.waitFor(() => expect(f.packets).toHaveLength(4), { timeout: 3000 })
  const next = (await f.service.runs.list()).find(r => r.runId !== runId)!
  completed(await f.service.engine.wait(next.runId))
  const stopping = await f.submit()
  await waitCard(stopping, 'waiting')
  await f.service.operate({ type: 'stop', runId: stopping })
  expect((await f.service.engine.wait(stopping)).status).toBe('stopped')
  expect(f.packets).toHaveLength(5)
})

it('keeps the region label with its image in the main and author requests', async () => {
  const f = await fixture([[produce()], [finalWrite()]])
  const canvas = createCanvas(10, 12)
  canvas.getContext('2d').fillRect(0, 0, 10, 12)
  const bytes = canvas.toBuffer('image/png')
  const attachment = await f.service.attachments.receiveBytes({ name: '选区.png', bytes, source: { kind: 'paste' } })
  const run = await f.run({ attachments: [{ attachmentId: attachment.id, representationId: 'original-image',
    role: 'reference', delivery: 'inline', region: { capturedAt: 200, mode: 'rectangle', documentId: 'file', revision: 7,
      file: 'picture.html', viewport: { width: 512, height: 512 }, crop: { x: 5, y: 30, width: 10, height: 12 },
      candidates: [{ kind: 'html', id: 'p:nth-child(4)', from: 12, to: 45 }] } }] })
  completed(run)
  expect(f.packets).toHaveLength(2)
  for (const packet of f.packets) {
    const prompt = JSON.stringify(packet.input)
    expect(prompt).toContain('p:nth-child(4)')
    expect(prompt).toContain(bytes.toString('base64'))
  }
  expect(run.initialPayload?.explicitAttachments[0]).toMatchObject({ attachmentId: attachment.id, contentIndex: 2 })
})

it('reuses the current draft on open-reply-html and compiles an explicit workflow before authoring', async () => {
  const f = await fixture([page, [call('plan', { tasks: [{ name: '网页', task: '新建网页', output: { path: to } }] })], page])
  const draft = await f.run({ directOutput: 'html' })
  completed(draft)
  const [{ documentId }] = f.host.registry.list()
  const result = await f.service.operate({ type: 'open-reply-html', workspaceId: f.workspaceId,
    conversationId: f.conversationId, runId: draft.runId, source: page })
  expect(result).toMatchObject({ documentId })
  expect(f.host.registry.list()).toHaveLength(1)
  const workflow = await f.run({ text: '/workflow 新建网页', orchestration: 'workflow' })
  completed(workflow)
  expect(names(f.packets[0])).toEqual([])
  expect(names(f.packets[1])).toContain('plan')
  expect(names(f.packets[2])).toEqual([])
  expect(workflow.workflow?.status).toBe('completed')
  expect(await readFile(f.file(), 'utf8')).toBe(page)
  expect(f.packets).toHaveLength(3)
})

it('executes the same recorded quick creation from chat and the reviewed canvas through desktop submission', async () => {
  const results = []
  const key = '123456789abc', target = '01-网页原稿-' + key + '.html'
  const recording = [call('write', { to: target, text: page, done: true })]
  for (const chat of [true, false]) {
    const frames = vi.fn()
    const f = await fixture([recording], frames)
    const [item] = await f.service.operate({ type: 'workflow-library', workspaceId: f.workspaceId,
      request: { action: 'list', includeBuiltins: true } }) as WorkflowLibraryItem[]
    const goal = '制作课堂投票'
    const board = insertLibraryItem(null, item, {}, goal)
    const studioPlan = chat ? libraryPlan(item, goal) : { ...board, delivery: studioDeliverySelection(board) }
    // Only the per-run nonce is fixed for replay. Use the stock graph and its actual filename.
    studioPlan.delivery!.key = key
    const sent = await f.send({ studioPlan, text: studioInstruction(studioPlan) })
    expect(sent.submission.studioPlan?.libraryRef).toEqual({ id: item.id, revision: item.revision })
    const run = await f.service.engine.wait(sent.run!.runId)
    completed(run)
    expect(run.requests.map(r => r.role)).toEqual(['author'])
    expect(run.requests[0].nodeId).toBe(studioPlan.nodes[0].id)
    expect(f.packets).toHaveLength(1)
    expect(JSON.stringify(f.packets[0].input)).toContain(goal)
    expect(names(f.packets[0])).toEqual(['read', 'write', 'patch', 'image'])
    expect(frames).not.toHaveBeenCalled()
    const calls = run.tools.map(tool => tool.call.name)
    expect(calls).toEqual(['workflow.author', 'write', 'workflow.deliver', 'document.save'])
    expect(run.messages.at(-1)?.content).toContain('已保存')
    await f.restart()
    expect((await f.history(target)).messages.length).toBeGreaterThan(0)
    const cold = await f.host.open(f.file(target))
    expect(cold.dirty).toBe(false)
    expect(cold.model.source).toBe(page)
    expect((await f.service.runs.read(run.runId))?.workflow?.status).toBe('completed')
    results.push({ definition: run.workflow?.definition, calls, tools: f.packets[0].tools, source: cold.model.source })
  }
  expect(results[0]).toEqual(results[1])
})

it('submits a reviewed Studio canvas through the desktop service without sending the graph as text', async () => {
  const f = await fixture(['first draft', [finalWrite()]])
  const studioPlan: StudioPlan = { name: 'Desktop', brief: 'build a page', nodes: [
    { id: 'n1', kind: 'worker', label: 'Write', task: 'draft', needs: [] },
    { id: 'n2', kind: 'html', label: 'Page', task: 'publish', needs: ['n1'], targetFile: to, deliver: true },
  ] }
  studioPlan.delivery = studioDeliverySelection(studioPlan)
  const record = await f.run({ studioPlan, text: studioInstruction(studioPlan) })
  completed(record)
  expect(record.workflow?.nodes['n2:save'].status).toBe('succeeded')
  expect(f.packets).toHaveLength(2)
  expect(JSON.stringify(f.packets[0])).not.toContain('file.save')
  expect(JSON.stringify(f.packets[1])).toContain('first draft')
  // Portable HTML signs UTF-8 even when the author's document has no charset.
  const portable = await readFile(f.file())
  expect(portable.toString('utf8')).toBe('\uFEFF' + page)
  expect(new TextDecoder().decode(portable)).toBe(page)
  expect((await f.host.open(f.file())).model.source).toBe('\uFEFF' + page)
})

describe('execution audit with live documents and deterministic provider events', () => {
  const selection: ModelSelection = { model: 'gpt-5.4', connection: { id: 'fixture', revision: 1, provider: 'openai',
    protocol: 'openai-chat', accountId: 'fixture', baseURL: 'https://example.invalid', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { stream: 'supported', tools: 'supported', reasoning: 'supported', vision: 'supported' } } }
  const call = (name: string, args: object) => ({ id: randomUUID(), name, argumentsText: JSON.stringify(args) })
  const filter = Symbol('content_filter')
  const to = 'draft.md'
  const page = 'selected.html'
  const html = '<html><body>story</body></html>'
  type Answer = string | ReturnType<typeof call>[] | typeof filter

  async function fixture(...answers: Answer[]) {
    const root = await mkdtemp(path.join(tmpdir(), 'thin-gate-'))
    const workspaceRoot = path.join(root, 'work')
    await mkdir(workspaceRoot)
    const file = (name = to) => path.join(workspaceRoot, name)
    const documents = new DocumentHostService(path.join(root, 'journal'))
    const delivery = new DocumentDeliveryService({
      documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
        withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(lease.read)) },
      operations: new DocumentDeliveryOperationStore(path.join(root, 'operations')), workspaceRoot: () => workspaceRoot,
      authorize: async () => {}, resolveSaveDestination: async ({ requested }) => requested,
      resolveExportDestination: async ({ requested }) => requested ?? null,
      buildHtml: async (_, snapshot) => ({ bytes: Buffer.from(snapshot.model.source), warnings: [] }),
      writer: { inspect: async () => null, async writeNew(filename, bytes) {
        await writeFile(filename, bytes, { flag: 'wx' })
        return { fileVersion: 'export-v1' }
      } },
    })
    const requests: ModelRequest[] = [], nodes: string[] = [], timeline: ExecutionEvent[] = []
    const store = new ExecutionRunStore(path.join(root, 'runs'))
    const events = new ExecutionEventStore({ directory: path.join(root, 'events') })
    const authors = new AuthorSessionStore(path.join(root, 'authors'))
    const host: ThinHost = { documents, delivery, workspaceRoot, authorize: async () => {} }
    let received: ((request: ModelRequest) => void) | undefined
    const provider: ModelProvider = { async *stream(request) {
      requests.push(structuredClone(request))
      received?.(request)
      const answer = answers.shift()
      if (answer === undefined) throw new Error('unexpected request ' + requests.length)
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: randomUUID(),
        assistant: { role: 'assistant', content: typeof answer === 'string' ? answer : null }, nativeResponse: {},
        finishReason: answer === filter ? 'content_filter' : Array.isArray(answer) ? 'tool_calls' : 'stop',
        toolCalls: Array.isArray(answer) ? answer : [] }
    } }
    const graph = new ThinExecutionGraph({ host, store, authors, model: { provider, selection }, onNode: n => nodes.push(n) })
    const engine = new ThinExecutionEngine({ documents, delivery, gateway: documents.tools, provider, events, runs: store,
      media: { start: (...args) => host.media!.start(...args), readResource: (...args) => host.media!.readResource(...args) } })
    const off = events.subscribe(event => timeline.push(event))
    onTestFinished(async () => {
      off()
      await engine.shutdown()
      await rm(root, { recursive: true, force: true, maxRetries: 4 })
    })
    const turn = { conversationId: randomUUID(), runId: randomUUID(), instruction: '改标题' }
    const run = async (overrides: Partial<ExecutionStart> = {}) => {
      const start = await engine.start({ conversationId: turn.conversationId, taskId: randomUUID(), instruction: turn.instruction,
        selection, documents: [], workspaceRoot, permission: 'full', ...overrides })
      return engine.wait(start.runId)
    }
    const manuscript = async (name = to, text = 'title A\nfooter A') => {
      await writeFile(file(name), text)
      const doc = await documents.open(file(name))
      const read = () => documents.internalAPI.read(doc.documentId)
      const human = async (source: string) => {
        const result = await documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
          operationId: randomUUID(), baseRevision: (await read()).revision,
          mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
        expect(result.status).toBe('applied')
      }
      return { read, human, disk: () => readFile(file(name), 'utf8') }
    }
    return { host, timeline, nodes, graph, requests, file, turn, manuscript, run, store, engine,
      onRequest(fn: typeof received) { received = fn } }
  }

  it.each(['workspace', 'read-only'] as const)('uses a single public research tool in %s and preserves source details', async permission => {
    const hit = { title: '公开资料', url: 'https://example.invalid/article', sourceId: 's1' }
    const search = vi.fn(async () => ({ status: 'results', results: [hit] }))
    const open = vi.fn(async () => ({ status: 'opened', source: hit, text: '资料正文' }))
    const f = await fixture([call('research', { query: '公开资料' })], [call('research', { sourceId: hit.sourceId })],
      ...permission === 'workspace' ? [[call('produce', { action: 'create', mode: 'html', to: page, instruction: '资料正文 ' + hit.url })],
        [call('write', { to: page, text: html, done: true })]] : ['核对完毕'])
    f.host.documents.tools.configureHostServices({ web: { search, open } })
    const record = await f.run({ permission })
    completed(record)
    const names = f.requests[0].tools!.map(t => t.name)
    if (permission === 'read-only') expect(names).toEqual(['read', 'review_visual', 'research'])
    else {
      expect(names).toContain('produce')
      expect(JSON.stringify(f.requests[3].messages)).toContain('资料正文 ' + hit.url)
      expect(f.requests[3].tools!.map(t => t.name)).not.toContain('research')
    }
    expect(search).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(record.tools.slice(0, 2).map(t => t.call.name)).toEqual(['web.search', 'web.open'])
    expect(JSON.stringify(f.requests[1].messages)).toContain(hit.url)
    expect(JSON.stringify(f.requests[2].messages)).toContain('资料正文')
  })

  it('retains only the unresolved speech target across same-task continuations', async () => {
    const submit = vi.fn(async () => ({ status: 'unknown' as const, kind: 'speech' as const, reason: '连接中断' }))
    const author = () => [call('produce', { action: 'create', mode: 'animation', to: page })]
    const speak = (to: string) => call('speak', { lines: [{ to, role: '演员', language: 'zh', text: '早安' }] })
    const f = await fixture(author(), [speak('s.wav')], author(), [speak('./s.wav'), speak('other.wav')], author(), [speak('s.wav')])
    f.host.media = { start: submit, readResource: vi.fn() }
    const first = await f.run()
    expect(first.status).toBe('partial')
    expect(submit).toHaveBeenCalledTimes(1)
    const second = await f.engine.wait((await f.engine.start(first.input, { runId: first.runId, facts: '', sameTask: true })).runId)
    expect(second.tools.filter(t => t.call.name === 'speak').map(t => t.result)).toMatchObject([
      { code: 'tool-outcome-unknown', message: expect.stringContaining('仍待核对') },
      { code: 'tool-outcome-unknown', message: expect.stringContaining('连接中断') }])
    expect(submit).toHaveBeenCalledTimes(2)
    const third = await f.engine.wait((await f.engine.resume(second.runId, second.input)).runId)
    expect(third.status).toBe('partial')
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('prompts before a scoped workspace-mode edit to an open document outside the root', async () => {
    const f = await fixture([call('text.replace', { content: '新字' })], '未改')
    const outside = await f.manuscript('../outside.md')
    const { documentId, epoch, revision } = await outside.read()
    const target = { kind: 'markdown-range' as const, from: 0, to: 5 }
    const pending = f.run({ permission: 'workspace', documents: [{ documentId, epoch, revision, writable: [target] }],
      contentOutput: { kind: 'content', documentId, target } })
    const card = await vi.waitFor(() => {
      const item = f.timeline.find(t => t.data.status === 'approval')
      expect(item?.data.approval).toMatchObject({ reason: 'outside-workspace', documents: ['outside.md'] })
      return item!
    })
    await f.engine.decide({ runId: card.runId, callId: card.itemId, decision: 'deny' })
    await pending
    expect((await outside.read()).model.source).toBe('title A\nfooter A')
  })

  it.each(['patch', 'produce'])('keeps an authorized draft edit without a disk save (first call %s)', async mode => {
    const edit = call('patch', { to, changes: [{ old: 'title A', text: 'title B' }] })
    const f = await fixture(...(mode === 'patch' ? [[edit]] : []),
      [call('produce', { action: 'edit', to, save: false })], [edit], '完成')
    const doc = await f.manuscript()
    await doc.human('title A\nfooter manual')
    const run = await f.run()
    completed(run)
    if (mode === 'patch') expect(run.tools[0].result).toMatchObject({ kind: 'error' })
    expect(run.tools.some(t => t.call.name === 'document.save')).toBe(false)
    expect(await doc.read()).toMatchObject({ dirty: true, model: { source: 'title B\nfooter manual' } })
    expect(await doc.disk()).toBe('title A\nfooter A')
  })

  it('reconciles an unknown save on resume without sending a second save', async () => {
    const f = await fixture([call('deliver', { to })], [call('deliver', { to })])
    const doc = await f.manuscript()
    await doc.human('title B')
    const save = vi.spyOn(f.host.delivery, 'save').mockRejectedValue(new Error('保存中断'))
    const first = await f.run()
    expect(first.status).toBe('partial')
    const second = await f.engine.resume(first.runId, first.input)
    const resumed = await f.engine.wait(second.runId)
    expect(resumed.status).toBe('partial')
    expect(resumed.remainingGoal?.join(' ')).toContain('须先核对原目标，未重放')
    expect(save).toHaveBeenCalledTimes(1)
    expect((await doc.read()).dirty).toBe(true)
    expect(await doc.disk()).toBe('title A\nfooter A')
  })

  it.each(['new.html', 'new.glx'])('creates a draft with no disk file for %s when saving is disabled', async name => {
    const glx = name.endsWith('.glx')
    const f = await fixture([call('produce', { action: 'create', to: name, save: false })],
      [glx ? call('file.patch', { path: 'index.html', oldText: '<!doctype html><meta charset="utf-8">', newText: html })
        : call('write', { to: name, text: html, done: true })], '只改草稿')
    completed(await f.run())
    expect(f.host.documents.registry.list()).toHaveLength(1)
    const doc = await f.host.documents.internalAPI.read(f.host.documents.registry.list()[0].documentId)
    expect(doc).toMatchObject({ dirty: true, binding: { kind: 'untitled' } })
    expect(glx ? modelToProjectData(doc.model).files['index.html'] : doc.model.source).toBe(html)
    await expect(readFile(f.file(name))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves a delegated patch dirty when a different author entry is delivered', async () => {
    const f = await fixture([call('produce', { action: 'edit', to, save: false })],
      [call('patch', { to, changes: [{ old: 'title A', text: 'title B' }], done: true })],
      [call('produce', { action: 'create', to: page })], [call('write', { to: page, text: html, done: true })])
    const doc = await f.manuscript()
    await doc.human('title A\nfooter manual')
    completed(await f.run())
    completed(await f.run())
    expect(await doc.disk()).toBe('title A\nfooter A')
    expect(await doc.read()).toMatchObject({ dirty: true, model: { source: 'title B\nfooter manual' } })
    expect(await readFile(f.file(page), 'utf8')).toBe(html)
  })

  it('exports an unchanged author entry without saving a pre-existing draft', async () => {
    const offline = 'offline.html'
    const f = await fixture([call('write', { to: page, text: html, done: true })])
    const doc = await f.manuscript(page, 'old')
    await doc.human(html)
    const run = await f.graph.run({ ...f.turn, direct: { action: 'edit', to: page, offline } })
    expect(run.delivery?.targets).toMatchObject([{ status: 'skipped' }, { kind: 'html-offline', status: 'delivered' }])
    expect(await doc.disk()).toBe('old')
    expect(await readFile(f.file(offline), 'utf8')).toBe(html)
  })

  it('saves only a committed companion and skips the untouched human draft', async () => {
    const f = await fixture([call('produce', { action: 'edit', to: page })],
      [call('patch', { to, changes: [{ old: 'title A', text: 'title B' }], done: true })])
    const doc = await f.manuscript(page, html), companion = await f.manuscript()
    await doc.human(html + '<!-- manual -->')
    const run = await f.graph.run(f.turn)
    expect(run.delivery?.targets).toMatchObject([{ related: true, status: 'delivered' }, { status: 'skipped' }])
    expect((await doc.read()).dirty).toBe(true)
    expect(await doc.disk()).toBe(html)
    expect(await companion.disk()).toContain('title B')
  })

  it.each([true, false])('reports unresolved b.md independently of successful a.md (author rejection=%s)', async author => {
    const delegate = [call('produce', { action: 'create', to: 'a.md' })]
    const failed = [call('patch', { to: 'b.md', changes: [{ old: 'X', text: 'Y' }] })]
    const f = await fixture(...(author ? [delegate, failed] : [failed, delegate]),
      [call('write', { to: 'a.md', text: 'A' })], '已完成')
    const run = await f.run()
    expect(run.status).toBe('partial')
    expect(run.remainingGoal?.join(' ')).toContain('b.md')
    expect(await readFile(f.file('a.md'), 'utf8')).toBe('A')
  })

  it('2-A keeps the actual read plus author edits across a patch, rewrite and truncated human diff', async () => {
    const f = await fixture(), doc = await f.manuscript()
    const session: AuthorSession = { messages: [], files: {} }
    const tools = new HostNodeTools(f.host, f.turn.runId, 'author', to, session)
    const act = (name: string, input: object) => tools.tools.find(t => t.name === name)!.execute(randomUUID(), input)
    await act('read', {})
    tools.commitReadBaselines()
    await doc.human('title A\nfooter B')
    await act('patch', { to, changes: [{ old: 'title A', text: 'title C' }] })
    expect(session.files[to].text).toBe('title C\nfooter A')
    await act('write', { to, text: 'title D\nfooter A' })
    expect((await doc.read()).model.source).toBe('title D\nfooter B')
    expect(session.files[to].text).toBe('title D\nfooter A')
    const diff = await humanChanges(session, async () => authorFile('title D\n' + 'x'.repeat(12000)))
    expect(diff).toContain('省略')
    expect(session.files[to].text).toBe('title D\nfooter A')
    await act('read', {})
    tools.commitReadBaselines()
    expect(session.files[to].text).toBe('title D\nfooter B')
  })

  it('2-A a partial read and patch do not grant whole-file replacement', async () => {
    const f = await fixture(), doc = await f.manuscript()
    const tools = new HostNodeTools(f.host, f.turn.runId, 'author', to)
    const act = (name: string, input: object) => tools.tools.find(t => t.name === name)!.execute(randomUUID(), input)
    await act('read', { end: 7 })
    await act('patch', { to, changes: [{ old: 'title A', text: 'title C' }] })
    await expect(act('write', { to, text: 'new' })).rejects.toThrow()
    expect((await doc.read()).model.source).toBe('title C\nfooter A')
  })

  it('2-A rejects blind main writes and whole-file changes to a dirty manuscript', async () => {
    const f = await fixture([call('patch', { to, text: 'title X' })],
      [call('patch', { to, changes: [{ old: 'title A\nfooter Z', text: 'title X' }] })], '需要局改')
    const doc = await f.manuscript()
    await doc.human('title A\nfooter Z')
    await f.graph.run(f.turn)
    expect(f.nodes).toEqual(['main_session'])
    expect(await doc.read()).toMatchObject({ dirty: true, model: { source: 'title A\nfooter Z' } })
    expect(await doc.disk()).toBe('title A\nfooter A')
  })

  it('keeps parallel ACP approvals independently addressable', async () => {
    const f = await fixture()
    const pending = f.run({ permission: 'ask', workflow: { schemaVersion: 2, name: 'Parallel',
      nodes: ['one', 'two'].map(id => ({ id, kind: 'worker', task: id, executor: { kind: 'acp', agentId: 'codex' } })) } })
    const cards = await vi.waitFor(() => {
      const approvals = f.timeline.filter(event => event.data.status === 'approval')
      expect(approvals).toHaveLength(2)
      return approvals
    })
    const { runId } = cards[0]
    expect(f.engine.runtimeCounts(runId).approvals).toBe(2)
    for (const [i, card] of cards.entries()) {
      await f.engine.decide({ runId, callId: card.itemId, decision: 'deny' })
      expect(f.engine.runtimeCounts(runId).approvals).toBe(1 - i)
    }
    expect((await pending).status).toBe('partial')
    expect(f.timeline.filter(e => e.data.status === 'denied')).toHaveLength(2)
  })

  it('resumes a ready ACP candidate into its pending save without a second launch', async () => {
    const f = await fixture()
    const { mediaDeliveries } = await import('../helpers/glxMediaResources')
    const product = { file: 'result.txt' }, bytes = Buffer.from('original ACP result')
    const artifact = { name: product.file, digest: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length }
    const launch = vi.fn(async ({ runId, jobId }: { runId: string; jobId: string }) =>
      ({ runId, jobId, status: 'running', terminal: false, stopped: false, artifacts: [] }))
    f.host.documents.tools.configureHostServices({
      artifacts: mediaDeliveries(f.host.documents),
      delegation: { availability: () => ({ ready: true, reason: '' }), startAcp: launch, startManaged: vi.fn(),
        readArtifact: async () => ({ artifact, bytes }), cancel: vi.fn(), cancelRun: async () => {} },
      jobs: { wait: async () => { throw new Error('lost wait receipt') }, cancel: vi.fn(), logs: vi.fn(),
        async status({ runId, jobId }) {
          const owner = launch.mock.calls[0][0]
          if (runId !== owner.runId || jobId !== owner.jobId)
            throw Object.assign(new Error('wrong job owner'), { code: 'job-not-authorized' })
          return { kind: 'delegation', jobId, status: 'ready', terminal: true, snapshot: {
            runId, jobId, status: 'ready', terminal: true, stopped: false, candidateComplete: true, artifacts: [artifact] } }
        } },
    })
    const first = await f.run({ workflow: { schemaVersion: 2, name: 'ACP', nodes: [
      { id: 'work', kind: 'worker', task: 'Write result', executor: { kind: 'acp', agentId: 'codex' }, product },
      workflowSaveNode('work', 'Save', product),
    ] } })
    expect(first.workflow?.nodes, JSON.stringify(first.failure ?? first.remainingGoal)).toMatchObject({
      work: { jobId: expect.any(String) }, 'work:save': { status: 'pending' } })
    const resumed = await f.engine.wait((await f.engine.resume(first.runId, first.input)).runId)
    completed(resumed)
    expect(resumed.workflow?.nodes).toMatchObject({ work: { status: 'succeeded' }, 'work:save': { status: 'succeeded' } })
    expect(launch).toHaveBeenCalledTimes(1)
    expect(await readFile(f.file(product.file), 'utf8')).toBe('original ACP result')
  })

  function canvas() {
    const plan: StudioPlan = { name: 'Audit', brief: 'Build one release', nodes: [
      { id: 'n1', kind: 'worker', label: 'Author', task: 'Draft a story', needs: [] },
      { id: 'n2', kind: 'html', label: 'Publish', task: 'Build a page for the story', needs: ['n1'], targetFile: page, deliver: true },
    ] }
    plan.delivery = studioDeliverySelection(plan)
    return plan
  }

  function studio() {
    const plan = canvas()
    const instruction = studioInstruction(plan)
    return { instruction, ...freezeStudioSubmission(plan, instruction) }
  }

  it('2-B executes the frozen engine graph and publishes exactly the declared candidate', async () => {
    const f = await fixture('story from upstream', [call('write', { to: page, text: html, done: true })])
    const record = await f.run(studio())
    expect(record.status, JSON.stringify(record.failure ?? record.remainingGoal)).toBe('completed')
    expect(record.workflow?.nodes).toMatchObject({ n1: { status: 'succeeded' }, n2: { status: 'succeeded' },
      'n2:save': { status: 'succeeded' } })
    expect(f.requests).toHaveLength(2)
    expect(f.requests[0].tools).toEqual([])
    expect(JSON.stringify(f.requests[0].messages)).not.toContain('file.save')
    expect(JSON.stringify(f.requests[1].messages)).toContain('story from upstream')
    const save = record.tools.find(t => t.callId === record.workflow!.nodes['n2:save'].callId)!
    expect(save.call.name).toBe('file.save')
    expect(savedFilePath(save)).toBe(f.file(page))
    expect(await readdir(f.host.workspaceRoot)).toEqual([page])
    expect(await readFile(f.file(page), 'utf8')).toBe(html)
  })

  it.each([false, true])('reads and patches the same Studio candidate before save (existing=%s)', async existing => {
    const f = await fixture('story', [call('write', { to: page, text: html })],
      [call('read', { from: page })], [call('patch', { to: page, changes: [{ old: 'story', text: 'updated' }] })],
      [call('read', { find: 'updated' })], '交稿')
    if (existing) await writeFile(f.file(page), 'Old')
    let before: Promise<string | undefined> | undefined
    f.onRequest(() => {
      if (f.requests.length === 6) before = readFile(f.file(page), 'utf8').catch(() => undefined)
    })
    const record = await f.run(studio())
    expect(before).toBeDefined()
    expect(await before).toBe(existing ? 'Old' : undefined)
    expect(JSON.stringify(f.requests[3].messages.at(-1))).toContain(html)
    expect(JSON.stringify(f.requests[5].messages.at(-1))).toContain('updated')
    expect(record.workflow!.nodes.n2.status).toBe('succeeded')
    if (!existing) {
      completed(record)
      expect(await readFile(f.file(page), 'utf8')).toBe(html.replace('story', 'updated'))
    }
  })

  it('2-B carries sealed Office output through the real file.save gateway without converting it to text', async () => {
    const f = await fixture('story', [call('compute.run', { code: 'make_slides()' })], 'ready')
    const plan = canvas(), name = 'slides.pptx'
    Object.assign(plan.nodes[1], { kind: 'pptx', targetFile: name })
    plan.delivery = studioDeliverySelection(plan)
    const instruction = studioInstruction(plan)
    const { complexPptxFixture } = await import('../helpers/officeComplexFixture20261103')
    const { mediaDeliveries } = await import('../helpers/glxMediaResources')
    const bytes = await complexPptxFixture()
    const artifact = { name, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      digest: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length }
    f.host.documents.tools.configureHostServices({
      artifacts: mediaDeliveries(f.host.documents),
      compute: {
        start: async ({ runId, jobId, outputNames }) => {
          expect(outputNames).toEqual([name])
          return { runId, jobId, requestDigest: 'job', status: 'ready', createdAt: '', updatedAt: '',
            stopped: false, outputNames: [name], artifacts: [artifact] }
        },
        readArtifact: async () => ({ artifact, bytes }),
        cancel: async () => { throw new Error('already ready') }, cancelRun: async () => {},
      },
    })
    const record = await f.run({ instruction, ...freezeStudioSubmission(plan, instruction) })
    expect(record.status, JSON.stringify(record.failure ?? record.remainingGoal)).toBe('completed')
    expect(record.workflow?.nodes['n2:save'].status).toBe('succeeded')
    const { unzipSync, strFromU8 } = await import('fflate')
    const slides = unzipSync(await readFile(f.file(name)))
    expect(strFromU8(slides['ppt/slides/slide1.xml'])).toContain('Complex original title')
  })

  it('2-B never treats OK or an unrelated existing target as a candidate', async () => {
    const f = await fixture('draft', 'OK')
    await writeFile(f.file(page), 'previous')
    const record = await f.run(studio())
    expect(record.status).not.toBe('completed')
    expect(record.workflow?.nodes.n2.status).toBe('failed')
    expect(record.tools.some(t => t.call.name === 'file.save')).toBe(false)
    expect(await readFile(f.file(page), 'utf8')).toBe('previous')
  })

  it('2-C transfers accepted steering once across a paused handoff and leaves a clarified draft dirty', async () => {
    const f = await fixture([call('produce', { action: 'edit', to })], 'which title?')
    const doc = await f.manuscript()
    await doc.human('title A\nfooter B')
    f.onRequest(() => {
      if (f.requests.length === 1) expect(f.graph.steer('NEW DO NOT SAVE')).toBe(true)
    })
    expect((await f.graph.run({ ...f.turn, pauseBefore: 'author' })).status).toBe('paused')
    const res = await f.graph.run({ ...f.turn, resume: true })
    expect(res).toMatchObject({ status: 'completed', reply: 'which title?' })
    expect(f.nodes).toEqual(['main_session', 'author'])
    expect(JSON.stringify(f.requests[1].messages).match(/NEW DO NOT SAVE/g)).toHaveLength(1)
    expect(await doc.read()).toMatchObject({ dirty: true, model: { source: 'title A\nfooter B' } })
    expect(await doc.disk()).toBe('title A\nfooter A')
  })

  it('2-C a no-op author patch does not publish an existing dirty revision', async () => {
    const f = await fixture([call('produce', { action: 'edit', to })],
      [call('patch', { to, changes: [{ old: 'title A', text: 'title A' }], done: true })])
    const doc = await f.manuscript()
    await doc.human('title A\nfooter B')
    await f.graph.run(f.turn)
    expect(f.nodes).toEqual(['main_session', 'author'])
    expect((await doc.read()).dirty).toBe(true)
    expect(await doc.disk()).toBe('title A\nfooter A')
  })

  it('2-D keeps the companion path and structured cause when its pinned revision is stale', async () => {
    const f = await fixture([call('produce', { action: 'edit', to: page })],
      [call('patch', { to, changes: [{ old: 'title A', text: 'title B' }] })],
      [call('patch', { to: page, changes: [{ old: 'story', text: 'updated' }], done: true })], '请确认当前稿')
    const side = await f.manuscript(), entry = await f.manuscript(page, html)
    const save = f.host.delivery.save.bind(f.host.delivery)
    f.host.delivery.save = async request => {
      await side.human('title B\nfooter Z')
      return save(request)
    }
    const run = await f.run()
    expect(run.status).toBe('partial')
    const failed = run.tools.filter(tool => tool.call.name === 'document.save')
    expect(failed).toHaveLength(1)
    expect(failed[0].result).toMatchObject({ kind: 'error', code: 'write-conflict',
      data: { destination: f.file(), related: true, fact: { status: 'rejected', failureCode: 'write-conflict' } } })
    expect(f.timeline.filter(savedFile)).toEqual([])
    expect(f.requests).toHaveLength(4)
    expect(await side.disk()).toBe('title A\nfooter A')
    expect(await entry.disk()).toBe(html)
  })

  it('2-D records real source, companion and export operations before a failed optional final reply', async () => {
    const f = await fixture([call('produce', { action: 'edit', to: page, offline: 'single.html', needReply: true })],
      [call('write', { to, text: 'companion' })],
      [call('patch', { to: page, changes: [{ old: 'story', text: 'updated' }], done: true })], filter)
    await f.manuscript(page, html)
    let publishedAtReply = 0
    f.onRequest(() => { if (f.requests.length === 4) publishedAtReply = f.timeline.filter(savedFile).length })
    const run = await f.run()
    expect(run.status).toBe('partial')
    expect(run.remainingGoal).toEqual([expect.stringContaining('交付已完成，但最终说明生成失败')])
    expect(publishedAtReply, JSON.stringify(run.failure)).toBe(3)
    const record = (await f.store.read(run.runId))!
    const items = f.timeline.filter(savedFile)
    expect(items.map(i => i.data.targetLabel)).toEqual([f.file(), f.file(page), f.file('single.html')])
    for (const item of items) {
      const tool = record.tools.find(t => t.callId === item.itemId)!
      expect(item.data.operationId).toBeTruthy()
      expect(tool.providerCallId).toBe(item.data.operationId)
      const { name } = tool.call
      if (name === 'document.save') {
        expect(item.data.saved).toBe(true)
        expect(currentSave(saveFact(name, tool.result))).toBe(true)
        expect(savedFilePath(tool)).toBe(item.data.targetLabel)
      } else {
        expect(name).toBe('document.export')
        expect(item.data.exported).toBe(true)
        expect(currentExport(exportFact(name, tool.result))).toBe(true)
      }
    }
    expect(await readFile(f.file('single.html'), 'utf8')).toContain('updated')
  })

  it('keeps content_filter as an explicit failure', async () => {
    const f = await fixture(filter)
    await expect(f.graph.run(f.turn)).rejects.toThrow(/content_filter/)
  })

  it('Stage 1 continues after write and ends at the explicit final patch', async () => {
    const f = await fixture([call('produce', { action: 'create', to: page })], [call('write', { to: page, text: html })],
      [call('patch', { to: page, changes: [{ old: 'story', text: 'animated' }], done: true })])
    expect((await f.graph.run(f.turn)).status).toBe('completed')
    expect(f.requests).toHaveLength(3)
    expect(await readFile(f.file(page), 'utf8')).toContain('animated')
  })

  it('blocks duplicate speech submission on continuation after an interrupted in-flight speak or post-submit publish stop', async () => {
    for (const stopAfterSubmit of [false, true]) {
      let release!: () => void
      let gate!: () => void
      const entered = new Promise<void>(resolve => { gate = resolve })
      const submit = vi.fn(async (_runId: string, _input: unknown, opts?: { signal?: AbortSignal }) => {
        if (stopAfterSubmit) {
          return { status: 'started' as const, kind: 'speech' as const,
            job: { jobId: 'j1', status: 'ready' as const, configuredModel: 'm',
              resources: [{ resourceId: 'r1', source: 'local' as const, mimeType: 'audio/wav',
                filename: 'line1.wav', byteLength: 3, durationSeconds: 1 }] } }
        }
        gate()
        await new Promise<void>(resolve => {
          release = resolve
          opts?.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { status: 'unknown' as const, kind: 'speech' as const, reason: '中断' }
      })
      const readResource = vi.fn(async () => {
        gate()
        await new Promise<void>(resolve => { release = resolve })
        return { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/wav', filename: 'line1.wav' }
      })
      const author = () => [call('produce', { action: 'create', mode: 'animation', to: page })]
      const speak = call('speak', { lines: [{ to: 'line1.wav', role: '演员', language: 'zh', text: '早安' }] })
      const f = await fixture(author(), [speak], author(), [speak])
      f.host.media = { start: submit, readResource }
      const started = await f.engine.start({ conversationId: f.turn.conversationId, taskId: randomUUID(),
        instruction: f.turn.instruction, selection, documents: [], workspaceRoot: f.host.workspaceRoot, permission: 'full' })
      await entered
      const stopping = f.engine.stop(started.runId)
      release()
      await stopping
      const first = await f.engine.wait(started.runId)
      expect(first.status).toBe('stopped')
      const firstSpeak = first.tools.find(t => t.call.name === 'speak')
      expect(firstSpeak?.observationFailure?.outcome === 'unknown'
        || firstSpeak?.result?.kind === 'error' && firstSpeak.result.code === 'tool-outcome-unknown').toBe(true)
      expect(submit).toHaveBeenCalledTimes(1)
      const second = await f.engine.wait((await f.engine.resume(first.runId, first.input)).runId)
      expect(second.status).toBe('partial')
      expect(second.tools.find(t => t.call.name === 'speak')?.result).toMatchObject({ code: 'tool-outcome-unknown', message: expect.stringContaining('仍待核对') })
      expect(submit).toHaveBeenCalledTimes(1)
    }
  })

  it('auto-selects the recommended ask_user option on timeout in full permission unless mustWait or lower permission', async () => {
    const askRecommended = call('ask_user', {
      question: '选择配色方案？',
      options: [{ label: '经典深蓝' }, { label: '霓虹赛博', recommended: true }],
    })
    const fAuto = await fixture([askRecommended], '已采用推荐配色')
    ;(fAuto.engine as unknown as { options: { questionAutoSelectMs?: number } }).options.questionAutoSelectMs = 25
    const autoRun = await fAuto.run({ permission: 'full' })
    completed(autoRun)
    expect(String(fAuto.requests[1].messages.at(-1)?.content)).toContain('霓虹赛博')
    expect(String(fAuto.requests[1].messages.at(-1)?.content)).toContain('"autoSelected":true')

    // mustWait: true must NOT auto-select even in full permission.
    const askMustWait = call('ask_user', {
      question: '是否覆盖生产数据库？',
      mustWait: true,
      options: [{ label: '否（安全）', recommended: true }, { label: '是' }],
    })
    const fWait = await fixture([askMustWait], '已确认')
    ;(fWait.engine as unknown as { options: { questionAutoSelectMs?: number } }).options.questionAutoSelectMs = 25
    const pending = fWait.engine.start({ conversationId: fWait.turn.conversationId, taskId: randomUUID(),
      instruction: fWait.turn.instruction, selection, documents: [], workspaceRoot: fWait.host.workspaceRoot, permission: 'full' })
    const started = await pending
    await new Promise(resolve => setTimeout(resolve, 75))
    expect(fWait.requests).toHaveLength(1)
    await fWait.engine.stop(started.runId)
    expect((await fWait.engine.wait(started.runId)).status).toBe('stopped')
  })

  it('keeps the two-request creation path and lets queued steering override done', async () => {
    for (const steer of [false, true]) {
      const f = await fixture([call('produce', { action: 'create', to: page })],
        [call('write', { to: page, text: html, done: true })], 'heard')
      f.onRequest(() => { if (steer && f.requests.length === 2) expect(f.graph.steer('one more')).toBe(true) })
      expect((await f.graph.run(f.turn)).status).toBe('completed')
      expect(f.requests).toHaveLength(steer ? 3 : 2)
      if (steer) expect(JSON.stringify(f.requests[2].messages)).toContain('one more')
    }
  })
})
