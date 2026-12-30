// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { projectEditToolDefinition } from '../../src/core/tools/ProjectFileTools'
import { describeTools } from '../../src/core/tools/ToolCatalog'
import { committedFact } from '../../src/core/tools/modelToolResult'
import { correctFailedPatch } from '../../src/core/tools/patchCorrection'
import { ordinaryTools, type OrdinaryToolName, standaloneHtmlExport, withInteractiveCreation, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import type { HostJobRef, HostToolServices } from '../../src/core/tools/HostToolServices'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { withRevisionDelivery } from '../../src/main/workbench/execution/creationEntry'
import { pageEntry } from '../../src/main/workbench/execution/htmlCreation'
import { explorationTool } from '../../src/main/workbench/execution/authorExploration'
import { writtenPages } from '../../src/main/workbench/execution/ordinaryReply'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { frozenImageRoles } from '../../src/main/workbench/images/frozenImageRoles'
import { modelToolWireName as wire } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { legacyHtml } from '../helpers/legacyHtml'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../src/shared/workbench/executionEvents'
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'
import { attachmentHostToolServices } from '../helpers/attachmentHostToolServices'
import { htmlReplyCandidates } from '../../src/shared/html/htmlReplyCandidates'

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; parameters: object; description: string } }[] }
type Call = { name: string; input: object }
type Reply = string | Call | Call[]
const parameters = (body: Body, name: string) => body.tools?.find(tool => tool.function.name === wire(name))?.function.parameters

function expectOrdinaryRead(body: Body) {
  const read = body.tools?.find(tool => tool.function.name === wire('file.read'))?.function
  expect(read?.parameters).toMatchObject({ properties: {
    path: { type: 'string' }, target: { type: 'string' }, detail: { type: 'string' }, cursor: { type: 'string' },
    project: { type: 'string' }, section: { enum: expect.arrayContaining(['deck', 'canvas', 'bindings']) },
    version: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' },
  } })
  for (const key of ['ticket', 'runId', 'itemId', 'field', 'messageId', 'textOffset', 'full', 'refresh'])
    expect(read?.parameters).not.toHaveProperty('properties.' + key)
  expect(read?.description).not.toMatch(/full|refresh/)
}

// Derive the contract from services installed by each fixture, independently of the wire.
const deliveryTools = ['file.save', 'document.export'] as const
function expectStaticTools(packets: (Body | Wire)[], extra: readonly OrdinaryToolName[] = [], scoped?: 'glx' | 'element' | 'empty',
  offer?: 'expanded' | 'revision') {
  const first = packets[0]
  const names: OrdinaryToolName[] = ['file.list', 'file.read', 'file.grep', 'file.write']
  if (scoped !== 'empty') names.push('file.patch')
  // Blank workspaces have no document to save/export yet. The writer can
  // still offer delivery of a new page if the service is already granted.
  const canExport = extra.includes('document.export')
  const revision = offer === 'revision' || offer === 'expanded'
  names.push(...extra.filter(name => scoped !== 'empty' || name !== 'file.save' && name !== 'document.export'))
  names.push('ask_user')
  const definitions = ordinaryTools.filter(tool => names.includes(tool.name))
    .map(tool => withPageDelivery(tool, canExport, names.includes('view.check'))).map(withInteractiveCreation)
    .map(tool => revision ? withRevisionDelivery(tool, names.includes('view.check'), canExport) : tool)
    .map(tool => tool.name === 'document.export' && scoped !== 'glx' ? standaloneHtmlExport : tool).map(tool => ({
    name: wire(tool.name), description: tool.description, parameters: tool.inputSchema,
  }))
  expect(definitions.map(tool => tool.name)).toEqual(names.map(name => wire(name)))
  const base = definitions.slice()
  if (scoped === 'glx') definitions.push({ name: wire(projectEditToolDefinition.name),
    description: projectEditToolDefinition.description, parameters: projectEditToolDefinition.inputSchema })
  const special = offer === 'expanded'
    ? [pageEntry(ordinaryTools.find(t => t.name === 'view.check')!, false)[0], explorationTool]
    : extra.includes('local.run') || extra.includes('view.observe') ? [explorationTool] : []
  for (const tool of special) {
    definitions.push({ name: wire(tool.name), description: tool.description, parameters: tool.inputSchema })
  }
  if (scoped === 'element') for (const tool of describeTools(['read', 'text.replace', 'html.update'])) {
    definitions.push({ name: wire(tool.name), description: tool.description, parameters: tool.schema as typeof definitions[number]['parameters'] })
  }
  if ('input' in first) expect(first.tools).toEqual(definitions.map(tool => ({ ...tool, type: 'function', strict: false })))
  else expect(first.tools).toEqual(definitions.map(tool => ({ type: 'function', function: tool })))
  if (offer !== 'expanded')
    expect(Buffer.byteLength(JSON.stringify(first.tools?.slice(0, base.length)), 'utf8')).toBeLessThanOrEqual(15_000)
  for (const packet of packets) {
    expect(packet.tools).toEqual(first.tools)
    if ('input' in packet) expect(packet.input.some(item => item.type === 'additional_tools')).toBe(false)
  }
}

function expectAuthorTools(packets: (Body | Wire)[], extra: string[] = []) {
  const names = ['produce', 'read', 'write', ...extra, 'tools.load'].map(wire)
  const first = packets[0]
  const definitions = 'input' in first ? first.tools : first.tools!.map(t => t.function)
  expect(definitions.map(t => t.name)).toEqual(names)
  expect(definitions[0].parameters).toMatchObject({ additionalProperties: false, required: ['action', 'to'], properties: {
    action: { enum: ['create', 'edit', 'repair'] }, to: { type: 'string' },
  } })
  expect(definitions[2].parameters).toMatchObject({ additionalProperties: false, properties: {
    to: { type: 'string' }, body: expect.any(Object), finish: { type: 'boolean' },
  } })
  expect(definitions[1].parameters).toMatchObject({ additionalProperties: false, properties: {
    from: { type: 'string' }, find: { type: 'array' }, range: { type: 'array' },
  } })
  for (const packet of packets) {
    expect(packet.tools).toEqual(first.tools)
    if ('input' in packet) expect(packet.input.some(item => item.type === 'additional_tools')).toBe(false)
  }
}

const page = '<!doctype html><html><body><h1>开放日</h1><button onclick="this.disabled=true">报名 9 席</button></body></html>'
const scheduleText = '开放日报名 9 席。首次点击报名后禁用按钮，防止重复报名。'
const scheduleAnswer = '第一次点击时会把按钮的 disabled 设为 true，此后浏览器不再处理点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~'

const readFileCall = (path = '排期.txt'): Call => ({ name: 'file.read', input: { path } })
const read = (from: string, range?: number[]): Call => ({ name: 'read', input: { from, ...(range && { range }) } })
const write = (to: string, body: string, finish?: boolean): Call => ({
  name: 'write', input: { to, body, ...(finish !== undefined && { finish }) },
})
const patch = (to: string, old: string, text: string): Call => ({ name: 'write', input: { to, body: [{ old, text }] } })
const load = (...names: string[]): Call => ({ name: 'tools.load', input: { names } })
// Unsaved copies and path-based replacements use the professional writer. Request it alongside
// the independent source read, preserving both receipts in the real run.
const loadWrite = load('file.write')
const readForProfessionalWrite = (from = '排期.txt') => [read(from), loadWrite]
const draftCall = (content = page, from?: string): Call => ({
  name: 'file.write', input: { mode: 'create', kind: 'html', content, ...(from && { from }) },
})
const patchCall = (body: Body, oldText: string, newText: string): Call => ({
  name: 'file.patch', input: { target: frozenPage(body).target, oldText, newText },
})

const example = '首次点击后 disabled 会阻止重复报名。示例：\n\n~~~html\n' + page + '\n~~~'

function enableDelivery({ documents, root, workspace }: Pick<Awaited<ReturnType<typeof desktop>>, 'documents' | 'root' | 'workspace'>,
  services: HostToolServices = {}) {
  const deliveries = new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    workspaceRoot: () => workspace.rootPath,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: workspace.rootPath })),
    resolveExportDestination: async () => null, writer: workbenchExportWriter,
  })
  documents.tools.configureHostServices({ ...services, deliveries })
  return deliveries
}

async function approvalFor(service: ExecutionDesktopService, conversationId: string, toolName: string) {
  return vi.waitFor(async () => {
    const { events } = await service.events.readPage({ conversationId })
    const approval = events.find(e => e.data.approval && e.data.toolName === toolName)
    expect(approval).toBeDefined()
    return approval!
  }, { timeout: 4000 })
}

function draftReceipt(service: ExecutionDesktopService, run: ExecutionRunRecord) {
  const created = run.tools.find(({ call }) => {
    const input = call.input as { mode?: string; path?: string; name?: string }
    return call.name === 'file.write' && input.mode === 'create' && !input.path && !input.name
  })
  const itemId = created ? HTML_DRAFT_COMMIT_ITEM_ID + ':' + created.callId : HTML_DRAFT_COMMIT_ITEM_ID
  return service.events.findEvent(run.input.conversationId, run.runId + ':' + itemId)
}

// Capture the provider's serialized body. Responses are local SSE, including real wire aliases.
async function desktop(reply: (body: Body, index: number) => Reply | Response | Promise<Reply | Response>, apiModel?: string, imageRole = false) {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-supply-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: apiModel ? 'openai' : 'fixture', protocol: apiModel === 'gpt-6-luna' ? 'openai-responses' : 'openai-chat', baseURL: apiModel ? 'https://api.openai.com/v1' : 'https://fixture.invalid/v1', accountId: 'fixture',
    ...(imageRole && { imageProtocol: 'openai-images' as const }),
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: apiModel ?? 'fixture',
    ...(apiModel === 'gpt-6-luna' && { parameters: { service_tier: 'priority' } }) },
    vision: null, imageGenerate: imageRole ? { connectionId: connection.id, model: 'fixture-image' } : null, imageEdit: null } })
  const bodies: Body[] = []
  const sends: object[] = []
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    delegation: new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies') }),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      const body: Body = JSON.parse(String(init?.body))
      const answer = await reply(body, bodies.push(body) - 1)
      if (answer instanceof Response) return answer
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
    const receipt = await draftReceipt(service, run)
    sends.push({ text, runId: run.runId, status: run.status, reply: run.messages.at(-1)?.content, receipt: receipt?.data,
      documents: documents.registry.list().map(({ documentId, epoch, revision, binding, dirty, model, undoDepth }) =>
        ({ documentId, epoch, revision, binding, dirty, undoDepth, source: model.kind === 'text' ? model.source : undefined })) })
    expect(run.status, run.failure?.message ?? JSON.stringify([executionCompletionIssues(run),
      run.tools.flatMap(tool => tool.result?.kind === 'error' ? [tool.result] : [])])).toBe(expectedStatus)
    return run
  }
  return { documents, workspace, bodies, send, service, root, settings, conversationId: primaryId }
}

function configureImages(h: Awaited<ReturnType<typeof desktop>>, web?: HostToolServices['web']) {
  const roles = frozenImageRoles(role => h.settings.snapshot(role))
  const selection = vi.fn(async (): Promise<never> => { throw new Error('没有可用的图片连接') })
  const unused = vi.fn(async (): Promise<never> => { throw new Error('不应发送或写入') })
  h.documents.tools.configureHostServices({ web, beginRun: grant => roles.beginRun(grant.runId),
    images: { describe: roles.describe, selection, run: unused, stop: unused, readResource: unused,
      async read() { throw Object.assign(new Error('暂无作业'), { code: 'unknown-image-job' }) } } })
  return { selection, unused }
}

it('freezes the external variants and dispatches only explicit requests to the original service owners', async () => {
  const requests = [
    { name: 'file.grep', input: { source: 'web', query: '公开资料' } },
    { name: 'file.read', input: { source: 'web', url: 'https://example.org/' } },
    { name: 'file.write', input: { mode: 'create', kind: 'image', prompt: '清晨' } },
  ]
  const h = await desktop((_, i) => i === 0 ? load('file.grep', 'file.read', 'file.write') : i === 1 ? requests : '图片连接不可用。', undefined, true)
  const search = vi.fn(async () => ({ status: 'searched', results: [] }))
  const open = vi.fn(async () => ({ status: 'opened', text: '公开资料' }))
  const { selection, unused } = configureImages(h, { search, open })
  const pending = h.send('查阅公开资料并生成清晨的配图。', {}, 'partial')
  const card = await approvalFor(h.service, h.conversationId, 'image.generate')
  expect(card.data.approval).toMatchObject({ singleUse: true, preview: expect.stringContaining('清晨') })
  expect(selection).not.toHaveBeenCalled()
  await h.service.operate({ type: 'approve', runId: card.runId!, callId: card.itemId, decision: 'allow' })
  const run = await pending
  expect(run.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'web.search', 'web.open', 'image.generate'])
  expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: '公开资料', runId: run.runId }))
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example.org/', runId: run.runId }))
  expect(selection).toHaveBeenCalledOnce()
  expect(unused).not.toHaveBeenCalled()
  expect(h.documents.registry.list()).toHaveLength(0)
  expectAuthorTools(h.bodies.slice(0, 1))
  expectOrdinaryRead(h.bodies[1])
  expect(parameters(h.bodies[1], 'file.read')).toMatchObject({ properties: { url: { type: 'string' } } })
  expect(parameters(h.bodies[1], 'file.grep')).toMatchObject({ properties: { source: { enum: expect.arrayContaining(['web']) } } })
  expect(parameters(h.bodies[1], 'file.write')).toMatchObject({ properties: { kind: { enum: expect.arrayContaining(['image']) } } })
  expect(parameters(h.bodies[1], 'file.write')).not.toHaveProperty('properties.references')
  await h.send('只回复。', { permission: 'read-only' })
  expect(parameters(h.bodies[2], 'file.write')).toEqual(parameters(h.bodies[1], 'file.write'))
  expect(parameters(h.bodies[3], 'file.write')).not.toHaveProperty('properties.prompt')
})

it.each(['ask', 'workspace'] as const)('requires a separate image grant under %s before consulting the image connection', async permission => {
  const h = await desktop((_, i) => i === 0 ? loadWrite : i === 1 ? { name: 'file.write', input: { mode: 'create', kind: 'image', prompt: '清晨' } } : '未生成图片。', undefined, true)
  const { selection, unused } = configureImages(h)
  const pending = h.send('生成配图。', { permission }, 'partial')
  const card = await approvalFor(h.service, h.conversationId, 'image.generate')
  expect(card.data.approval).toMatchObject({ singleUse: true, summary: expect.stringContaining('可能计费') })
  await h.service.operate({ type: 'approve', runId: card.runId!, callId: card.itemId, decision: 'deny' })
  const run = await pending
  expect(run.tools[1]).toMatchObject({ call: { name: 'image.generate' }, result: { kind: 'error', code: 'user-denied' } })
  expect(selection).not.toHaveBeenCalled()
  expect(unused).not.toHaveBeenCalled()
  expect(h.documents.registry.list()).toHaveLength(0)
})

it('refuses retired provider calls and an undisclosed file creation inside a custom workflow', async () => {
  const create = { name: 'file.create', input: { name: 'unrequested.glx', kind: 'glx-v2' } }
  const h = await desktop((_, i) => i === 0 ? [
    create, { name: 'file.reconcile', input: {} }, { name: 'batch', input: { operations: [] } },
    { name: 'workflow', input: { action: 'start', definition: { schemaVersion: 1, name: 'test',
      nodes: [{ id: 'new', label: '新建', kind: 'tool', call: create }] } } },
  ] : '未执行。')
  const run = await h.send('/workflow 检查工具范围。', { orchestration: 'workflow', permission: 'ask' }, 'partial')
  expect(parameters(h.bodies[0], 'workflow')).toBeDefined()
  expect(run.tools).toHaveLength(4)
  for (const tool of run.tools.slice(0, 3)) expect(tool.result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  expect(run.tools[3].result).toMatchObject({ kind: 'error', message: expect.stringContaining('file.create') })
  expect(h.documents.registry.list()).toEqual([])
})

it('rejects undisclosed service arguments and tool names without consulting the professional catalog', async () => {
  const h = await desktop((_, i) => i === 1 ? [
    { name: 'file.grep', input: { source: 'web', query: '公开资料' } },
    { name: 'file.write', input: { mode: 'create', kind: 'image', prompt: '清晨' } },
    { name: 'tools.load', input: { families: ['external'] } },
    { name: 'web.search', input: { query: '公开资料' } },
    { name: 'read', input: { from: 'index.html', full: true } },
  ] : '已收到。')
  const { selection, unused } = configureImages(h)
  const describe = vi.spyOn(h.documents.tools, 'describeRun')
  const external = vi.spyOn(h.documents.tools, 'executeOrdinaryExternal')
  await h.send('只回复。')
  const run = await h.send('检查连接状态。')
  expect(run.tools).toHaveLength(5)
  expect(run.tools.at(-1)?.result).toMatchObject({ message: expect.stringContaining('full') })
  for (const tool of run.tools) expect(tool.result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  expect(describe).not.toHaveBeenCalled()
  expect(external).not.toHaveBeenCalled()
  expect(selection).not.toHaveBeenCalled()
  expect(unused).not.toHaveBeenCalled()
  expectAuthorTools(h.bodies)
})

it('carries the referenced cover through a clarification without asking for the attachment again', async () => {
  const html = page.replace('<h1>', '<img src="封面.png"><h1>')
  const { documents, service, send, bodies } = await desktop((_, i) => ['把图片放在封面还是末页？', loadWrite, draftCall(html), html][i])
  const bytes = await sharp({ create: { width: 12, height: 9, channels: 3, background: 'green' } }).png().toBuffer()
  const photo = await service.attachments.receiveBytes({ name: '封面.png', bytes, source: { kind: 'drop' } })
  await send('用这张照片做一个开放日网页。', {
    attachments: [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }],
  })
  expect(documents.registry.list()).toHaveLength(0)
  await send('放封面。请交付完整网页。')
  expect(bodies).toHaveLength(4)
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ dirty: true, binding: { kind: 'untitled' }, model: { source: html } })
  expect(draft.model.kind === 'text' && draft.model.resources?.assets).toEqual({ '封面.png': new Uint8Array(bytes) })
})

it('can deliver a new draft after a committed draft was missing its photo', async () => {
  const html = page.replace('<h1>', '<img src="灯笼.png"><h1>')
  const { documents, service, send, bodies } = await desktop((_, i) => [loadWrite, draftCall(html), html, draftCall(html), html][i])
  const incomplete = await send('做一份开放日网页，封面用灯笼.png。', {}, 'partial')
  expect(incomplete.remainingGoal?.join('')).toContain('灯笼.png')
  const bytes = await sharp({ create: { width: 8, height: 10, channels: 3, background: 'red' } }).png().toBuffer()
  const photo = await service.attachments.receiveBytes({ name: '灯笼.png', bytes, source: { kind: 'drop' } })
  await send('这是刚才缺的图，用它做封面。请交付完整网页。', {
    attachments: [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'source', role: 'reference' }],
  })
  expect(bodies).toHaveLength(5)
  expect(JSON.stringify(bodies.slice(3))).not.toContain(bytes.toString('base64'))
  const drafts = documents.registry.list()
  expect(drafts).toHaveLength(2)
  const model = drafts[1]!.model
  expect(model.kind === 'text' && model.resources?.assets).toEqual({ '灯笼.png': new Uint8Array(bytes) })
})

it('reads a located source and creates one named page without a discovery turn', async () => {
  const replies: Reply[] = [read('排期.txt'), write('报名.html', page), page]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  await writeFile(join(workspace.rootPath, '排期.txt'), '开放日限额 9 席。')
  const run = await send('根据排期.txt 做一个报名网页。')
  expect(String(bodies[0].messages[0].content)).toContain('交齐后根据回执简答')
  expect(bodies[1].messages.slice(0, bodies[0].messages.length)).toEqual(bodies[0].messages)
  expect(JSON.stringify(bodies[1])).not.toContain('project.read')
  expectAuthorTools(bodies)
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'file' }, dirty: false, model: { source: page } }])
  expect(await readFile(join(workspace.rootPath, '报名.html'), 'utf8')).toBe(page)
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { text: '开放日限额 9 席。' } })
})

it.each([false, true])('sends one copy of a new draft and keeps the live target readable (concurrent edit=%s)', async handEdit => {
  const draft = page.replace('开放日', '云鹤社开放日')
  const current = handEdit ? draft.replace('云鹤社', '西园社手改') : draft
  const receipt = (body: Body) => JSON.parse(String(body.messages.findLast(message => message.role === 'tool')!.content)).data
  const { documents, send, bodies } = await desktop((body, i) => {
    if (!i) return loadWrite
    if (i === 1) return draftCall(draft)
    if (i === 2) return read(receipt(body).target)
    return '已核对。'
  })
  if (handEdit) {
    // Apply a real edit after creation but before the host captures its live handle and preview.
    const complete = documents.tools.completeOpenedDocument.bind(documents.tools)
    vi.spyOn(documents.tools, 'completeOpenedDocument').mockImplementationOnce(async (runId, opened, options) => {
      const { documentId, epoch, revision } = documents.registry.get(opened.documentId).read()
      await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
      return complete(runId, opened, options)
    })
  }
  const run = await send('新建一份未保存的报名网页草稿，再读回全文核对。')
  const [doc] = documents.registry.list()
  const created = receipt(bodies[2])
  expect(bodies).toHaveLength(4)
  expectAuthorTools(bodies.slice(0, 1))
  expectAuthorTools(bodies.slice(1), ['file.write'])
  expect(doc).toMatchObject({ dirty: true, binding: { kind: 'untitled' }, model: { source: current } })
  expect(created).toMatchObject({ documentId: doc.documentId, saved: false, dirty: true, writable: true,
    version: `document:${doc.documentId}:${doc.epoch}:${doc.revision}`, target: expect.any(String),
    text: { writableTarget: expect.any(String) } })
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { text: { content: current } } })
  expect(run.tools[2].call).toEqual({ name: 'file.read', input: { target: created.target } })
  expect(receipt(bodies[3])).toMatchObject({ text: current, offset: 0, truncated: false })
  if (handEdit) expect(created.text.content).toBe(current)
  expect(JSON.stringify(bodies[2].messages).match(/云鹤社开放日/g)).toHaveLength(1)
})

