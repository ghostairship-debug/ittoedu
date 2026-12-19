// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ordinaryDelivery } from '../../src/main/workbench/execution/ordinaryReply'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName as wire } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../src/shared/workbench/executionEvents'
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel'
import { htmlReplyCandidates } from '../../src/shared/html/htmlReplyCandidates'

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; parameters: object } }[] }
type Call = { name: string; input: object }
type Reply = string | Call | Call[]
const names = (body: Body) => body.tools?.map(tool => tool.function.name) ?? []
const parameters = (body: Body, name: string) => body.tools?.find(tool => tool.function.name === wire(name))?.function.parameters
const page = '<!doctype html><html><body><h1>开放日</h1><button onclick="this.disabled=true">报名 9 席</button></body></html>'
const scheduleText = '开放日报名 9 席。首次点击报名后禁用按钮，防止重复报名。'
const scheduleAnswer = '第一次点击时会把按钮的 disabled 设为 true，此后浏览器不再处理点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~'

// Capture the provider's serialized body. Responses are local SSE, including real wire aliases.
async function desktop(reply: (body: Body, index: number) => Reply | Promise<Reply>) {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-supply-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'fixture' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const bodies: Body[] = []
  const sends: object[] = []
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    delegation: new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies') }),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      const body: Body = JSON.parse(String(init?.body))
      const answer = await reply(body, bodies.push(body) - 1)
      const delta = typeof answer === 'string' ? { content: answer } : { tool_calls: (Array.isArray(answer) ? answer : [answer])
        .map(({ name, input }, index) => ({ index, id: randomUUID(), type: 'function',
          function: { name: wire(name), arguments: JSON.stringify(input) } })) }
      const chunk = { id: randomUUID(), model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', ...delta },
        finish_reason: typeof answer === 'string' ? 'stop' : 'tool_calls' }] }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    } })
  onTestFinished(async ({ task }) => {
    Object.assign(task.meta, { bodies, sends })
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId: primaryId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (text: string, extra: Partial<ExecutionSendInput> = {}, expectedStatus: 'completed' | 'partial' = 'completed') => {
    const conversationId = extra.conversationId ?? primaryId
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const sent = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    expect(sent.run, sent.submission.failure?.message).toBeDefined()
    const run = await service.engine.wait(sent.run!.runId)
    const receipt = await service.events.findEvent(conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
    sends.push({ text, runId: run.runId, status: run.status, reply: run.messages.at(-1)?.content, receipt: receipt?.data,
      documents: documents.registry.list().map(({ documentId, epoch, revision, binding, dirty, model, undoDepth }) =>
        ({ documentId, epoch, revision, binding, dirty, undoDepth, source: model.kind === 'text' ? model.source : undefined })) })
    console.log(JSON.stringify({ text, requests: bodies.slice(-run.requests.length).map(body => ({
      names: names(body), bytes: body.tools ? Buffer.byteLength(JSON.stringify(body.tools)) : 0,
      lookup: body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(String(m.content)).data)
        .filter(data => data?.loaded).at(-1),
      extra: JSON.stringify(body).match(/工具族|机械装配|project\.read|office\.edit|asset\.save|delegate\.agent|image\.generate/g) ?? [],
    })), results: run.tools.map(t => [t.call.name, t.result?.kind]), received: !!receipt,
    documents: documents.registry.list().map(doc => ({ binding: doc.binding.kind, dirty: doc.dirty })) }))
    expect(run.status, run.failure?.message ?? JSON.stringify(executionCompletionIssues(run))).toBe(expectedStatus)
    return run
  }
  return { documents, workspace, bodies, send, service, root, conversationId: primaryId }
}

it('carries the referenced cover through a clarification without asking for the attachment again', async () => {
  const html = page.replace('<h1>', '<img src="封面.png"><h1>')
  const { documents, service, send, bodies } = await desktop((_, i) => i ? html : '把图片放在封面还是末页？')
  const bytes = await sharp({ create: { width: 12, height: 9, channels: 3, background: 'green' } }).png().toBuffer()
  const photo = await service.attachments.receiveBytes({ name: '封面.png', bytes, source: { kind: 'drop' } })
  await send('用这张照片做一个开放日网页。', {
    attachments: [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }],
  })
  expect(documents.registry.list()).toHaveLength(0)
  await send('放封面。请交付完整网页。')
  expect(bodies).toHaveLength(2)
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ dirty: true, binding: { kind: 'untitled' }, model: { source: html } })
  expect(draft.model.kind === 'text' && draft.model.resources?.assets).toEqual({ '封面.png': new Uint8Array(bytes) })
})

it('can receive a complete reply after a committed draft was missing its photo', async () => {
  const html = page.replace('<h1>', '<img src="灯笼.png"><h1>')
  const { documents, service, send, bodies } = await desktop(() => html)
  const incomplete = await send('做一份开放日网页，封面用灯笼.png。', {}, 'partial')
  expect(incomplete.remainingGoal?.join('')).toContain('灯笼.png')
  const bytes = await sharp({ create: { width: 8, height: 10, channels: 3, background: 'red' } }).png().toBuffer()
  const photo = await service.attachments.receiveBytes({ name: '灯笼.png', bytes, source: { kind: 'drop' } })
  await send('这是刚才缺的图，用它做封面。请交付完整网页。', {
    attachments: [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'source', role: 'reference' }],
  })
  expect(bodies).toHaveLength(2)
  expect(JSON.stringify(bodies[1])).not.toContain(bytes.toString('base64'))
  const drafts = documents.registry.list()
  expect(drafts).toHaveLength(2)
  const model = drafts[1]!.model
  expect(model.kind === 'text' && model.resources?.assets).toEqual({ '灯笼.png': new Uint8Array(bytes) })
})

