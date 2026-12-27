// @vitest-environment node
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { afterEach, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { OpenAIChatProvider, modelToolWireName, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { ordinaryTools, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import { toolFamilies, describeTools } from '../../src/core/tools/ToolCatalog'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

const directories: string[] = [], servers: Server[] = [], hosts: DocumentHostService[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve())
  })))
  for (const host of hosts.splice(0)) await closeTestDocuments(host)
  for (const directory of directories.splice(0)) {
    if (!path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    // ExecutionEventStore serializes durable writes; on Windows the final
    // segment can still be closing when the test reaches teardown. Retry the
    // scoped temporary directory cleanup instead of turning that timing race
    // into a false tool-catalog failure.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

async function workspace() {
  const directory = await mkdtemp(path.join(tmpdir(), 'g20-scoped-tools-'))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  hosts.push(host)
  return { directory, host }
}

const toolCall = (id: string, name: string, args: unknown) => ({ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const wire = (delta: unknown, finishReason: string) => `data: ${JSON.stringify({ id: 'fixture-response', model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`

function documentReference(messages: ModelRequest['messages']) {
  const reference = messages.find(message => typeof message.content === 'string' && message.content.startsWith('本次固定文档与权限'))
  const text = String(reference?.content)
  return JSON.parse(text.slice(text.indexOf('：') + 1))[0]
}

const markdownGrants: ToolTarget[] = [
  { kind: 'markdown-range', from: 0, to: 2 }, { kind: 'markdown-range', from: 3, to: 5 },
]

it('keeps the ordinary HTTP tools fixed and commits two authorized Markdown ranges in a single patch', async () => {
  const { directory, host } = await workspace()
  const session = await host.internalAPI.create({ kind: 'markdown', source: 'AA BB CC', resources: { assets: {}, components: {} } }, 'draft.md')
  const bodies: Array<{ data: any; bytes: number }> = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const buffer = Buffer.concat(chunks), data = JSON.parse(buffer.toString('utf8'))
    bodies.push({ data, bytes: buffer.byteLength })
    const { target } = documentReference(data.messages)
    const call = bodies.length === 1 ? toolCall('read-doc', modelToolWireName('file.read'), { target })
      : toolCall('edit-ranges', modelToolWireName('file.patch'), { target, edits: [
        { oldText: 'AA', newText: 'X' }, { oldText: 'BB', newText: 'YY' },
      ] })
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end(bodies.length < 3
      ? wire({ role: 'assistant', tool_calls: [call] }, 'tool_calls')
      : wire({ role: 'assistant', content: '完成' }, 'stop'))
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing local server')
  const selection: ModelSelection = { model: 'fixture-model', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: `http://127.0.0.1:${address.port}/v1`, accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture-ref' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools,
    provider: new OpenAIChatProvider({ credentialResolver: async () => 'local-only' }),
    runs: new ExecutionRunStore(path.join(directory, 'runs')),
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const start = await engine.start({ conversationId: 'conversation', taskId: 'task', instruction: '先读再改两处', selection,
    documents: [{ documentId: session.documentId, writable: markdownGrants }] })
  const run = await engine.wait(start.runId)
  expect(run.status, JSON.stringify({ failure: run.failure, tools: run.tools.map(({ call, result }) => ({ call, result })) })).toBe('completed')
  expect(bodies).toHaveLength(3)
  const granted = host.tools.ordinaryTools({ external: true })
  const definitions = [...granted.map(tool => withPageDelivery(tool, granted.some(item => item.name === 'document.export'))),
    ordinaryTools.find(tool => tool.name === 'ask_user')!]
  const expected = definitions.map(({ name, description, inputSchema }) => ({
    type: 'function', function: { name: modelToolWireName(name), description, parameters: inputSchema },
  }))
  expect(expected.length).toBeLessThanOrEqual(12)
  for (const body of bodies) {
    expect(body.data.tools).toEqual(expected)
    expect(Buffer.byteLength(JSON.stringify(body.data.tools))).toBeLessThanOrEqual(15_000)
  }
  expect(run.tools).toMatchObject([
    { call: { name: 'file.read' }, result: { kind: 'read', data: { text: 'AA BB CC' } } },
    { call: { name: 'file.patch' }, result: { kind: 'document-operation', result: { status: 'applied' } } },
  ])
  expect(run.requests.map((request, index) => request.payload?.serializedBytes === bodies[index].bytes)).toEqual([true, true, true])
  const edited = await host.internalAPI.read(session.documentId)
  expect(edited).toMatchObject({ revision: 1, undoDepth: 1, model: { source: 'X YY CC' } })
  expect(await host.internalAPI.dispatch({ documentId: session.documentId, epoch: session.epoch, baseRevision: edited.revision,
    actor: 'human', operationId: 'undo-both-ranges', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(await host.internalAPI.read(session.documentId)).toMatchObject({ undoDepth: 0, redoDepth: 1, model: { source: 'AA BB CC' } })
})

it('rejects the whole patch if one range is outside the grant or the handle is read-only', async () => {
  const { host } = await workspace()
  const session = await host.internalAPI.create({ kind: 'markdown', source: 'AA BB CC', resources: { assets: {}, components: {} } }, 'draft.md')
  const { documentId } = session
  const runId = 'partial-grant'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: markdownGrants }] })
  const patch = (id: string, target: string, second: string) => host.tools.executeOrdinary(runId, id, {
    name: 'file.patch', input: { target, edits: [{ oldText: 'AA', newText: 'X' }, { oldText: second, newText: 'YY' }] },
  })
  const target = await host.tools.issueTarget(runId, documentId, { kind: 'document' })
  const readOnly = await host.tools.issueTarget(runId, documentId, { kind: 'document' }, { readOnly: true })
  expect(await patch('outside', target, 'CC')).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(await host.internalAPI.read(documentId)).toEqual(session)
  expect(await patch('read-only', readOnly, 'BB')).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(await host.internalAPI.read(documentId)).toEqual(session)
  await host.tools.stop(runId)
})

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

async function professionalRun(host: DocumentHostService, directory: string, documentId: string, profile: 'glx' | 'general',
  next: (request: ModelRequest, index: number) => { name: string; input: unknown } | undefined) {
  const observed: { names: string[]; tools: ModelRequest['tools']; bytes: number; payloadBytes: number }[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = observed.length
    observed.push({ names: request.tools?.map(tool => tool.name) ?? [], tools: structuredClone(request.tools),
      bytes: Buffer.byteLength(JSON.stringify(request.tools)), payloadBytes: Buffer.byteLength(serializeModelRequest(request)) })
    const call = next(request, index)
    const calls = call ? [{ id: `load-${index}`, type: 'function' as const, function: { name: call.name, arguments: JSON.stringify(call.input) } }] : []
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r-${index}`, actualModel: 'fixture', nativeResponse: {},
      finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls.map(item => ({ id: item.id, name: item.function.name, argumentsText: item.function.arguments })),
      assistant: { role: 'assistant', content: calls.length ? '' : '完成', ...(calls.length ? { tool_calls: calls } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, diagnoseRequestPrefix: true,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const grant = { documentId, writable: [{ kind: 'document' as const }] }
  try {
    const started = await engine.start({ conversationId: 'scoped', taskId: 'discover', instruction: '核对工程并按需要展开工具。',
      capabilityProfile: profile, selection, documents: [grant], workspaceRoot: directory, permission: 'workspace' },
    undefined, undefined, { delegatedBy: { runId: 'parent', jobId: 'discover' } })
    const result = await engine.wait(started.runId)
    expect(result.status, JSON.stringify(result.failure)).toBe('completed')
    expect(result.input.permission).toBe('workspace')
    expect(result.input.documents).toEqual([grant])
    return { result, observed }
  } finally { await engine.shutdown() }
}

function renamePage(operationId: string, expectedRevision: number, title: string) {
  return { operationId, expectedRevision, operations: [{ op: 'page.update', pageId: 'start', patch: { title } }] }
}

it('loads the embedded Office reader by name, keeps the full catalog receipt and rejects writes on a read-only grant', async () => {
  const { directory, host } = await workspace()
  const sheet = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '登记', rows: [[23]] }] })
  const initial = await host.createGlx(createGlxModel({ title: '当前工程', files: { 'files/登记.xlsx': sheet.bytes } }))
  const input = { path: 'project:files/登记.xlsx' }
  const names = ['office.inspect', 'asset.import', 'not.a.tool']
  const unavailable = names.slice(1).map(name => ({ name, code: 'unknown-tool' }))
  let catalog!: { catalogSource: { read: object; sourceId: string } }
  const { result, observed } = await professionalRun(host, directory, initial.documentId, 'glx', (request, index) => {
    if (index === 0 || index === 2) return { name: 'tools.load', input: { names } }
    if (index === 1) return { name: 'office.inspect', input }
    if (index === 3) {
      const receipt = [...request.messages].reverse().find(message => message.role === 'tool')
      catalog = JSON.parse(String(receipt?.content)).data
      return { name: 'context.read', input: { sourceId: catalog.catalogSource.sourceId, maxChars: 12000 } }
    }
  })
  expect(observed).toHaveLength(5)
  expect(catalog).toMatchObject({ available: [], unavailable })
  expect(catalog.catalogSource.read).toMatchObject({ tool: 'context.read', input: { sourceId: catalog.catalogSource.sourceId } })
  expect(observed[0].names).toEqual(expect.arrayContaining(['file.read', 'project.edit', 'tools.load']))
  expect(observed[0].names).not.toContain('office.inspect')
  expect(observed[1].names).toEqual([...observed[0].names, 'office.inspect'].sort((a, b) => a.localeCompare(b)))
  expect(observed[1].tools!.find(tool => tool.name === 'office.inspect')!.inputSchema).toEqual(describeTools(['office.inspect'])[0].schema)
  expect(observed.slice(1).map(value => value.names)).toEqual(Array(4).fill(observed[1].names))
  expect(new Set(observed[1].names).size).toBe(observed[1].names.length)
  expect(observed[1].bytes).toBeGreaterThan(observed[0].bytes)
  expect(result.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'office.inspect', 'tools.load', 'context.read'])
  for (const tool of result.tools.filter(tool => tool.call.name === 'tools.load')) {
    expect(tool.result).toMatchObject({ kind: 'read', data: { tools: [{ name: 'office.inspect' }], unavailable } })
    expect(JSON.stringify(tool.result)).not.toContain('inputSchema')
  }
  expect(result.tools[1].result).toMatchObject({ kind: 'read', data: {
    inspection: { sheets: [{ cells: [{ cell: 'A1', value: 23 }] }] },
  } })
  const fullCatalog = result.tools[3].result
  expect(fullCatalog).toMatchObject({ kind: 'read', data: { truncated: false } })
  if (fullCatalog?.kind !== 'read') throw new Error('Missing original catalog read')
  expect(JSON.parse((fullCatalog.data as { text: string }).text)).toEqual(result.tools[2].result)

  const runId = 'office-readonly'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [] }],
    fileAccess: { workspaceRoot: directory, permission: 'read-only' } })
  await host.tools.loadToolFamilies(runId, ['office'], ['project.edit', 'office.edit'])
  const loaded = (await host.tools.describeRun(runId)).map(tool => tool.name)
  expect(loaded).toContain('office.inspect')
  for (const name of ['office.edit', 'office.deepEdit', 'office.importPptx', 'project.edit']) expect(loaded).not.toContain(name)
  expect(await host.tools.execute(runId, 'read', { name: 'office.inspect', input })).toMatchObject({ kind: 'read', data: {
    inspection: { sheets: [{ cells: [{ cell: 'A1', value: 23 }] }] },
  } })
  expect(await host.tools.execute(runId, 'denied', { name: 'office.edit', input: { ...input, content: {
    format: 'xlsx', edits: [{ sheet: '登记', cell: 'A1', value: 42 }],
  } } })).toMatchObject({ kind: 'error', code: 'service-unavailable' })
  expect(host.tools.runFileAccess(runId)?.permission).toBe('read-only')
  const after = await host.internalAPI.read(initial.documentId)
  expect(after).toMatchObject({ documentId: initial.documentId, epoch: initial.epoch, revision: initial.revision,
    undoDepth: initial.undoDepth, redoDepth: initial.redoDepth, dirty: initial.dirty })
  expect(after.model).toEqual(initial.model)
  expect(after.binding).toEqual(initial.binding)
  await host.tools.stop(runId)
})

it('does not widen a frozen page grant or apply stale GLX edits after a conflicting page change', async () => {
  const { directory, host } = await workspace()
  const initial = await host.createGlx(createGlxModel({ title: '原页' }))
  const { documentId, revision } = initial
  const page: ToolTarget = { kind: 'course-surface', surfaceId: 'start' }
  await host.tools.beginRun({ runId: 'page', actor: 'agent', documents: [{ documentId, writable: [page] }],
    fileAccess: { workspaceRoot: directory, permission: 'workspace' } })
  await host.tools.loadToolFamilies('page', toolFamilies, ['project.edit'])
  const expanded = (await host.tools.describeRun('page')).map(tool => tool.name)
  for (const name of ['project.edit', 'text.replace', 'text.format', 'batch']) expect(expanded).not.toContain(name)
  expect(await host.tools.resolveRunTool('page', 'project.edit')).toBeNull()
  expect(await host.tools.execute('page', 'blocked', { name: 'project.edit', input: renamePage('blocked', revision, '越权') }))
    .toMatchObject({ kind: 'error', code: 'service-unavailable' })
  expect(await host.internalAPI.read(documentId)).toEqual(initial)
  await host.tools.stop('page')

  const whole = { documentId, writable: [{ kind: 'document' as const }] }
  await host.tools.beginRun({ runId: 'whole', actor: 'agent', documents: [whole] })
  const frozen = await host.tools.describeRun('whole')
  expect(frozen.map(tool => tool.name)).toContain('project.edit')
  const observed = await host.tools.execute('whole', 'read', { name: 'file.read', input: { source: 'project', section: 'deck' } })
  expect(observed).toMatchObject({ kind: 'read', data: { revision, content: { pages: [{ title: '原页' }] } } })
  await host.tools.beginRun({ runId: 'other', actor: 'agent', documents: [whole] })
  expect(await host.tools.execute('other', 'change', { name: 'project.edit', input: renamePage('concurrent', revision, '新页') }))
    .toMatchObject({ kind: 'read' })
  await host.tools.stop('other')
  const changed = await host.internalAPI.read(documentId)
  expect(modelToProjectData(changed.model).deck.pages[0].title).toBe('新页')
  expect(changed.undoDepth).toBe(1)
  expect(await host.tools.execute('whole', 'stale', { name: 'project.edit', input: renamePage('stale', revision, '覆盖') }))
    .toMatchObject({ kind: 'error', message: expect.stringContaining('conflict') })
  expect(await host.internalAPI.read(documentId)).toEqual(changed)
  expect(await host.tools.describeRun('whole')).toEqual(frozen)
  await host.tools.stop('whole')
})

it('loads the GLX family on demand and executes the actual project.edit schema without widening the grant', async () => {
  const { directory, host } = await workspace()
  const initial = await host.createGlx(createGlxModel({ title: '起始页' }))
  const { result, observed } = await professionalRun(host, directory, initial.documentId, 'general', (_request, index) => {
    if (index < 2) return { name: 'tools.load', input: { families: ['layout'], names: ['project.edit', 'not.a.tool'] } }
    if (index === 2) return { name: 'project.edit', input: renamePage('rename-page', initial.revision, '已发现并调用') }
  })
  expect(observed).toHaveLength(4)
  expect(observed[0].names).toEqual(expect.arrayContaining(['tools.load', 'file.read']))
  expect(observed[0].names).not.toContain('task.finish')
  expect(observed[0].names).not.toContain('project.edit')
  expect(observed[1].names).toEqual([...observed[0].names, 'project.edit'].sort((a, b) => a.localeCompare(b)))
  expect(observed[1].tools!.find(tool => tool.name === 'project.edit')!.inputSchema).toEqual(describeTools(['project.edit'])[0].schema)
  expect(observed.slice(1).map(value => value.names)).toEqual(Array(3).fill(observed[1].names))
  expect(observed[1].bytes).toBeGreaterThan(observed[0].bytes)
  expect(observed.slice(1).map(value => value.bytes)).toEqual(Array(3).fill(observed[1].bytes))
  expect(result.requests.map((request, index) => request.payload?.serializedBytes === observed[index]?.payloadBytes)).toEqual([true, true, true, true])
  expect(result.tools.filter(tool => tool.call.name === 'tools.load').map(tool => tool.result)).toEqual(Array(2).fill(expect.objectContaining({ kind: 'read', data: expect.objectContaining({
    loaded: ['layout'], tools: [{ name: 'project.edit' }], unavailable: [{ name: 'not.a.tool', code: 'unknown-tool', message: expect.any(String) }],
  }) })))
  expect(result.requests.slice(1).every(request => request.payload?.prefix?.stableBytes !== undefined)).toBe(true)
  expect(result.requests.every(request => request.firstEventWaitMs !== undefined && request.firstContentWaitMs !== undefined)).toBe(true)
  const edited = await host.internalAPI.read(initial.documentId)
  expect(edited).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(modelToProjectData(edited.model).deck.pages[0].title).toBe('已发现并调用')
})

it('retains requested families through project creation and directly exposes supported delivery without another load', async () => {
  const { directory, host } = await workspace()
  host.tools.configureHostServices({ deliveries: {
    async save() { throw new Error('not used by catalog inspection') },
    async export() { throw new Error('not used by catalog inspection') },
    async lookup() { return null },
  } })
  await host.tools.beginRun({ runId: 'creation', actor: 'agent', documents: [],
    fileAccess: { workspaceRoot: directory, permission: 'workspace' } })
  const connected = host.tools.ordinaryTools()
  expect(connected.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.save', 'document.export']))
  host.tools.setInitialToolProfile('creation', 'general')
  const available = await host.tools.loadToolFamilies('creation', ['layout'])
  expect(available.map(item => item.family)).not.toContain('layout')
  expect(await host.tools.resolveRunTool('creation', 'project.edit')).toBeNull()
  const project = await host.createGlx(createGlxModel({ title: '新作品' }))
  await host.tools.attachRunDocument('creation', project.documentId, true, 'initialize')
  expect((await host.tools.describeRun('creation')).map(tool => tool.name)).toContain('project.edit')
  expect(host.tools.ordinaryTools()).toEqual(connected)

  await host.tools.beginRun({ runId: 'unrequested', actor: 'agent', documents: [{ documentId: project.documentId, writable: [{ kind: 'document' }] }] })
  host.tools.setInitialToolProfile('unrequested', 'general')
  const direct = (await host.tools.describeRun('unrequested')).map(tool => tool.name)
  expect(direct).not.toContain('document.export')
  expect(host.tools.ordinaryTools()).toEqual(connected)
  expect(direct).not.toContain('project.edit')
  await host.tools.beginRun({ runId: 'readonly-delivery', actor: 'agent', documents: [{ documentId: project.documentId, writable: [] }] })
  await host.tools.loadToolFamilies('readonly-delivery', ['layout'])
  expect(await host.tools.resolveRunTool('readonly-delivery', 'project.edit')).toBeNull()
  expect(host.tools.ordinaryTools()).toEqual(connected)
  const readonly = await host.tools.issueTarget('readonly-delivery', project.documentId, { kind: 'document' })
  expect(await host.tools.executeOrdinary('readonly-delivery', 'no-export-grant', { name: 'document.export', input: { target: readonly, format: 'html-offline' } }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  for (const id of ['creation', 'unrequested', 'readonly-delivery']) await host.tools.stop(id)
})

it('offers project.edit on an empty GLX project without resurrecting removed tools through explicit discovery', async () => {
  const { host } = await workspace()
  const initial = await host.createGlx(createGlxModel({ title: '空作品' }))
  await host.tools.beginRun({ runId: 'empty', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }] })
  const first = await host.tools.describeRun('empty')
  expect(first.filter(tool => tool.name === 'project.edit')).toEqual(describeTools(['project.edit']))
  for (const name of ['text.replace', 'text.format', 'html.update', 'batch']) expect(first.map(tool => tool.name)).not.toContain(name)
  const retired = ['course.configure', 'asset.save', 'asset.import', 'asset.delete', 'object.author', 'object.update', 'project.apply']
  for (const name of retired) expect(await host.tools.resolveRunTool('empty', name)).toBeNull()
  expect(await host.tools.describeRun('empty')).toEqual(first)
  await host.tools.stop('empty')
})