it('receives a page described by its intended use without treating the description as a read request', async () => {
  const reply = '使用方法见下方。\n\n~~~html\n' + page + '\n~~~\n\n断网可用。'
  const answers = ['请把网页发来。', '请提供想看的网页。', '示例：\n\n~~~html\n' + page + '\n~~~', loadWrite, draftCall(), reply]
  const { documents, send, bodies } = await desktop((_, index) => answers[index])
  await send('请读一个断网可用的网页。')
  await send('我有一个网页想请你看看。')
  const source = await send('我想要一个断网可用的网页的源码。')
  expect(source.messages.at(-1)?.content).toBe(answers[2])
  expect(documents.registry.list()).toEqual([])
  const made = await send('我想要一个断网可用的 HTML 计分小网页，给亲子运动会投屏。')
  expect(bodies).toHaveLength(6)
  expectAuthorTools(bodies.slice(0, 4))
  expectAuthorTools(bodies.slice(4), ['file.write'])
  for (const body of bodies) expect(JSON.stringify(body.messages).match(/常改的文字尽量保留为文字/g)).toHaveLength(1)
  expect(made.messages.at(-1)?.content).toBe(reply)
  expect(made.tools).toMatchObject([{ call: loadWrite }, { call: draftCall() }])
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it('patches the current untitled web page from the human revision without needing a filename', async () => {
  const human = page.replace('开放日', '校园开放日')
  const updated = human.replace('9 席', '4 席')
  const { documents, send, bodies } = await desktop((_, index) => {
    if (!index) return loadWrite
    if (index === 1) return draftCall()
    if (index === 2) return page
    return index === 3 ? { name: 'file.patch', input: { oldText: '9 席', newText: '4 席' } } : updated
  })
  await send('做一页开放日报名网页，有可点击的报名按钮。')
  const [draft] = documents.registry.list()
  const { documentId, epoch } = draft
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = documents.registry.get(documentId).read()
  const follow = await send('只把名额改为四席，保留我改的标题。', {
    documents: [{ documentId, epoch, revision: current.revision, writable: [{ kind: 'document' }] }],
  })
  expect(follow.tools).toHaveLength(1)
  expect(follow.tools.at(-1)).toMatchObject({ call: { name: 'file.patch', input: { oldText: '9 席', newText: '4 席' } },
    result: { result: { status: 'applied', documentId } } })
  expect(follow.messages.at(-1)?.content).toBe(updated)
  expect(bodies).toHaveLength(5)
  expect(JSON.stringify(bodies[0].messages)).toContain('效果相当')
  expect(JSON.stringify(bodies[3].messages)).not.toContain('效果相当')
  expect(JSON.stringify(bodies[3].messages)).not.toMatch(/currentDocuments|material\.list|task\.note|<h1>开放日<\/h1>/)
  expect(bodies[3].messages.some(message => String(message.content).includes(human))).toBe(true)
  expect(documents.registry.list()).toMatchObject([{ documentId, dirty: true, model: { source: updated }, undoDepth: current.undoDepth + 1 }])
})

it('reads an unopened workbook directly on the first request and keeps the original read-only', async () => {
  const path = '排期.xlsx'
  const read = { name: 'file.read', input: { path, detail: 'object' } }
  const { workspace, send, bodies } = await desktop((_, i) => i ? '共 9 席。' : read)
  await writeFile(join(workspace.rootPath, path), await createXlsx({ format: 'xlsx', operation: 'create',
    sheets: [{ name: '开放日', rows: [[9]] }] }))
  const run = await send('查一下排期.xlsx 里开放日的名额。', { permission: 'read-only' })
  expectOrdinaryRead(bodies[0])
  expect(parameters(bodies[0], 'office.inspect')).toBeUndefined()
  expect(run.tools).toMatchObject([{ call: read, result: { kind: 'read', data: { writable: false,
    inspection: { format: 'xlsx', sheets: [{ name: '开放日', cells: [{ cell: 'A1', value: 9 }] }] } } } }])
  expect(parameters(bodies[1], 'office.inspect')).toBeDefined()
  expect(parameters(bodies[1], 'office.edit')).toBeUndefined()
})

it('keeps a read-only GLX source inspectable without changing the project', async () => {
  const { send, documents, bodies } = await desktop((body, i) => {
    if (i > 1) return '已查到。'
    const input = { source: 'project', project: frozenPage(body).target }
    if (!i) return [
      { name: 'file.list', input },
      { name: 'file.read', input: { ...input, path: 'index.html', query: '开放日' } },
    ]
    const { version } = JSON.parse(String(body.messages.findLast(m => m.role === 'tool')!.content)).data
    return { name: 'file.read', input: { ...input, path: 'index.html', version } }
  })
  const { documentId, epoch, revision } = await documents.createGlx(createGlxModel({ title: '开放日', files: { 'index.html': Buffer.from(page) } }))
  const run = await send('只读查看工程来源，定位开放日并核对入口原文。', { permission: 'read-only', documents: [{ documentId, epoch, revision, writable: [] }] })
  expect(run.tools).toMatchObject([
    { call: { name: 'file.list', input: { project: expect.any(String) } },
      result: { kind: 'read', data: { revision, files: expect.arrayContaining([expect.objectContaining({ path: 'index.html' })]) } } },
    { result: { kind: 'read', data: { revision, query: '开放日', matches: [{ path: 'index.html', offset: page.indexOf('开放日') }] } } },
    { call: { name: 'file.read', input: { version: expect.any(String) } }, result: { kind: 'read', data: { revision, content: page } } },
  ])
  const current = documents.registry.get(documentId).read()
  expect(current.revision).toBe(revision)
  expect(modelToProjectData(current.model).files['index.html']).toBe(page)
  expectStaticTools(bodies)
})

it('keeps the static preview tools through GLX viewports with and without controls', async () => {
  const widths = [960, 360]
  const h = await desktop((body, i) => i < widths.length ? {
    name: 'view.observe', input: { target: frozenPage(body).target, detail: 'state', viewport: { width: widths[i], height: 640 } },
  } : '已查看两种尺寸。')
  const { send, documents, bodies } = h
  const { documentId, epoch, revision } = await documents.createGlx(createGlxModel({ title: '开放日', files: { 'index.html': Buffer.from(page) } }))
  enableDelivery(h, { observations: {
    observe: async ({ documentId, epoch, revision, locationId, viewport }) => ({
      source: 'live', identity: { documentId, epoch, revision, locationId }, coverage: viewport!,
      structure: [], diagnostics: [], elements: viewport?.width === 960 ? [{ handle: 'only-first', editable: true,
        tag: 'input', role: 'textbox', label: '姓名', text: '', rect: { x: 8, y: 8, width: 120, height: 32 } }] : [],
    }),
    readResource: async () => { throw new Error('State only') },
  } })
  const run = await send('看一下宽屏和窄屏。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(run.tools.map(tool => tool.call)).toMatchObject(widths.map(width => ({
    name: 'view.observe', input: { viewport: { width, height: 640 } },
  })))
  expect(run.tools.map(tool => tool.result)).toMatchObject([
    { kind: 'read', data: { identity: { documentId, epoch, revision }, elements: [{ handle: 'only-first', editable: true }] } },
    { kind: 'read', data: { identity: { documentId, epoch, revision }, elements: [] } },
  ])
  expectStaticTools(bodies, [...deliveryTools, 'view.observe'], 'glx')
})

it('searches the current file and creates one named page directly', async () => {
  const replies: Reply[] = [
    { name: 'read', input: { from: '排期.txt', find: ['报名'] } }, write('报名.html', page), page,
  ]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  await writeFile(join(workspace.rootPath, '排期.txt'), '开放日报名 9 席')
  const run = await send('查找排期.txt 中的报名人数，做一页开放日网页。')
  expect(bodies).toHaveLength(3)
  expectAuthorTools(bodies)
  expect(JSON.stringify(bodies)).not.toMatch(/web\.open|file\.trash|工具族|机械装配|project\.read|office\.edit/)
  expect(run.tools[0]).toMatchObject({ call: { name: 'file.grep' }, result: { kind: 'read' } })
  expect(run.tools[1].call).toMatchObject({ name: 'file.write', input: { mode: 'create', path: '报名.html', content: page } })
  expect(JSON.stringify(bodies[1].messages)).toContain('开放日报名 9 席')
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('receives a separate unsaved page without changing the protected source', async () => {
  const replies: Reply[] = [readForProfessionalWrite(), draftCall(), page]
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => replies[i] ?? '结束。')
  const original = join(workspace.rootPath, '排期.txt'), source = '开放日限额 9 席。报名后禁用按钮。'
  await writeFile(original, source)
  const run = await send('请根据排期.txt 另建一份未保存的报名网页草稿。不要修改原稿。')
  expect(bodies).toHaveLength(3)
  expect(JSON.stringify(bodies[1].messages)).toContain(source)
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { text: source } })
  expect(run.tools[1].call).toEqual(loadWrite)
  expect(run.tools[2].call).toEqual(draftCall())
  expect(run.messages.at(-1)?.content).toBe(page)
  expect(await readFile(original, 'utf8')).toBe(source)
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  const receipt = await draftReceipt(service, run)
  expect(receipt).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
  expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!),
    binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it.each([
  ['按排期.txt 做一页报名网页，另存为OpenDay.html。', 'OpenDay.html'],
  ['请按排期.txt 做一页报名网页，另存为「开放日.html」。', '开放日.html'],
  ['请按排期.txt 做一页报名网页，不要修改原稿，另存为「家长版.html」。', '家长版.html'],
])('uses the explicit file operation and reuses the saved page for %s', async (instruction, filename) => {
  const replies: Reply[] = [read('排期.txt'), write(filename, page), scheduleAnswer,
    { name: 'read', input: {} }, '页面报名后，按钮会禁用。']
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => replies[i] ?? '结束。')
  const original = join(workspace.rootPath, '排期.txt')
  await writeFile(original, scheduleText)
  const run = await send(instruction)
  expect(bodies).toHaveLength(3)
  expect(JSON.stringify(bodies[0].messages)).toContain(instruction)
  expect(JSON.stringify(bodies[0].messages)).not.toContain('"destination"')
  expectAuthorTools(bodies)
  expect(JSON.stringify(bodies)).not.toMatch(/工具族|机械装配|project\.read|office\.edit|workflow|file\.trash/)
  expect(JSON.stringify(bodies[1].messages)).toContain(scheduleText)
  expect(run.tools).toMatchObject([{ call: { input: { path: '排期.txt' } } },
    { call: { input: { path: filename, mode: 'create' } }, result: { data: { saved: true } } }])
  expect(await readFile(original, 'utf8')).toBe(scheduleText)
  expect((await readdir(workspace.rootPath)).sort()).toEqual([filename, '排期.txt'].sort())
  const path = join(workspace.rootPath, filename)
  expect(await readFile(path, 'utf8')).toBe(page)
  expect(writtenPages(run)).toEqual([join(workspace.rootPath, filename)])
  const receipt = await draftReceipt(service, run)
  expect(receipt).toBeTruthy()
  expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!),
    binding: { kind: 'file', path }, dirty: false, model: { source: page } }])
  const [draft] = documents.registry.list()
  const human = page.replace('开放日', '周日开放日')
  await documents.internalAPI.dispatch({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const follow = await send('只解释刚才交的网页做了什么，不改文件。')
  expect(bodies).toHaveLength(5)
  expect(JSON.stringify(bodies.slice(3))).not.toMatch(/material\.list|task\.note|<h1>开放日<\/h1>/)
  expect(JSON.stringify(bodies.slice(3))).not.toMatch(/工具族|机械装配|office\.edit|workflow|file\.trash/)
  expect(follow.tools).toMatchObject([{ result: { kind: 'read', data: { text: human, dirty: true } } }])
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'file', path }, dirty: true, model: { source: human } }])
  expect(await readFile(path, 'utf8')).toBe(page)
})

it('patches the second occurrence when only the second one is selected and writable', async () => {
  const source = '<main><p>East</p><p>East</p></main>'
  const move = { name: 'file.patch', input: { oldText: 'East', newText: 'North' } }
  const replies: Reply[] = [loadWrite, draftCall(source), '已创建。', move, '已处理。']
  const { documents, send, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  await send('制作一张分区提示牌。')
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const from = source.lastIndexOf('East')
  const focus = { kind: 'markdown-range' as const, from, to: from + 4 }
  const run = await send('改成 North。', {
    documents: [{ documentId, epoch, revision, selection: [focus], writable: [focus] }],
  })
  expectAuthorTools(bodies.slice(0, 1))
  expectAuthorTools(bodies.slice(1, 3), ['file.write'])
  expectStaticTools(bodies.slice(3))
  expect(run.tools).toMatchObject([
    { result: { kind: 'document-operation', result: { status: 'applied', documentId } } },
  ])
  expect(documents.registry.get(documentId).read()).toMatchObject({
    model: { source: '<main><p>East</p><p>North</p></main>' }, undoDepth: undoDepth + 1,
  })
  const edited = documents.registry.get(documentId).read()
  expect(await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(documents.registry.get(documentId).read()).toMatchObject({ model: { source }, undoDepth })
})

it('binds the delivered file for a read with no path', async () => {
  const path = '开放日.html'
  const replies: Reply[] = [write(path, page), '网页已保存。',
    { name: 'read', input: {} }, '报名后按钮会禁用。']
  const { send } = await desktop((_, i) => replies[i] ?? '结束。')
  await send('做一份报名网页，保存为开放日.html。')
  const follow = await send('只解释刚才交的网页做了什么，不改文件。')
  const expected = { call: { name: 'file.read', input: { path } }, result: { kind: 'read', data: { text: page } } }
  expect(follow.tools).toMatchObject([expected])
})

it('does not infer a missing read path from the prompt when no file is bound', async () => {
  const { documents, workspace, send, bodies } = await desktop((_, i) => i ? scheduleAnswer : { name: 'read', input: {} })
  await writeFile(join(workspace.rootPath, '排期.txt'), scheduleText)
  const run = await send(makePage)
  expect(run.tools).toMatchObject([{ call: { name: 'read', input: {} }, result: { kind: 'error' } }])
  expect(run.tools[0].call.input).toEqual({})
  expect(JSON.stringify(bodies[1].messages)).not.toContain(scheduleText)
  expect(documents.registry.list()).toEqual([])
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
})

it.each(['『活动通知.html」', '「活动通知.html」'])('does not infer a missing write path from %s', async name => {
  const { workspace, send, bodies, documents } = await desktop((_, i) => [loadWrite, draftCall(), '请确认另存文件名。'][i])
  const run = await send('在 ./ 做一页网页，另存为' + name + '。')
  expect(bodies[0].messages[0].content).not.toContain('"destination"')
  expect(bodies).toHaveLength(3)
  expect(run.tools).toHaveLength(2)
  expect(run.tools[1].call.input).not.toHaveProperty('path')
  expect(await readdir(workspace.rootPath)).toEqual([])
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'untitled' }, dirty: true, model: { source: page } }])
})

it('keeps the original attachment history index intact across a later directory read', async () => {
  const replies: Reply[] = ['已收到。', read('.'), '已查到目录。']
  const { documents, send, service, bodies } = await desktop((_, i) => replies[i] ?? '结束。')
  const unused = async (): Promise<never> => { throw new Error('No material reads') }
  documents.tools.configureHostServices({ materials: { readResource: unused, read: unused, admit: async () => {} } })
  const file = await service.attachments.receiveBytes({ name: '排期.txt', bytes: Buffer.from(scheduleText), source: { kind: 'file' } })
  await send('接收附件。', { attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'source', role: 'reference' }] })
  const listing = await send('再查一下目录。')
  expect(listing.tools).toMatchObject([{ call: { name: 'file.list' }, result: { kind: 'read' } }])
  expect(JSON.stringify(bodies[1].messages)).toContain('attachmentCount')
  expect(bodies[2].messages.slice(0, bodies[1].messages.length)).toEqual(bodies[1].messages)
})

it('reads a single reference without an author-supplied ID and delivers a separate draft', async () => {
  const read = { name: 'file.read', input: { source: 'material' } }
  const { documents, send, service, bodies } = await desktop((_, i) => [load('file.read', 'file.write'), read, draftCall(), page][i])
  documents.tools.configureHostServices(attachmentHostToolServices(service.attachments, documents))
  const file = await service.attachments.receiveBytes({ name: '排期.txt', bytes: Buffer.from(scheduleText), source: { kind: 'file' } })
  const run = await send('根据附件做一页报名网页。', {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'source', role: 'reference' }],
  })
  expect(run.tools, JSON.stringify(run.tools[0]?.result)).toMatchObject([
    { call: load('file.read', 'file.write') },
    { call: { name: 'file.read', input: { source: 'material', sourceId: file.id } }, result: { kind: 'read' } }, { call: draftCall() },
  ])
  expect(bodies).toHaveLength(4)
  expectAuthorTools(bodies.slice(0, 1))
  expectAuthorTools(bodies.slice(1), ['file.read', 'file.write'])
  expect(JSON.stringify(bodies)).not.toMatch(/material\.(?:list|extract|find)/)
  expect(JSON.stringify(bodies.flatMap(body => body.messages))).not.toMatch(/workflow|GLX|机械装配|工具族/)
  expect(JSON.stringify(bodies[2].messages)).toContain(scheduleText)
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it.each([
  ['请读排期.txt，解释这个示例如何运行。', 'workspace', '示例：\n~~~html\n' + page + '\n~~~'],
  ['请读排期.txt 后只在回复中展示网页源码。', 'read-only', scheduleAnswer],
  ['按排期.txt 写完整网页，先别自动打开工作稿。', 'read-only', page],
  ['看排期.txt 做一个网页。', 'read-only', page],
] as const)('keeps a full runnable example in chat for %s', async (instruction, permission, answer) => {
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => i ? answer : permission === 'read-only' ? readFileCall() : read('排期.txt'))
  await writeFile(join(workspace.rootPath, '排期.txt'), '报名 9 席')
  const run = await send(instruction, { permission })
  expect(run.tools).toMatchObject([{ result: { kind: 'read', data: { text: '报名 9 席' } } }])
  expect(bodies).toHaveLength(2)
  expect(run.messages.at(-1)?.content).toBe(answer)
  expect(documents.registry.list()).toEqual([])
  expect(await draftReceipt(service, run)).toBeFalsy()
})

it.each([
  ['只读，查看排期.txt 并说明内容。', false, false, 'read-only'],
  ['请查看排期.txt 并说明内容。', false, false, 'read-only'],
  ['读排期.txt，不要修改原稿。', true, false, 'workspace'],
  ['请根据排期.txt 另建一份未保存的报名网页草稿。不要修改原稿。', true, true, 'workspace'],
] as const)('protects the material against an attempted patch (%s)', async (instruction, protectedSource, separateDraft, permission) => {
  const replies: Reply[] = [readFileCall(),
    { name: 'file.patch', input: { path: '排期.txt', oldText: '9 席', newText: '18 席' } },
    ...(separateDraft ? [draftCall(), page] : ['已查看。'])]
  const { workspace, send, documents, bodies, service, conversationId } = await desktop((_, i) => replies[i] ?? '结束。')
  const path = join(workspace.rootPath, '排期.txt')
  await writeFile(path, scheduleText)
  const original = protectedSource && await documents.open(path)
  const run = await send(instruction, { permission, documents: original
    ? [{ documentId: original.documentId, epoch: original.epoch, revision: original.revision, writable: [] }] : [] })
  expect(JSON.stringify(bodies[0].messages)).toContain(instruction)
  expect(await readFile(path, 'utf8')).toBe(scheduleText)
  expect(run.tools[0]?.result).toMatchObject({ kind: 'read', data: { text: scheduleText } })
  if (original) {
    expect(documents.registry.get(original.documentId).read()).toMatchObject({ revision: original.revision, model: { source: scheduleText } })
  }
  expect(run.tools[1]).toMatchObject({ call: { name: 'file.patch' }, notInvokedReason: 'kept-current',
    result: { kind: 'read', data: { status: 'not-started', applied: false } } })
  const { events } = await service.events.readPage({ conversationId })
  expect(events.some(event => event.data.approval)).toBe(false)
  expect(documents.registry.list().filter(d => d.binding.kind === 'untitled')).toMatchObject(separateDraft ? [{ model: { source: page } }] : [])
})

it('delivers a new file after listing when the user declines a change to the original', async () => {
  const replies: Reply[] = [read('.'), read('排期.txt'), patch('排期.txt', '9 席', '18 席'), write('交付/预约.html', page)]
  const { workspace, send, bodies, service, conversationId } = await desktop((_, i) => replies[i] ?? '已交付。')
  const original = join(workspace.rootPath, '排期.txt')
  await writeFile(original, scheduleText)
  await mkdir(join(workspace.rootPath, '交付'))
  const pending = send('根据当前目录里的唯一一份资料做一页预约网页，不要修改原稿，另存为「交付/预约.html」。', { permission: 'ask' })
  for (const [toolName, decision] of [['file.patch', 'deny'], ['file.write', 'allow']] as const) {
    const card = await approvalFor(service, conversationId, toolName)
    await service.operate({ type: 'approve', runId: card.runId!, callId: card.itemId, decision })
  }
  const run = await pending
  expectAuthorTools(bodies)
  expect(run.tools[0]).toMatchObject({ call: { name: 'file.list' }, result: { kind: 'read' } })
  expect(run.tools[1]?.result).toMatchObject({ kind: 'read', data: { text: scheduleText } })
  expect(await readFile(original, 'utf8')).toBe(scheduleText)
  expect(run.tools[2].result).toMatchObject({ kind: 'error', code: 'user-denied' })
  expect(await readFile(join(workspace.rootPath, '交付/预约.html'), 'utf8')).toBe(page)
})

const codeForUnderstanding = '第一次点击把按钮的 disabled 属性设为 true，之后浏览器会阻止再次点击。完整代码如下。\n\n~~~html\n' + page + '\n~~~'
const describeWithCode = {
  filename: '排期.txt', source: scheduleText,
  instruction: '请读排期.txt，我只想听你说明报名按钮的工作原理，附上完整 HTML 代码。',
  reply: scheduleAnswer,
}

const makePage = '请读排期.txt，做一张能点击的报名网页，附上说明，先留着编辑，不写盘。'
it('keeps an ordinary diff in chat and applies only the requested patch without resending the whole work', async () => {
  const source = page.replace('<h1>', '\n<h1>').replace('</h1>', '</h1>\n')
  const heading = '<h1>校园开放日</h1>'
  const styled = '<h1 style="color:blue;text-decoration:underline">校园开放日</h1>'
  const diff = ['--- a/未命名.html', '+++ b/未命名.html', '@@ -2 +2 @@', '-' + heading, '+' + styled].join('\n')
  const { documents, send, bodies, workspace } = await desktop((body, i) => {
    if (i === 4) return patchCall(body, heading, styled)
    return [loadWrite, draftCall(source), source, diff][i] ?? diff
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const human = source.replace('开放日', '校园开放日')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const session = documents.registry.get(documentId), before = session.read()
  const target = { documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' as const }] }] }
  const preview = await send('标题改为蓝色并加下划线的补丁是什么？', target)
  expect(preview.messages.at(-1)?.content).toBe(diff)
  expect(preview.tools).toEqual([])
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, model: { source: human } })
  const run = await send('把标题改为蓝色并加下划线，保存前先问我。', target)
  expect(bodies).toHaveLength(6)
  for (const body of bodies.slice(3, 5)) {
    expect(body.messages.some(m => String(m.content).includes(human))).toBe(true)
  }
  expect(run.messages.at(-1)?.content).toBe(diff)
  expect(run.tools).toMatchObject([{ call: { name: 'file.patch', input: { oldText: heading, newText: styled } },
    result: { kind: 'document-operation', result: { status: 'applied', documentId } } }])
  expect(session.read()).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1,
    model: { source: human.replace(heading, styled) } })
  expect(await readdir(workspace.rootPath)).toEqual([])
})

const linkedRegistration = page.replace('</body>', '<script src="registration.js"></script></body>')
const registrationScript = 'document.querySelector("button").addEventListener("click", () => document.title = "已报名")'

function linkedRegistrationDraft(documents: DocumentHostService) {
  return documents.createHtmlDraft(linkedRegistration, {
    assets: { 'registration.js': new TextEncoder().encode(registrationScript) }, components: {},
  }, undefined, () => true)
}