it('keeps a located source and one draft when the model asks to inspect an already supplied read', async () => {
  const replies: Reply[] = [{ name: 'tools.load', input: { names: ['file.read'] } }, { name: 'file.read', input: {} }, page]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  await writeFile(join(workspace.rootPath, '排期.txt'), '开放日限额 9 席。')
  const run = await send('根据排期.txt 做一个报名网页。')
  expect(parameters(bodies[1], 'file.read')).toEqual(parameters(bodies[0], 'file.read'))
  expect(JSON.stringify(bodies[1])).not.toContain('project.read')
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { text: '开放日限额 9 席。' } })
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it('receives a page described by its intended use without treating the description as a read request', async () => {
  const reply = '使用方法见下方。\n\n~~~html\n' + page + '\n~~~\n\n断网可用。'
  const { documents, send, bodies } = await desktop(() => reply)
  await send('请读一个断网可用的网页。')
  await send('我有一个网页想请你看看。')
  await send('我想要一个断网可用的网页的源码。')
  expect(documents.registry.list()).toEqual([])
  await send('我想要一个断网可用的 HTML 计分小网页，给亲子运动会投屏。')
  expect(bodies).toHaveLength(4)
  expect(bodies[3].tools).toBeUndefined()
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it('edits the received untitled web page in place from the human revision', async () => {
  const human = page.replace('开放日', '校园开放日')
  const updated = human.replace('9 席', '4 席')
  const { documents, send, bodies } = await desktop((_, index) => {
    if (!index) return page
    if (index === 1) return { name: 'text.replace', input: { content: updated } }
    return '已修改。\n\n~~~html\n' + updated + '\n~~~'
  })
  await send('做一页开放日报名网页，有可点击的报名按钮。')
  expect(bodies[0].tools).toBeUndefined()
  const [draft] = documents.registry.list()
  const { documentId, epoch } = draft
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = documents.registry.get(documentId).read()
  const follow = await send('只把名额改为四席，保留我改的标题。', {
    documents: [{ documentId, epoch, revision: current.revision, writable: [{ kind: 'document' }] }],
  })
  expect(follow.tools).toHaveLength(1)
  expect(bodies).toHaveLength(3)
  expect(parameters(bodies[1], 'text.replace')).toMatchObject({ required: ['content'] })
  expect(JSON.stringify(bodies[1].messages)).not.toMatch(/currentDocuments|material\.list|task\.note|<h1>开放日<\/h1>/)
  for (const body of bodies.slice(1)) {
    expect(names(body)).toContain(wire('text.replace'))
    expect(names(body)).not.toContain('workflow')
    expect(parameters(body, 'file.patch')).toMatchObject({ properties: { target: {}, oldText: {}, newText: {} } })
    expect(parameters(body, 'file.patch')).not.toHaveProperty('properties.path')
    expect(JSON.stringify(body.messages)).toContain('校园开放日')
  }
  expect(documents.registry.list()).toMatchObject([{ documentId, dirty: true, model: { source: updated }, undoDepth: current.undoDepth + 1 }])
})

it.each(['搜索文件正文', 'file.grep search current files for text', 'file_grep'])('looks up %s without listing unrelated names, then reads source and receives one page', async query => {
  const replies: Reply[] = [
    { name: 'tools.load', input: {} },
    { name: 'tools.load', input: { query } },
    { name: 'tools.load', input: { families: ['external'], names: ['web.search'] } },
    { name: 'file.grep', input: { path: '排期.txt', query: '报名' } }, page,
  ]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  documents.tools.configureHostServices({ web: { search: async () => ({ sources: [] }), open: async () => ({ text: '' }) } })
  await writeFile(join(workspace.rootPath, '排期.txt'), '开放日报名 9 席')
  const run = await send('查找排期.txt 中的报名人数，做一页开放日网页。')
  expect(bodies).toHaveLength(5)
  expect(parameters(bodies[0], 'tools.load')).toMatchObject({ properties: { query: {}, names: {} } })
  expect(JSON.stringify(parameters(bodies[0], 'tools.load'))).not.toContain('families')
  for (const body of bodies.slice(0, 2)) expect(names(body)).toEqual(['file.read', 'tools.load'].map(wire))
  expect(JSON.stringify(bodies[1].messages)).not.toContain('file.grep')
  expect(JSON.stringify(bodies[2].messages.at(-1))).toContain('file.grep')
  expect(names(bodies[2])).toEqual(['file.read', 'tools.load', 'file.grep'].map(wire))
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { tools: [{ name: 'file.grep' }] } })
  expect(run.tools[1].result).not.toHaveProperty('data.loaded')
  expect(JSON.stringify(bodies.slice(0, 3))).not.toContain('web.search')
  for (const body of bodies.slice(3)) expect(names(body)).toEqual(['file.read', 'tools.load', 'file.grep', 'web.search'].map(wire))
  expect(JSON.stringify(bodies)).not.toMatch(/web\.open|file\.trash|工具族|机械装配|project\.read|office\.edit/)
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read' })
  expect(JSON.stringify(bodies[4].messages)).toContain('开放日报名 9 席')
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('receives a separate unsaved page after lookup without changing the protected source', async () => {
  const replies: Reply[] = [
    { name: 'tools.load', input: {} }, { name: 'tools.load', input: { query: '搜索文件正文' } },
    { name: 'file.read', input: {} }, page,
  ]
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => replies[i] ?? '结束。')
  const original = join(workspace.rootPath, '排期.txt'), source = '开放日限额 9 席。报名后禁用按钮。'
  await writeFile(original, source)
  const run = await send('请根据排期.txt 另建一份未保存的报名网页草稿。不要修改原稿。')
  expect(bodies.map(names)).toEqual([
    ['file.read', 'tools.load'], ['file.read', 'tools.load'],
    ['file.read', 'tools.load', 'file.grep'], ['file.read', 'tools.load', 'file.grep'],
  ].map(tools => tools.map(wire)))
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { text: source } })
  expect(run.messages.at(-1)?.content).toBe(page)
  expect(await readFile(original, 'utf8')).toBe(source)
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  const receipt = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(receipt).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
  expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!),
    binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it.each([
  ['按排期做一页报名网页，另存为OpenDay.html。', 'OpenDay.html'],
  ['请按排期.txt 做一页报名网页，另存为「开放日.html」。', '开放日.html'],
  ['请按排期.txt 做一页报名网页，不要修改原稿，另存为「家长版.html」。', '家长版.html'],
])('binds the only source and explicit save-as before dispatch, then reuses the file for %s', async (instruction, filename) => {
  const replies: Reply[] = [{ name: 'file.read', input: {} }, { name: 'file.write', input: { content: page } }, scheduleAnswer,
    { name: 'file.read', input: {} }, page]
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => replies[i] ?? '结束。')
  const original = join(workspace.rootPath, '排期.txt')
  await writeFile(original, scheduleText)
  const run = await send(instruction)
  expect(bodies).toHaveLength(3)
  expect(bodies[0].messages[0].content).toContain(`"destination":"${filename}"`)
  expect(parameters(bodies[0], 'file.write')).toMatchObject({ required: ['content'] })
  for (const body of bodies) expect(names(body)).toEqual(['file.read', 'file.write', 'tools.load'].map(wire))
  expect(JSON.stringify(bodies)).not.toMatch(/工具族|机械装配|project\.read|office\.edit|workflow|file\.trash/)
  expect(JSON.stringify(bodies[1].messages)).toContain(scheduleText)
  expect(run.tools).toMatchObject([{ call: { input: { path: '排期.txt' } } },
    { call: { input: { path: filename, mode: 'create' } }, result: { data: { saved: true } } }])
  expect(await readFile(original, 'utf8')).toBe(scheduleText)
  expect((await readdir(workspace.rootPath)).sort()).toEqual([filename, '排期.txt'].sort())
  const path = join(workspace.rootPath, filename)
  expect(await readFile(path, 'utf8')).toBe(page)
  const receipt = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(receipt).toBeTruthy()
  expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!),
    binding: { kind: 'file', path }, dirty: false, model: { source: page } }])
  const [draft] = documents.registry.list()
  const human = page.replace('开放日', '周日开放日')
  await documents.internalAPI.dispatch({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const follow = await send('只解释刚才交的网页做了什么，不改文件。')
  expect(bodies).toHaveLength(5)
  for (const body of bodies.slice(3)) expect(names(body)).toEqual(['context.read', 'file.read', 'tools.load'].map(wire))
  expect(JSON.stringify(bodies.slice(3))).not.toMatch(/material\.list|task\.note|<h1>开放日<\/h1>/)
  expect(JSON.stringify(bodies.slice(3))).not.toMatch(/工具族|机械装配|office\.edit|workflow|file\.trash/)
  expect(follow.tools).toMatchObject([{ result: { kind: 'read', data: { text: human, dirty: true } } }])
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'file', path }, dirty: true, model: { source: human } }])
  expect(await readFile(path, 'utf8')).toBe(page)
})

it('requires an explicit path when save-as quotes do not match', async () => {
  const { workspace, send, bodies, documents } = await desktop((_, i) => i
    ? '请确认另存文件名。' : { name: 'file.write', input: { mode: 'create', content: page } })
  const run = await send('做一页网页，另存为『活动通知.html」。', {}, 'partial')
  expect(names(bodies[0])).toEqual(['file.write', 'tools.load'].map(wire))
  expect(bodies[0].messages[0].content).not.toContain('"destination"')
  expect(bodies).toHaveLength(2)
  expect(run.tools).toMatchObject([{ call: { name: 'file.write' }, result: { kind: 'error' } }])
  expect(run.tools[0].call.input).toEqual({ mode: 'create', content: page })
  expect(await readdir(workspace.rootPath)).toEqual([])
  expect(documents.registry.list()).toEqual([])
})

it('reads a single reference without an author-supplied ID or workflow and receives the answer', async () => {
  const { documents, send, service, bodies } = await desktop((_, i) => i ? page : { name: 'material.read', input: {} })
  const ids = new Set<string>()
  const unexpected = async (): Promise<never> => { throw new Error('Text reference only') }
  documents.tools.configureHostServices({
    beginRun: async grant => { for (const id of grant.materialIds ?? []) ids.add(id) },
    materials: { readResource: unexpected,
      admit: async (_, sources) => { for (const id of sources) { await service.attachments.readSnapshot(id); ids.add(id) } },
      read: (runId, name, raw) => readRunMaterial(service.attachments, ids, runId, name, raw, unexpected) },
  })
  const file = await service.attachments.receiveBytes({ name: '排期.txt', bytes: Buffer.from(scheduleText), source: { kind: 'file' } })
  const run = await send('根据附件做一页报名网页。', {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'source', role: 'reference' }],
  })
  expect(run.tools, JSON.stringify(run.tools[0]?.result)).toMatchObject([{ call: { input: { attachmentId: file.id } }, result: { kind: 'read' } }])
  expect(bodies).toHaveLength(2)
  for (const body of bodies) expect(names(body)).toEqual(['material.read', 'tools.load'].map(wire))
  expect(JSON.stringify(bodies)).not.toMatch(/material\.(?:list|extract|find)/)
  expect(JSON.stringify(bodies)).not.toMatch(/workflow|GLX|机械装配|工具族|file\.write/)
  expect(JSON.stringify(bodies[1].messages)).toContain(scheduleText)
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it.each([
  ['只读，查看排期.txt 并说明内容。', 'workspace'],
  ['请读排期.txt，解释这个示例如何运行。', 'workspace'],
  ['请读排期.txt 后只在回复中展示网页源码。', 'workspace'],
  ['按排期.txt 写完整网页，先别自动打开工作稿。', 'workspace'],
  ['按排期.txt 写完整网页，先别自动建一个工作稿。', 'workspace'],
  ['请解释一下排期.txt 中的按钮，不要创建文件。', 'workspace'],
  ['看排期.txt 做一个网页。', 'read-only'],
] as const)('keeps a full runnable example in chat for %s', async (instruction, permission) => {
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => i ? page : { name: 'file.read', input: {} })
  await writeFile(join(workspace.rootPath, '排期.txt'), '报名 9 席')
  const run = await send(instruction, { permission })
  expect(run.tools).toMatchObject([{ result: { kind: 'read', data: { text: '报名 9 席' } } }])
  expect(bodies).toHaveLength(2)
  expect(run.messages.at(-1)?.content).toBe(page)
  expect(documents.registry.list()).toEqual([])
  expect(await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)).toBeFalsy()
})

it.each([
  ['只读，查看排期.txt 并说明内容。', false, false],
  ['读排期.txt，不要修改原稿。', true, false],
  ['请根据排期.txt 另建一份未保存的报名网页草稿。不要修改原稿。', true, true],
] as const)('keeps workspace sources readable without a write grant (%s)', async (instruction, protectedSource, separateDraft) => {
  const replies: Reply[] = [{ name: 'file.read', input: {} }, { name: 'tools.load', input: { names: ['file.patch'] } },
    { name: 'file.patch', input: { path: '排期.txt', oldText: '9 席', newText: '18 席' } }, page]
  const { workspace, send, documents } = await desktop((_, i) => replies[i] ?? '结束。')
  const path = join(workspace.rootPath, '排期.txt')
  await writeFile(path, scheduleText)
  const run = await send(instruction)
  expect(await readFile(path, 'utf8')).toBe(scheduleText)
  expect(run.tools[0]?.result).toMatchObject({ kind: 'read', data: { text: scheduleText } })
  if (protectedSource) expect(run.tools.at(-1)).toMatchObject({ notInvokedReason: 'kept-current',
    result: { kind: 'read', data: { status: 'not-started', applied: false } } })
  else expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error' })
  expect(documents.registry.list()).toMatchObject(separateDraft ? [{ binding: { kind: 'untitled' }, model: { source: page } }] : [])
})

