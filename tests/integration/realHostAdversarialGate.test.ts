// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { CHATGPT_RESPONSES_BASE_URL, ChatGPTResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { CodexAppServerExecutor } from '../../src/main/workbench/execution/executors/CodexAppServerExecutor'
import { AuthorSessionStore } from '../../src/main/workbench/execution/thin/AuthorSessionStore'
import { normalizeWorkspacePath } from '../../src/shared/workspaceIdentity'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { FrameSampler } from '../../src/main/workbench/execution/hostObserveService'
import { AppServer } from '../fixtures/ControlledAppServer'

const page = '<!doctype html>\n<body>\n原文\n作者行\n</body>'
const to = 'index.html'
const call = (name: string, input: object) => ({ name, input })
const produce = (options = {}) => call('produce', { action: 'create', to, ...options })
const write = (text = page, file = to) => call('write', { to: file, text })
const authorTools = ['read', 'write', 'patch', 'observe', 'speak', 'sound', 'image']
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
    history: () => new AuthorSessionStore(path.join(directory, 'runs', 'author-sessions'))
      .load(conversationId, normalizeWorkspacePath(file())) }
}

function completed(run: ExecutionRunRecord) {
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools.filter(t => t.result?.kind === 'error')])).toBe('completed')
}
const names = (p: Packet) => p.tools?.map(t => t.name) ?? []

it('1 rejects a main whole write and seals the accepted batch before a sibling patch, then replies without tools', async () => {
  const model = vi.spyOn(ChatGPTResponsesProvider.prototype, 'stream')
  onTestFinished(() => model.mockRestore())
  const f = await fixture([[call('patch', { to, text: '越权' })],
    [produce({ needReply: true }), call('patch', { to: 'late.txt', text: '越权' })], [write()], '已交付'])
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
  const f = await fixture([[produce({ offline: to })], [produce({ offline })], [write()]])
  const run = await f.run()
  completed(run)
  expect(JSON.stringify(f.packets[1])).toContain('不能指向同一文件')
  expect(f.packets.filter(p => names(p).includes('write'))).toHaveLength(1)
  expect(await readFile(f.file(offline), 'utf8')).toContain('原文')
  expect(run.tools.filter(t => t.origin === 'host').map(t => t.call.name)).toEqual(['document.save', 'document.export'])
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
  const f = await fixture([[produce({ mode: 'animation' })], [write(film)], [call('observe', { times })], '完成'], sample)
  completed(await f.run())
  expect(f.packets).toHaveLength(4)
  const frames = (await f.history()).messages.flatMap(m => m.role === 'toolResult' && m.toolName === 'observe'
    ? m.content.flatMap(c => c.type === 'image' && c.mimeType === 'image/png' ? [c.data] : []) : [])
  expect(new Set(frames).size).toBe(4)
  for (const frame of frames) {
    expect(Buffer.from(frame, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(JSON.stringify(f.packets.at(-1))).toContain(frame)
  }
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
    [call('image', { to: 'edit.png', references: ['red.png'], prompt: 'blue' })], [write()]])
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
  expect(thread.dynamicTools.map((t: { name: string }) => t.name)).toEqual(authorTools)
  expect(await turn.call('write', { to, text: page })).toMatchObject({ success: true })
  turn.finish('完成')
  completed(await cli.service.engine.wait(id))
  expect(await readFile(cli.file(), 'utf8')).toBe(page)
  expect(cli.packets).toHaveLength(0)
})

it('7 closes a single write in two requests, and makes a project member editable before the second batch', async () => {
  const f = await fixture([[produce()], [write()]])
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
  const f = await fixture([[ask], [call('patch', { to: 'note.txt', text: '已同意' })], '完成', '排队回复', [ask]])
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
  const f = await fixture([[produce()], [write()]])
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

it('reuses the current draft on open-reply-html and sends an explicit workflow straight to the author', async () => {
  const f = await fixture([page, [write()], '完成'])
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
  expect(names(f.packets[1])).toEqual(authorTools)
  expect(f.packets).toHaveLength(3)
})