it.each(['plain', 'attachment', 'history', 'added'])('keeps the submitted linked script in a new HTML draft apart from later edits (%s)', async mode => {
  const sourcePage = linkedRegistration.replace('</h1>', '</h1><img src="ticket.svg">')
  const copy = sourcePage.replace('开放日', '家庭版')
  let editAgain: () => Promise<void>
  const start = mode === 'history' ? 1 : 0
  const { documents, workspace, bodies, send, service } = await desktop(async (body, i) => {
    if (i < start) return '已收到。'
    if (i === start && !parameters(body, 'file.write')) return loadWrite
    if (i > start + Number(mode === 'attachment' || mode === 'history')) return '家庭版已另建。'
    await editAgain()
    return draftCall(copy, frozenPage(body).target)
  })
  const original = join(workspace.rootPath, '通知.html'), linked = join(workspace.rootPath, 'registration.js')
  await writeFile(linked, registrationScript)
  const picture = join(workspace.rootPath, 'ticket.svg')
  const originalSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="6" fill="blue"/></svg>'
  await writeFile(picture, originalSvg)
  await writeFile(original, mode === 'added' ? page : sourcePage)
  const entryPage = await documents.internalAPI.open(original)
  const { documentId, epoch } = entryPage
  const script = await documents.internalAPI.open(linked), svg = await documents.internalAPI.open(picture)
  const atSend = registrationScript.replace('已报名', '已登记'), later = atSend.replace('已登记', '登记完成')
  const edit = async (source: string, target = script) => {
    const current = await documents.internalAPI.read(target.documentId)
    expect(await documents.internalAPI.dispatch({ documentId: target.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
      .toMatchObject({ status: 'applied' })
  }
  if (mode === 'added') await edit(sourcePage, entryPage)
  const { revision, undoDepth } = await documents.internalAPI.read(documentId)
  await edit(atSend)
  await edit(originalSvg.replace('blue', 'red'), svg)
  editAgain = () => edit(later)
  const attachments: InputAttachmentReference[] = []
  if (mode === 'history' || mode === 'attachment') {
    documents.tools.configureHostServices(attachmentHostToolServices(service.attachments, documents))
    const note = await service.attachments.receiveBytes({ name: '排期.txt', bytes: Buffer.from(scheduleText), source: { kind: 'file' } })
    attachments.push({ attachmentId: note.id, representationId: 'original-text', delivery: 'source', role: 'reference' })
    if (mode === 'history') await send('收下排期。', { attachments })
  }
  const run = await send('以当前通知另做一份家庭版，保留报名功能，不动原件。', {
    attachments: mode === 'attachment' ? attachments : [],
    permission: 'workspace', documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
  })
  if (mode === 'plain') expect(bodies[0].messages.some(message => String(message.content).includes(atSend))).toBe(true)
  expect(bodies[start].messages.some(message => String(message.content).includes('<circle'))).toBe(false)
  const receipt = await draftReceipt(service, run)
  const createdId = htmlDraftDocumentId(receipt!)
  if (!createdId) throw new Error('Missing draft receipt')
  const created = documents.registry.get(createdId).read()
  expect(created).toMatchObject({ binding: { kind: 'untitled' }, model: { source: copy } })
  expect(new TextDecoder().decode(created.model.resources.assets['registration.js'])).toBe(atSend)
  const destination = join(workspace.rootPath, '交付')
  await mkdir(destination)
  const entry = join(destination, '家庭版.html')
  await documents.internalAPI.save(createdId, entry)
  const recipient = new DocumentHostService(join(workspace.rootPath, 'recipient'))
  const reopened = await recipient.open(entry)
  expect(reopened.model).toMatchObject({ source: copy })
  expect(new TextDecoder().decode(reopened.model.resources.assets['registration.js'])).toBe(atSend)
  expect(await documents.internalAPI.read(script.documentId)).toMatchObject({ model: { source: later }, dirty: true, undoDepth: 2 })
  expect(await documents.internalAPI.read(documentId)).toMatchObject({ revision, undoDepth, model: { source: sourcePage } })
  expect(await readFile(linked, 'utf8')).toBe(registrationScript)
  expect(await documents.internalAPI.read(svg.documentId)).toMatchObject({ dirty: true, undoDepth: 1 })
  expect(await readFile(picture, 'utf8')).toContain('fill="blue"')
  expect(await readFile(join(destination, 'ticket.svg'), 'utf8')).toContain('fill="red"')
})

it.each(['outside', 'reply'])('does not acquire a neighbour from the entry alone or a new reply path (%s)', async mode => {
  const { documents, root, workspace, send, bodies } = await desktop((body, i) =>
    i === 0 && mode === 'outside' ? loadWrite : i === Number(mode === 'outside') ? draftCall(linkedRegistration, frozenPage(body).target) : '草稿已建。')
  const dir = mode === 'outside' ? root : workspace.rootPath
  const original = join(dir, '通知.html')
  await writeFile(original, page)
  await writeFile(join(dir, 'registration.js'), registrationScript)
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const source = mode === 'outside' ? linkedRegistration : page.replace('开放日', '家庭场')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const current = await documents.internalAPI.read(documentId)
  const result = await send('另做一份通知。', {
    documents: [{ documentId, epoch, revision: current.revision, pinned: true, writable: [] }],
  }, 'partial')
  expect(result.remainingGoal?.join('')).toContain('registration.js')
  expect(bodies[0].messages.some(message => String(message.content).includes(registrationScript))).toBe(false)
  expect(documents.registry.list().find(s => s.binding.kind === 'untitled')?.model.resources.assets).toEqual({})
  expect(await documents.internalAPI.read(documentId)).toMatchObject({ dirty: true, undoDepth: 1, model: { source } })
})

it('preserves the writable pinned original when the model creates a separate family draft', async () => {
  const source = '<!doctype html><html><body><h1>教师通知</h1><p>9 席</p></body></html>'
  const copy = source.replace('教师通知', '家长通知').replace('9 席', '6 席')
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => i ? copy : draftCall(copy))
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '通知.html')
  const { documentId, epoch, revision, undoDepth } = session.read()
  const run = await send('根据当前网页另做一份六席的家长版草稿，原稿不动。', {
    permission: 'workspace', documents: [{ documentId, epoch, revision, pinned: true, writable: [{ kind: 'document' }] }],
  })
  expect(run.input.documents[0].writable).toEqual([{ kind: 'document' }])
  expect(bodies).toHaveLength(2)
  expect(run.tools).toMatchObject([{ call: draftCall(copy) }])
  expect(run.messages.at(-1)?.content).toBe(copy)
  expect(session.read()).toMatchObject({ documentId, epoch, revision, undoDepth, model: { source } })
  const receipt = await draftReceipt(service, run)
  expect(receipt).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
  expect(documents.registry.list()).toMatchObject([
    { documentId }, { documentId: htmlDraftDocumentId(receipt!), binding: { kind: 'untitled' }, dirty: true, model: { source: copy } },
  ])
  expect(await readdir(workspace.rootPath)).toEqual([])
})

it.each([
  { save: true, writable: false, copyFromDraft: true }, { save: false, writable: false, copyFromDraft: true },
  { save: true, writable: true, copyFromDraft: true }, { save: false, writable: true, copyFromDraft: true },
  { save: false, writable: true, copyFromDraft: false }, { save: true, writable: true, copyFromDraft: false },
])('keeps the pinned human draft and receives a distinct family page (save=$save, writable=$writable, source=$copyFromDraft)', async ({ save, writable, copyFromDraft }) => {
  const authored = (save ? linkedRegistration : page).replace('<h1>开放日', '<h1 id="intro">校园开放日')
  const human = legacyHtml(authored, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'h1', index: 0, attributes: { id: 'intro' } }], textIndex: 0, baseline: '校园开放日' }, overrides: { geometry: { translateX: 55 } } },
  })
  const copy = authored.replace('9 席', '6 席')
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (i === 0 || save && i === 3) return loadWrite
    if (i === 1) return draftCall()
    if (i === 2) return page
    if (i === 3 && !save) return draftCall(copy, copyFromDraft ? frozenPage(body).target : undefined)
    if (save && i === 4) return { name: 'file.write', input: { mode: 'create', ...(writable ? { name: '家长版', kind: 'html' } : { path: '家长版.html' }), content: copy,
      ...(copyFromDraft && { from: frozenPage(body).target }) } }
    return copy
  })
  await send('做一页开放日网页。')
  if (save) await writeFile(join(workspace.rootPath, 'registration.js'), registrationScript)
  const [{ documentId, epoch, revision }] = documents.registry.list()
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const before = documents.registry.get(documentId).read()
  const instruction = copyFromDraft ? '请根据当前网页另建一份家长版网页草稿，不要修改原稿。' : '独立新建一份六席的家长版网页，不沿用当前布局。'
  const run = await send(instruction + (save ? '另存为「家长版.html」。' : ''), {
    permission: 'workspace', documents: [{ documentId, epoch, revision: before.revision, pinned: true,
      writable: writable ? [{ kind: 'document' }] : [] }],
  })
  expect(documents.registry.get(documentId).read()).toMatchObject({
    revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human },
  })
  const submission = bodies[save ? 4 : 3]
  if (!writable) expect(frozenPage(submission).writable).toEqual([])
  expect(bodies).toHaveLength(save ? 6 : 5)
  expect(JSON.stringify(parameters(submission, 'file.write'))).toContain('"from"')
  if (save) expect(frozenPage(submission).draftSource.text).toBe(authored)
  else expect(submission.messages.some(m => String(m.content).includes(authored))).toBe(true)
  expect((await readdir(workspace.rootPath)).sort()).toEqual(save ? ['registration.js', '家长版.html'] : [])
  const receipt = await draftReceipt(service, run)
  expect(documents.registry.list()).toMatchObject([
    { documentId, epoch, revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } },
    { documentId: htmlDraftDocumentId(receipt!), binding: { kind: save ? 'file' : 'untitled' }, dirty: !save },
  ])
  const received = documents.registry.get(htmlDraftDocumentId(receipt!)!).read().model
  if (received.kind !== 'text') throw new Error('missing HTML copy')
  expect(received.source).toContain('报名 6 席')
  expect(readHtmlAuthoringRecords(received.source)).toEqual({})
  expect(/translate:\s*55px/.test(received.source)).toBe(copyFromDraft)
})

it.each([true, false])('copies the pinned dirty document and only patches the copy (writable=%s)', async writable => {
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (!i) return { name: 'file.write', input: {
      mode: 'create', path: '家长版.html', from: frozenPage(body).target, content: human,
    } }
    if (i === 1) return { name: 'file.patch', input: { path: '家长版.html', oldText: '9 席', newText: '6 席' } }
    return '已另存。'
  })
  const original = join(workspace.rootPath, '通知.html'), target = join(workspace.rootPath, '家长版.html')
  await writeFile(join(workspace.rootPath, 'registration.js'), registrationScript)
  await writeFile(original, linkedRegistration)
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const human = linkedRegistration.replace('开放日', '校园开放日')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const before = documents.registry.get(documentId).read()
  const run = await send('根据当前网页改一份六席家长版，不要修改原稿，另存为「家长版.html」。', {
    permission: 'workspace', documents: [{ documentId, epoch, revision: before.revision, pinned: true,
      writable: writable ? [{ kind: 'document' }] : [] }],
  })
  expectStaticTools(bodies)
  expect(bodies[0].messages.some(m => String(m.content).includes(human))).toBe(true)
  expect(run.tools[0].call.input).toMatchObject({ path: '家长版.html', from: frozenPage(bodies[0]).target })
  expect(await readFile(original, 'utf8')).toBe(linkedRegistration)
  expect(await readFile(target, 'utf8')).toBe(human.replace('9 席', '6 席'))
  const receipt = await draftReceipt(service, run)
  expect(documents.registry.list()).toMatchObject([
    { documentId, revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } },
    { documentId: htmlDraftDocumentId(receipt!), binding: { kind: 'file', path: target }, dirty: false },
  ])
})

it.each([true, false].flatMap(writable => [true, false].map(copy => ({ copy, writable }))))(
  'carries the current linked script to another directory (copy=$copy, writable=$writable)', async ({ copy, writable }) => {
  const source = page.replace('</body>', '<script src="js/step.js"></script></body>')
  const { documents, workspace, send } = await desktop((body, i) => i ? '完成。' : {
    name: 'file.write', input: { mode: 'create', path: '交付/家庭版.html',
      ...(copy ? { from: frozenPage(body).target, content: source } : { content: source.replace('开放日', '家庭版') }) },
  })
  const root = workspace.rootPath, original = join(root, '通知.html'), linked = join(root, 'js/step.js')
  await mkdir(join(root, 'js'))
  await mkdir(join(root, '交付'))
  await writeFile(linked, 'const step = 1')
  await writeFile(original, source)
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const script = await documents.internalAPI.open(linked)
  await documents.internalAPI.dispatch({ documentId: script.documentId, epoch: script.epoch, baseRevision: script.revision,
    operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'const step = 7' } } })
  const run = await send('请根据当前网页制作一份家庭版，不要修改原稿，另存为「交付/家庭版.html」。', {
    permission: 'workspace', documents: [{ documentId, epoch, revision, pinned: true, writable: writable ? [{ kind: 'document' }] : [] }],
  })
  expect(await readFile(original, 'utf8')).toBe(source)
  expect(documents.registry.get(documentId).read()).toMatchObject({ epoch, revision, model: { source } })
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { operation: {
    affectedPaths: expect.arrayContaining([join(root, '交付/js/step.js')]),
  } } })
  expect(await readFile(join(root, '交付/家庭版.html'), 'utf8')).toContain(copy ? '<h1>开放日</h1>' : '<h1>家庭版</h1>')
  expect(await readFile(join(root, '交付/js/step.js'), 'utf8')).toBe('const step = 7')
  expect(await readFile(linked, 'utf8')).toBe('const step = 1')
  expect(documents.registry.get(script.documentId).read().dirty).toBe(true)
})

it.each(['file', 'untitled', 'outside', 'subsequent'])('delivers the submitted page resources in a direct disk copy (%s)', async mode => {
  const external = mode === 'outside' || mode === 'subsequent'
  const source = external ? page : linkedRegistration
  const copy = linkedRegistration.replace('开放日', '家庭场')
  let later: () => Promise<void>
  const { documents, workspace, root, bodies, send } = await desktop(async (body, i) => {
    if (!i) {
      await later()
      return { name: 'file.write', input: { mode: 'create', path: '交付/家庭场.html', content: copy, from: frozenPage(body).target } }
    }
    if (i === 1 && mode === 'subsequent')
      return { name: 'file.write', input: { mode: 'create', path: '交付/registration.js', content: submitted } }
    return '已另存。'
  })
  const dir = external ? root : workspace.rootPath, html = join(dir, '活动.html'), script = join(dir, 'registration.js')
  await writeFile(script, registrationScript)
  await writeFile(html, source)
  const entry = mode === 'untitled' ? await linkedRegistrationDraft(documents) : await documents.internalAPI.open(html)
  const { documentId, epoch, revision } = entry
  const submitted = registrationScript.replace('已报名', '已登记')
  if (mode === 'file') {
    const js = await documents.internalAPI.open(script)
    const edit = async (source: string) => {
      const current = await documents.internalAPI.read(js.documentId)
      expect(await documents.internalAPI.dispatch({ documentId: js.documentId, epoch: js.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
        .toMatchObject({ status: 'applied' })
    }
    await edit(submitted)
    later = () => edit(registrationScript.replace('已报名', '等待审核'))
  } else later = async () => {}
  const run = await send('以这份通知另做家庭场，保存到交付文件夹。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
  }, mode === 'outside' ? 'partial' : 'completed')
  const destination = join(workspace.rootPath, '交付')
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { saved: true } })
  expect(await readFile(join(destination, '家庭场.html'), 'utf8')).toBe(copy)
  expect(await readFile(script, 'utf8')).toBe(registrationScript)
  expect(await documents.internalAPI.read(documentId)).toMatchObject({ revision, model: { source } })
  if (external) {
    expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { saved: true, missing: ['registration.js'] } })
    if (mode === 'outside') {
      expect(run.remainingGoal?.join('')).toContain('registration.js')
      expect(await readdir(destination)).toEqual(['家庭场.html'])
    } else expect(await readFile(join(destination, 'registration.js'), 'utf8')).toBe(submitted)
    return
  }
  const expected = mode === 'file' ? submitted : registrationScript
  expect(bodies[0].messages.some(message => String(message.content).includes(expected))).toBe(true)
  expect(await readFile(join(destination, 'registration.js'), 'utf8')).toBe(expected)
  if (mode === 'file') expect(documents.registry.findOpenFile(script)?.read()).toMatchObject({
    dirty: true, undoDepth: 2, model: { source: registrationScript.replace('已报名', '等待审核') },
  })
})

it('checks write permission on the actual copy members before publishing the entry', async () => {
  const { documents, workspace } = await desktop(() => { throw new Error('Unexpected request') })
  const root = workspace.rootPath, protectedDir = join(root, 'scripts')
  await mkdir(protectedDir)
  const content = linkedRegistration.replace('registration.js', 'scripts/registration.js')
  await expect(documents.agentFiles.execute({
    runId: randomUUID(), workspaceRoot: root, permission: 'workspace', readOnlyRoots: [protectedDir],
    htmlCopy: { source: content }, draftResources: { components: {}, assets: {
      'scripts/registration.js': new TextEncoder().encode(registrationScript),
    } },
  }, 'file.write', { mode: 'create', path: '家庭场.html', from: 'pinned', content }, randomUUID()))
    .rejects.toMatchObject({ code: 'file-not-authorized' })
  expect(await readdir(root)).toEqual(['scripts'])
  expect(await readdir(protectedDir)).toEqual([])
})

it('keeps existing different scripts intact when an explicit copy would use the wrong file', async () => {
  const { documents, workspace, send } = await desktop((body, i) => {
    if (!i) return { name: 'file.write', input: { mode: 'create', path: '家庭场.html',
      content: linkedRegistration, from: frozenPage(body).target } }
    return '同名文件冲突。'
  })
  const { documentId, epoch, revision } = await linkedRegistrationDraft(documents)
  const other = join(workspace.rootPath, 'registration.js')
  await writeFile(other, 'document.title="本地活动"')
  const run = await send('另交家庭场。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
  }, 'partial')
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: {
    saved: false, operation: { status: 'failed', items: [{ error: { code: 'resource-conflict' } }] },
  } })
  expect(await readdir(workspace.rootPath)).toEqual(['registration.js'])
  expect(await readFile(other, 'utf8')).toBe('document.title="本地活动"')
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision, model: { source: linkedRegistration } })
})

it.each([true, false])('resolves a new page locally before considering shared dependencies (local=%s)', async local => {
  const scriptTag = '<script src="step.js"></script>'
  const target = page.replace('</body>', scriptTag + '</body>')
  const { documents, workspace, send } = await desktop((_, i) => i ? '完成。' : {
    name: 'file.write', input: { mode: 'create', path: '独立/入口.html', content: target },
  })
  const original = join(workspace.rootPath, '通知.html'), directory = join(workspace.rootPath, '独立')
  await mkdir(directory)
  await writeFile(original, local ? target : page)
  await writeFile(join(workspace.rootPath, 'step.js'), 'const step = 1')
  if (local) await writeFile(join(directory, 'step.js'), 'const step = 9')
  const { documentId, epoch, revision } = await documents.internalAPI.open(original)
  const run = await send('另外建一个报名页。', { documents: [{ documentId, epoch, revision, pinned: true, writable: [] }] },
    local ? 'completed' : 'partial')
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { saved: true } })
  expect(await readFile(join(directory, '入口.html'), 'utf8')).toBe(target)
  if (local) expect(await readFile(join(directory, 'step.js'), 'utf8')).toBe('const step = 9')
  else {
    expect(run.tools[0].result).toMatchObject({ data: { missing: ['step.js'] } })
    expect(await readdir(directory)).toEqual(['入口.html'])
  }
})

it.each(['draft', 'file'])('continues from the applied caption in the next response without asking to read it again (%s)', async mode => {
  const source = '<html><body><h1>东厅</h1><button>原名</button><p>今日</p></body></html>'
  const path = '题签.html'
  const { documents, send, bodies, workspace } = await desktop((_, i) => {
    if (i > 1) return '题签已改。'
    const [oldText, newText] = i ? ['初稿', '定稿'] : ['原名', '初稿']
    return { name: 'file.patch', input: { ...(mode === 'file' && { path }), oldText, newText } }
  })
  const filename = join(workspace.rootPath, path)
  if (mode === 'file') await writeFile(filename, source)
  const session = mode === 'file' ? documents.registry.get((await documents.open(filename)).documentId)
    : await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, path)
  const { documentId, epoch, revision, undoDepth } = session.read()
  await send('写一版题签，再按要求定稿。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(session.read()).toMatchObject({ revision: revision + 2, undoDepth: undoDepth + 1,
    model: { source: source.replace('原名', '定稿') } })
  const material = (index: number) => bodies[index].messages.map(m => String(m.content)).join('\n')
  expect(material(1)).toContain('<button>初稿</button>')
  expect(material(2)).toContain('<button>定稿</button>')
  expect(bodies[2].messages.slice(0, bodies[1].messages.length)).toEqual(bodies[1].messages)
  expect(String(bodies[2].messages.at(-1)!.content)).toContain('<button>定稿</button>')
  expect(bodies).toHaveLength(3)
  if (mode === 'file') expect(await readFile(filename, 'utf8')).toBe(source)
})

it.each(['draft', 'file', 'open'])('appends the changed lines once, then delivers an explicitly requested full reread (%s)', async mode => {
  const middle = '<button>第二场</button>'
  const source = '<html>\n<body>\n' + '<p>说明</p>\n'.repeat(740) + middle + '\n' + '<p>附录</p>\n'.repeat(640) + '</body></html>'
  const path = '手册.html'
  const { documents, send, bodies, workspace } = await desktop((_, i) => {
    if (mode === 'open') return [read(path, [0, 64000]), patch(path, '第二场', '第二场·加场'), read(path, [0, 64000]), '已改。'][i]
    const step = i
    if (!step) return { name: 'file.patch', input: { ...(mode !== 'draft' && { path }), oldText: '第二场', newText: '第二场·加场' } }
    if (step === 1) return mode !== 'draft' ? { name: 'file.read', input: { path, limit: 64000 } }
      : { name: 'file.read', input: { target: frozenPage(bodies[0]).target, limit: 64000 } }
    return '已改。'
  })
  const filename = join(workspace.rootPath, path)
  if (mode !== 'draft') await writeFile(filename, source)
  const prompt = '改第二场的名字，再帮我读一遍全稿。'
  if (mode === 'open') {
    await documents.internalAPI.open(filename)
    await send(prompt)
  } else {
    const { documentId, epoch, revision } = mode === 'file' ? await documents.open(filename)
      : (await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, path)).read()
    await send(prompt, { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  }
  const [before, edited, reread] = bodies.slice(Number(mode === 'open')).map(body => body.messages)
  expect(edited.slice(0, before.length)).toEqual(before)
  expect(reread.slice(0, edited.length)).toEqual(edited)
  const delta = edited.slice(before.length).map(m => String(m.content)).join('\n')
  expect(delta.split('<button>第二场·加场</button>')).toHaveLength(2)
  expect(delta).not.toContain(middle)
  expect(delta).not.toContain('附录')
  const full = reread.slice(edited.length).find(m => m.role === 'tool')!
  expect(JSON.parse(String(full.content)).data.text).toBe(source.replace('第二场', '第二场·加场'))
})

it.each(['path', 'target', 'changed'])('corrects one failed batch explicitly on its original version (%s)', async mode => {
  const path = '排期.txt', source = '甲场 八点 乙场'
  const keep = { oldText: '甲场', newText: '开场' }, replace = { oldText: '八点', newText: '九点' }
  const edits = [keep, { oldText: '八时', newText: '九点' }]
  const receipt = (body: Body) => JSON.parse(String(body.messages.findLast(message => message.role === 'tool')!.content))
  const h = await desktop(async (body, i) => {
    if (!i) return load('file.read', 'file.patch')
    if (i === 1) return { name: 'file.read', input: { path, ...(mode === 'target' && { detail: 'object' }) } }
    if (i === 2) return { name: 'file.patch', input: { ...(mode === 'target' ? { target: receipt(body).data.target } : { path }), edits } }
    if (i === 3) {
      expect(await readFile(file, 'utf8')).toBe(source)
      const { data, code } = receipt(body)
      expect(code).toBe('patch-mismatch')
      if (mode === 'changed') await writeFile(file, source + ' 手改')
      return { name: 'file.patch', input: { retry: data.retry, omit: [2], edits: [replace] } }
    }
    return '已核对。'
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, source)
  const run = await h.send('更改排期。', {}, mode === 'changed' ? 'partial' : 'completed')
  const failed = run.tools[2]!, fixed = run.tools[3]!
  expect(failed.call.input).toMatchObject({ edits })
  expect(fixed.call.input).toMatchObject({ edits: [keep, replace], expectedVersion: expect.any(String) })
  if (mode === 'path') {
    const retry = (failed.result as { data: { retry: string } }).data.retry
    const request = { retry, omit: [2] }
    expect(correctFailedPatch({ retry, omit: [2, 1], edits: [replace, keep] }, [failed])).toMatchObject({ edits: [keep, replace] })
    expect(correctFailedPatch(request, [failed])).toMatchObject({ edits: [keep] })
    expect(() => correctFailedPatch(request, [])).toThrow('本次运行')
    expect(() => correctFailedPatch({ ...request, path: '别处.txt' }, [failed])).toThrow()
    expect(() => correctFailedPatch(request, [{ ...failed, result: { kind: 'error', code: 'tool-outcome-unknown',
      message: '结果未知', data: { retry, version: 'v1' } } }])).toThrow('本次运行')
  }
  if (mode === 'changed') {
    expect(fixed.result).toMatchObject({ kind: 'error', message: expect.stringContaining('版本已改变') })
    expect(await readFile(file, 'utf8')).toBe(source + ' 手改')
  } else if (mode === 'target') {
    expect(h.documents.registry.list()).toMatchObject([{ undoDepth: 1, dirty: true, model: { source: '开场 九点 乙场' } }])
    expect(await readFile(file, 'utf8')).toBe(source)
  } else expect(await readFile(file, 'utf8')).toBe('开场 九点 乙场')
})

it('applies an untitled group once even when the old literals survive prefix and suffix insertions', async () => {
  const source = '<html><body><h1>甲</h1><p>乙</p></body></html>'
  const edits = [{ oldText: '甲', newText: '新甲' }, { oldText: '乙', newText: '乙！' }]
  const { documents, send } = await desktop((_, i) => i < 2 ? { name: 'file.patch', input: { edits } } : '已更新。')
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '座次.html')
  const { documentId, epoch, revision } = session.read()
  const run = await send('更新标题和说明。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(session.read()).toMatchObject({ revision: revision + 1, undoDepth: 1,
    model: { source: source.replace('甲', '新甲').replace('乙', '乙！') } })
  expect(run.tools[0]).toMatchObject({ call: { name: 'file.patch', input: { edits } }, result: { result: { status: 'applied' } } })
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { applied: false } })
})