it('protects the original discovered by listing and delivers the new file in the same run', async () => {
  const replies: Reply[] = [{ name: 'file.list', input: {} }, { name: 'file.read', input: { path: '排期.txt' } },
    { name: 'tools.load', input: { names: ['file.patch'] } },
    { name: 'file.patch', input: { path: '排期.txt', oldText: '9 席', newText: '18 席' } },
    { name: 'file.write', input: { content: page } }]
  const { workspace, send } = await desktop((_, i) => replies[i] ?? '已交付。')
  const original = join(workspace.rootPath, '排期.txt')
  await writeFile(original, scheduleText)
  await mkdir(join(workspace.rootPath, '交付'))
  const run = await send('根据当前目录里的唯一一份资料做一页预约网页，不要修改原稿，另存为「交付/预约.html」。')
  expect(run.tools[1]?.result).toMatchObject({ kind: 'read', data: { text: scheduleText } })
  expect(await readFile(original, 'utf8')).toBe(scheduleText)
  expect(run.tools[3]).toMatchObject({ notInvokedReason: 'kept-current' })
  expect(await readFile(join(workspace.rootPath, '交付/预约.html'), 'utf8')).toBe(page)
})

const buttonExample = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日报名 9 席。点击报名后禁用按钮。',
  reply: '按钮第一次点击后会被禁用，因此不能再点。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const codeInReply = {
  ...buttonExample,
  reply: '首次点击会把按钮设为 disabled，后续点击不会触发。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const explainedCode = {
  ...buttonExample,
  source: '报名 9 席，第一次点击报名后按钮禁用，避免重复报名。',
  reply: '按钮首次点击后把 disabled 设为 true，后续点击不再生效。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const askForCode = '请读排期.txt，能不能解释一下报名按钮为什么只能点一次？请把完整 HTML 代码贴在回复里'
const reasonQuestion = '请读排期.txt，报名按钮为什么只能点一次？'
const explainByExample = '请用完整的 HTML 示例说明原因。'
const writtenExample = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日限额9席。点击报名后禁用按钮，防止重复报名。',
  reply: '首次点击时 disabled 变为 true，所以按钮不能再点。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const mechanismQuestion = '请读排期.txt，报名按钮是如何防止重复提交的？'
const mechanismAnswer = {
  ...writtenExample,
  reply: '首次点击时 disabled 变为 true，后续点击不会触发。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const discussionExample = {
  ...buttonExample,
  source: '报名 9 席。第一次点击报名后按钮禁用，防止重复报名。',
  reply: '第一次点击时，按钮将自己的 disabled 属性设为 true，浏览器便不会再处理点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const explainButton = '请读排期.txt，解释报名按钮为什么只能点一次。写一个完整的 HTML 例子'
const illustratedExplanation = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日限额9席。报名按钮首次点击后禁用，防止重复报名。',
  instruction: '请读排期.txt，给我讲讲报名按钮只能点一次的原理，附一份完整的 HTML 示例方便理解。',
  reply: '报名按钮在点击时将自身的 disabled 设为 true，浏览器会阻止后续点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const codeForUnderstanding = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日限额 9 席。第一次点击报名后禁用按钮，防止重复提交。',
  instruction: '请读排期.txt，我只想了解报名按钮的工作原理，附上完整的 HTML 代码方便理解。',
  reply: '第一次点击把按钮的 disabled 属性设为 true，之后浏览器会阻止再次点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}
const spokenExplanation = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日报名 9 席。首次点击后禁用按钮，防止重复报名。',
  instruction: '请读排期.txt，我只想听你解释报名按钮的工作原理，附上完整 HTML 代码。',
  reply: '首次点击会设置 disabled，浏览器会阻止后续点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}

const explainWithCode = {
  ...spokenExplanation, source: scheduleText,
  instruction: '请读排期.txt，麻烦解释一下报名按钮的工作原理，附上完整 HTML 代码。',
}
const describeWithCode = {
  ...explainWithCode, instruction: '请读排期.txt，我只想听你说明报名按钮的工作原理，附上完整 HTML 代码。',
  reply: scheduleAnswer,
}

const makePage = '请读排期.txt，做一张能点击的报名网页，附上说明，先留着编辑，不写盘。'
it('patches an untitled page from its current handle without resending the whole work', async () => {
  const { documents, send, bodies, workspace } = await desktop((body, i) => {
    if (!i) return page
    if (i === 1) return { name: 'file.patch', input: { target: frozenPage(body).target,
      oldText: '<h1>', newText: '<h1 style="color:blue;text-decoration:underline">' } }
    return '标题已更新。'
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const human = page.replace('开放日', '校园开放日')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const session = documents.registry.get(documentId), before = session.read()
  const run = await send('把标题改为蓝色并加下划线，保存前先问我。', {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(names(bodies[1])).toContain(wire('file.patch'))
  expect(run.tools).toMatchObject([{ call: { name: 'text.replace', input: { content: '<h1 style="color:blue;text-decoration:underline">' } },
    result: { kind: 'document-operation', result: { status: 'applied', documentId } } }])
  expect(session.read()).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1,
    model: { source: human.replace('<h1>', '<h1 style="color:blue;text-decoration:underline">') } })
  expect(await readdir(workspace.rootPath)).toEqual([])
})

it.each([true, false])('keeps the pinned human draft and receives a distinct family page (save=%s)', async save => {
  const authored = page.replace('开放日', '校园开放日')
  const human = patchHtmlAuthoringRecords(authored, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'h1', index: 0 }], textIndex: 0, baseline: '校园开放日' }, overrides: { geometry: { translateX: 55 } } },
  })
  const copy = authored.replace('9 席', '6 席')
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => {
    if (!i) return page
    if (i === 1) return save ? { name: 'file.write', input: { content: copy } } : copy
    return '完成。'
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const before = documents.registry.get(documentId).read()
  const run = await send('请根据当前网页另建一份家长版网页草稿，不要修改原稿。' + (save ? '另存为「家长版.html」。' : ''), {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(frozenPage(bodies[1])).toMatchObject({ draftSource: { text: authored }, writable: [] })
  expect(names(bodies[1])).not.toContain(wire('file.patch'))
  if (save) expect(parameters(bodies[1], 'file.write')).toMatchObject({ required: ['content'] })
  expect(await readdir(workspace.rootPath)).toEqual(save ? ['家长版.html'] : [])
  const receipt = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(documents.registry.list()).toMatchObject([
    { documentId, epoch, revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } },
    { documentId: htmlDraftDocumentId(receipt!), binding: { kind: save ? 'file' : 'untitled' }, dirty: !save },
  ])
  const received = documents.registry.get(htmlDraftDocumentId(receipt!)!).read().model
  if (received.kind !== 'text') throw new Error('missing HTML copy')
  expect(received.source).toContain('报名 6 席')
  expect(readHtmlAuthoringRecords(received.source).heading.overrides.geometry).toEqual({ translateX: 55 })
})

it('copies a pinned page from the dirty document and offers a local patch on the copy', async () => {
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => {
    if (!i) return { name: 'file.copy', input: {} }
    if (i === 1) return { name: 'file.patch', input: { path: '家长版.html', oldText: '9 席', newText: '6 席' } }
    return '已另存。'
  })
  const original = join(workspace.rootPath, '通知.html'), target = join(workspace.rootPath, '家长版.html')
  await writeFile(original, page)
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const human = page.replace('开放日', '校园开放日')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const before = documents.registry.get(documentId).read()
  const run = await send('根据当前网页改一份六席家长版，不要修改原稿，另存为「家长版.html」。', {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(names(bodies[0])).toContain(wire('file.copy'))
  expect(names(bodies[1])).toContain(wire('file.patch'))
  expect(run.tools[0].call.input).toMatchObject({ sources: ['通知.html'], name: '家长版.html', sourceVersion: 'current' })
  expect(await readFile(original, 'utf8')).toBe(page)
  expect(await readFile(target, 'utf8')).toBe(human.replace('9 席', '6 席'))
  const receipt = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(documents.registry.list()).toMatchObject([
    { documentId, revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } },
    { documentId: htmlDraftDocumentId(receipt!), binding: { kind: 'file', path: target }, dirty: false },
  ])
})

it.each(['file.copy', 'explicit current', 'implicit current', 'file.write'])('carries the current linked script when %s delivers to another directory', async name => {
  const source = page.replace('</body>', '<script src="js/step.js"></script></body>')
  const replies: Reply[] = name.endsWith(' current') ? [
    { name: 'tools.load', input: { names: ['file.copy', 'file.patch'] } },
    { name: 'file.copy', input: { sources: ['./通知.html'], destination: './交付', name: '家庭版.html',
      ...(name === 'explicit current' && { sourceVersion: 'current' }) } },
  ] : [{ name, input: name === 'file.copy' ? {} : { content: source.replace('开放日', '家庭版') } }]
  const { documents, workspace, send } = await desktop((_, i) => replies[i] ?? '完成。')
  const root = workspace.rootPath, original = join(root, '通知.html'), linked = join(root, 'js/step.js')
  await mkdir(join(root, 'js'))
  await writeFile(linked, 'const step = 1')
  await writeFile(original, source)
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const script = await documents.internalAPI.open(linked)
  await documents.internalAPI.dispatch({ documentId: script.documentId, epoch: script.epoch, baseRevision: script.revision,
    operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'const step = 7' } } })
  const run = await send('请根据当前网页制作一份家庭版，不要修改原稿，另存为「交付/家庭版.html」。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { operation: {
    affectedPaths: expect.arrayContaining([join(root, '交付/js/step.js')]),
  } } })
  expect(await readFile(join(root, '交付/家庭版.html'), 'utf8')).toContain(name === 'file.write' ? '<h1>家庭版</h1>' : '<h1>开放日</h1>')
  expect(await readFile(join(root, '交付/js/step.js'), 'utf8')).toBe('const step = 7')
  expect(await readFile(linked, 'utf8')).toBe('const step = 1')
  expect(documents.registry.get(script.documentId).read().dirty).toBe(true)
})