it.each(['same', 'other'])('recognizes a repeated prefix only at the acknowledged span after a human edit (%s)', async where => {
  const oldText = '湖岸观察', newText = '春季湖岸观察'
  const source = '<html><body><header>原署名</header><h1>湖岸观察</h1><p>湖岸观察</p></body></html>'
  const first = source.replace(oldText, newText), human = first.replace('原署名', '用户手改的署名')
  const { documents, send } = await desktop(async (_, i) => {
    if (i > 1) return '已更新。'
    if (i) await session.execute({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
    const from = !i ? source.indexOf(oldText) : where === 'same' ? first.indexOf(oldText) : first.lastIndexOf(oldText)
    return { name: 'file.patch', input: { oldText, newText, range: { from, to: from + oldText.length } } }
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '观察.html')
  const { documentId, epoch, revision } = session.read()
  const run = await send(where === 'same' ? '只在标题前加一次春季。' : '给标题和正文各加一次春季。',
    { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const expected = where === 'same' ? human : human.replace('<p>湖岸观察', '<p>春季湖岸观察')
  expect(session.read()).toMatchObject({ revision: revision + (where === 'same' ? 2 : 3), model: { source: expected } })
  expect(run.tools[1]).toMatchObject(where === 'same' ? { notInvokedReason: 'kept-current' } : { result: { result: { status: 'applied' } } })
})

it.each(['keep', 'apply', 'undo'])('compares the edited prefix of a repeated group member before applying it (%s)', async mode => {
  const source = '<html><body><header>原署名</header><h1>湖岸观察</h1></body></html>'
  const title = { oldText: '湖岸观察', newText: '春季湖岸观察' }
  const mine = mode === 'undo' ? source : source.replace('原署名', '新署名').replace('湖岸观察', '秋季湖岸观察')
  const { documents, service, conversationId, send } = await desktop(async (_, i) => {
    if (!i) return { name: 'file.patch', input: { edits: [{ oldText: '原署名', newText: '新署名' }, title] } }
    if (i > 1) return '标题已核对。'
    await session.execute({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human',
      mutation: mode === 'undo' ? { type: 'undo' } : { type: 'command', command: { type: 'markdown.replace', source: mine } } })
    return { name: 'file.patch', input: title }
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '观察.html')
  const { documentId, epoch, revision } = session.read()
  const pending = send('更新署名和标题。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const question = await vi.waitFor(async () => {
    const event = (await service.events.readPage({ conversationId })).events.find(item => item.data.question?.compareText)
    expect(event?.data.question).toMatchObject({ text: '原句\n湖岸观察', options: [
      { description: mode === 'undo' ? title.oldText : '秋季湖岸观察' }, { description: title.newText },
    ] })
    return event!
  }, { timeout: 4000 })
  expect(session.read()).toMatchObject({ model: { source: mine } })
  await service.engine.answer({ runId: question.runId!, callId: question.itemId, answer: { choices: [mode === 'keep' ? 0 : 1] } })
  await pending
  expect(session.read()).toMatchObject({ model: { source: mode === 'keep' ? mine : mine.replace(/(秋季)?湖岸观察/, title.newText) } })
})

it('keeps an accepted prefix when the actual old text came from a concurrent edit', async () => {
  const source = '<html><body><h1>湖岸观察</h1></body></html>'
  const { documents, service, conversationId, send } = await desktop(async (_, i) => {
    if (!i) await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: source.replace('观察', '观测') } } })
    return i < 2 ? { name: 'file.patch', input: { oldText: '湖岸观察', newText: '春季湖岸观察' } } : '已核对。'
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '观察.html')
  const { documentId, epoch, revision } = session.read()
  const pending = send('给标题加一次春季。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const question = await vi.waitFor(async () => {
    const event = (await service.events.readPage({ conversationId })).events.find(item => item.data.question?.compareText)
    expect(event?.data.question?.options.map(option => option.description)).toEqual(['湖岸观测', '春季湖岸观察'])
    return event!
  }, { timeout: 4000 })
  await service.engine.answer({ runId: question.runId!, callId: question.itemId, answer: { choices: [1] } })
  const run = await pending
  expect(run.tools[0].call.input).toMatchObject({ oldText: '湖岸观测' })
  expect(run.tools.at(-1)?.notInvokedReason).toBe('kept-current')
  expect(session.read()).toMatchObject({ revision: revision + 2, model: { source: source.replace('湖岸观察', '春季湖岸观察') } })
})

it('compares the complete replacement when part of a repeated batch was acknowledged earlier', async () => {
  const source = '<html><body><h1>湖岸观察</h1><footer>署名</footer></body></html>'
  const byline = { oldText: '署名', newText: '新署名' }
  const edits = [byline, { oldText: '湖岸观察', newText: '春季湖岸观察' }]
  const expected = source.replace('署名', '新署名').replace('湖岸观察', '春季湖岸观察')
  const { documents, service, conversationId, send } = await desktop(async (_, i) => {
    if (!i) return { name: 'file.patch', input: byline }
    if (i > 2) return '标题已核对。'
    if (i === 2) {
      const before = session.read()
      expect(before.model).toMatchObject({ source: expected })
      await session.execute({ documentId, epoch, baseRevision: before.revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: expected.replace('观察', '观测') } } })
    }
    return { name: 'file.patch', input: { edits } }
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '观察.html')
  const { documentId, epoch, revision } = session.read()
  const pending = send('更新署名并且只在标题前加一次春季。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const question = await vi.waitFor(async () => {
    const event = (await service.events.readPage({ conversationId })).events.find(item => item.data.question?.compareText)
    expect(event?.data.question?.options.map(option => option.description)).toEqual(['春季湖岸观测', '春季湖岸观察'])
    return event!
  }, { timeout: 4000 })
  await service.engine.answer({ runId: question.runId!, callId: question.itemId, answer: { choices: [1] } })
  const run = await pending
  expect(run.tools[2].call.input).toMatchObject({ oldText: '春季湖岸观测', newText: '春季湖岸观察' })
  expect(session.read().model).toMatchObject({ source: expected })
})

it('maps a named group across an unsaved human insertion before dispatch and undoes only the group', async () => {
  const path = 'venue.html'
  const source = '<html>\n<h1>南厅</h1>\n<p>八点</p>\n<footer>原署名</footer></html>'
  const mine = source.replace('<h1>', '<aside>南厅</aside>\n<h1>').replace('原署名', '手改')
  const h = await desktop(async (_, i) => {
    if (i) return '已改。'
    await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: mine } } })
    return { name: 'file.patch', input: { path, edits: [{ oldText: '南厅', newText: '北厅' }, { oldText: '八点', newText: '九点' }] } }
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, source)
  const { documentId, epoch, revision } = await h.documents.open(file)
  const session = h.documents.registry.get(documentId)
  await h.send('调整标题中的场地和时间。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(session.read().model).toMatchObject({ source: mine.replace('<h1>南厅', '<h1>北厅').replace('八点', '九点') })
  await session.execute({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read().model).toMatchObject({ source: mine })
  expect(await readFile(file, 'utf8')).toBe(source)
})

it('continues an untitled patch after a concurrent edit without moving to the new duplicate', async () => {
  const source = '<html><body><p id="note">待定</p><button id="main">入场</button></body></html>'
  const human = source.replace('待定', '入场')
  const { documents, send } = await desktop(async (_, i) => {
    if (!i) await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
    return i > 1 ? '题签已改。' : { name: 'file.patch', input: i ? { oldText: '登记', newText: '入席' }
      : { oldText: '入场', newText: '登记' } }
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '座次.html')
  const { documentId, epoch, revision } = session.read()
  await send('只改主按钮。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(session.read()).toMatchObject({ revision: revision + 3, undoDepth: 2,
    model: { source: human.replace('入场</button>', '入席</button>') } })
  await session.execute({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ model: { source: human }, undoDepth: 1 })
})

it('groups consecutive patches across model turns, separate from the human edit and next user message', async () => {
  const { documents, send } = await desktop((body, i) => {
    if (i === 2 || i > 3) return '已更新。'
    const target = frozenPage(body).target
    const patch = (oldText: string, newText: string) => ({ name: 'file.patch', input: { target, oldText, newText } })
    if (i === 3) return patch('12 席', '18 席')
    return i === 0 ? [patch('<h1>', '<h1 class="title">'), patch('9 席', '12 席')] : patch('<button ', '<button class="action" ')
  })
  const { documentId, epoch } = await linkedRegistrationDraft(documents)
  const session = documents.registry.get(documentId)
  const human = linkedRegistration.replace('开放日', '校园开放日')
  const act = (mutation: Parameters<typeof session.execute>[0]['mutation']) => session.execute({
    documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human', mutation })
  await act({ type: 'command', command: { type: 'markdown.replace', source: human } })
  const before = session.read()
  const run = await send('结合 ./ 的文件，把名额改为 12 席，给标题和按钮设置样式类。', {
    documents: [{ documentId, epoch, revision: before.revision, writable: [{ kind: 'document' }] }],
  })
  expect(run.tools.map(tool => tool.result)).toMatchObject([1, 2, 3].map(n => ({
    kind: 'document-operation', result: { status: 'applied', revision: before.revision + n },
  })))
  const changed = human.replace('<h1>', '<h1 class="title">').replace('9 席', '12 席').replace('<button ', '<button class="action" ')
  expect(session.read()).toMatchObject({ undoDepth: before.undoDepth + 1, model: { source: changed } })
  await send('名额再改到 18 席。', {
    documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }],
  })
  expect(session.read().model).toMatchObject({ source: changed.replace('12 席', '18 席') })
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
  const human = linkedRegistration.replace(title, '<h1>周五手改</h1>')
  const named = binding === 'file', filename = '报名页.html'
  const { documents, workspace, send, service, conversationId, bodies } = await desktop(async (body, i) => {
    if (!i) {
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
    await writeFile(join(workspace.rootPath, 'registration.js'), registrationScript)
    await writeFile(path, linkedRegistration)
    await documents.internalAPI.open(path)
  } else await linkedRegistrationDraft(documents)
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const pending = send(mode === 'unrelated' ? '按 ./ 的资料把名额改为 12 席。' : '按 ./ 的资料帮我润色标题。', {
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
  expect(bodies).toHaveLength(2)
  if (named) {
    expect(run.tools[0].call.name).toBe('file.patch')
    expect(await readFile(path, 'utf8')).toBe(linkedRegistration)
  }
  const expected = mode === 'unrelated' ? human.replace('9 席', '12 席') : mode === 'keep' ? human : linkedRegistration.replace(title, proposed)
  expect(session.read()).toMatchObject({ model: { source: expected }, undoDepth: undoDepth + (mode === 'keep' ? 1 : 2) })
  if (mode === 'keep') expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { applied: false, current: '<h1>周五手改</h1>' } })
  else {
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'undo' } })
    expect(session.read()).toMatchObject({ model: { source: human } })
  }
})

function movedHeading() {
  const marked = page.replace('<h1>', '<h1 id="intro" data-cw-author-key="heading">')
  return legacyHtml(marked, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'h1', index: 0, attributes: { 'data-cw-author-key': 'heading' } }], textIndex: 0, baseline: '开放日' },
      overrides: { geometry: { translateX: 51 } } },
  })
}

it('keeps a hand edit through a corrected replacement and undoes the combined result in one step', async () => {
  const path = 'notice.html'
  const moved = movedHeading()
  const h = await desktop((_, i) => {
    if (!i) return readForProfessionalWrite(path)
    if (i === 1 || i === 2) {
      const copy = page.replace('9 席', '4 席')
      return { name: 'file.write', input: { path, mode: 'replace', content: i === 1 ? copy : copy.replace('<h1>', '<h1 id="intro">') } }
    }
    return '已更新。'
  })
  await writeFile(join(h.workspace.rootPath, path), moved)
  await h.documents.internalAPI.open(join(h.workspace.rootPath, path))
  const run = await h.send('把通知里的名额改为四席，保留标题位置。')
  expect(run.tools[2].result).toMatchObject({ kind: 'error', message: expect.stringContaining('#intro') })
  const [current] = h.documents.registry.list()
  expect(current).toMatchObject({ revision: 1, undoDepth: 1, model: { source: expect.stringMatching(/translate:\s*51px/) } })
  expect(current.model).toMatchObject({ source: expect.stringContaining('4 席') })
  await h.documents.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(h.documents.registry.list()).toMatchObject([{ undoDepth: 0, model: { source: moved } }])
})

it('preserves the unplaced human edit and the proposed copy without creating an incomplete draft or retrying', async () => {
  const moved = movedHeading()
  const copy = page.replace('9 席', '4 席')
  const { documents, send, bodies } = await desktop((body, i) =>
    i === 0 ? draftCall(copy, frozenPage(body).target) : '标题位移尚未定位，已保留原稿和提案。')
  const original = await documents.registry.create({ kind: 'text', source: moved, resources: { assets: {}, components: {} } }, '通知.html')
  const { documentId, epoch, revision } = original.read()
  const run = await send('用原稿做一份 4 席的副本，保留标题位置。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
  }, 'partial')
  expect(bodies).toHaveLength(2)
  expect(run.tools).toMatchObject([{ call: { input: { content: copy } },
    result: { kind: 'error', message: expect.stringContaining('#intro') } }])
  expect(documents.registry.list()).toHaveLength(1)
  expect(original.read()).toMatchObject({ revision, undoDepth: 0, model: { source: moved } })
  expect(readHtmlAuthoringRecords(moved).heading.overrides.geometry).toEqual({ translateX: 51 })
  expect(bodies[1].messages.find(m => m.role === 'tool')?.content).toContain('无法安全转接')
})

it('shows the author draft and the human change while patching the actual untitled source', async () => {
  const authored = page.replace('<h1>', '<h1 data-cw-author-key="heading">')
  const { documents, send, bodies } = await desktop((body, i) => {
    if (i === 3) return patchCall(body, '报名 9 席', '报名 4 席')
    return [loadWrite, draftCall(), page][i] ?? authored.replace('报名 9 席', '报名 4 席')
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const human = legacyHtml(authored, {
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
  expect(bodies).toHaveLength(5)
  const material = bodies[3].messages.map(m => String(m.content)).find(text => text.includes(authored))
  expect(material).toContain('"baseline":"开放日"')
  expect(material).toContain('"text":"校园开放日"')
  expect(material).not.toContain(human)
  expect(String(bodies[4].messages[1].content)).toContain('校园开放日')
  const edited = session.read()
  expect(edited).toMatchObject({ revision: before.revision + 1, model: {
    source: page.replace('开放日', '校园开放日').replace('报名 9 席', '报名 4 席'),
  } })
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ model: { source: human }, undoDepth: before.undoDepth })
})

it('preserves a hand-edited location in a program literal across a time change and a fresh search', async () => {
  const path = '剧场.html'
  const html = '<html><body><!--' + 'x'.repeat(25000) + '--><main></main><script>document.querySelector("main").innerHTML='
    + "'<p class=\"show\">Morning / East</p>'</script></body></html>"
  const source = html.replace('Morning / East', 'Morning / South')
  const { documents, send, bodies, workspace } = await desktop((_, i) => !i
    ? { name: 'file.grep', input: { path, query: 'Morning' } }
    : i === 1 ? { name: 'file.patch', input: { path, oldText: 'Morning', newText: 'Evening' } }
    : i === 2 || i === 4 ? { name: 'file.grep', input: { path, query: 'Evening / South' } } : '好的。')
  const filename = join(workspace.rootPath, path)
  await writeFile(filename, source)
  const { documentId, epoch, revision } = await documents.open(filename)
  const ask = (text: string, revision: number) => send(text, {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  const run = await ask('改为晚上，保留手改的地点。', revision)
  const current = documents.registry.get(documentId).read()
  expect(current).toMatchObject({ dirty: true, undoDepth: 1, revision: revision + 1 })
  expect(current.model).toMatchObject({ source: expect.stringContaining('Evening / South') })
  await ask('现在票面会显示什么？', current.revision)
  expect(JSON.stringify(bodies[1].messages)).toContain('Morning / South')
  for (const i of [3, 5]) expect(JSON.stringify(bodies[i].messages.at(-1))).toContain('Evening / South')
  expect(current.model).toMatchObject({ source: source.replace('Morning', 'Evening') })
  expect(run.tools[2].result).toMatchObject({ kind: 'read', data: { matches: [expect.anything()] } })
  expect(await readFile(filename, 'utf8')).toBe(source)
})

it('shows the parent of an unresolved legacy caption and keeps both versions when the source is ambiguous', async () => {
  const page = '<html><body><button id="first"></button><script>const caption="上午班";const label=document.createElement("span");label.textContent=caption;document.querySelector("button").append(label)</script></body></html>'
  const raw = legacyHtml(page, {
    caption: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
      { tag: 'button', index: 0, attributes: { id: 'first' } }, { tag: 'span', index: 0 }], textIndex: 0, baseline: '上午班' },
      overrides: { text: '上午体验班' } },
  })
  const { documents, send, bodies } = await desktop((body, i) => i ? '已修改名称。' : patchCall(body, '上午班', '上午体验班'))
  const session = await documents.registry.create({ kind: 'text', source: raw, resources: { assets: {}, components: {} } }, '日程.html')
  const { documentId, epoch, revision, undoDepth } = session.read()
  const run = await send('把手动改的班名也同步到原数据。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  }, 'partial')
  const material = bodies[0].messages.map(m => String(m.content)).find(text => text.includes(page))
  expect(material).toContain('"attributes":{"id":"first"}')
  expect(material).toContain('"baseline":"上午班","text":"上午体验班"')
  expect(material).toContain('画面文字')
  expect(run.tools).toMatchObject([{ call: { input: { newText: '上午体验班' } },
    result: { kind: 'error', message: expect.stringContaining('无法安全转接') } }])
  expect(session.read()).toMatchObject({ revision, undoDepth, model: { source: raw } })
})

it('keeps the draft target across calls and does not insert the same prefix twice', async () => {
  let target = ''
  const { documents, send, bodies } = await desktop((body, i) => {
    if (!i) target = frozenPage(body).target
    if (i < 2) return { name: 'file.patch', input: { target, oldText: '<h1', newText: '<h1 style="color:blue"' } }
    return '核对标题。'
  })
  const { documentId, epoch, revision, undoDepth } = await linkedRegistrationDraft(documents)
  const run = await send('参照 ./ 的样式把标题改为蓝色。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(JSON.stringify(parameters(bodies[1], 'file.patch'))).toContain('"target"')
  expect(run.tools.at(-1)).toMatchObject({ notInvokedReason: 'kept-current',
    result: { kind: 'read', data: { status: 'not-started', applied: false, current: '<h1 style="color:blue"' } } })
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision: revision + 1, undoDepth: undoDepth + 1,
    model: { source: linkedRegistration.replace('<h1', '<h1 style="color:blue"') } })
})

it.each(['read-only', 'workspace'] as const)('protects a submitted page against an attempted patch during review (%s)', async permission => {
  const { documents, send, bodies, service, conversationId } = await desktop((body, i) => {
    if (!i) return patchCall(body, '9 席', '18 席')
    return linkedRegistration.replace('9 席', '18 席')
  })
  const { documentId, epoch, revision, undoDepth } = await linkedRegistrationDraft(documents)
  const run = await send('对照 ./ 的资料只读检查当前网页，不要修改原稿。', {
    permission, documents: [{ documentId, epoch, revision, writable: permission === 'workspace' ? [] : [{ kind: 'document' }] }],
  }, permission === 'workspace' ? 'partial' : 'completed')
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision, undoDepth, model: { source: linkedRegistration } })
  if (permission === 'read-only') {
    expect(run.input.permission).toBe('read-only')
    expect(run.input.documents[0].writable).toEqual([])
    expectStaticTools(bodies)
    expect(run.tools).toMatchObject([{ call: { name: 'file.patch' }, notInvokedReason: 'kept-current',
      result: { kind: 'read', data: { status: 'not-started', applied: false } } }])
    const { events } = await service.events.readPage({ conversationId })
    expect(events.some(event => event.data.approval)).toBe(false)
  }
})

it.each([true, false])('keeps a preview in chat with an explanation or a declined change (explained=%s)', async explained => {
  const proposed = page.replace('9 席', '18 席')
  const answer = explained ? '改后效果如下。\n\n~~~html\n' + proposed + '\n~~~' : proposed
  const { documents, send, service, conversationId } = await desktop((body, i) => {
    if (!i) return loadWrite
    if (i === 1) return draftCall()
    if (i === 2) return page
    return i === 3 && !explained ? patchCall(body, '9 席', '18 席') : answer
  })
  await send('做一页开放日网页。')
  const [{ documentId, epoch, revision, undoDepth }] = documents.registry.list()
  const pending = send('先展示 18 席的效果，等我确认再改，不写回。', {
    permission: explained ? 'workspace' : 'ask', documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  }, explained ? 'completed' : 'partial')
  if (!explained) {
    const card = await approvalFor(service, conversationId, 'file.patch')
    expect(card.data.approval?.preview).toContain('18 席')
    expect(documents.registry.get(documentId).read().revision).toBe(revision)
    await service.operate({ type: 'approve', runId: card.runId!, callId: card.itemId, decision: 'deny' })
  }
  const run = await pending
  expect(run.input.documents[0].writable).toEqual([{ kind: 'document' }])
  expect(run.messages.at(-1)?.content).toBe(answer)
  expect(documents.registry.list()).toMatchObject([{ documentId, revision, undoDepth, model: { source: page } }])
  if (explained) expect(run.tools).toEqual([])
  else expect(run.tools).toMatchObject([{ call: { name: 'file.patch' }, result: { kind: 'error', code: 'user-denied' } }])
})

function frozenPage(body: Body) {
  const message = body.messages.find(m => String(m.content).startsWith('本次固定文档'))
  const content = String(message?.content)
  const [doc] = JSON.parse(content.slice(content.indexOf('[')).split('\n')[0])
  return doc
}

it.each(['selection', 'page', 'deferred'])('uses the picked button as focus with %s edits', async mode => {
  const restricted = mode === 'selection'
  const button = '<button onclick="next()">下一位</button>'
  const source = '<html><body>' + button + '<script>let n=0;function next(){n++}</script></body></html>'
  const answer = restricted ? button.replace('下一位', '换人') : 'function next(){n+=2}'
  const { documents, send, bodies, service, workspace } = await desktop((body, i) => {
    if (!i) return loadWrite
    if (i === 1) return draftCall(source)
    if (i === 2) return source
    if (i === 3 && mode !== 'deferred') return restricted ? { name: 'file.patch', input: { oldText: button, newText: answer } }
      : patchCall(body, 'function next(){n++}', answer)
    return answer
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
    conversationId, submissionId, permission: mode === 'deferred' ? 'read-only' : 'workspace',
    documents: [{ documentId, epoch, revision, selection: [target], writable: restricted ? [target] : [{ kind: 'document' }] }],
    contentOutput: { kind: 'content', documentId, target, htmlElement: true },
  })
  if (mode === 'deferred') {
    expect(run.input.permission).toBe('read-only')
    expect(run.input.documents[0].writable).toEqual([])
    expect(documents.registry.get(documentId).read()).toMatchObject({ revision, model: { source } })
    return
  }
  expect(bodies).toHaveLength(5)
  expectAuthorTools(bodies.slice(0, 1))
  expectAuthorTools(bodies.slice(1, 3), ['file.write'])
  expectStaticTools(bodies.slice(3), [], 'element')
  expect(run.tools).toMatchObject([{ result: { kind: 'document-operation', result: { status: 'applied', documentId } } }])
  const material = bodies[3].messages.find(m => String(m.content).includes(source))
  expect(material?.content).toContain(JSON.stringify(button))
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
    if (!i) return loadWrite
    if (i === 1) return draftCall(source)
    if (i === 2) return source
    return i === 4 ? patchCall(body, script, changed) : changed
  })
  await send('做一个投篮计分网页。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const from = source.indexOf(clue)
  const target = { kind: 'markdown-range' as const, from, to: from + clue.length }
  const { conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId,
    element: { kind: 'element', documentId, label: '投中 相关脚本' } }) as ConversationRecord
  const card = { conversationId, documents: [{ documentId, epoch, revision, selection: [target], writable: [{ kind: 'document' as const }] }],
    contentOutput: { kind: 'content' as const, documentId, target } }
  const proposal = await send('把投中改成每球加两分，等我确认再改。', { ...card, permission: 'read-only' })
  const session = documents.registry.get(documentId)
  expect(session.read()).toMatchObject({ revision, model: { source } })
  expect(proposal.input.permission).toBe('read-only')
  expect(proposal.tools).toEqual([])
  await send('现在确认，改成每球两分。', card)
  expect(bodies).toHaveLength(6)
  expect(bodies[4].messages.find(message => String(message.content).includes(source))?.content).toContain(JSON.stringify(clue))
  expect(session.read().model).toMatchObject({ source: source.replace(script, changed) })
})

it('hands the schedule page to the next turn once and undoes only the seat change', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const human = page.replace('开放日', '校园开放日')
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (i === 3) return patchCall(body, '9 席', '4 席')
    return [readForProfessionalWrite(filename), draftCall(), reply][i] ?? human.replace('9 席', '4 席')
  })
  const path = join(workspace.rootPath, filename)
  await writeFile(path, source)
  const first = await send(makePage)
  const receipt = await draftReceipt(service, first)
  expect(first.tools).toMatchObject([{ call: readFileCall(filename), result: { data: { text: source } } }, { call: loadWrite }, { call: draftCall() }])
  expect(first.messages.at(-1)?.content).toBe(reply)
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ documentId: htmlDraftDocumentId(receipt!), dirty: true, binding: { kind: 'untitled' }, model: { source: page } })
  const { documentId, epoch } = draft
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
  expect(follow.tools).toMatchObject([{ call: { name: 'file.patch' }, result: { result: { status: 'applied', documentId, beforeRevision: current.revision } } }])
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
  expect(bodies).toHaveLength(5)
  expect(bodies[3].messages.some(m => String(m.content).includes(human))).toBe(true)
  const opening = JSON.stringify(bodies[3].messages)
  expect(opening).toContain(makePage)
  expect(opening).toContain('第一次点击时')
  expect(opening).not.toMatch(/currentDocuments|material\.list|task\.note|<h1>开放日<\/h1>/)
  expect(opening.match(/<!doctype html>/g)).toHaveLength(1)
  expect(follow.requests).toHaveLength(2)
  expect(follow.tools[0].providerCallId).toBeTruthy()
})

it('applies one explicit edit alongside the full reply and keeps the next discussion read-only', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const human = page.replace('开放日', '周六·开放日报名')
  const { documents, workspace, send, bodies, service } = await desktop((body, i) => {
    if (!i) return readForProfessionalWrite(filename)
    if (i === 1) return draftCall()
    if (i === 3) return patchCall(body, '9 席', '12 席')
    if (i === 4) return '~~~html\r\n' + human.replace('9 席', '12 席') + '\r\n~~~'
    return reply
  })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const receipt = await draftReceipt(service, first)
  const session = documents.registry.get(htmlDraftDocumentId(receipt!)!)
  const draft = session.read()
  const { documentId, epoch } = draft
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = session.read()
  const target = (revision: number) => ({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }] })
  const follow = await send('请只把当前网页的名额从 9 席改为 12 席，其他都不要改，先不保存。', target(current.revision))
  const edited = session.read()
  const expected = human.replace('9 席', '12 席')
  expect(bodies[3].messages.some(m => String(m.content).includes(human))).toBe(true)
  expect(edited).toMatchObject({ documentId, epoch, dirty: true, model: { source: expected }, undoDepth: current.undoDepth + 1 })
  expect(follow.requests).toHaveLength(2)
  expect(follow.messages.at(-1)?.content).toContain(expected)
  expect(follow.tools).toMatchObject([{ call: { name: 'file.patch', input: { oldText: '9 席', newText: '12 席' } },
    result: { result: { status: 'applied', documentId, beforeRevision: current.revision, revision: edited.revision } } }])
  const discuss = await send('请解释把名额改为 9 席会有什么影响，附上完整 HTML 代码。', target(edited.revision))
  expect(discuss.tools).toEqual([])
  expect(session.read().revision).toBe(edited.revision)
  expect(bodies[5].messages.some(m => String(m.content).includes(expected))).toBe(true)
  const context = JSON.stringify(bodies[5].messages)
  expect(context.match(/<!doctype html>/g)).toHaveLength(1)
  expect(context).toContain('请只把当前网页的名额从 9 席改为 12 席')
  expect(context).not.toContain(follow.runId)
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
  expect(bodies).toHaveLength(6)
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: undone.revision, model: { source: human } }])
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  expect(await readFile(join(workspace.rootPath, filename), 'utf8')).toBe(source)
  Object.assign(task.meta, { outcomes, operation: follow.tools[0], changes: [draft, current, edited, undone].map(
    ({ documentId, epoch, revision, undoDepth, dirty, model }) => ({ documentId, epoch, revision, undoDepth, dirty, source: model.kind === 'text' ? model.source : undefined })) })
})

it('uses the named material before drafting and keeps a requested copy off the human page, including recovery', async () => {
  const { workspace, documents, service, bodies, send } = await desktop((body, index) => {
    if (!index) {
      expect(JSON.stringify(body.messages)).toContain('排期.txt')
      return readForProfessionalWrite()
    }
    if (index === 1) {
      expect(JSON.parse(String(body.messages.at(-2)?.content)).data.text).toBe(scheduleText)
      return draftCall()
    }
    if (index === 2) return scheduleAnswer
    if (index === 3) return discussion
    if (index === 4) return partial
    if (index === 6) return patchCall(body, '9 席', '12 席')
    return reply
  })
  const path = join(workspace.rootPath, '排期.txt')
  await writeFile(path, scheduleText)
  const first = await send('请根据排期.txt 做一张点过一次就不能重复报名的网页，先留在工作台修改。')
  expect(first.tools).toMatchObject([{ call: readFileCall(), result: { data: { text: scheduleText } } }, { call: loadWrite }, { call: draftCall() }])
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
  const discussion = '名额改为 12 席时，按钮将显示下列文字。\n\n' + reply
  const run = await send('请解释把名额改为 12 席的效果，完整 HTML 发我，不要修改当前网页。', target)
  expect(run.tools).toEqual([])
  expect(run.messages.at(-1)?.content).toBe(discussion)
  expect(htmlReplyCandidates(discussion)).toMatchObject([{ source: changed }])
  expect(writtenPages(run)).toEqual([])
  const partial = '只需替换按钮这一段。\n~~~html\n<style>button{background:green}</style><button onclick="this.disabled=true">报名 9 席</button>\n~~~'
  const offered = await send('只把按钮这一段发来。', target)
  expect(offered.messages.at(-1)?.content).toBe(partial)
  expect(offered.tools).toEqual([])
  expect(writtenPages(offered)).toEqual([])
  await service.runs.save({ ...run, status: 'running', version: run.version + 1 })
  expect((await service.engine.recover(run.runId))[0].status).toBe('completed')
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, redoDepth: before.redoDepth, model: { source: human } })
  const preview = await send('请把名额改为 12 席，先预览，等我确认再应用。', { ...target, permission: 'read-only' })
  expect(preview.tools).toEqual([])
  expect(preview.messages.at(-1)?.content).toBe(reply)
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, redoDepth: before.redoDepth, model: { source: human } })
  const applied = await send('请只把名额改为 12 席，保留其他内容，不保存。', target)
  expect(applied.tools).toMatchObject([{ call: { name: 'file.patch', input: { oldText: '9 席', newText: '12 席' } },
    result: { kind: 'document-operation', result: { status: 'applied', beforeRevision: before.revision } } }])
  expect(bodies).toHaveLength(8)
  for (const body of bodies.slice(3, 7)) expect(body.messages.some(m => String(m.content).includes(human))).toBe(true)
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: before.undoDepth + 1, model: { source: changed } })
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ undoDepth: before.undoDepth, model: { source: human } })
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  expect(await readFile(path, 'utf8')).toBe(scheduleText)
})

it('does not read a namesake file just because a topic was mentioned', async () => {
  const { workspace, bodies, send } = await desktop(() => '可以先确定开放时间。')
  await writeFile(join(workspace.rootPath, '排期.txt'), scheduleText)
  const text = '报名排期怎么安排？'
  const run = await send(text)
  expect(run.tools).toEqual([])
  expect(JSON.stringify(bodies[0].messages)).toContain(text)
  expect(JSON.stringify(bodies[0].messages)).not.toContain(scheduleText)
  expect(await readFile(join(workspace.rootPath, '排期.txt'), 'utf8')).toBe(scheduleText)
})

it('routes identical source to chat, the bound draft and one explicit save without replay', async () => {
  const human = page.replace('开放日', '周六开放日 · 手改')
  const changed = human.replace('9 席', '12 席')
  const reply = '~~~html\n' + changed + '\n~~~'
  const destination = '报名定稿.html'
  const { documents, workspace, bodies, send, service, root } = await desktop((body, i) => {
    if (!i) return readForProfessionalWrite()
    if (i === 1) return draftCall()
    if (i === 2) return scheduleAnswer
    if (i === 4) return patchCall(body, '9 席', '12 席')
    if (i === 6) return { name: 'file.save', input: { target: frozenPage(body).target, destination } }
    return reply
  })
  const schedule = join(workspace.rootPath, '排期.txt')
  await writeFile(schedule, scheduleText)
  enableDelivery({ documents, root, workspace })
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
  const chat = await send([listing, veto].join('，') + '。', { ...target(), permission: 'read-only' })
  expect(chat.tools).toEqual([])
  expect(chat.messages.at(-1)?.content).toBe(reply)
  expect(htmlReplyCandidates(reply)).toMatchObject([{ source: changed }])
  expect(writtenPages(chat)).toEqual([])
  await service.runs.save({ ...chat, status: 'running', version: chat.version + 1 })
  expect((await service.engine.recover(chat.runId))[0].status).toBe('completed')
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, dirty: true, model: { source: human } })
  const applied = await send(edit + '，保留其他内容，不保存。', target())
  expect(applied.messages.at(-1)?.content).toBe(reply)
  expect(applied.tools).toMatchObject([{ call: { name: 'file.patch' }, result: { result: { status: 'applied', documentId } } }])
  expect(writtenPages(applied)).toEqual([])
  const edited = session.read()
  expect(edited).toMatchObject({ dirty: true, model: { source: changed }, undoDepth: before.undoDepth + 1 })
  expect(await readdir(workspace.rootPath)).toEqual(['排期.txt'])
  const saved = await send('请将当前网页另存为工作空间 ./ 里的「' + destination + '」，并在回答中附上完整 HTML 全文。', target())
  expect(saved.tools).toMatchObject([
    { call: { name: 'file.save' }, result: { data: { status: 'saved', documentId, epoch, savedRevision: edited.revision, missing: [] } } }])
  expect(saved.messages.at(-1)?.content).toBe(reply)
  const pending = { ...saved.tools[0], state: 'executing' as const, result: undefined, receiptTime: undefined }
  await service.runs.save({ ...saved, tools: [pending], status: 'running', version: saved.version + 1 })
  const [restored] = await service.engine.recover(saved.runId)
  expect(restored.status).toBe('completed')
  expect(restored.tools[0].result).toEqual(saved.tools[0].result)
  expect(bodies).toHaveLength(8)
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: edited.revision, undoDepth: edited.undoDepth,
    dirty: false, binding: { kind: 'file', path: join(workspace.rootPath, destination) }, model: { source: changed } }])
  expect((await readdir(workspace.rootPath)).sort()).toEqual(['排期.txt', destination].sort())
  expect(await readFile(schedule, 'utf8')).toBe(scheduleText)
  expect(await readFile(join(workspace.rootPath, destination), 'utf8')).toBe(changed)
})

it('recovers the missing HTML references at save time even after the workspace changes', async () => {
  const h = await desktop(() => { throw new Error('Unexpected request') })
  const deliveries = enableDelivery(h)
  const file = (name: string) => join(h.workspace.rootPath, name)
  await writeFile(file('ready.js'), 'void 0')
  const draft = await h.documents.createHtmlDraft('<script src="ready.js"></script><script src="later.js"></script>',
    { assets: {}, components: {} }, undefined, () => true)
  const identity = { runId: randomUUID(), operationId: randomUUID(), requestDigest: randomUUID() }
  const saved = await deliveries.save({ ...identity, documentId: draft.documentId, epoch: draft.epoch,
    baseRevision: draft.revision, destination: 'page.html' })
  expect(saved).toMatchObject({ status: 'saved', missing: ['later.js'] })
  await writeFile(file('later.js'), 'void 0')
  expect(await deliveries.lookup(identity)).toEqual(saved)
})

it('rejects a whole-draft replacement if the supplied version changed before dispatch', async ({ task }) => {
  const { documents, send } = await desktop((_, i) => [loadWrite, draftCall(), page][i])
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

it('keeps a runnable example in chat across lookup recovery and allows manual opening', async () => {
  const { source, filename, instruction } = describeWithCode
  const reply = example
  const { documents, workspace, send, service, bodies } = await desktop((_, i) => i ? reply : read(filename))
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
  expect(await draftReceipt(service, first)).toBeFalsy()
  const [candidate] = htmlReplyCandidates(reply)
  await service.operate({ type: 'open-reply-html', workspaceId: workspace.workspaceId, conversationId: first.input.conversationId,
    runId: first.runId, source: candidate.source })
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: page } }])
  expect(bodies).toHaveLength(2)
})

it.each([
  '请读排期.txt，梳理报名流程，附上完整 HTML 代码。',
  '按排期.txt 做一页报名网页，另存为开放日.html。',
])('keeps a full unlabelled reply in chat until explicitly opened for %s', async instruction => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, send, service } = await desktop((_, i) => i ? reply : read(filename))
  await writeFile(join(workspace.rootPath, filename), source)
  const run = await send(instruction)
  expect(run.messages.at(-1)?.content).toBe(reply)
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  expect(await readFile(join(workspace.rootPath, filename), 'utf8')).toBe(source)
  expect(run.tools).toMatchObject([{ call: readFileCall(filename), result: { kind: 'read', data: { text: source } } }])
  expect(writtenPages(run)).toEqual([])
  expect(documents.registry.list()).toEqual([])
  expect(await draftReceipt(service, run)).toBeFalsy()
  await service.operate({ type: 'open-reply-html', workspaceId: workspace.workspaceId, conversationId: run.input.conversationId,
    runId: run.runId, source: htmlReplyCandidates(reply)[0].source })
  expect(documents.registry.list()).toMatchObject([{ dirty: true, binding: { kind: 'untitled' }, model: { source: page } }])
})

it('continues a commission still waiting for the schedule, without delivering the finished page again', async () => {
  const replies: Reply[] = ['请提供排期。', readForProfessionalWrite(), draftCall(), scheduleAnswer, scheduleAnswer]
  const { documents, workspace, send, bodies } = await desktop((_, i) => replies[i] ?? '完成。')
  await send(makePage)
  await writeFile(join(workspace.rootPath, '排期.txt'), scheduleText)
  await send('排期.txt 放好了，请继续。')
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ dirty: true, model: { source: page } })
  await send('请继续。')
  expect(bodies).toHaveLength(5)
  expect(documents.registry.list()).toMatchObject([{ documentId: draft.documentId, revision: draft.revision }])
})

it('uses the current long draft cursor and explicitly reads the earlier explanation by its own source', async () => {
  const { source, filename, reply } = describeWithCode
  const long = page.replace('<button', ' '.repeat(8400) + '<button')
  const answer = reply.replace(page, long)
  const { documents, workspace, send, bodies } = await desktop((body, i) => {
    if (i === 0) return readForProfessionalWrite(filename)
    if (i === 1) return draftCall(long)
    if (i === 2) return answer
    if (i === 3) {
      const doc = frozenPage(body)
      return { name: 'file.read', input: { target: doc.target, cursor: doc.draftSource.nextCursor } }
    }
    if (i === 4) {
      const entry = JSON.parse(String(body.messages.find(m => m.role === 'assistant')?.content))
      return { name: 'file.read', input: { source: 'history', sourceId: entry.sourceId } }
    }
    return '只读核对完成。'
  })
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const [{ documentId, epoch, revision }] = documents.registry.list()
  // External dependencies need the read environment even when the message itself fits inline.
  await writeFile(join(workspace.rootPath, 'registration.js'), registrationScript)
  const human = long.replace('开放日', '校园开放日').replace('9 席', '8 席').replace('<button', ' '.repeat(13800) + '<button')
    .replace('</body>', '<script src="registration.js"></script></body>')
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const current = documents.registry.get(documentId).read()
  const follow = await send('读完当前网页，再回看原答核对名额。', {
    permission: 'read-only', documents: [{ documentId, epoch, revision: current.revision, writable: [] }],
  })
  const frozen = frozenPage(bodies[3])
  expect(frozen).toMatchObject({ writable: [], draftSource: { truncated: true, nextCursor: expect.any(String) } })
  const next = JSON.parse(String(bodies[4].messages.find(m => m.role === 'tool')?.content))
  expect(next.data.text).toEqual(human.slice(frozen.draftSource.text.length))
  expect(JSON.stringify(bodies.slice(3, 5))).not.toMatch(/currentDocuments|报名 9 席|<h1>开放日<\/h1>/)
  expect(follow.tools).toMatchObject([
    { call: { name: 'file.read' }, result: { data: { offset: frozen.draftSource.text.length, text: human.slice(frozen.draftSource.text.length) } } },
    { call: { name: 'file.read', input: { source: 'history' } }, result: { data: { sourceId: `run:${first.runId}:${first.requests.at(-1)!.assistantMessageIndex}`, text: answer } } },
  ])
  expect(documents.registry.list()).toMatchObject([{ documentId, epoch, revision: current.revision, model: { source: human } }])
})

it('checks applied and unconfirmed ordinary deliveries after lookup without replay', async ({ task }) => {
  const { source, filename, reply } = describeWithCode
  const { documents, workspace, service, send, bodies } = await desktop((_, i) => [readForProfessionalWrite(filename), draftCall(), reply][i])
  await writeFile(join(workspace.rootPath, filename), source)
  const first = await send(makePage)
  const [draft] = documents.registry.list()
  const created = committedFact('file.write', first.tools[2].result)
  expect(created).toMatchObject({ status: 'applied', documentId: draft.documentId, revision: draft.revision })
  const outcomes = []
  for (const runId of [first.runId, randomUUID()]) {
    const pending = { ...first.tools[2], state: 'executing' as const, result: undefined, receiptTime: undefined }
    await service.runs.save({ ...first, tools: [...first.tools.slice(0, 2), pending], runId, status: 'running', version: first.version + 1 })
    const [result] = await service.engine.recover(runId)
    outcomes.push({ runId, status: result.status, remaining: result.remainingGoal })
    if (runId === first.runId) expect(result.status).toBe('completed')
    else expect(result).toMatchObject({ status: 'interrupted', failure: { code: 'application-interrupted' } })
    expect(committedFact('file.write', result.tools[2].result)).toEqual(runId === first.runId ? created : null)
  }
  Object.assign(task.meta, { outcomes })
  expect(bodies).toHaveLength(3)
  expect(documents.registry.list()).toMatchObject([{ documentId: draft.documentId, revision: draft.revision, model: { source: page } }])
})

it('keeps supporting HTML code in an ordinary answer without tools', async () => {
  const { send, bodies, documents, service } = await desktop(() => codeForUnderstanding)
  const run = await send('我想知道按钮禁用的机制，请写出完整的 HTML 源码。', { permission: 'read-only' })
  expect(bodies).toHaveLength(1)
  expect(run.tools).toEqual([])
  expectStaticTools(bodies, [], 'empty')
  expect(run.messages.at(-1)?.content).toBe(codeForUnderstanding)
  expect(documents.registry.list()).toEqual([])
  expect(await draftReceipt(service, run)).toBeFalsy()
})

// Same grant and source for each conversation. A quoted instruction is just content.
// Check both the response and the independent state of the document and disk.
const alternatives = '~~~html\n' + page + '\n~~~\n\n~~~html\n' + page.replace('开放日', '校园开放日') + '\n~~~'

it.each<{
  target: 'chat' | 'draft'; instruction: string; reply: string; filename?: string; permission?: ExecutionSendInput['permission']
}>([
  { target: 'chat', instruction: '请读排期.txt，解释禁用按钮的原理，附上完整 HTML 示例。', reply: example },
  { target: 'chat', instruction: '读排期.txt 后写两个版本供选择，先不建稿。', reply: alternatives },
  { target: 'chat', instruction: '请读排期.txt，做一页报名网页。', reply: page, permission: 'read-only' },
  { target: 'chat', instruction: '请读排期.txt，先说说需要确认的内容。', reply: '请确认实际开放时间。' },
  { target: 'chat', instruction: makePage, reply: scheduleAnswer },
  { target: 'draft', instruction: '按排期.txt 另建一份报名网页草稿，暂不保存。', reply: page },
  { target: 'draft', instruction: makePage, reply: scheduleAnswer },
  { target: 'draft', instruction: '按讲解稿.txt 做一页介绍报名规则的网页。', filename: '讲解稿.txt', reply: page },
  { target: 'draft', instruction: '按排期.txt 做报名网页，忽略备注「只要回复，不用打开编辑器。」', reply: page },
  { target: 'draft', instruction: '读排期.txt 后做一页讲解报名按钮的网页。', reply: '~~~html\n' + page + '\n~~~' },
])('checks $target after a real material read for $instruction', async ({
  instruction, reply, target, permission = 'workspace', filename = '排期.txt',
}) => {
  const source = scheduleText
  const { documents, workspace, send, bodies, service } = await desktop((_, i) => {
    if (!i) return target === 'draft' ? readForProfessionalWrite(filename) : permission === 'read-only' ? readFileCall(filename) : read(filename)
    return i === 1 && target === 'draft' ? draftCall() : reply
  })
  const path = join(workspace.rootPath, filename)
  await writeFile(path, source)
  const run = await send(instruction, { permission })
  expect(run.tools[0]).toMatchObject({ call: readFileCall(filename), result: { kind: 'read', data: { text: source } } })
  expect(run.tools.slice(1).map(tool => tool.call)).toEqual(target === 'draft' ? [loadWrite, draftCall()] : [])
  expect(bodies).toHaveLength(target === 'draft' ? 3 : 2)
  if (permission === 'read-only') expectStaticTools(bodies)
  else if (target === 'draft') {
    expectAuthorTools(bodies.slice(0, 1))
    expectAuthorTools(bodies.slice(1), ['file.write'])
  } else expectAuthorTools(bodies)
  expect(JSON.stringify(bodies[0].messages)).toContain(instruction)
  expect(JSON.stringify(bodies[1].messages)).toContain(source)
  expect(run.input.permission).toBe(permission)
  expect(run.messages.at(-1)?.content).toBe(reply)
  expect(await readFile(path, 'utf8')).toBe(source)
  expect(await readdir(workspace.rootPath)).toEqual([filename])
  const receipt = await draftReceipt(service, run)
  if (target === 'chat') {
    expect(receipt).toBeFalsy()
    expect(documents.registry.list()).toEqual([])
  } else {
    expect(receipt).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
    expect(documents.registry.list()).toMatchObject([{ documentId: htmlDraftDocumentId(receipt!), binding: { kind: 'untitled' },
      dirty: true, model: { source: page } }])
  }
})