it('undoes consecutive patches from one reply together, separate from the human edit and next reply', async () => {
  const { documents, send } = await desktop((body, i) => {
    if (!i) return page
    if (i > 2) return '已更新。'
    const target = frozenPage(body).target
    const patch = (oldText: string, newText: string) => ({ name: 'file.patch', input: { target, oldText, newText } })
    return i === 1 ? [patch('<h1>', '<h1 class="title">'), patch('9 席', '12 席')] : patch('<button ', '<button class="action" ')
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch }] = documents.registry.list()
  const session = documents.registry.get(documentId)
  const human = page.replace('开放日', '校园开放日')
  const act = (mutation: Parameters<typeof session.execute>[0]['mutation']) => session.execute({
    documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human', mutation })
  await act({ type: 'command', command: { type: 'markdown.replace', source: human } })
  const before = session.read()
  const run = await send('把名额改为 12 席，给标题和按钮设置样式类。', {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(run.tools.map(tool => tool.result)).toMatchObject([1, 2, 3].map(n => ({
    kind: 'document-operation', result: { status: 'applied', revision: before.revision + n },
  })))
  const changed = human.replace('<h1>', '<h1 class="title">').replace('9 席', '12 席')
  expect(session.read().undoDepth).toBe(before.undoDepth + 2)
  await act({ type: 'undo' })
  expect(session.read().model).toMatchObject({ source: changed })
  await act({ type: 'undo' })
  expect(session.read().model).toMatchObject({ source: human })
  await act({ type: 'redo' })
  expect(session.read().model).toMatchObject({ source: changed })
})

it.each(['file', 'untitled'].flatMap(binding => ['unrelated', 'keep', 'apply'].map(mode => ({ binding, mode }))))(
  'binds a pending patch to the original span while editing ($binding, $mode)', async ({ binding, mode }) => {
  const title = '<h1>开放日</h1>', proposed = '<h1>晚间开放日</h1>'
  const edit = mode === 'unrelated' ? { oldText: '9 席', newText: '12 席' } : { oldText: title, newText: proposed }
  const human = page.replace(title, '<h1>周五手改</h1>')
  const named = binding === 'file', filename = '报名页.html'
  const { documents, workspace, send, service, conversationId, bodies } = await desktop(async (body, i) => {
    if (!i && !named) return page
    if (i === (named ? 0 : 1)) {
      const [draft] = documents.registry.list()
      await documents.internalAPI.dispatch({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
      const source = named ? { path: './' + filename } : { target: frozenPage(body).target }
      return { name: 'file.patch', input: { ...source, ...edit } }
    }
    return mode === 'keep' ? '按你的选择保留标题。' : '修改完成。'
  })
  const path = join(workspace.rootPath, filename)
  if (named) {
    await writeFile(path, page)
    await documents.internalAPI.open(path)
  } else await send('做一页开放日网页。')
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const pending = send(mode === 'unrelated' ? '把名额改为 12 席。' : '帮我润色标题。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  const session = documents.registry.get(documentId)
  if (mode !== 'unrelated') {
    const question = await vi.waitFor(async () => {
      const event = (await service.events.readPage({ conversationId })).events.find(item => item.data.question?.compareText)
      expect(event?.data.question).toMatchObject({ text: '原句\n开放日', options: [
        { description: '周五手改' }, { description: '晚间开放日' },
      ] })
      return event!
    }, { timeout: 4000 })
    expect(session.read().undoDepth).toBe(undoDepth + 1)
    await service.engine.answer({ runId: question.runId!, callId: question.itemId, answer: { choices: [mode === 'keep' ? 0 : 1] } })
  }
  const run = await pending
  expect(bodies).toHaveLength(named ? 2 : 3)
  if (named) {
    expect(run.tools[0].call.name).toBe('file.patch')
    expect(await readFile(path, 'utf8')).toBe(page)
  }
  const expected = mode === 'unrelated' ? human.replace('9 席', '12 席') : mode === 'keep' ? human : page.replace(title, proposed)
  expect(session.read()).toMatchObject({ model: { source: expected }, undoDepth: undoDepth + (mode === 'keep' ? 1 : 2) })
  if (mode === 'keep') expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { applied: false, current: '<h1>周五手改</h1>' } })
  else {
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'undo' } })
    expect(session.read()).toMatchObject({ model: { source: human } })
  }
})

it('shows the author draft and the human change while patching the actual untitled source', async () => {
  const { documents, send, bodies } = await desktop((body, i) => {
    if (!i) return page
    if (i === 1) return { name: 'file.patch', input: { target: frozenPage(body).target,
      oldText: '报名 9 席', newText: '报名 4 席' } }
    return '已修改。'
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const authored = page.replace('<h1>', '<h1 data-cw-author-key="heading">')
  const human = patchHtmlAuthoringRecords(authored, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'heading' } }], textIndex: 0, baseline: '开放日' },
      overrides: { text: '校园开放日' } },
  })
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const session = documents.registry.get(documentId), before = session.read()
  await send('只把报名人数改为 4 席。', {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(frozenPage(bodies[1]).draftSource).toMatchObject({ text: authored, truncated: false,
    authoring: { edits: [{ baseline: '开放日', text: '校园开放日' }] } })
  const edited = session.read()
  expect(edited).toMatchObject({ revision: before.revision + 1, model: { source: human.replace('报名 9 席', '报名 4 席') } })
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ model: { source: human }, undoDepth: before.undoDepth })
})