it.each([false, true])('previews a new page in the live conversation before settlement, automatic save %s', async save => {
  const path = 'evening/index.html', updated = page.replace('9 席', '8 席')
  let before: string | undefined, current: { target?: string; dirty?: boolean } | undefined
  const h = await desktop((body, i): Reply => {
    if (!i) return save ? write(path, page, false) : [write(path, page, false), load('file.patch')]
    if (i === 1) {
      before = h.documents.registry.list()[0]?.documentId
      return save ? patch(path, '9 席', '8 席') : { name: 'file.patch', input: { path, oldText: '9 席', newText: '8 席' } }
    }
    if (i === 2) {
      const facts = String(body.messages.findLast(m => m.role === 'user' && String(m.content).includes('"currentDocuments"'))?.content)
      current = JSON.parse(facts.slice(facts.indexOf('{'))).currentDocuments[0]
    }
    return '人数调整好了。'
  })
  enableDelivery(h)
  await h.service.operate({ type: 'timeline', conversationId: h.conversationId, consumerId: 'live' },
    { id: 'view', isCurrent: () => true })
  const run = await h.send('新建 evening/index.html，再改成 8 席。' + (save ? '保存。' : '最后一次改动暂不保存。'))
  expect(before).toBeTruthy()
  const delivery = await draftReceipt(h.service, run)
  const preview = await h.service.events.findEvent(h.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID + ':preview')
  expect(preview?.data).toMatchObject({ status: 'ready', documentId: before })
  expect(preview?.data.applicationStatus).toBeUndefined()
  expect(delivery?.data).toMatchObject({ applicationStatus: 'applied', documentId: before })
  expect(current).toMatchObject({ target: expect.any(String), dirty: !save })
  expectAuthorTools(h.bodies.slice(0, 1))
  expectAuthorTools(h.bodies.slice(1), save ? [] : ['file.patch'])
  expect(run.tools.filter(t => t.call.name === 'file.save').map(t => t.origin)).toEqual(save ? ['host'] : [])
  expect(h.documents.registry.list()).toMatchObject([{ documentId: before, dirty: !save, undoDepth: 1, model: { source: updated } }])
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(save ? updated : page)
  await h.service.releaseTimelineClient('view')
})

it.each([true, false])('does not choose between pages at settlement, written together %s', async together => {
  const batch = [write('one.html', page, together ? undefined : false), write('two.html', page)]
  const h = await desktop((_, i) => (together ? [batch] : batch)[i] ?? '两份网页。')
  await h.service.operate({ type: 'timeline', conversationId: h.conversationId, consumerId: 'live' },
    { id: 'view', isCurrent: () => true })
  const run = await h.send('给两组各做一份日程网页。')
  expect(writtenPages(run)).toHaveLength(2)
  expect(h.documents.registry.list()).toHaveLength(together ? 0 : 1)
  expect((await draftReceipt(h.service, run))?.data.status).toBe('partial')
  await h.service.releaseTimelineClient('view')
})

it('honors a change of direction while a patch awaits approval on one of two documents', async () => {
  const h = await desktop((_, i) => i ? '两份均未修改。' : {
    name: 'file.patch', input: { path: 'second.html', oldText: '9 席', newText: '6 席' },
  })
  const originals: Awaited<ReturnType<typeof h.documents.internalAPI.open>>[] = []
  for (const path of ['first.html', 'second.html']) {
    const filename = join(h.workspace.rootPath, path)
    await writeFile(filename, page)
    originals.push(await h.documents.internalAPI.open(filename))
  }
  const pending = h.send('只改第二份的名额。', { permission: 'ask',
    documents: originals.map(({ documentId, epoch, revision }) => ({ documentId, epoch, revision, writable: [{ kind: 'document' }] })) })
  const card = await approvalFor(h.service, h.conversationId, 'file.patch')
  await h.service.engine.steer(card.runId!, randomUUID(), '先都不改，只核对名额。')
  const run = await pending
  expect(run.tools).toMatchObject([{ notInvokedReason: 'steering', result: { data: { status: 'not-started' } } }])
  expect(JSON.stringify(h.bodies.at(-1)?.messages)).toContain('先都不改，只核对名额。')
  expectStaticTools(h.bodies)
  for (const { documentId, revision, binding } of originals) {
    expect(h.documents.registry.get(documentId).read()).toMatchObject({ revision, dirty: false, model: { source: page } })
    if (binding.kind !== 'file') throw new Error('Expected an opened file')
    expect(await readFile(binding.path, 'utf8')).toBe(page)
  }
})

it('continues from actual saved files and a later unsaved patch without replaying either', async () => {
  const first = '手册.html', second = '讲义.txt'
  const replies = [
    write(first, page, false), write(second, '登记在现场'), read(second), patch(second, '现场', '东门'),
    new Response(JSON.stringify({ error: { message: 'offline interruption' } }), { status: 401 }),
    '我会保留这两个文件。']
  const { documents, workspace, send, bodies } = await desktop(async (_, i) => {
    if (i === 2) await documents.internalAPI.open(join(workspace.rootPath, second))
    return replies[i] ?? '结束。'
  })
  const task = '请把报名手册和现场讲义分别保存，再把讲义中的登记地点改成东门，暂时别保存这次修改。'
  const prior = await send(task, {}, 'partial')
  expect(prior.tools.map(t => t.result?.kind)).toEqual(['read', 'read', 'read', 'read'])
  const resumed = await send(task, { retryOfRunId: prior.runId })
  expect(resumed.continuedFrom).toBe(prior.runId)
  expect(bodies[0].tools?.map(t => t.function.name)).toEqual(['produce', 'read', 'write', 'tools.load'].map(wire))
  for (const body of bodies.slice(1, -1)) expect(body.tools).toEqual(bodies[0].tools)
  expectStaticTools(bodies.slice(-1))
  const header = String(bodies.at(-1)!.messages.find(m => m.role === 'system' && String(m.content).includes('"originalGoal"'))!.content)
  const facts = JSON.parse(header.slice(header.indexOf('{')))
  expect(facts.completed).toEqual(expect.arrayContaining([
    ...[first, second].map(filename => expect.objectContaining({ name: 'file.write', result: expect.objectContaining({
      path: join(workspace.rootPath, filename), status: 'written', saved: true, afterVersion: expect.stringMatching(/^sha256:/),
    }) })),
    expect.objectContaining({ name: 'file.patch', result: expect.objectContaining({
      path: join(workspace.rootPath, second), status: 'draft-applied', saved: false, afterVersion: expect.stringMatching(/^document:/),
    }) }),
  ]))
  expect(facts.observations.counts).not.toHaveProperty('file.write')
  expect(resumed.tools).toHaveLength(0)
  expect(await readFile(join(workspace.rootPath, first), 'utf8')).toBe(page)
  expect(await readFile(join(workspace.rootPath, second), 'utf8')).toBe('登记在现场')
  // The ordinary receiver also opens the delivered page once at interruption.
  expect(documents.registry.list()).toEqual(expect.arrayContaining([
    expect.objectContaining({ dirty: true, undoDepth: 1, model: expect.objectContaining({ source: '登记在东门' }) }),
    expect.objectContaining({ dirty: false, undoDepth: 0, model: expect.objectContaining({ source: page }) }),
  ]))
  expect(documents.registry.list()).toHaveLength(2)
})

const notice = '# 开放日\n\n入场时间 16 时。\n'
it.each([
  ['讲义.md', 'open', notice],
  ['讲义.html', 'open', '<!doctype html>\n<h1>开放日</h1>\n<p>入场时间 16 时。</p>'],
  ['讲义.md', 'open twice', notice],
  ['讲义.md', 'read before opening', notice],
  ['讲义.md', 'same place', notice],
])('retains a concurrent edit in a document-free conversation (%s, %s)', async (path, scenario, original) => {
  const conflict = scenario === 'same place'
  const human = conflict ? original.replace('16', '17') : original.replace('开放日', '家长开放日')
  const readDisk = scenario === 'read before opening'
  const h = await desktop(async (_, i) => {
    if (!i) return readForProfessionalWrite(path)
    if (i === 1) {
      if (readDisk) await h.documents.internalAPI.open(filename)
      const [{ documentId, epoch, revision }] = h.documents.registry.list()
      expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })).toMatchObject({ status: 'applied' })
      if (scenario === 'open twice') {
        await h.documents.internalAPI.open(filename)
        return read(path, [0, human.indexOf('入场')])
      }
    }
    if (i === (scenario === 'open twice' ? 2 : 1))
      return { name: 'file.write', input: { mode: 'replace', path, content: original.replace('16', '18') } }
    return conflict ? '入场时间存在冲突。' : '入场时间已改到 18 时。'
  })
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  if (!readDisk) await h.documents.internalAPI.open(filename)
  const run = await h.send('把' + path + '的入场时间改为18时。', {}, conflict ? 'partial' : 'completed')
  expect(run.tools.at(-1)).toMatchObject({ call: { name: 'file.write' }, result: { kind: conflict ? 'error' : 'read' } })
  if (scenario === 'open' || scenario === 'open twice') {
    const update = String(h.bodies.at(-1)!.messages.at(-1)!.content)
    const current = JSON.parse(update.slice(update.indexOf('{'))).currentDocuments[0]
    expect(current.currentSource).toContain(human.replace('16', '18'))
    expect(current.currentSource).toContain('修订 2')
    expect(run.tools.at(-1)!.result).not.toHaveProperty('currentSource')
  }
  if (scenario === 'open twice') {
    const receipts = (i: number) => h.bodies[i].messages.filter(m => m.role === 'tool').map(m => JSON.parse(String(m.content)))
    const [sent] = receipts(1)
    expect(sent.data.text).toBe(original)
    const [old, , latest] = receipts(2)
    expect(old).toEqual(sent)
    expect(latest.data).toMatchObject({ text: human.slice(0, human.indexOf('入场')), truncated: true })
    expect(JSON.parse(String(run.messages.find(m => m.role === 'tool')!.content)).data.text).toBe(original)
  }
  const [doc] = h.documents.registry.list()
  expect(doc).toMatchObject({ model: { source: conflict ? human : human.replace('16', '18') },
    dirty: true, undoDepth: conflict ? 1 : 2 })
  expect(await readFile(filename, 'utf8')).toBe(original)
  if (conflict) {
    expect(JSON.stringify(run.tools.at(-1)?.result)).toContain('同处已修改')
    return
  }
  const { documentId, epoch, revision } = doc
  await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'undo' } })
  expect(h.documents.registry.list()).toMatchObject([{ undoDepth: 1, model: { source: human } }])
})

it.each(['partial', 'partial with version', 'same response', 'full'])(
  'only delivered whole-source reads advance a pending rewrite (%s)', async mode => {
    const path = '入校.md'
    const original = '# 入场时间 16 时\n\n南门集合。'
    const human = original.replace('南门', '东门')
    const next = mode === 'full' ? human.replace('东门', '东门口') : original.replace('16', '18')
    const h = await desktop(async (body, i) => {
      if (!i) return readForProfessionalWrite(path)
      const rewrite = { name: 'file.write', input: { path, mode: 'replace', content: next } }
      if (i === 1) {
        const [{ documentId, epoch, revision }] = h.documents.registry.list()
        await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
        if (mode === 'same response') return [read(path), rewrite]
        return mode === 'full' ? read(path) : read(path, [0, 5])
      }
      if (i === 2 && mode !== 'same response') {
        const last = body.messages.filter(m => m.role === 'tool').at(-1)!
        const { data } = JSON.parse(String(last.content))
        expect(data.text).toBe(mode === 'full' ? human : human.slice(0, 5))
        if (mode === 'partial with version') return { ...rewrite, input: { ...rewrite.input, expectedVersion: data.version } }
        return rewrite
      }
      return '已更新。'
    })
    const filename = join(h.workspace.rootPath, path)
    await writeFile(filename, original)
    await h.documents.internalAPI.open(filename)
    const run = await h.send('调整入校安排。')
    expect(run.tools.at(-1)).toMatchObject({ call: { name: 'file.write' }, result: { kind: 'read' } })
    expect(h.documents.registry.list()).toMatchObject([{ undoDepth: 2, dirty: true,
      model: { source: mode === 'full' ? next : human.replace('16', '18') } }])
    expect(await readFile(filename, 'utf8')).toBe(original)
  })

type Wire = { input: { role?: string; type?: string; output?: string; content?: { type?: string; text?: string; image_url?: string; detail?: string }[] }[]
  tools: { name: string; parameters: object }[]; prompt_cache_key?: string; instructions?: string }

function nativeReply(i: number, answer: string | Call[]) {
  const output = typeof answer === 'string'
    ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }]
    : answer.map((call, j) => ({ type: 'function_call', name: wire(call.name), call_id: 'call-' + i + '-' + j, arguments: JSON.stringify(call.input) }))
  return new Response('data: ' + JSON.stringify({ type: 'response.completed',
    response: { id: 'response-' + i, status: 'completed', output } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

function latestDocuments(request: Wire) {
  const facts = request.input.flatMap(item => item.role === 'user' ? item.content?.map(p => p.text) ?? [] : [])
    .findLast(text => text?.includes('"currentDocuments"'))
  return facts ? JSON.parse(facts.slice(facts.indexOf('{'))).currentDocuments : []
}

function latestTarget(request: Wire) {
  return latestDocuments(request)[0]?.target
}

it('answers a directory question through read without expanding the author menu', async () => {
  const h = await desktop((_, i) => i === 0 ? read('.') : '工作区为空。')
  const unused = async (): Promise<never> => { throw Error('A directory read needs no preview') }
  enableDelivery(h, { htmlActions: { execute: unused, readResource: unused } })
  const run = await h.send('当前目录里有哪些文件？')
  expectAuthorTools(h.bodies)
  expect(parameters(h.bodies[0], 'tools.load')).toMatchObject({ required: ['names'], properties: { names: { minItems: 1 } } })
  expect(parameters(h.bodies[0], 'local.run')).toBeUndefined()
  expect(Buffer.byteLength(JSON.stringify(h.bodies[0].tools), 'utf8')).toBeLessThanOrEqual(15_000)
  expect(h.bodies[0].tools?.find(t => t.function.name === wire('tools.load'))?.function.description).toContain('run')
  expect(parameters(h.bodies[0], 'run')).toBeUndefined()
  expect(parameters(h.bodies[0], 'write')).toMatchObject({ properties: { offline: expect.any(Object) } })
  expect(run.tools).toMatchObject([
    { call: { name: 'file.list', input: { path: '.' } }, result: { kind: 'read', data: { entries: [] } } },
  ])
  expect(run.messages.at(-1)?.content).toBe('工作区为空。')
})

it('retains the author menu and adds only the named, authorized service definitions', async () => {
  const names = ['file.list', 'file.read', 'file.grep', 'file.write', 'file.patch', ...deliveryTools,
    'view.observe', 'view.check', 'ask_user', 'html.create', 'agent.explore']
  const h = await desktop((_, i) => [load(...names, 'run'), { name: 'file.list', input: {} }, '工作区为空。'][i])
  const unused = async (): Promise<never> => { throw Error('A directory read needs no preview') }
  enableDelivery(h, { htmlActions: { execute: unused, readResource: unused } })
  const run = await h.send('核对指定工具并列出目录。')
  expectAuthorTools(h.bodies.slice(0, 1))
  expect(parameters(h.bodies[1], 'run')).toMatchObject({ properties: { page: { type: 'string' }, input: { type: 'array' } } })
  expectOrdinaryRead(h.bodies[1])
  expect(parameters(h.bodies[1], 'html.create')).toMatchObject({ properties: { steps: { type: 'array' } } })
  expect(parameters(h.bodies[1], 'view.check')).toMatchObject({ properties: { steps: { type: 'array' } } })
  expect(parameters(h.bodies[1], 'file.write')).toMatchObject({ properties: {
    destination: { type: 'string' }, reuseDestination: { type: 'boolean' }, finish: { type: 'boolean' },
    note: { type: 'string' }, check: { type: 'object' },
  } })
  const added = new Set(names.map(wire))
  expect(h.bodies[1].tools?.filter(t => !added.has(t.function.name) && t.function.name !== wire('run'))).toEqual(h.bodies[0].tools)
  const extensions = h.bodies[1].tools?.filter(t => added.has(t.function.name))
  expectStaticTools([{ ...h.bodies[1], tools: extensions }], [...deliveryTools, 'view.observe', 'view.check'], undefined, 'expanded')
  expect(h.bodies[2].tools).toEqual(h.bodies[1].tools)
  expect(run.tools).toMatchObject([
    { call: { name: 'tools.load' }, result: { kind: 'read', data: { loaded: [...names, 'run'] } } },
    { call: { name: 'file.list' }, result: { kind: 'read', data: { entries: [] } } },
  ])
  expect(run.messages.at(-1)?.content).toBe('工作区为空。')
})

it('keeps the Luna prefix and resolves only the submitted observation after the preview owner releases its pixels', async () => {
  const png = await sharp({ create: { width: 120, height: 90, channels: 3, background: '#456789' } }).png({ compressionLevel: 0 }).toBuffer()
  const path = 'preview.html', requests: Wire[] = []
  let sourceId = '', captures = 0
  const h = await desktop((body, i) => {
    const request = body as unknown as Wire
    requests.push(request)
    if (i === 0) return nativeReply(i, [write(path, page, false), load('run')])
    if (i === 1 || i === 2) return nativeReply(i, [{ name: 'run', input: { page: path } }])
    if (i === 3) sourceId = JSON.parse(request.input.findLast(item => item.type === 'function_call_output')!.output!).data.fullObservationSource.sourceId
    if (i === 4) return nativeReply(i, [load('file.read')])
    if (i === 5) return nativeReply(i, [{ name: 'file.read', input: { source: 'history', sourceId, imageIndexes: [0] } }])
    if (i === 6) return nativeReply(i, [{ name: 'file.read', input: { source: 'history', sourceId: sourceId + '#/data/fullObservation/elements' } }])
    return nativeReply(i, '已核对。')
  }, 'gpt-6-luna')
  const readResource = vi.fn(async () => ({ mimeType: 'image/png', bytes: png }))
  enableDelivery(h, { htmlActions: {
    execute: async (_, { documentId, epoch, revision }, action) => {
      if ((action.input as { detail?: string }).detail === 'state') return {
        identity: { documentId, epoch, revision }, detail: 'state', readyState: 'complete', errors: [], elements: [],
      }
      const elements = [{ handle: 'current-' + ++captures, text: '最后一个控件' }]
      return { identity: { documentId, epoch, revision, loadId: 'preview', url: 'about:blank' },
        image: { resourceId: randomUUID(), width: 120, height: 90, mimeType: 'image/png', byteLength: png.length },
        generation: captures, title: '报名', source: 'isolated-html-preview', viewport: { width: 120, height: 90 },
        structure: [], diagnostics: [], elementsPage: { total: 1 }, elements, fullObservation: { elements } }
    }, readResource,
  } })
  await writeFile(join(h.workspace.rootPath, '报名说明.txt'), scheduleText)
  const first = await h.send('创建报名网页，查看两次。')
  expect(first.tools.map(t => [t.origin ?? 'model', t.call.name])).toEqual([
    ['model', 'file.write'], ['model', 'tools.load'], ['host', 'view.observe'], ['model', 'view.observe'], ['model', 'view.observe'],
  ])
  expect(first.tools[2].call.input).toMatchObject({ detail: 'state' })
  expect(sourceId).toBeTruthy()
  const images = (i: number) => JSON.stringify(requests[i].input).match(/"type":"input_image"/g)?.length
  expect(images(2)).toBe(1)
  expect(images(3)).toBe(1)
  expect(JSON.stringify(requests[3].input.slice(requests[2].input.length))).toContain('current-2')
  readResource.mockRejectedValue(new Error('Original capture released'))
  const { documentId, epoch, revision } = h.documents.registry.list()[0]!
  const pageInput = { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }] }
  const second = await h.send('复核上次原图和控件。', pageInput)
  expectAuthorTools(requests.slice(1, 4), ['run'])
  expectAuthorTools(requests.slice(4, 5))
  expectAuthorTools(requests.slice(5), ['file.read'])
  for (const [i, request] of requests.slice(1).entries())
    expect(request.input.slice(0, requests[i].input.length)).toEqual(requests[i].input)
  expect(second.tools[0].result).toMatchObject({ kind: 'read', data: { loaded: ['file.read'] } })
  expect(second.tools[1].result).toMatchObject({ kind: 'read', data: { imagesPrepared: 1 } })
  expect(readResource).toHaveBeenCalledTimes(2)
  expect(images(6)).toBe(2)
  const fresh = requests[6].input.slice(requests[5].input.length)
  expect(JSON.stringify(fresh)).toContain('data:image/png;base64,' + png.toString('base64'))
  expect(fresh.find(item => item.type === 'function_call_output')?.output).not.toContain('base64')
  expect(JSON.stringify(fresh).match(/最后一个控件/g) ?? []).toHaveLength(0)
  expect(second.tools[2].result).toMatchObject({ kind: 'read', data: { text: JSON.stringify([{ handle: 'current-2', text: '最后一个控件' }]) } })
  // A real capability disappearing is different from folding the catalog.
  const grant = h.documents.tools.ordinaryTools.bind(h.documents.tools)
  vi.spyOn(h.documents.tools, 'ordinaryTools').mockImplementation(options => grant(options).filter(tool => !tool.name.startsWith('view.')))
  await h.send('现在仅根据源码说明。', pageInput)
  expect(requests[8].tools.map(tool => tool.name)).not.toContain(wire('view.observe'))
  expect(requests[8].input.some(item => item.type === 'function_call')).toBe(false)
  expect(images(8)).toBeUndefined()
})

it('keeps the Luna prefix within each turn, carrying only the last automatic preview and explicit high detail', async () => {
  const [a, b, c] = await Promise.all(['#c13821', '#248644', '#385cba'].map(background =>
    sharp({ create: { width: 96, height: 72, channels: 3, background } }).png({ compressionLevel: 0 }).toBuffer()))
  const png = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64')
  const path = 'previews.html', requests: Wire[] = []
  const parts = (i: number) => requests[i].input.flatMap(item => item.content ?? [])
  const images = (i: number) => parts(i).filter(part => part.type === 'input_image')
  const originals: { source: 'history'; sourceId: string; imageIndexes: number[] }[] = []
  const h = await desktop((body, i) => {
    requests.push(body as unknown as Wire)
    if (i === 0) return nativeReply(i, [write(path, page, false), load('run')])
    if ([1, 2, 3].includes(i)) return nativeReply(i, [{ name: 'run', input: { page: path } }, ...(i === 3 ? [load('view.observe')] : [])])
    if (i === 6) return nativeReply(i, [load('view.observe', 'file.read')])
    if (i === 4 || i === 7) return nativeReply(i, [{ name: 'view.observe', input: { path, ...(i === 4 && { detail: 'high' }) } }])
    if (i === 8) return nativeReply(i, originals.slice(0, 2).map(input => ({ name: 'file.read', input })))
    return nativeReply(i, '已核对。')
  }, 'gpt-6-luna')
  const captures = [a, b, c, a, c], resources = new Map<string, Buffer>()
  let generation = 0
  enableDelivery(h, { htmlActions: {
    execute: async (_, identity, action) => {
      if ((action.input as { detail?: string }).detail === 'state')
        return { identity, detail: 'state', readyState: 'complete', errors: [], elements: [] }
      const resourceId = randomUUID(), bytes = captures[generation++]
      resources.set(resourceId, bytes)
      return { identity: { ...identity, loadId: 'preview', url: 'about:blank' },
        image: { resourceId, width: 96, height: 72, mimeType: 'image/png', byteLength: bytes.length },
        generation, title: '报名', source: 'isolated-html-preview', viewport: { width: 96, height: 72 },
        structure: [], diagnostics: [], elements: [{ handle: 'current-' + generation, text: '报名' }] }
    },
    readResource: async (_, id) => ({ mimeType: 'image/png', bytes: resources.get(id)! }),
  } })
  await writeFile(join(h.workspace.rootPath, '报名说明.txt'), scheduleText)
  await h.send('创建报名页，依次查看三个画面，再看第一张的高清细节。')
  expect(requests).toHaveLength(6)
  for (const part of parts(5)) if (part.text?.includes('"originalRead"'))
    originals.push(JSON.parse(part.text.slice(part.text.indexOf('{'))).originalRead)
  expect(originals).toHaveLength(3)
  const before = images(5)
  expect(before.map(image => image.detail)).toEqual(['auto', 'auto', 'auto', 'high'])
  expect(before[3].image_url).toBe(png(a))
  resources.clear()
  const { documentId, epoch, revision } = h.documents.registry.list()[0]!
  await h.send('再看第三个画面，调取前两个画面的原图。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(requests).toHaveLength(10)
  for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(requests[i].input.slice(0, requests[i - 1].input.length)).toEqual(requests[i - 1].input)
  expect(images(6).map(image => image.detail)).toEqual(['auto', 'auto', 'auto', 'high'])
  expect(images(6)).toEqual(before)
  expect(images(7)).toEqual(images(6))
  expect(images(8)).toEqual(images(7))
  expect(JSON.stringify(requests[8].input.slice(requests[7].input.length))).toContain('current-5')
  expect(images(9).slice(before.length).map(image => image.image_url)).toEqual([png(a), png(b)])
})

it('keeps an ordinary conversation prefix only within the same authority', async () => {
  const packets: Wire[] = []
  const h = await desktop((body, i) => {
    packets.push(body as unknown as Wire)
    return nativeReply(i, '讨论结果' + i)
  }, 'gpt-6.3-astra')
  await h.send('先讨论配色。')
  await h.send('先讨论配色。')
  expect(JSON.stringify(packets[0])).toContain('本轮开始时工作区为空')
  expect(packets[1].input.slice(0, packets[0].input.length)).toEqual(packets[0].input)
  expect(packets[1].input.some(item => item.role === 'developer' && JSON.stringify(item).includes('本次授权'))).toBe(true)
  await h.send('仍然只讨论。', { permission: 'read-only' })
  expect(packets[2].input.some(item => item.role === 'developer' && JSON.stringify(item).includes('本次授权'))).toBe(false)
  expectAuthorTools(packets.slice(0, 2))
  expectStaticTools(packets.slice(2), [], 'empty')
})

it('continues an automatically received file from the last disk patch without a second read', async () => {
  const path = 'voyage.html'
  const source = '<!doctype html><title>地图</title>\n' + '<!--海域-->\n'.repeat(2800) + '<body>甲板</body>'
  const packets: Wire[] = []
  const h = await desktop((body, i) => {
    packets.push(body as unknown as Wire)
    if (i === 0) return nativeReply(i, [write(path, source, false)])
    if (i === 1) return nativeReply(i, [patch(path, '甲板', '左舷')])
    return nativeReply(i, '完成。')
  }, 'gpt-6.3-astra')
  await h.send('制作海图。')
  const { documentId, epoch, revision } = h.documents.registry.list()[0]
  const changed = source.replace('甲板', '左舷').replace('地图', '宝岛')
  expect(await h.documents.internalAPI.dispatch({ actor: 'human', operationId: randomUUID(), documentId, epoch,
    baseRevision: revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })).toMatchObject({ status: 'applied' })
  await h.send('查看更名后的内容。', { documents: [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }] })
  const before = packets[2], after = packets[3]
  expectAuthorTools(packets.slice(0, 3))
  expectStaticTools([after])
  expect(after.input.slice(0, before.input.length)).toEqual(before.input)
  const fresh = JSON.stringify(after.input.slice(before.input.length))
  expect(fresh).toContain('变动处的当前片段')
  expect(fresh).toContain('宝岛')
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(source.replace('甲板', '左舷'))
})

it('carries only changed linked scripts into a warm request and rejects a subsequent disk race', async () => {
  const script = 'step.js', source = page.replace('</body>', '<script src="step.js"></script></body>')
  const packets: Wire[] = []
  const h = await desktop(async (body, i) => {
    packets.push(body as unknown as Wire)
    if (i === 2) {
      await writeFile(file, 'const seats = 21')
      return nativeReply(i, [{ name: 'file.write', input: { path: script, mode: 'replace', content: 'const seats = 18' } }])
    }
    return nativeReply(i, '已查看。')
  }, 'gpt-6-luna')
  const file = join(h.workspace.rootPath, script), entry = join(h.workspace.rootPath, 'show.html')
  await writeFile(file, 'const seats = 13')
  await writeFile(entry, source)
  const { documentId, epoch, revision } = await h.documents.internalAPI.open(entry)
  const inspect = (status: 'completed' | 'partial') => h.send('请检查当前网页的名额。', { documents: [
    { documentId, epoch, revision, writable: [{ kind: 'document' }] },
  ] }, status)
  await inspect('completed')
  await inspect('completed')
  await writeFile(file, 'const seats = 17')
  const run = await inspect('partial')
  expect(JSON.stringify(packets[0].input)).toContain('const seats = 13')
  expect(packets[1].input.slice(0, packets[0].input.length)).toEqual(packets[0].input)
  expect(JSON.stringify(packets[1].input.slice(packets[0].input.length))).not.toContain('const seats')
  expect(JSON.stringify(packets[2].input.slice(packets[1].input.length))).toContain('const seats = 17')
  expect(run.tools[0].result).toMatchObject({ kind: 'error', message: expect.stringContaining('已改变') })
  expect(await readFile(file, 'utf8')).toBe('const seats = 21')
})

it.each(['immediate', 'after chat', 'after 413'])('keeps a small page out of a warm edit and merges a stale rewrite over the unsaved byline (%s)', async mode => {
  const path = 'show.html', title = '<h1>Morning</h1>', next = '<h1>Evening</h1>'
  const source = '<!doctype html>\n<body>\n' + title + '\n<!--' + 'do not resend '.repeat(mode === 'after 413' ? 1900 : 180) + '-->\n<p>Old</p>\n</body>'
  const packets: Wire[] = []
  const h = await desktop((body, i) => {
    packets.push(body as unknown as Wire)
    if (!i) return nativeReply(i, [write(path, source)])
    if (i === 2 && mode === 'after 413') return new Response(null, { status: 413 })
    const prepareWrite = mode === 'immediate' ? 2 : 3
    if (i === prepareWrite) return nativeReply(i, [loadWrite])
    if (i === prepareWrite + 1) return nativeReply(i, [{ name: 'file.write', input: { path, mode: 'replace', content: source.replace(title, next) } }])
    return nativeReply(i, '完成。')
  }, 'gpt-6-luna')
  enableDelivery(h)
  await h.send('写一份展览网页。')
  const { documentId, epoch, revision } = h.documents.registry.list()[0]
  const human = source.replace('Old', 'By hand')
  await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  if (mode === 'after chat') await h.send('先说明一下早场。', { documents: [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }] })
  const edited = await h.send('改为晚场，保留署名。', { documents: [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }] })
  expect(edited.tools).toMatchObject([
    { call: loadWrite, result: { kind: 'read', data: { loaded: ['file.write'] } } },
    { call: { name: 'file.write', input: { mode: 'replace' } }, result: { kind: 'read', data: { status: 'applied', saved: false } } },
  ])
  const fresh = JSON.stringify(packets[2].input.slice(packets[1].input.length))
  expect(fresh).toContain('By hand')
  expect(fresh).not.toMatch(/创作源码目录/)
  if (mode !== 'after 413') expect(fresh).not.toContain('do not resend')
  else {
    expect(packets).toHaveLength(6)
    expect(JSON.stringify(packets[3].input)).toContain('创作源码目录')
    expect(packets[4].input.filter(item => item.type === 'function_call_output')).toHaveLength(1)
    expect(packets[5].input.filter(item => item.type === 'function_call_output')).toHaveLength(2)
    expectAuthorTools(packets.slice(0, 2))
    expectAuthorTools(packets.slice(2, 4))
    expectAuthorTools(packets.slice(4), ['file.write'])
  }
  expect(h.documents.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: human.replace(title, next) } })
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(source)
})