it('keeps the draft target after discovery and does not insert the same prefix twice', async () => {
  let target = ''
  const { documents, send, bodies } = await desktop((body, i) => {
    if (!i) return page
    if (i === 1) {
      target = frozenPage(body).target
      return { name: 'tools.load', input: { names: ['file.patch'] } }
    }
    if (i <= 3) return { name: 'file.patch', input: { target, oldText: '<h1', newText: '<h1 style="color:blue"' } }
    return '核对标题。'
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const run = await send('把标题改为蓝色。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(JSON.stringify(parameters(bodies[2], 'file.patch'))).toContain('"target"')
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision: revision + 1, undoDepth: undoDepth + 1,
    model: { source: page.replace('<h1', '<h1 style="color:blue"') } })
})

it.each(['只读，检查当前网页', '请把实报改为 18 等我确认再改。', '请把名额改为 12 席，完整 HTML 发我，不要修改当前网页的内容。',
  '请把名额改为 12 席，不要保存或修改当前稿。', '请把名额改为 12 席，不保存也不要写回。'])(
  'holds the actual page write grant when application requires prior confirmation or is forbidden (%s)', async instruction => {
  const { documents, send, bodies } = await desktop((body, i) => {
    if (!i) return page
    if (i === 1) return { name: 'tools.load', input: { names: ['file.patch', 'text.replace'] } }
    if (i === 2) return { name: 'file.patch', input: { target: frozenPage(body).target, oldText: '9 席', newText: '18 席' } }
    return page.replace('9 席', '18 席')
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const run = await send(instruction, {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(run.input.permission).toBe('read-only')
  expect(names(bodies[1])).not.toContain(wire('file.patch'))
  expect(names(bodies[1])).not.toContain(wire('text.replace'))
  // A lookup may describe an operation. It cannot grant a writable handle.
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error' })
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision, undoDepth, model: { source: page } })
})

function frozenPage(body: Body) {
  const message = body.messages.find(m => m.role === 'system' && String(m.content).startsWith('本次固定文档'))
  const content = String(message?.content)
  const [doc] = JSON.parse(content.slice(content.indexOf('[')))
  return doc
}

it.each(['selection', 'page', 'deferred'])('uses the picked button as focus with %s edits', async mode => {
  const restricted = mode === 'selection'
  const button = '<button onclick="next()">下一位</button>'
  const source = '<html><body>' + button + '<script>let n=0;function next(){n++}</script></body></html>'
  const { documents, send, bodies, service, workspace } = await desktop((body, i) => {
    if (!i) return source
    if (i > 1) return '已修改。'
    return restricted ? { name: 'html.update', input: { text: '换人' } }
      : { name: 'file.patch', input: { target: frozenPage(body).target, oldText: 'n++', newText: 'n+=2' } }
  })
  await send('做一个轮换网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const from = source.indexOf(button)
  const target = { kind: 'markdown-range' as const, from, to: from + button.length }
  const { conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId,
    element: { kind: 'element', documentId, label: '下一位' } }) as ConversationRecord
  const submissionId = randomUUID()
  const instruction = mode === 'deferred' ? '每次跳两位，等我确认再改。' : restricted ? '把按钮改成换人。' : '每次跳两位。'
  const run = await send(instruction, {
    conversationId, submissionId,
    documents: [{ documentId, epoch, revision, selection: [target], writable: restricted ? [target] : [{ kind: 'document' }] }],
    contentOutput: { kind: 'content', documentId, target, htmlElement: true },
  })
  if (mode === 'deferred') {
    expect(run.input.permission).toBe('read-only')
    expect(run.input.documents[0].writable).toEqual([])
    expect(documents.registry.get(documentId).read()).toMatchObject({ revision, model: { source } })
    return
  }
  expect(frozenPage(bodies[1]).element.details).toMatchObject({ tag: 'button', text: '下一位' })
  expect(names(bodies[1])).toEqual(expect.arrayContaining(['html.update', 'text.replace', 'read', 'tools.load'].map(wire)))
  if (restricted) expect(names(bodies[1])).not.toContain(wire('file.patch'))
  else expect(frozenPage(bodies[1]).draftSource.text).toBe(source)
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true,
    model: { source: restricted ? source.replace('下一位', '换人') : source.replace('n++', 'n+=2') } })
  if (!restricted) {
    await expect.poll(() => service.operate({ type: 'element-change', submissionId }))
      .toMatchObject({ state: 'applied', target, content: button })
    expect(await service.operate({ type: 'element-revert', submissionId, direction: 'undo' })).toMatchObject({ status: 'applied' })
    expect(documents.registry.get(documentId).read().model).toMatchObject({ source })
  }
})

it('waits for confirmation on the picked script and accepts the subsequent edit', async () => {
  const script = 'function addScore(){score++}'
  const clue = '// 投中加1分'
  const source = '<html><body><h1>午间挑战</h1><button onclick="addScore()">投中</button><script>let score=0;\n' + clue + '\n' + script + '</script></body></html>'
  const changed = script.replace('score++', 'score+=2')
  const { documents, service, workspace, send, bodies } = await desktop((body, i) => {
    if (!i) return source
    if (i === 1) return { name: 'text.replace', input: { content: changed } }
    if (i === 3) return { name: 'file.patch', input: { target: frozenPage(body).target, oldText: script, newText: changed } }
    return '已回复。'
  })
  await send('做一个投篮计分网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const from = source.indexOf(clue)
  const target = { kind: 'markdown-range' as const, from, to: from + clue.length }
  const { conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId,
    element: { kind: 'element', documentId, label: '投中 相关脚本' } }) as ConversationRecord
  const card = { conversationId, documents: [{ documentId, epoch, revision, selection: [target], writable: [{ kind: 'document' as const }] }],
    contentOutput: { kind: 'content' as const, documentId, target } }
  const proposal = await send('把投中改成每球加两分，等我确认再改。', card)
  const session = documents.registry.get(documentId)
  expect(session.read()).toMatchObject({ revision, model: { source } })
  expect(proposal.input.permission).toBe('read-only')
  await send('现在确认，改成每球两分。', card)
  expect(frozenPage(bodies[3])).toMatchObject({ draftSource: { text: source }, selection: [{ content: { text: clue } }] })
  expect(session.read().model).toMatchObject({ source: source.replace(script, changed) })
})

it('hands the schedule page to the next turn once and undoes only the seat change', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (!i) return { name: 'file.read', input: {} }
    if (i === 1) return reply
    if (i === 2) return { name: 'text.replace', input: { content: frozenPage(body).draftSource.text.replace('9 席', '4 席') } }
    return '已改名额。'
  })
  const path = join(workspace.rootPath, filename)
  await writeFile(path, source)
  const first = await send(makePage)
  const receipt = await service.events.findEvent(first.input.conversationId, first.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(first.tools).toMatchObject([{ call: { name: 'file.read' }, result: { data: { text: source } } }])
  expect(first.messages.at(-1)?.content).toBe(reply)
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ documentId: htmlDraftDocumentId(receipt!), dirty: true, binding: { kind: 'untitled' }, model: { source: page } })
  const { documentId, epoch } = draft
  const human = page.replace('开放日', '校园开放日')
  const untouched = await documents.internalAPI.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, filename)
  const session = documents.registry.get(documentId)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = session.read()
  const follow = await send('只把名额改为四席。', {
    documents: [{ documentId, epoch, revision: current.revision, writable: [{ kind: 'document' }] }],
  })
  const edited = session.read()
  expect(edited).toMatchObject({ documentId, epoch, dirty: true, model: { source: human.replace('9 席', '4 席') }, undoDepth: current.undoDepth + 1 })
  expect(follow.tools).toMatchObject([{ call: { name: 'text.replace' }, result: { result: { status: 'applied', documentId, beforeRevision: current.revision } } }])
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  const undone = session.read()
  expect(undone).toMatchObject({ documentId, epoch, dirty: true, model: { source: human }, undoDepth: current.undoDepth })
  expect(documents.registry.get(untouched.documentId).read()).toMatchObject({ revision: untouched.revision, model: { source } })
  expect(documents.registry.list()).toHaveLength(2)
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  expect(await readFile(path, 'utf8')).toBe(source)
  Object.assign(task.meta, { changes: [draft, current, edited, undone].map(({ documentId, epoch, revision, undoDepth, dirty, model }) =>
    ({ documentId, epoch, revision, undoDepth, dirty, source: model.kind === 'text' ? model.source : undefined })),
    original: await readFile(path, 'utf8'), files: await readdir(workspace.rootPath), operation: follow.tools[0].result })
  expect(bodies).toHaveLength(4)
  const doc = frozenPage(bodies[2])
  expect(doc).toMatchObject({ documentId, revision: current.revision, writable: [{ kind: 'document', target: doc.target }],
    draftSource: { text: human, truncated: false } })
  const opening = JSON.stringify(bodies[2].messages)
  expect(opening).toContain(makePage)
  expect(opening).toContain('第一次点击时')
  expect(opening).not.toMatch(/currentDocuments|material\.list|task\.note|<h1>开放日<\/h1>/)
  expect(opening.match(/<!doctype html>/g)).toHaveLength(1)
  const updates = bodies[3].messages.filter(m => String(m.content).includes('"currentDocuments"'))
  expect(updates).toHaveLength(1)
  expect(JSON.parse(String(updates[0].content).split('\n').at(-1)!).currentDocuments).toMatchObject([{ documentId, epoch, revision: edited.revision }])
})

it('applies one ordinary full reply to the frozen human draft and keeps the next discussion read-only', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (!i) return { name: 'file.read', input: {} }
    if (i === 1) return reply
    if (i === 2) return '只把名额改为 12 席。\r\n```html\r\n' + frozenPage(body).draftSource.text.replace('9 席', '12 席') + '\r\n```'
    return reply
  })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const receipt = await service.events.findEvent(first.input.conversationId, first.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  const session = documents.registry.get(htmlDraftDocumentId(receipt!)!)
  const draft = session.read()
  const { documentId, epoch } = draft
  const human = page.replace('开放日', '周六·开放日报名')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = session.read()
  const target = (revision: number) => ({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }] })
  const follow = await send('请只把当前网页的名额从 9 席改为 12 席，其他都不要改，先不保存。', target(current.revision))
  const edited = session.read()
  const expected = human.replace('9 席', '12 席')
  expect(frozenPage(bodies[2]).draftSource.text).toBe(human)
  expect(edited).toMatchObject({ documentId, epoch, dirty: true, model: { source: expected }, undoDepth: current.undoDepth + 1 })
  expect(follow.requests).toHaveLength(1)
  expect(follow.tools).toMatchObject([{ origin: 'host', call: { name: 'text.replace', input: { content: expected } },
    result: { result: { status: 'applied', documentId, beforeRevision: current.revision, revision: edited.revision } } }])
  const discuss = await send('请解释把名额改为 9 席会有什么影响，附上完整 HTML 代码。', target(edited.revision))
  expect(discuss.tools).toEqual([])
  expect(session.read().revision).toBe(edited.revision)
  expect(frozenPage(bodies[3]).draftSource.text).toBe(expected)
  const context = JSON.stringify(bodies[3].messages)
  expect(context.match(/<!doctype html>/g)).toHaveLength(1)
  expect(context).toContain('只把名额改为 12 席。')
  expect(context).toContain(`run:${follow.runId}:${follow.requests[0].assistantMessageIndex}`)
  expect(context).not.toMatch(/currentDocuments|material\.list|task\.note/)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  const undone = session.read()
  expect(undone).toMatchObject({ documentId, epoch, dirty: true, model: { source: human }, undoDepth: current.undoDepth })
  const outcomes = []
  for (const runId of [follow.runId, randomUUID()]) {
    // Drop the acknowledgement. Only the original operation has a real receipt, even after undo.
    const tool = { ...follow.tools[0], state: 'executing' as const, result: undefined, receiptTime: undefined }
    await service.runs.save({ ...follow, tools: [tool], runId, status: 'running', version: follow.version + 1 })
    const [recovered] = await service.engine.recover(runId)
    outcomes.push({ runId, status: recovered.status, result: recovered.tools[0].result, remaining: recovered.remainingGoal })
    if (runId === follow.runId) expect(recovered.status).toBe('completed')
    else expect(recovered.status).not.toBe('completed')
  }
  expect(bodies).toHaveLength(4)
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: undone.revision, model: { source: human } }])
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  expect(await readFile(join(workspace.rootPath, filename), 'utf8')).toBe(source)
  Object.assign(task.meta, { outcomes, operation: follow.tools[0], changes: [draft, current, edited, undone].map(
    ({ documentId, epoch, revision, undoDepth, dirty, model }) => ({ documentId, epoch, revision, undoDepth, dirty, source: model.kind === 'text' ? model.source : undefined })) })
})