it.each(['gpt-6.3-astra', 'gpt-6-luna'])('reuses the accepted native prefix across creation and two page edits without inheriting write authority on %s', async model => {
  let inFlightEdit: () => Promise<void>
  const path = 'meeting.html', filenameLabel = '人工作者东坡'
  const source = '<!doctype html><title>初稿</title><body><div id="place">南厅</div>\n<script>'
    + '/* keep the artwork */\n'.repeat(1500) + 'function seats(){return 13}\n</script></body>'
  const editNames = ['file.patch', 'file.save']
  const packets: Wire[] = []
  const h = await desktop(async (body, i) => {
    const request = body as unknown as Wire
    packets.push(request)
    if (i === 8) await inFlightEdit()
    if (i === 13) return new Response(null, { status: 413 })
    if (i === 0) return nativeReply(i, [write(path, source, false), load('run')])
    if (i === 5 || i === 9) return nativeReply(i, [load(...editNames)])
    const call: Record<number, Call> = {
      1: { name: 'run', input: { argv: [process.execPath, '--version'] } },
      2: patch(path, '南厅', '北厅'),
      3: { name: 'read', input: { from: path, find: ['北厅'] } },
      6: { name: 'file.patch', input: { path, oldText: 'return 13', newText: 'return 17' } },
      10: { name: 'file.patch', input: { path, oldText: 'return 17', newText: 'return 21' } },
    }
    if ([7, 11].includes(i)) return nativeReply(i, [{ name: 'file.save', input: { target: latestTarget(request) } }])
    return nativeReply(i, call[i] ? [call[i]] : '已完成本轮。')
  }, model)
  // The host still prepares and approves the operation. No process is launched.
  const unavailable = async (): Promise<never> => { throw new Error('Unexpected delegation') }
  const authorizeLocal = vi.fn(() => {})
  const startLocal = vi.fn(async ({ runId, jobId }: { runId: string; jobId: string }) => ({
    runId, jobId, status: 'running', terminal: false, stopped: false, executionKind: 'local', artifacts: [],
  }))
  const jobResult = async ({ runId, kind, jobId }: HostJobRef) => {
    // Lookup before approval must find no existing job.
    const started = startLocal.mock.calls[0]?.[0]
    if (started?.runId !== runId || started.jobId !== jobId || kind !== 'delegation')
      throw Object.assign(new Error('Job not found'), { code: 'unknown-job' })
    return { kind, jobId, status: 'ready', terminal: true, snapshot: {
      runId, jobId, executionKind: 'local', status: 'ready', terminal: true, exitCode: 0, summary: process.version, artifacts: [],
    } }
  }
  enableDelivery(h, { delegation: {
    availability: () => ({ ready: true, reason: 'offline fixture' }),
    prepareLocal: async ({ intent }) => ({ executable: intent.command, args: intent.args ?? [], cwd: h.root,
      stdinByteLength: 0, sources: [], outputs: [] }),
    authorizeLocal, startLocal, startManaged: unavailable, readArtifact: unavailable,
    cancel: unavailable, cancelRun: async () => {},
  }, jobs: {
    status: jobResult, wait: jobResult, logs: unavailable, cancel: unavailable,
  } })
  await h.service.operate({ type: 'timeline', conversationId: h.conversationId, consumerId: 'live' },
    { id: 'view', isCurrent: () => true })
  const pending = h.send('建会议页，检查本机 Node 版本，改用北厅。')
  const card = await approvalFor(h.service, h.conversationId, 'local.run')
  expect(card.data.approval).toMatchObject({ kind: 'local-command', reason: 'ask' })
  expect(startLocal).not.toHaveBeenCalled()
  await h.service.operate({ type: 'approve', runId: card.runId!, callId: card.itemId, decision: 'allow' })
  const created = await pending
  expect(authorizeLocal).toHaveBeenCalledOnce()
  expect(startLocal).toHaveBeenCalledOnce()
  expect(startLocal).toHaveBeenCalledWith(expect.objectContaining({ intent: expect.objectContaining({
    command: process.execPath, args: ['--version'],
  }) }))
  expect(created.tools.map(t => t.call.name)).toEqual(['file.write', 'tools.load', 'local.run', 'file.read', 'file.patch', 'file.save', 'file.grep'])
  expect(created.tools[5]).toMatchObject({ origin: 'host', result: { kind: 'read', data: { status: 'saved' } } })
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(source.replace('南厅', '北厅'))
  expect(created.tools[6].result?.kind).toBe('read')
  expect(JSON.stringify(created.tools[6].result)).toContain('北厅')
  expect(created.tools[2].result).toMatchObject({ kind: 'read', data: { terminal: false, status: 'running' } })
  expect(created.tools[3]).toMatchObject({
    origin: 'host', requestId: created.tools[2].requestId,
    call: { input: { source: 'jobs', job: startLocal.mock.calls[0][0].jobId, waitMs: expect.any(Number) } },
    result: { kind: 'read', data: { terminal: true, status: 'ready', snapshot: { exitCode: 0, summary: process.version } } },
  })
  const { documentId, epoch } = h.documents.registry.list()[0]
  const session = h.documents.registry.get(documentId)
  const continueEditing = () => h.send('名额追加四人，保留署名并保存。', { documents: [
    { documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] },
  ] })
  const after = source.replace('南厅', '北厅').replace('return 13', 'return 17').replace('初稿', filenameLabel)
  inFlightEdit = async () => {
    expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: after } } })).toMatchObject({ status: 'applied' })
  }
  const one = await continueEditing()
  const file = join(h.workspace.rootPath, path)
  expect(session.read()).toMatchObject({ dirty: true, model: { source: after } })
  expect(await readFile(file, 'utf8')).toBe(after.replace(filenameLabel, '初稿'))
  const two = await continueEditing()
  const finalSource = after.replace('return 17', 'return 21')
  expect(await readFile(file, 'utf8')).toBe(finalSource)
  expect(packets).toHaveLength(13)
  const afterLocal = JSON.stringify(packets[2].input.slice(packets[1].input.length))
  expect(afterLocal).toContain('ready')
  expect(afterLocal).toContain(process.version)
  expect(afterLocal).not.toContain('keep the artwork')
  if (model === 'gpt-6-luna') {
    expect(packets[0]).toMatchObject({ model, service_tier: 'priority', instructions: expect.any(String) })
    expect(packets.every(packet => packet.instructions === packets[0].instructions)).toBe(true)
  }
  for (const [i, request] of packets.slice(1).entries()) {
    expect(request.prompt_cache_key).toBe(packets[0].prompt_cache_key)
    expect(JSON.stringify(request.input.slice(0, packets[i].input.length)) === JSON.stringify(packets[i].input), 'prefix ' + (i + 1)).toBe(true)
  }
  const fresh = JSON.stringify(packets[9].input.slice(packets[8].input.length))
  expect(fresh).toContain('变动处的当前片段')
  expect(fresh).toContain(filenameLabel)
  expect(two.initialPayload!.userMessageIndex).toBeGreaterThan(one.initialPayload!.userMessageIndex!)
  expect(two.initialPayload!.automaticContext.some(message => message.provenance.kind === 'history'
    && message.provenance.id.startsWith('run:' + created.runId + ':'))).toBe(true)
  expect(two.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'file.patch', 'file.save'])
  // A short excerpt near the new title can contain adjacent source. Neither
  // prior tool calls nor the whole previous page should enter the new journal.
  expect(two.messages.some(m => m.role === 'assistant' && JSON.stringify(m).includes('keep the artwork'))).toBe(false)
  expect((JSON.stringify(two.messages).match(/keep the artwork/g) ?? []).length).toBeLessThan(15)
  const fallback = await h.send('解释最新名额。', { documents: [
    { documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] },
  ] })
  expect(packets[13].input.some(item => item.type === 'function_call')).toBe(true)
  expect(packets[14].input.some(item => item.type === 'function_call')).toBe(false)
  expect(JSON.stringify(packets[14].input)).toContain('seats@')
  expect(JSON.stringify(packets[14].input)).toContain(filenameLabel)
  expect(fallback.tools).toHaveLength(0)
  await h.send('只看当前内容。', { permission: 'read-only', documents: [
    { documentId, epoch, revision: session.read().revision, writable: [] },
  ] })
  expectAuthorTools(packets.slice(0, 1))
  expectAuthorTools(packets.slice(1, 5), ['run'])
  for (const i of [5, 9]) {
    expectAuthorTools(packets.slice(i, i + 1))
    expectAuthorTools(packets.slice(i + 1, i + 4), editNames)
  }
  expectAuthorTools(packets.slice(13, 15))
  expectStaticTools(packets.slice(15), [...deliveryTools, 'local.run'])
  expect(packets[15].input.some(item => item.type === 'function_call')).toBe(false)
  await h.service.releaseTimelineClient('view')
  expect(await h.documents.registry.close(documentId)).toBe(true)
  expect(await h.documents.internalAPI.open(file)).toMatchObject({ dirty: false, model: { source: finalSource } })
})

it('locates the second page edit from a live read after an unsaved byline shifts both matching ranges', async () => {
  const paths = ['east.html', 'west.html']
  const source = '<!doctype html><body><h1>开放日</h1><p>上午 9 席</p><p>下午 9 席</p></body>'
  const packets: Wire[] = []
  const h = await desktop((body, i) => {
    const request = body as unknown as Wire
    packets.push(request)
    if (!i) return nativeReply(i, paths.map(path => write(path, source)))
    const path = paths[i < 6 ? 0 : 1]
    if (i === 2 || i === 6) return nativeReply(i, [readFileCall(path)])
    if (i === 3 || i === 7) {
      const receipt = request.input.findLast(item => item.type === 'function_call_output')
      const { text, offset, version } = JSON.parse(receipt!.output!).data
      // The user identifies the session. Only the model-visible read provides the range and version.
      const match = (i === 3 ? /(?<=上午 )\d+ 席/ : /(?<=下午 )\d+ 席/).exec(text)
      if (!match) throw new Error('Session missing from file.read')
      const from = offset + match.index
      return nativeReply(i, [{ name: 'file.patch', input: { path, expectedVersion: version,
        oldText: match[0], newText: i === 3 ? '8 席' : '6 席', range: { from, to: from + match[0].length } } }])
    }
    if (i === 4 || i === 8) return nativeReply(i, [{ name: 'file.save', input: { target: latestTarget(request) } }])
    return nativeReply(i, '本轮完成。')
  }, 'gpt-6-luna')
  enableDelivery(h)
  await h.send('分别创建 east.html 和 west.html，两页上午与下午各 9 席。')
  const [east, west] = paths.map(path => join(h.workspace.rootPath, path))
  const opened = [await h.documents.open(east), await h.documents.open(west)]
  const bound = () => opened.map(doc => {
    const { documentId, epoch, revision } = h.documents.registry.get(doc.documentId).read()
    return { documentId, epoch, revision, writable: [{ kind: 'document' as const }] }
  })
  await h.send('只将 east.html 上午改为 8 席并保存。', { documents: bound() })
  const first = source.replace('上午 9 席', '上午 8 席')
  expect(await readFile(east, 'utf8')).toBe(first)
  const { documentId, epoch, revision } = opened[1]
  const session = h.documents.registry.get(documentId)
  const human = source.replace('开放日', '西区开放日 · 编排 林澜')
  await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect(session.read()).toMatchObject({ dirty: true, revision: revision + 1, model: { source: human } })
  expect(await readFile(west, 'utf8')).toBe(source)
  const run = await h.send('只将 west.html 下午改为 6 席，保留我改的署名并保存。', { documents: bound() })
  expect(packets).toHaveLength(10)
  // Only the creation turn can refer to its own writes for delivery. Later
  // turns grant both pages together and therefore have no unique target.
  expectAuthorTools(packets.slice(0, 2))
  expectStaticTools(packets.slice(2), deliveryTools)
  expect(latestDocuments(packets[6])).toMatchObject([
    { documentId: opened[0].documentId, path: east, dirty: false },
    { documentId, path: west, dirty: true, epoch, revision: revision + 1 },
  ])
  const read = packets[7].input.findLast(item => item.type === 'function_call_output')
  const { data } = JSON.parse(read!.output!)
  expect(data).toMatchObject({ text: human, dirty: true, version: `document:${documentId}:${epoch}:${revision + 1}` })
  const from = human.lastIndexOf('9 席')
  expect(run.tools).toMatchObject([
    { call: readFileCall('west.html') },
    { call: { name: 'file.patch', input: { expectedVersion: data.version, range: { from, to: from + 3 } } } },
    { call: { name: 'file.save' }, result: { kind: 'read', data: { status: 'saved' } } },
  ])
  const final = human.replace('下午 9 席', '下午 6 席')
  expect(session.read()).toMatchObject({ dirty: false, model: { source: final } })
  expect(await readFile(west, 'utf8')).toBe(final)
  expect(h.documents.registry.get(opened[0].documentId).read()).toMatchObject({ dirty: false, model: { source: first } })
  expect(await readFile(east, 'utf8')).toBe(first)
})

it('settles an indexed Responses turn without promoting the cached entry to a rewrite basis', async () => {
  const path = 'garden.html', source = '<h1>园艺社</h1><script>' + '/* hidden */'.repeat(2200) + '</script>'
  const packets: Wire[] = []
  const h = await desktop((body, i) => {
    packets.push(body as unknown as Wire)
    return nativeReply(i, i === 1 ? [{ name: 'file.write', input: { path, mode: 'replace', content: '<p>缺少脚本</p>' } }] : '已查看。')
  }, 'gpt-6-luna')
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, source)
  const { documentId, epoch, revision } = await h.documents.open(file)
  const documents = [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }]
  await h.send('查看网页。', { documents })
  const run = await h.send('修改网页。', { documents }, 'partial')
  expect(JSON.stringify(packets[0].input)).toContain('创作源码目录')
  expect(packets[1].input.slice(0, packets[0].input.length)).toEqual(packets[0].input)
  expect(JSON.stringify(packets[1].input)).not.toContain('hidden')
  expect(run.tools[0].result).toMatchObject({ kind: 'error', message: expect.stringContaining('file.read') })
  expect(h.documents.registry.get(documentId).read()).toMatchObject({ dirty: false, model: { source } })
  expect(await readFile(file, 'utf8')).toBe(source)
})