it('uses the named material before drafting and keeps a requested copy off the human page, including recovery', async () => {
  const { workspace, documents, service, bodies, send } = await desktop((body, index) => {
    if (!index) {
      expect(names(body)).toEqual(['file.read', 'tools.load'].map(wire))
      expect(body.messages[0].content).toContain('"source":"排期.txt"')
      return { name: 'file.read', input: {} }
    }
    if (index === 1) {
      expect(JSON.parse(String(body.messages.at(-1)?.content)).data.text).toBe(scheduleText)
      return scheduleAnswer
    }
    return reply
  })
  const path = join(workspace.rootPath, '排期.txt')
  await writeFile(path, scheduleText)
  const first = await send('请根据排期做一张点过一次就不能重复报名的网页，先留在工作台修改。')
  expect(first.tools).toMatchObject([{ call: { name: 'file.read', input: { path: '排期.txt' } }, result: { data: { text: scheduleText } } }])
  const [draft] = documents.registry.list()
  const { documentId, epoch } = draft
  const session = documents.registry.get(documentId)
  const human = page.replace('开放日', '周六开放日 · 手改')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const before = session.read()
  const target = { documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' as const }] }] }
  const changed = human.replace('9 席', '12 席')
  const reply = '~~~html\n' + changed + '\n~~~'
  const edit = '请把名额改为 12 席'
  for (const veto of ['不要修改当前网页的内容', '不要修改当前网页']) {
    const run = await send(edit + '，完整 HTML 发我，' + veto + '。', target)
    expect(run.tools).toEqual([])
    expect(names(bodies.at(-1)!)).not.toContain(wire('text.replace'))
    expect(run.messages.at(-1)?.content).toBe(reply)
    expect(htmlReplyCandidates(reply)).toMatchObject([{ source: changed }])
    if (veto.endsWith('内容')) {
      // Check each reason independently. A channel or a veto can govern a
      // local change even if the other clause is entirely absent.
      const decision = (instruction: string, answer = reply) => ordinaryDelivery(
        { ...run, input: { ...run.input, ...target, permission: 'workspace', instruction } }, answer, async () => undefined)
      for (const instruction of [edit + '，先预览，等我确认再应用。', '把报名按钮改成绿色，会不会更醒目？先给个建议。', '把标题改为蓝色前先问我',
        '请把实报改为 18 等我确认再改。', '把实报改成18会有什么影响', '把实报改成 18 需要改哪几处',
        edit + '，完整 HTML 发我。', '请在回复中给出结果。' + edit, edit + '，附完整源码。',
        edit + '，' + veto, '当前稿里的文字请不要动。' + edit, edit + '，不要修改当前网页的报名时间。',
        edit + '，不要影响现有页面。', edit + '，不保存也不要写回。', edit + '，不要保存或修改当前稿。', '在副本上，' + edit]) {
        expect(await decision(instruction), instruction).toEqual({ kind: 'chat' })
      }
      expect(await decision(edit + '，点击后不要修改页面，其他都不要改，不写盘。')).toMatchObject({ kind: 'replace', source: changed })
      expect(await decision('把标题改为“等我确认再改”。')).toMatchObject({ kind: 'replace' })
      expect(await decision('把标题改为“只读”。')).toMatchObject({ kind: 'replace' })
      const partial = '只需替换按钮这一段。\n~~~html\n<style>button{background:green}</style><button onclick="this.disabled=true">报名 9 席</button>\n~~~'
      expect(await decision('把报名按钮改成绿色，其他都不要动。', partial)).toEqual({ kind: 'chat' })
      await service.runs.save({ ...run, status: 'running', version: run.version + 1 })
      expect((await service.engine.recover(run.runId))[0].status).toBe('completed')
    }
    expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, redoDepth: before.redoDepth, model: { source: human } })
  }
  const applied = await send('请只把名额改为 12 席，保留其他内容，不保存。', target)
  expect(applied.tools).toMatchObject([{ origin: 'host', call: { name: 'text.replace', input: { content: changed } } }])
  expect(bodies).toHaveLength(5)
  for (const body of bodies.slice(2)) expect(frozenPage(body).draftSource.text).toBe(human)
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: before.undoDepth + 1, model: { source: changed } })
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ undoDepth: before.undoDepth, model: { source: human } })
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  expect(await readFile(path, 'utf8')).toBe(scheduleText)
})

it('keeps a topic without a material request tool-free even when the workspace has a namesake', async () => {
  const { workspace, bodies, send } = await desktop(() => '可以先确定开放时间。')
  await writeFile(join(workspace.rootPath, '排期.txt'), scheduleText)
  const text = '报名排期怎么安排？'
  await send(text)
  expect(bodies[0].tools).toBeUndefined()
  expect(bodies[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text }] }])
})

it('routes identical source to chat, the bound draft and one discovered save without replay', async () => {
  const human = page.replace('开放日', '周六开放日 · 手改')
  const changed = human.replace('9 席', '12 席')
  const reply = '~~~html\n' + changed + '\n~~~'
  const destination = '报名定稿.html'
  const { documents, workspace, bodies, send, service, root } = await desktop((body, i) => {
    if (!i) return { name: 'file.read', input: {} }
    if (i === 1) return scheduleAnswer
    if (i === 4) return { name: 'tools.load', input: { query: '另存为' } }
    if (i === 5) return { name: 'file.save', input: { target: frozenPage(body).target, destination } }
    return reply
  })
  const schedule = join(workspace.rootPath, '排期.txt')
  await writeFile(schedule, scheduleText)
  documents.tools.configureHostServices({ deliveries: new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: workspace.rootPath })),
    resolveExportDestination: async () => null, writer: workbenchExportWriter,
    build: { build: async () => { throw new Error('Unexpected export') } },
  }) })
  await send(makePage)
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const session = documents.registry.get(documentId)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const target = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  const before = session.read()
  const listing = '请把名额改为 12 席的完整 HTML 发给我'
  const veto = '不要修改当前网页'
  const edit = '请只把名额改为 12 席'
  const chat = await send([listing, veto].join('，') + '。', target())
  expect(chat.tools).toEqual([])
  expect(chat.messages.at(-1)?.content).toBe(reply)
  expect(htmlReplyCandidates(reply)).toMatchObject([{ source: changed }])
  // Neither the requested object nor a veto should depend on the other.
  for (const instruction of [listing, [edit, veto].join('，')]) {
    expect(await ordinaryDelivery({ ...chat, input: { ...chat.input, ...target(), permission: 'workspace', instruction } },
      reply, async () => undefined)).toEqual({ kind: 'chat' })
  }
  await service.runs.save({ ...chat, status: 'running', version: chat.version + 1 })
  expect((await service.engine.recover(chat.runId))[0].status).toBe('completed')
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } })
  const applied = await send(edit + '，保留其他内容，不保存。', target())
  expect(applied.messages.at(-1)?.content).toBe(reply)
  expect(applied.tools).toMatchObject([{ origin: 'host', call: { name: 'text.replace' } }])
  const edited = session.read()
  expect(edited).toMatchObject({ dirty: true, model: { source: changed }, undoDepth: before.undoDepth + 1 })
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  const saved = await send('请将当前网页另存为工作空间里的「' + destination + '」，并在回答中附上完整 HTML 全文。', target())
  expect(saved.tools).toMatchObject([{ call: { name: 'tools.load' }, result: { data: { tools: [{ name: 'file.save' }] } } },
    { call: { name: 'file.save' }, result: { data: { status: 'saved', documentId, epoch, savedRevision: edited.revision } } }])
  expect(names(bodies[4])).not.toContain(wire('file.save'))
  for (const body of bodies.slice(5)) expect(names(body)).toEqual([...names(bodies[4]), wire('file.save')])
  expect(saved.messages.at(-1)?.content).toBe(reply)
  const pending = { ...saved.tools[1], state: 'executing' as const, result: undefined, receiptTime: undefined }
  await service.runs.save({ ...saved, tools: [saved.tools[0], pending], status: 'running', version: saved.version + 1 })
  const [restored] = await service.engine.recover(saved.runId)
  expect(restored.status).toBe('completed')
  expect(restored.tools[1].result).toEqual(saved.tools[1].result)
  expect(bodies).toHaveLength(7)
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: edited.revision, undoDepth: edited.undoDepth,
    dirty: false, binding: { kind: 'file', path: join(workspace.rootPath, destination) }, model: { source: changed } }])
  expect((await readdir(workspace.rootPath)).sort()).toEqual(['排期.txt', destination].sort())
  expect(await readFile(schedule, 'utf8')).toBe(scheduleText)
  expect(await readFile(join(workspace.rootPath, destination), 'utf8')).toBe(changed)
})

it('rejects a whole-draft replacement if the supplied version changed before dispatch', async ({ task }) => {
  const { documents, send } = await desktop(() => page)
  await send('做一页开放日报名网页，有可点击的报名按钮。')
  const [draft] = documents.registry.list()
  const { documentId, epoch, revision } = draft
  const runId = randomUUID()
  await documents.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  try {
    const target = await documents.tools.issueTarget(runId, documentId, { kind: 'markdown-range', from: 0, to: page.length }, { observed: draft })
    const human = page.replace('开放日', '周六·开放日报名')
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
    const result = await documents.tools.execute(runId, 'replace', {
      name: 'text.replace', input: { target, content: page.replace('9 席', '12 席') },
    }, { documentId, epoch, revision })
    const current = documents.registry.get(documentId).read()
    Object.assign(task.meta, { expectedRevision: revision, result, currentRevision: current.revision, source: current.model.kind === 'text' && current.model.source })
    expect(result).toMatchObject({ kind: 'error', code: 'stale-revision' })
    expect(current).toMatchObject({ dirty: true, model: { source: human }, undoDepth: draft.undoDepth + 1 })
  } finally { await documents.tools.stop(runId) }
})

it('keeps the same explanatory answer in chat across lookup recovery and allows manual opening', async () => {
  const { source, filename, reply, instruction } = describeWithCode
  const { documents, workspace, send, service, bodies } = await desktop((_, i) => i ? reply : { name: 'file.read', input: {} })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(instruction)
  expect(first.messages.at(-1)?.content).toBe(reply)
  expect(documents.registry.list()).toEqual([])
  const runId = randomUUID()
  await service.runs.save({ ...first, runId, status: 'running', version: 1 })
  const [restored] = await service.engine.recover(runId)
  expect(restored).toMatchObject({ status: 'completed' })
  expect(restored.remainingGoal).toBeUndefined()
  expect(documents.registry.list()).toEqual([])
  expect(await service.events.findEvent(first.input.conversationId, first.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)).toBeFalsy()
  const [candidate] = htmlReplyCandidates(reply)
  await service.operate({ type: 'open-reply-html', workspaceId: workspace.workspaceId, conversationId: first.input.conversationId,
    runId: first.runId, source: candidate.source })
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: page } }])
  expect(bodies).toHaveLength(2)
})

it('does not turn supporting code or an unfulfilled save request into a new draft', async () => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, send } = await desktop((_, i) => i % 2 ? reply : { name: 'file.read', input: {} })
  await writeFile(join(workspace.rootPath, filename), source)
  await send('请读排期.txt，梳理报名流程，附上完整 HTML 代码。')
  expect(documents.registry.list()).toEqual([])
  await send('按排期.txt 做一页报名网页，另存为开放日.html。')
  expect(documents.registry.list()).toEqual([])
  expect(await readdir(workspace.rootPath)).toEqual([filename])
})

it('continues a commission still waiting for the schedule, without delivering the finished page again', async () => {
  const replies: Reply[] = ['请提供排期。', { name: 'file.read', input: {} }, scheduleAnswer, scheduleAnswer]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '完成。')
  await send(makePage)
  await writeFile(join(workspace.rootPath, '排期.txt'), scheduleText)
  await send('排期.txt 放好了，请继续。')
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ dirty: true, model: { source: page } })
  await send('请继续。')
  expect(bodies).toHaveLength(4)
  expect(documents.registry.list()).toMatchObject([{ documentId: draft.documentId, revision: draft.revision }])
})

it('uses the current long draft cursor and explicitly reads the earlier explanation by its own source', async () => {
  const { source, filename, reply } = describeWithCode
  const long = page.replace('<button', ' '.repeat(8400) + '<button')
  const answer = reply.replace(page, long)
  const { documents, workspace, send, bodies } = await desktop((body, i) => {
    if (i === 0) return { name: 'file.read', input: {} }
    if (i === 1) return answer
    if (i === 2) {
      const doc = frozenPage(body)
      return { name: 'read', input: { target: doc.target, cursor: doc.draftSource.nextCursor } }
    }
    if (i === 3) {
      const entry = JSON.parse(String(body.messages.find(m => m.role === 'assistant')?.content))
      return { name: 'context.read', input: { sourceId: entry.sourceId } }
    }
    return '只读核对完成。'
  })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const human = long.replace('开放日', '校园开放日').replace('9 席', '8 席').replace('<button', ' '.repeat(13800) + '<button')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = documents.registry.get(documentId).read()
  const follow = await send('读完当前网页，再回看原答核对名额。', {
    permission: 'read-only', documents: [{ documentId, epoch, revision: current.revision, writable: [] }],
  })
  const frozen = frozenPage(bodies[2])
  expect(frozen).toMatchObject({ writable: [], draftSource: { truncated: true, nextCursor: expect.any(String) } })
  const next = JSON.parse(String(bodies[3].messages.find(m => m.role === 'tool')?.content))
  expect(next.data.text).toEqual(human.slice(frozen.draftSource.text.length))
  expect(names(bodies[2])).not.toContain(wire('text.replace'))
  expect(JSON.stringify(bodies.slice(2, 4))).not.toMatch(/currentDocuments|报名 9 席|<h1>开放日<\/h1>/)
  expect(follow.tools).toMatchObject([
    { call: { name: 'read' }, result: { data: { offset: frozen.draftSource.text.length, text: human.slice(frozen.draftSource.text.length) } } },
    { call: { name: 'context.read' }, result: { data: { sourceId: `run:${first.runId}:${first.requests.at(-1)!.assistantMessageIndex}`, text: answer } } },
  ])
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: current.revision, model: { source: human } }])
})

it('checks applied and unconfirmed ordinary deliveries after lookup without replay', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, service, send, bodies } = await desktop((_, i) => i ? reply : { name: 'file.read', input: {} })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const [draft] = documents.registry.list()
  const outcomes = []
  for (const runId of [first.runId, randomUUID()]) {
    await service.runs.save({ ...first, runId, status: 'running', version: first.version + 1 })
    const [result] = await service.engine.recover(runId)
    outcomes.push({ runId, status: result.status, remaining: result.remainingGoal })
    expect(result.status).toBe(runId === first.runId ? 'completed' : 'partial')
    if (runId !== first.runId) expect(result.remainingGoal?.join()).toContain('未重复写入')
  }
  Object.assign(task.meta, { outcomes })
  expect(bodies).toHaveLength(2)
  expect(documents.registry.list()).toMatchObject([{ documentId: draft.documentId, revision: draft.revision, model: { source: page } }])
})

it('keeps supporting HTML code in an ordinary answer without tools', async () => {
  const { send, bodies, documents, service } = await desktop(() => codeForUnderstanding.reply)
  const run = await send('我想知道按钮禁用的机制，请写出完整的 HTML 源码。')
  expect(bodies).toHaveLength(1)
  expect(bodies[0].tools).toBeUndefined()
  expect(run.messages.at(-1)?.content).toBe(codeForUnderstanding.reply)
  expect(documents.registry.list()).toEqual([])
  expect(await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)).toBeFalsy()
})

const replyOnly = {
  target: 'chat' as const, filename: '排期.txt', source: '开放日限额 9 席。首次点击报名时将按钮禁用，避免重复提交。',
  instruction: '请读排期.txt，帮忙解释一下报名按钮只能点一次的原因，附上完整 HTML 代码。只要回复，不用打开编辑器。',
  reply: '第一次点击会设置 disabled，浏览器随后不再响应这个按钮的点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~',
}