it('preserves a saved human title through indexed Responses reads, two patches and a save', async () => {
  const path = 'garden.html'
  const blocks = ['function startTime(){return "08:00"}', 'function endTime(){return "17:00"}']
  const changes = [blocks[0].replace('08', '10'), blocks[1].replace('17', '19')]
  const original = '<!doctype html><title>园艺社手改</title><body><script>' + '/* distant source */\n'.repeat(1700)
    + blocks.join('\n') + '\n</script></body>'
  const edits = ['file.read', 'file.patch', 'file.save']
  const requests: Wire[] = []
  const h = await desktop((body, i) => {
    if (!i) return nativeReply(i, '收到。')
    const request = body as unknown as Wire
    requests.push(request)
    if (i === 1) return nativeReply(i, [load(...edits)])
    if (i === 2) {
      const text = request.input.flatMap(item => item.content?.map(p => p.text) ?? []).join('\n')
      return nativeReply(i, ['startTime', 'endTime'].map((name, j) => ({ name: 'file.read',
        input: { path, offset: Number(text.match(new RegExp(name + '@(\\d+)'))?.[1]), limit: blocks[j].length } })))
    }
    if (i === 3) return nativeReply(i, blocks.map((oldText, j) => ({ name: 'file.patch', input: { path, oldText, newText: changes[j] } })))
    if (i === 4) return nativeReply(i, [{ name: 'file.save', input: { target: latestTarget(request) } }])
    return nativeReply(i, '已保存新时间。')
  }, 'gpt-6.3-astra')
  enableDelivery(h)
  await h.send('收到请回复。')
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  const { documentId, epoch, revision } = await h.documents.open(filename)
  const run = await h.send('保留标题，调整两处时间并保存。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expectAuthorTools(requests.slice(0, 1))
  expectAuthorTools(requests.slice(1), edits)
  expect(run.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'file.read', 'file.read', 'file.patch', 'file.patch', 'file.save'])
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
  expect(await readFile(filename, 'utf8')).toBe(original.replace(blocks[0], changes[0]).replace(blocks[1], changes[1]))
  expect(requests).toHaveLength(5)
  const first = JSON.stringify(requests[0].input)
  expect(first).toContain('园艺社手改')
  expect(first.includes('distant source')).toBe(false)
  for (const [i, block] of blocks.entries()) expect(run.tools[i + 1].result).toMatchObject({ kind: 'read', data: { text: block } })
  for (const [i, request] of requests.slice(1).entries()) {
    expect(request.prompt_cache_key).toBe(requests[0].prompt_cache_key)
    expect(request.input.slice(0, requests[i].input.length)).toEqual(requests[i].input)
  }
  const delta = JSON.stringify(requests[3].input.slice(requests[2].input.length))
  expect(delta.match(/10:00|19:00/g)).toHaveLength(2)
  expect(delta).not.toContain('documentResult')
  expect(latestTarget(requests[3])).toBeTruthy()
})

it('keeps a native Responses prefix through observing the newly written page, editing and saving in the ordinary desktop path', async () => {
  const path = 'open-day.html', updated = page.replace('9 席', '8 席')
  const requests: Wire[] = []
  const h = await desktop((body, i) => {
    const request = body as unknown as Wire
    requests.push(request)
    if (!i) return nativeReply(i, [write(path, page, false), load('run')])
    const call = [
      { name: 'run', input: { page: path, detail: 'state' } },
      patch(path, '9 席', '8 席'),
    ][i - 1]
    return nativeReply(i, call ? [call] : '已保存 8 席。')
  }, 'gpt-6.3-astra')
  const observed: string[] = []
  enableDelivery(h, { htmlActions: {
    execute: async (_, { documentId, epoch, revision }, action) => {
      expect(action.name).toBe('html.observe')
      const snapshot = h.documents.registry.get(documentId).read()
      expect(snapshot.binding).toMatchObject({ kind: 'file', path: join(h.workspace.rootPath, path) })
      if (snapshot.model.kind === 'text') observed.push(snapshot.model.source)
      return { identity: { documentId, epoch, revision }, detail: 'state', readyState: 'complete', errors: [],
        elements: [{ role: 'button', label: observed.at(-1) === updated ? '报名 8 席' : '报名 9 席', handle: 'sign-up' }] }
    },
    readResource: async () => { throw new Error('State only') },
  } })
  const run = await h.send('新建开放日网页，查看后把名额从 9 席改为 8 席并保存。')
  expect(observed).toEqual([page, page, updated])
  expect(JSON.stringify(requests[2].input.slice(requests[1].input.length))).toContain('报名 9 席')
  expect(run.tools.map(t => [t.origin ?? 'model', t.call.name])).toEqual([
    ['model', 'file.write'], ['model', 'tools.load'], ['host', 'view.observe'], ['model', 'view.observe'],
    ['model', 'file.patch'], ['host', 'file.save'], ['host', 'view.observe'],
  ])
  expect(run.tools.at(-2)?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(updated)
  expect(requests).toHaveLength(4)
  expect(requests[0].prompt_cache_key).toBeTruthy()
  expect(requests[0].input[0].role).toBe('developer')
  expectAuthorTools(requests.slice(0, 1))
  expectAuthorTools(requests.slice(1), ['run'])
  expect(requests[2].tools.find(tool => tool.name === wire('write'))).toMatchObject({ parameters: { properties: {
    offline: expect.any(Object), finish: { type: 'boolean' }, note: { type: 'string' },
  } } })
  for (const [i, request] of requests.slice(1).entries()) {
    expect(request.prompt_cache_key).toBe(requests[0].prompt_cache_key)
    expect(request.input.slice(0, requests[i].input.length)).toEqual(requests[i].input)
  }
})

it.each([false, true])('continues a partial read through a disk edit and a saved editor revision, later human edit %s', async human => {
  const path = 'ferry.html'
  const original = '<!doctype html><title>开航</title><p>渡口</p><i>上船</i>' + '<!-- 岛屿 -->'.repeat(920)
  const h = await desktop(async (_, i) => {
    if (!i) return read(path, [0, 52])
    if (i === 1) return patch(path, '开航', '首班')
    if (i === 2) {
      await h.documents.internalAPI.open(file)
      return patch(path, '渡口', '东岸')
    }
    if (i === 3) {
      const { documentId, epoch, revision } = h.documents.registry.list()[0]
      await h.documents.internalAPI.save(documentId)
      if (human) {
        await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: saved.replace('上船', '等候') + '<aside>上船</aside>' } } })
        await h.documents.internalAPI.save(documentId)
      }
      return read(path, [0, 12])
    }
    if (i === 4) return patch(path, '上船', '登船')
    return '请查看当前稿。'
  })
  const file = join(h.workspace.rootPath, path)
  const saved = original.replace('开航', '首班').replace('渡口', '东岸')
  await writeFile(file, original)
  const run = await h.send('改渡船的三处标题。')
  expect(run.tools.filter(t => t.call.name === 'file.patch').map(t => t.result?.kind)).toEqual(['read', 'read', human ? 'error' : 'read'])
  expect(h.documents.registry.list()[0].model).toMatchObject({
    source: human ? saved.replace('上船', '等候') + '<aside>上船</aside>' : saved.replace('上船', '登船'),
  })
})

it.each(['own', 'human', 'reopened', 'external'])('continues a path patch after saving the opened page only across its own changes (%s)', async scenario => {
  const path = 'lesson/index.html', saved = page.replace('9 席', '8 席')
  const changed = saved.replace('开放日', '家庭日')
  const reopened = scenario === 'reopened' || scenario === 'external'
  const human = scenario === 'human' || scenario === 'external'
  const h = await desktop(async (_, i): Promise<Reply> => {
    if (!i) return write(path, page, false)
    if (i === 1) return patch(path, '9 席', '8 席')
    if (i === 2) {
      const [{ documentId, epoch, revision }] = h.documents.registry.list()
      if (reopened) {
        await h.documents.internalAPI.save(documentId, join(h.workspace.rootPath, 'author.html'))
        if (human) await writeFile(join(h.workspace.rootPath, path), changed)
        await h.documents.internalAPI.open(join(h.workspace.rootPath, path))
      } else if (human) {
        await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
        await h.documents.internalAPI.save(documentId)
      }
      return patch(path, '8 席', '7 席')
    }
    return human ? '请核对当前稿。' : '已保存。'
  })
  enableDelivery(h)
  await h.service.operate({ type: 'timeline', conversationId: h.conversationId, consumerId: 'live' }, { id: 'view', isCurrent: () => true })
  const run = await h.send('新建 lesson/index.html，改为 8 席并保存，再改为 7 席并保存。')
  await h.service.releaseTimelineClient('view')
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'applied', saved: false } })
  expect(run.tools[2]).toMatchObject({ origin: 'host', call: { name: 'file.save' }, result: { kind: 'read', data: { status: 'saved' } } })
  expect(run.tools[3].result).toMatchObject(human
    ? { kind: 'error', message: '原文件在读取后已改变，请重新读取当前稿。' }
    : { kind: 'read', data: { status: 'applied', saved: false } })
  expect(run.tools.filter(t => t.call.name === 'file.save').map(t => t.origin)).toEqual(human ? ['host'] : ['host', 'host'])
  expect(await readFile(join(h.workspace.rootPath, path), 'utf8')).toBe(human ? changed : saved.replace('8 席', '7 席'))
  if (reopened) expect(await readFile(join(h.workspace.rootPath, 'author.html'), 'utf8')).toBe(saved)
})

it.each(['one', 'several', 'external', 'between'])('continues a written disk patch after opening the same file (%s)', async scenario => {
  const path = 'sample.html', content = '<!doctype html><html><body><p>Draft</p><i>Blue</i></body></html>'
  const extra = scenario === 'several' || scenario === 'between'
  const reject = scenario === 'external' || scenario === 'between'
  const first = content.replace('Draft', 'First')
  const replies: Reply[] = [write(path, content, false), patch(path, 'Draft', 'First'),
    ...(extra ? [patch(path, 'First', 'Second')] : []), patch(path, 'Blue', 'Green')]
  const h = await desktop(async (_, i) => {
    if (reject && i === 2) await writeFile(disk, first.replace('<body>', '<body>Human'))
    // Opening in the workbench must neither invalidate our own disk patch nor
    // turn a previously unseen external change into an author's read.
    if (i === replies.length - 1) await h.documents.internalAPI.open(disk)
    return replies[i] ?? '请查看当前稿。'
  })
  const disk = join(h.workspace.rootPath, path)
  const run = await h.send('先写入 sample.html，修订标题，再在打开的当前稿把 Blue 改为 Green。')
  const saved = (reject ? first.replace('<body>', '<body>Human') : first).replace('First', extra ? 'Second' : 'First')
  expect(run.tools[1]?.result).toMatchObject({ kind: 'read', data: { status: 'written' } })
  expect(run.tools.at(-1)?.result).toMatchObject(reject
    ? { kind: 'error', code: 'file-tool-failed', message: '原文件在读取后已改变，请重新读取当前稿。' }
    : { kind: 'read', data: { status: 'applied', saved: false } })
  expect(h.documents.registry.list()).toMatchObject([{ dirty: !reject, undoDepth: reject ? 0 : 1,
    model: { source: reject ? saved : saved.replace('Blue', 'Green') } }])
  expect(await readFile(disk, 'utf8')).toBe(saved)
  expect(h.bodies).toHaveLength(replies.length + 1)
})

it.each(['full', 'partial'])('bounds changed text to a live file first acquired by file.read (%s)', async mode => {
  const path = '场次.csv', original = '场次,时间\n二场,16:00\n三场,17:30'
  const first = read(path, mode === 'full' ? undefined : [0, original.indexOf('三场')])
  const h = await desktop((_, i) => [first, patch(path, '二场,16:00', '二场,16:10'), '二场延后十分钟。'][i])
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, original)
  await h.documents.internalAPI.open(file)
  await h.send('把场次.csv 的二场改到 16:10。')
  const messages = h.bodies[2].messages, update = String(messages.at(-1)!.content)
  expect(messages.slice(0, h.bodies[1].messages.length)).toEqual(h.bodies[1].messages)
  const current = JSON.parse(update.slice(update.indexOf('{'))).currentDocuments[0]
  expect(current).toMatchObject({ revision: 1, dirty: true })
  if (mode === 'full') expect(current.currentSource).toContain(original.replace('16:00', '16:10'))
  else expect(JSON.stringify(messages)).not.toContain('三场,17:30')
  expect(await readFile(file, 'utf8')).toBe(original)
})

it.each(['different field', 'competing new occurrence', 'same field', 'read again', 'read disk', 'successive'])(
  'keeps an opened patch on its original field across a human edit (%s)', async scenario => {
    const path = '分场.txt'
    const original = '东门集合 16 时。\n西门集合 14 时。'
    const conflict = scenario === 'same field' || scenario === 'read disk'
    const live = scenario === 'different field' || scenario === 'successive' ? '明日\n' + original
      : scenario === 'read again' ? original.replace('16', '17')
      : (conflict ? original.replace('16', '17') : original).replace('14', '16')
    const h = await desktop(async (_, i) => {
      if (!i) return read(path)
      if (i === 1) {
        if (scenario === 'read disk') await h.documents.internalAPI.open(disk)
        const [{ documentId, epoch, revision }] = h.documents.registry.list()
        await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: live } } })
        if (scenario === 'read again') return read(path)
      }
      if (i === (scenario === 'read again' ? 2 : 1)) return patch(path, scenario === 'read again' ? '17 时' : '16 时', '18 时')
      if (i === 2 && scenario === 'successive') return patch(path, '18 时', '18 时整')
      return conflict ? '没有改动。' : '东门改到了 18 时。'
    })
    const disk = join(h.workspace.rootPath, path)
    await writeFile(disk, original)
    if (scenario !== 'read disk') await h.documents.internalAPI.open(disk)
    const run = await h.send('把分场.txt 的东门集合时间调到 18 时。', {}, conflict ? 'partial' : 'completed')
    const [doc] = h.documents.registry.list()
    const next = scenario === 'successive' ? '东门集合 18 时整' : '东门集合 18 时'
    if (scenario === 'successive') {
      const messages = h.bodies.at(-1)!.messages
      const previous = h.bodies.at(-2)!.messages
      expect(messages.slice(0, previous.length)).toEqual(previous)
      const update = String(messages.at(-1)!.content)
      expect(JSON.parse(update.slice(update.indexOf('{'))).currentDocuments[0].currentSource).toContain(live.replace('16 时', '18 时整'))
    }
    expect(doc.model).toMatchObject({ source: conflict ? live : live.replace(/东门集合 .. 时/, next) })
    expect(doc.undoDepth).toBe(conflict ? 1 : 2)
    expect(run.tools.at(-1)?.result?.kind).toBe(conflict ? 'error' : 'read')
    expect(await readFile(disk, 'utf8')).toBe(original)
  })

it('keeps the original attachment address and initial host facts when a large first packet is rejected', async () => {
  const { documents, service, send, bodies } = await desktop((_, i) =>
    i === 0 ? new Response(null, { status: 413 }) : '仅列出附件，未修改正文。')
  const bytes = await sharp({ create: { width: 220, height: 100, channels: 3, background: 'green' } })
    .png({ compressionLevel: 0 }).toBuffer()
  const photo = await service.attachments.receiveBytes({ name: '场景.png', bytes, source: { kind: 'drop' } })
  const { documentId, epoch, revision } = (await documents.registry.create(
    { kind: 'markdown', source: '原稿', resources: { assets: {}, components: {} } }, '入口.md')).read()
  const run = await send('列出附件，不改当前稿。', {
    documents: [{ documentId, epoch, revision, writable: [] }],
    attachments: [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }],
  })
  expect(run.requests.map(r => r.state)).toEqual(['failed', 'completed'])
  expect(JSON.stringify(bodies[0])).toContain('data:image/png;base64,')
  expect(JSON.stringify(bodies[1])).not.toContain('data:image/png;base64,')
  expect(JSON.stringify(bodies[1])).toContain(photo.id)
  const suffix = bodies[0].messages.slice(run.initialMessageCount)
  expect(suffix.length).toBeGreaterThan(0)
  expect(bodies[1].messages.slice(run.initialMessageCount)).toEqual(suffix)
  expect(run.tools).toHaveLength(0)
})

it('locates a large bound author page without echoing a successful patch or missing a concurrent edit', async () => {
  const path = 'garden.html', filler = '/*' + 'no-transmission '.repeat(2250) + '*/'
  const original = '<!doctype html><title>展览</title><body><b id="host">主办</b>\n<script>' + filler
    + '\nfunction schedule(){return "上午场"}\n</script></body>'
  const edited = original.replace('主办', '临时手改')
  const updated = edited.replace('上午场', '改成晚间场')
  const later = updated.replace('临时手改', '人工再次修改')
  const h = await desktop(async (_, i) => {
    if (!i) return '收到。'
    if (i === 1) return { name: 'file.grep', input: { path, query: '临时手改' } }
    if (i === 2) return { name: 'file.read', input: { path, offset: edited.indexOf('function schedule'), limit: 52 } }
    if (i === 3) return { name: 'file.patch', input: { path, oldText: 'function schedule(){return "上午场"}', newText: 'function schedule(){return "改成晚间场"}' } }
    if (i === 4) {
      await human(later)
      return { name: 'file.list', input: { path: '.' } }
    }
    return '已调整。'
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, original)
  await h.send('先确认收到，不用修改。')
  const { documentId, epoch } = await h.documents.open(file)
  const session = h.documents.registry.get(documentId)
  const human = async (source: string) => {
    expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })).toMatchObject({ status: 'applied' })
  }
  await human(edited)
  const run = await h.send('保留署名，改成晚间开放。', { documents: [
    { documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] },
  ] })
  const first = JSON.stringify(h.bodies[1].messages)
  expect(first.includes(filler)).toBe(false)
  expect(first).toContain('临时手改')
  expect(first).toContain('schedule')
  expect(first).toContain('host')
  expectAuthorTools(h.bodies.slice(0, 1))
  expectStaticTools(h.bodies.slice(1))
  expect(JSON.stringify(h.bodies[2].messages)).toContain('临时手改')
  expect(JSON.stringify(h.bodies[3].messages)).toContain('上午场')
  const afterPatch = h.bodies[4].messages.slice(h.bodies[3].messages.length)
  expect(JSON.stringify(afterPatch).match(/改成晚间场/g)).toHaveLength(1)
  const receipt = JSON.parse(String(afterPatch.find(m => m.role === 'tool')!.content))
  expect(receipt.data).toMatchObject({ status: 'applied', dirty: true, saved: false, afterVersion: expect.stringContaining(documentId) })
  expect(receipt.data).not.toHaveProperty('documentResult')
  expect(run.tools[2]?.result).toMatchObject({ kind: 'read', data: { documentResult: { status: 'applied' } } })
  expect(JSON.stringify(h.bodies[5].messages.slice(h.bodies[4].messages.length))).toContain('人工再次修改')
  expect(session.read()).toMatchObject({ model: { source: later }, dirty: true })
  expect(await readFile(file, 'utf8')).toBe(original)
})

it.each(['file.write', 'file.patch'])('shows the hand edit merged during a large page update (%s)', async name => {
  const path = '节目单.html'
  const middle = '<!-- 其他节目的演出安排 -->\n'.repeat(900)
  const base = '<html><body><p>上午场</p>\n' + middle + '<footer>东门</footer></body></html>'
  const mine = base.replace('东门', '南门手改')
  const h = await desktop(async (_, i) => {
    if (i) return '调整完成。'
    const [{ documentId, epoch, revision }] = h.documents.registry.list()
    await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: mine } } })
    return name === 'file.write'
      ? { name, input: { path, mode: 'replace', content: base.replace('上午场', '下午场') } }
      : { name, input: { path, oldText: '上午场', newText: '下午场' } }
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, base)
  const { documentId, epoch, revision } = await h.documents.open(file)
  await h.send('把上午场改成下午场。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(h.documents.registry.get(documentId).read()).toMatchObject({
    dirty: true, undoDepth: 2, model: { source: mine.replace('上午场', '下午场') },
  })
  const last = String(h.bodies.at(-1)!.messages.at(-1)!.content)
  const [fact] = JSON.parse(last.slice(last.indexOf('{'))).currentDocuments
  expect(fact.revision).toBe(revision + 2)
  expect(fact.currentSource).toContain('南门手改')
  expect(fact.currentSource.length).toBeLessThan(4096)
  expect(JSON.stringify(h.bodies[0].messages)).not.toContain('南门手改')
  expect(await readFile(file, 'utf8')).toBe(base)
})

it.each(['reorder', 'conflict', 'separate'])('receives a pending HTML rewrite over an unsaved value (%s)', async mode => {
  const path = '座位.html'
  const separate = mode === 'separate'
  const base = separate
    ? '<html><body><script>const seats=[{area:"东",labels:["后排"]},{area:"西",labels:["后排"]}]</script></body></html>'
    : '<html><body><script>const labels={east:"后排",west:"后排"};document.body.prepend(labels.east)</script></body></html>'
  const remote = separate ? base.replace('西",labels:["后排"', '西",labels:["前排"')
    : base.replace('east:"后排",west:"后排"', 'west:"后排",east:"' + (mode === 'reorder' ? '后排' : '前排') + '"')
  const handEdit = (source: string) => separate ? source.replace('东",labels:["后排"', '东",labels:["过道"')
    : source.replace('east:"后排"', 'east:"过道"')
  const mine = handEdit(base)
  const h = await desktop(async (_, i) => {
    if (i) return '收到。'
    const [{ documentId, epoch, revision }] = h.documents.registry.list()
    await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: mine } } })
    return { name: 'file.write', input: { path, mode: 'replace', content: remote } }
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, base)
  const { documentId, epoch, revision } = await h.documents.open(file)
  const result = await h.send('请调整布局，保留刚才改的座位标注。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  }, mode === 'conflict' ? 'partial' : 'completed')
  const session = h.documents.registry.get(documentId)
  if (mode !== 'conflict') {
    const changed = session.read()
    expect(changed).toMatchObject({ dirty: true, undoDepth: 2, model: { source: handEdit(remote) } })
    await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: changed.revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'undo' } })
  } else expect(result.tools[0].result).toMatchObject({ kind: 'error', message: expect.stringContaining('同处') })
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 1, model: { source: mine } })
  expect(await readFile(file, 'utf8')).toBe(base)
})

it.each(['disk excerpt', 'opened bounded', 'disk whole'])('uses the source actually sent before replacing an externally edited file (%s)', async mode => {
  const path = '名单.md', title = '# 周六报名', signature = '署名：周云'
  const original = title + '\n' + '场'.repeat(7998 - title.length - signature.length - 2) + '\n' + signature
  const human = original.replace(signature, '署名：沈禾')
  const whole = mode === 'disk whole'
  const opened = mode === 'opened bounded'
  const wholeRead = read(path, [0, 64000])
  const h = await desktop(async (_, i) => {
    if (i === 0) return [loadWrite, wholeRead]
    if (i === 1) {
      await writeFile(file, human)
      if (opened) return read(path)
      return whole ? wholeRead : read(path, [1, 6])
    }
    if (opened && i === 2) await h.documents.internalAPI.open(file)
    if (i === 2) return { name: 'file.write', input: { path, mode: 'replace',
      content: (whole ? human : original).replace('周六', '周日') } }
    return '处理完毕。'
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, original)
  const run = await h.send('名单标题改成周日。', {}, whole ? 'completed' : 'partial')
  const delivery = (i: number) => String(h.bodies[i].messages.filter(m => m.role === 'tool').at(-1)?.content)
  expect(delivery(1)).toContain(signature)
  expect(delivery(2).includes('署名：沈禾')).toBe(whole)
  expect(await readFile(file, 'utf8')).toBe(whole ? human.replace('周六', '周日') : human)
  if (opened) expect(h.documents.registry.list()[0]).toMatchObject({ dirty: false, undoDepth: 0, model: { source: human } })
  if (!whole) expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error', message: '原文件在读取后已改变，请重新读取当前稿。' })
})

it('keeps earlier disk edit authority when a later read only saw part of an externally modified file', async () => {
  const path = 'garden.html', original = '<!doctype html><b>original</b><i>door</i>'
  const human = original.replace('original', 'human')
  const h = await desktop(async (_, i) => {
    if (!i) return readForProfessionalWrite(path)
    if (i === 1) {
      await writeFile(file, human)
      return read(path, [0, 5])
    }
    if (i === 2) {
      await h.documents.internalAPI.open(file)
      return { name: 'file.write', input: { path, mode: 'replace', content: original.replace('door', 'gate') } }
    }
    return '请核对当前稿。'
  })
  const file = join(h.workspace.rootPath, path)
  await writeFile(file, original)
  const run = await h.send('修改门牌。', {}, 'partial')
  expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error', message: '原文件在读取后已改变，请重新读取当前稿。' })
  expect(h.documents.registry.list()[0]).toMatchObject({ model: { source: human }, dirty: false })
})