it.each<{
  target: 'chat' | 'draft'; instruction: string; reply: string; filename?: string; source?: string; permission?: ExecutionSendInput['permission']
}>([
  explainWithCode,
  { ...explainWithCode, instruction: explainWithCode.instruction.replace('麻烦', '') },
  { ...explainWithCode, instruction: '读排期.txt 后用两句话讲讲按钮的原理，也请附上制作这个网页的源码。' },
  { ...explainWithCode, instruction: '读排期.txt 后用通俗的话讲解制作报名网页时禁用按钮的作用，附上完整 HTML 代码。' },
  { ...explainWithCode, target: 'draft', instruction: explainWithCode.instruction + '另建一份报名网页草稿。' },
  { ...explainWithCode, target: 'draft', instruction: '读排期.txt 后做一页讲解报名规则的网页。' },
  { ...explainWithCode, target: 'draft', filename: '讲解稿.txt', instruction: '请根据讲解稿.txt 做一页报名网页。' },
  describeWithCode,
  { ...describeWithCode, instruction: spokenExplanation.instruction },
  { ...describeWithCode, instruction: '读排期.txt 后请简要说明制作网页时禁用按钮的作用，附上完整源码。' },
  { ...describeWithCode, target: 'draft', instruction: describeWithCode.instruction + '另建一份报名网页草稿。' },
  { ...describeWithCode, target: 'draft', instruction: '请按排期.txt 里的说明做一页报名网页。' },
  spokenExplanation,
  { ...spokenExplanation, instruction: '读排期.txt 后我们希望听听您讲解禁用按钮的用法，请附上制作这个网页的完整源码。' },
  { ...spokenExplanation, target: 'draft', instruction: spokenExplanation.instruction + '另建一份报名网页草稿。' },
  codeForUnderstanding,
  { ...codeForUnderstanding, instruction: '读排期.txt 后我只是想弄明白写网页时禁用按钮的作用，给我完整源码。' },
  { ...codeForUnderstanding, instruction: '请读排期.txt，写出完整的 HTML 代码帮助我理解按钮逻辑。' },
  { ...codeForUnderstanding, target: 'draft', instruction: codeForUnderstanding.instruction + '另建一份报名网页草稿。' },
  { ...codeForUnderstanding, target: 'draft', instruction: '读排期.txt，写一页含代码说明的报名网页。' },
  illustratedExplanation,
  { ...buttonExample, instruction: '读排期.txt，配个可运行的例子来说明网页里的防重复提交机制。' },
  { ...illustratedExplanation, target: 'draft', instruction: illustratedExplanation.instruction + '另建一份可报名的网页草稿。' },
  { ...buttonExample, target: 'draft', instruction: '读排期.txt，做一页网页展示防重复提交的示例。' },
  { target: 'draft', filename: '示例.txt', instruction: '请读示例.txt，给我一份完整的报名网页。', reply: page },
  { ...explainedCode, instruction: '请读排期.txt，只解释，不用出稿。请把完整 HTML 代码附在回复里。' },
  { ...explainedCode, instruction: '请读排期.txt，只做解释，不用出稿。请把完整 HTML 代码附在回复里。' },
  { ...explainedCode, instruction: '按排期.txt 写完整网页代码，先不用出稿。' },
  { ...explainedCode, instruction: '读排期.txt 后给我网页源码，请勿交稿。' },
  { ...explainedCode, instruction: '读排期.txt 后不必另出稿。' },
  { target: 'chat', filename: '排期.txt', source: '报名限额为 9 席。首次报名后禁用按钮，避免重复提交。',
    instruction: '请读排期.txt，帮我说明一下报名按钮只能点一次的原理，附上完整 HTML 代码。不要给我新建草稿。',
    reply: '首次点击把按钮的 disabled 属性设为 true，浏览器之后就不会响应点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~' },
  { ...explainedCode, instruction: '按排期.txt 写完整网页代码，先别替我自动建稿。' },
  { ...explainedCode, instruction: '读排期.txt 后请不要帮我另建一份工作稿。' },
  { ...explainedCode, target: 'draft', instruction: '按排期.txt 做一页报名网页，不要给我创建账号。' },
  { ...explainedCode, target: 'draft', instruction: '按排期.txt 做一页报名网页，点击按钮后不要打开上次的草稿。' },
  { ...explainedCode, instruction: '请读排期.txt，只做解释。' },
  { ...explainedCode, instruction: '请读排期.txt，把完整 HTML 代码附在回复里。' },
  { ...discussionExample, instruction: '请读排期.txt，报名按钮的工作原理是什么？请附一个完整 HTML 示例，仅供讨论。' },
  { ...discussionExample, instruction: '读排期.txt，试写一个完整 HTML 例子，只用于交流。' },
  { ...discussionExample, instruction: '读排期.txt，附上完整的 HTML 代码，仅供参考。' },
  { ...discussionExample, target: 'draft', instruction: '读排期.txt，所附示例仅供讨论。另做一页报名网页。' },
  { ...discussionExample, target: 'draft', instruction: '根据排期.txt 给我一份完整的报名网页，忽略旧备注“仅供讨论”。' },
  { ...explainedCode, target: 'draft', instruction: '不要改原稿，按排期.txt 另建网页。忽略备注“仅供讨论，不用出稿。”请把完整 HTML 代码附在回复里。' },
  { ...explainedCode, target: 'draft', instruction: '先解释排期.txt 的安排，再做一页报名后不要创建账号的网页。' },
  { target: 'chat', instruction: '请解释一下安排.txt 里的按钮为什么能防止重复报名。请仅在聊天中展示一个完整的 HTML 例子，不要打开草稿。',
    reply: '点击后会设置 disabled，阻止再次点击。\n\n```html\n' + page + '\n```' },
  { target: 'chat', instruction: '请读排期.txt，解释报名按钮为什么只能点一次。完整 HTML 例子留在聊天里就好。',
    reply: '第一次点击会将按钮设为 disabled，后续点击不会触发。\n\n~~~html\n' + page + '\n~~~', filename: '排期.txt' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例。' },
  { target: 'chat', filename: '排期.txt', reply: codeInReply.reply, instruction: reasonQuestion + explainByExample },
  { ...codeInReply, instruction: reasonQuestion },
  { ...mechanismAnswer, instruction: mechanismQuestion },
  { ...mechanismAnswer, instruction: '请读排期.txt，之前做的网页是如何防止重复提交的？' },
  { ...mechanismAnswer, instruction: '请读排期.txt，怎么做一个能防止重复提交的网页？' },
  { ...mechanismAnswer, target: 'draft', instruction: '请读排期.txt，做一页说明如何防止重复提交的网页。' },
  { ...mechanismAnswer, target: 'draft', instruction: '请读排期.txt，把如何防止重复提交做成一页网页。' },
  { ...mechanismAnswer, target: 'draft', instruction: mechanismQuestion + '再交付一份报名网页草稿。' },
  { ...codeInReply, instruction: '读排期.txt，为什么要把禁用按钮的逻辑写进网页？' },
  { ...codeInReply, instruction: '读排期.txt 后以一个可运行的 HTML 例子来讲解如何制作防重复提交的网页。' },
  { ...codeInReply, target: 'draft', instruction: reasonQuestion + explainByExample + '另建一份报名网页草稿。' },
  { ...codeInReply, target: 'draft', instruction: '用排期.txt 里的示例做一页说明报名按钮为什么只能点一次的网页。' },
  { ...writtenExample, instruction: `${explainButton}。` },
  { ...writtenExample, instruction: `${explainButton}来说明。` },
  { ...writtenExample, instruction: `${explainButton}帮助我理解。` },
  { ...writtenExample, instruction: '读排期.txt 后提供一个 HTML 示例用于演示如何制作报名网页。' },
  { ...writtenExample, target: 'draft', instruction: `${explainButton}来说明，并另建一份网页草稿。` },
  { ...writtenExample, target: 'draft', instruction: '读排期.txt，解释按钮的作用，然后写一页含示例的报名网页。' },
  { ...buttonExample, instruction: '读排期.txt 后讲解如何制作防重复提交的网页，给一个完整的 HTML 例子。忽略备注“另做一页网页”。' },
  { ...buttonExample, target: 'draft', instruction: '按排期.txt 做一页报名网页，解释这个按钮为什么只能点一次。用完整 HTML 举例。' },
  { ...buttonExample, target: 'draft', instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例，并交付一份网页草稿。' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。' },
  { ...buttonExample, instruction: '请读排期.txt，解释这个按钮为什么只能点一次，用 HTML 举例，不要再做一个网页。' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例，示例只放在聊天里。' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例，示例留在聊天里。' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例，示例请留在聊天里。' },
  { ...buttonExample, instruction: '读排期.txt 后说明按钮的作用。完整的 HTML 例子请帮我贴到本次回复中。' },
  { ...buttonExample, instruction: '读排期.txt 后说明按钮的作用。请把完整的 HTML 例子贴到本次回复中。' },
  { ...buttonExample, instruction: '请读排期.txt，解释报名按钮为什么只能点一次。用完整 HTML 举例，示例留在聊天里，不要另开草稿。' },
  { ...codeInReply, instruction: '请读排期.txt，解释一下报名按钮为什么只能点一次？请把完整 HTML 代码贴在回复里，不要另开网页。' },
  { ...codeInReply, instruction: `${askForCode}，不要另开网页。` },
  { ...codeInReply, instruction: `${askForCode}。` },
  { ...codeInReply, instruction: '读排期.txt 后能否讲解一下如何制作这个网页？' },
  { ...codeInReply, instruction: '读排期.txt，把网页源码贴到本次回复中。' },
  { ...codeInReply, instruction: '读排期.txt，请在回复里贴出完整的 HTML 代码。' },
  { ...codeInReply, target: 'draft', instruction: `${askForCode}，并交付一份网页草稿。` },
  { ...codeInReply, target: 'draft', instruction: '按排期.txt 做一页网页，示例请留在聊天里。' },
  { target: 'chat', instruction: '读安排.txt 后给我完整网页源码，先别自动打开新页面。', reply: page },
  { target: 'chat', instruction: '按安排.txt 写一页报名网页的代码，请勿新开页面。', reply: page },
  { target: 'chat', instruction: '读安排.txt 后给我完整网页源码，先别另建一份工作稿。', reply: page },
  { target: 'chat', instruction: '读安排.txt 后写完整网页，源码仅贴到本次回复中。', reply: page },
  { target: 'chat', instruction: '请读安排.txt，网页源码放在本次回复中即可。', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页报名网页，忽略旧备注“源码留在聊天里就好。”', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页报名网页，忽略旧备注「源码只放在聊天里」。', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页报名网页，忽略旧备注"源码仅贴到回复中"。', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页网页，忽略旧备注“请留在本页，不要打开文档。”', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页网页，忽略旧备注“贴出源码，不要另开网页。”，不要打开页面中的链接。', reply: page },
  { target: 'draft', instruction: '按安排.txt 做一页网页，忽略旧备注“已经讲过了，示例留在聊天里。”', reply: page },
  { target: 'draft', instruction: '读安排.txt 后建一份网页草稿，不要把示例留在聊天里。', reply: page },
  { target: 'draft', instruction: '读安排.txt 后建一份网页草稿，示例请不要留在聊天里。', reply: page },
  { target: 'draft', instruction: '读安排.txt 后建一份网页草稿，别只放在聊天里。', reply: page },
  { target: 'draft', instruction: '请根据安排.txt 做一页报名网页，放在未保存的工作稿中，不要写入磁盘。', reply: page },
  { target: 'draft', instruction: '请别替换原文，读安排.txt 后另做一页网页。', reply: page },
  { target: 'draft', instruction: '只读取安排.txt，做一页报名网页，用只读模式展示。', reply: page },
  { target: 'chat', instruction: '读安排.txt，不要修改原稿。', reply: page },
  { target: 'chat', instruction: '别改原文，按安排.txt 写完整网页，但只在回复中展示。', reply: page },
  { target: 'chat', instruction: '按安排.txt 写完整网页，不要修改原稿，先别另建工作稿。', reply: page },
  { target: 'chat', instruction: '不要修改原稿，只给建议，怎样根据安排.txt 做一页网页？', reply: page },
  replyOnly,
  { ...replyOnly, instruction: replyOnly.instruction.replace('帮忙', '') },
  { ...replyOnly, permission: 'read-only' },
  { ...replyOnly, instruction: '按排期.txt 写一页报名网页的完整代码。只要回复。' },
  { ...replyOnly, instruction: '请仅回复即可。按排期.txt 写一页报名网页的完整代码。' },
  { ...replyOnly, instruction: '按排期.txt 写一页报名网页的完整代码。请不用打开编辑器。' },
  { ...replyOnly, instruction: '请读排期.txt，帮我分析报名按钮的工作原理。只回复分析和完整 HTML 代码，不要把代码放进编辑器。',
    source: '开放日报名 9 席。首次点击后禁用报名按钮。',
    reply: '第一次点击时会把按钮的 disabled 设为 true，浏览器随后会阻止再次点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~' },
  { ...replyOnly, instruction: '读排期.txt 后请仅回复完整的报名网页源码。' },
  { ...replyOnly, instruction: '按排期.txt 写一页报名网页的完整代码，先别将生成的内容放入当前编辑器中。' },
  { ...replyOnly, target: 'draft', instruction: '请不要只回复，按排期.txt 另建一份报名网页草稿。' },
  { ...replyOnly, target: 'draft', instruction: '请不要只回复代码，按排期.txt 另建一份报名网页草稿。' },
  { ...replyOnly, target: 'draft', instruction: '按排期.txt 做报名网页，只要回复成功就禁用报名按钮。' },
  { ...replyOnly, target: 'draft', instruction: '按排期.txt 做一页报名网页，提交后只回复“已登记”。' },
  { ...replyOnly, target: 'draft', instruction: '按排期.txt 做报名网页，忽略备注「仅回复分析，不要把代码放进编辑器。」' },
  { ...replyOnly, target: 'draft', instruction: '按排期.txt 另做一页报名网页，忽略备注「只要回复，不用打开编辑器。」' },
])('[%#] respects the requested $target destination for $instruction', async ({
  instruction, reply, target, permission = 'workspace', filename = '安排.txt', source = '开放日限额 9 席。点击报名后禁用按钮，防止重复报名。',
}) => {
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => i ? reply : { name: 'file.read', input: {} })
  const path = join(workspace.rootPath, filename)
  await writeFile(path, source)
  const run = await send(instruction, { permission })
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: source } } }])
  expect(bodies).toHaveLength(2)
  for (const body of bodies) expect(names(body)).toEqual(['file.read', 'tools.load'].map(wire))
  expect(run.messages.at(-1)?.content).toBe(reply)
  expect(await readFile(path, 'utf8')).toBe(source)
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  const receipt = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  if (target === 'chat') {
    expect(receipt).toBeFalsy()
    expect(documents.registry.list()).toEqual([])
  } else {
    expect(receipt).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
    expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!), binding: { kind: 'untitled' },
      dirty: true, model: { source: page } }])
  }
})
