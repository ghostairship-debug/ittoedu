// @vitest-environment node
import { setRootContainers } from '../helpers/glxWorkFixture'
import { afterEach, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { OpenAIChatProvider, modelToolWireName, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { workbenchServiceToolCatalog } from '../../src/core/tools/WorkbenchServiceTools'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import { toolFamilies } from '../../src/core/tools/ToolCatalog'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { TEXT_DEFINITION, textDataEdit } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'

const directories: string[] = [], servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve())
  })))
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
  return { directory, host: new DocumentHostService(path.join(directory, 'documents')) }
}

const toolCall = (id: string, name: string, args: unknown) => ({ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const wire = (delta: unknown, finishReason: string) => `data: ${JSON.stringify({ id: 'fixture-response', model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`

it('sends a narrow Markdown catalog on every real HTTP turn and commits one canonical batch', async () => {
  const { directory, host } = await workspace()
  const session = await host.internalAPI.create({ kind: 'markdown', source: 'AA BB CC', resources: { assets: {}, components: {} } }, 'draft.md')
  const bodies: Array<{ data: any; bytes: number }> = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const buffer = Buffer.concat(chunks), data = JSON.parse(buffer.toString('utf8'))
    bodies.push({ data, bytes: buffer.byteLength })
    const references = JSON.parse(data.messages[1].content.split('：')[1])
    const call = bodies.length === 1 ? toolCall('read-doc', 'read', { target: references[0].target })
      : toolCall('edit-batch', 'batch', { operations: [
        { name: 'text.replace', input: { target: references[0].writable[0].target, content: 'X' } },
        { name: 'text.replace', input: { target: references[0].writable[1].target, content: 'YY' } },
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
    documents: [{ documentId: session.documentId, writable: [
      { kind: 'markdown-range', from: 0, to: 2 }, { kind: 'markdown-range', from: 3, to: 5 },
    ] }] })
  const run = await engine.wait(start.runId)
  expect(run.status).toBe('completed')
  expect(bodies).toHaveLength(3)
  const wireNames = bodies[0].data.tools.map((tool: any) => tool.function.name)
  // Services and engine controls are independent of the scoped document editing catalog.
  const serviceAndControlNames = new Set([...workbenchServiceToolCatalog.map(tool => modelToolWireName(tool.name)),
    ...['context.read', 'task.note', 'ask_user', 'tools.load', 'task.setMode', 'programmatic.execute', 'programmatic.read', 'workflow'].map(modelToolWireName)])
  expect(wireNames.filter((name: string) => !serviceAndControlNames.has(name)).sort()).toEqual(['read', 'inspect', 'listChildren', modelToolWireName('text.replace'), modelToolWireName('text.format'), 'batch'].sort())
  expect(bodies.map(body => body.data.tools.map((tool: any) => tool.function.name))).toEqual(Array(3).fill(wireNames))
  const batch = bodies[0].data.tools.find((tool: any) => tool.function.name === 'batch')
  expect(JSON.stringify(batch.function.parameters)).toContain('text.replace')
  expect(JSON.stringify(batch.function.parameters)).not.toContain('document.insert')
  expect(run.requests.map((request, index) => request.payload?.serializedBytes === bodies[index].bytes)).toEqual([true, true, true])
  expect((await host.internalAPI.read(session.documentId))).toMatchObject({ revision: 1, undoDepth: 1, model: { source: 'X YY CC' } })
})

function currentProject() {
  const project = createBlankCourseProjectV10('当前课件')
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.definitions.box = { id: 'box', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default {mount(){return {update(){},dispose(){}}}}' } }
  project.instances.box = { id: 'box', definitionId: 'box', data: {}, childIds: ['a'] }
  project.instances.a = { id: 'a', definitionId: TEXT_DEFINITION.id, data: textDataEdit('fixture', createTextComponentData('ABC')).value }
  setRootContainers(project, [{ id: 'flow', kind: 'flow', title: '讲义', childIds: ['box'] }])
  return project
}

it('loads library maintenance from a focused catalog through the real Engine without granting new authority', async () => {
  const { directory, host } = await workspace(), calls: string[] = []
  const maintenance = ['asset.save', 'asset.import', 'asset.delete']
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: currentProject(), resources: { assets: {}, components: {} } }, 'library.h5lesson')
  const incoming = path.join(directory, 'incoming.h5component')
  await writeFile(incoming, 'isolated service fixture; real archive roundtrip is covered by librarySelectionJoin')
  host.tools.configureHostServices({ assetLibrary: {
    search: async () => ({ candidates: [] }), read: async () => ({ status: 'rejected', reason: 'unused in this route fixture' }),
    save: async ({ entry }) => { calls.push('asset.save'); expect(entry.example.rootIds).not.toHaveLength(0)
      return { status: 'saved', packageId: 'selected', version: '1.0.0', name: entry.title } },
    import: async ({ file }) => { calls.push('asset.import'); expect(file).toBe(incoming)
      return { status: 'imported', packageId: 'selected', version: '1.0.0' } },
    delete: async ({ packageId }) => { calls.push('asset.delete'); expect(packageId).toBe('selected')
      return { status: 'deleted', packageId, version: '1.0.0' } },
  } })
  const observed: { names: string[]; definitionBytes: number }[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = observed.length, tools = request.tools ?? []
    observed.push({ names: tools.map(tool => tool.name), definitionBytes: Buffer.byteLength(JSON.stringify(JSON.parse(serializeModelRequest(request)).tools)) })
    if (index === 0) {
      const loader = tools.find(tool => tool.name === 'tools.load')!
      for (const name of maintenance) expect(loader.description).toContain(name)
    }
    const catalog = request.messages.filter(message => message.role === 'tool' && typeof message.content === 'string')
      .flatMap(message => { try { const value = JSON.parse(String(message.content)); return value?.data?.catalogSource ? [value.data] : [] } catch { return [] } }).at(-1)
    if (index === 5) {
      expect(catalog).toMatchObject({ available: [], unavailable: [{ name: 'not.a.tool', code: 'unknown-tool' }] })
      expect(catalog.catalogSource.read).toMatchObject({ tool: 'context.read', input: { sourceId: catalog.catalogSource.sourceId } })
    }
    const call = index === 0 || index === 4 ? { name: 'tools.load', input: { names: [...maintenance, 'not.a.tool'] } }
      : index === 1 ? { name: 'asset.save', input: { title: '存入测试库' } }
      : index === 2 ? { name: 'asset.import', input: { file: incoming } }
      : index === 3 ? { name: 'asset.delete', input: { packageId: 'selected', version: '1.0.0' } }
      : index === 5 ? { name: 'context.read', input: { sourceId: catalog.catalogSource.sourceId, maxChars: 12000 } } : undefined
    const toolCalls = call ? [{ id: `library-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `library-${index}`,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: call ? '' : '资产库维护完成', ...(call ? { tool_calls: toolCalls.map(value => ({
        id: value.id, type: 'function' as const, function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider,
    runs: new ExecutionRunStore(path.join(directory, 'library-runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'library-events') }) })
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const documents = [{ documentId: initial.documentId, writable: [{ kind: 'document' as const }],
    selection: [{ kind: 'course-instance' as const, surfaceId: 'flow', instanceId: 'a' }] }]
  const started = await engine.start({ conversationId: 'library', taskId: 'library', instruction: '将所选组件存入库，导入给定归档，再删除库条目',
    selection, documents, workspaceRoot: directory, permission: 'workspace' })
  const result = await engine.wait(started.runId)
  expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  expect(result.input.documents).toEqual(documents)
  expect(result.input.permission).toBe('workspace')
  expect(observed).toHaveLength(7)
  expect(observed[0].names).toEqual(expect.arrayContaining(['read', 'inspect', 'text.replace', 'project.apply', 'tools.load']))
  expect(observed[0].names).not.toContain('object.update')
  for (const name of maintenance) expect(observed[0].names).not.toContain(name)
  expect(observed[1].names.filter(name => !observed[0].names.includes(name)).sort()).toEqual([...maintenance].sort())
  expect(observed[1].names.slice(0, observed[0].names.length)).toEqual(observed[0].names)
  expect(observed.slice(1).map(value => value.names)).toEqual(Array(6).fill(observed[1].names))
  expect(new Set(observed[1].names).size).toBe(observed[1].names.length)
  expect(observed[1].definitionBytes).toBeGreaterThan(observed[0].definitionBytes)
  expect(calls).toEqual(maintenance)
  const after = await host.internalAPI.read(initial.documentId)
  expect(after).toMatchObject({ documentId: initial.documentId, epoch: initial.epoch, revision: initial.revision,
    undoDepth: initial.undoDepth, redoDepth: initial.redoDepth, dirty: initial.dirty })
  expect(after.model).toEqual(initial.model)
  expect(after.binding).toEqual(initial.binding)
  for (const tool of result.tools.filter(tool => tool.call.name === 'tools.load')) expect(tool.result).toMatchObject({ kind: 'read', data: {
    unavailable: [{ name: 'not.a.tool', code: 'unknown-tool' }], tools: expect.arrayContaining(maintenance.map(name => expect.objectContaining({ name }))),
  } })
  for (const tool of result.tools.filter(tool => tool.call.name === 'tools.load')) {
    if (tool.result?.kind !== 'read') throw new Error('Missing discovery receipt')
    const receipt = tool.result.data as { tools: Array<{ name: string }> }
    expect(receipt.tools).toEqual([...maintenance].sort().map(name => ({ name })))
    expect(JSON.stringify(receipt)).not.toContain('inputSchema')
  }
  const originalCatalog = result.tools.filter(tool => tool.call.name === 'tools.load').at(-1)!.result
  const fullCatalog = result.tools.find(tool => tool.call.name === 'context.read')!.result
  expect(fullCatalog).toMatchObject({ kind: 'read', data: { truncated: false } })
  if (fullCatalog?.kind !== 'read') throw new Error('Missing original catalog read')
  expect(JSON.parse((fullCatalog.data as { text: string }).text)).toEqual(originalCatalog)
  await host.tools.beginRun({ runId: 'library-readonly', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [] }],
    fileAccess: { workspaceRoot: directory, permission: 'read-only' } })
  await host.tools.loadToolFamilies('library-readonly', [], maintenance)
  for (const [name, input] of [['asset.save', { title: 'forbidden' }], ['asset.import', { file: incoming }], ['asset.delete', { packageId: 'selected' }]] as const)
    expect(await host.tools.execute('library-readonly', name, { name, input })).toMatchObject({ kind: 'error' })
  expect(calls).toEqual(maintenance)
  expect(host.tools.runFileAccess('library-readonly')?.permission).toBe('read-only')
  const missing = new DocumentHostService(path.join(directory, 'missing-documents'))
  await missing.tools.beginRun({ runId: 'library-unavailable', actor: 'agent', documents: [], fileAccess: { workspaceRoot: directory, permission: 'workspace' } })
  await missing.tools.loadToolFamilies('library-unavailable', [], maintenance)
  const unavailable = await missing.tools.describeRun('library-unavailable')
  for (const name of maintenance) expect(unavailable.map(tool => tool.name)).not.toContain(name)
  console.info('ASSET_MAINTENANCE_DEFINITIONS', JSON.stringify({ initialBytes: observed[0].definitionBytes,
    loadedBytes: observed[1].definitionBytes, deferred: maintenance }))
})

it('projects current V10 grants without widening a frozen range or a deleted container, and rejects an unauthorized batch before any write', async () => {
  const { host } = await workspace()
  const project = currentProject()
  const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'scoped.h5lesson')
  const range: ToolTarget = { kind: 'course-instance', surfaceId: 'flow', instanceId: 'a', dataPath: ['content'], from: 0, to: 1 }
  await host.tools.beginRun({ runId: 'range', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [range] }] })
  const first = await host.tools.describeRun('range')
  expect(first.map(tool => tool.name)).toContain('text.replace')
  expect(first.map(tool => tool.name)).toContain('text.format')
  expect(first.map(tool => tool.name)).not.toContain('course.configure')
  await host.tools.loadToolFamilies('range', toolFamilies)
  const expanded = await host.tools.describeRun('range')
  expect(expanded.map(tool => tool.name)).toContain('course.recipes')
  expect(expanded.map(tool => tool.name)).toContain('course.configure') // Disclosure is broader than actual target authority.
  expect(expanded.length).toBeGreaterThan(first.length)
  const text = await host.tools.issueTarget('range', initial.documentId, range)
  const outside = await host.tools.issueTarget('range', initial.documentId, { kind: 'course-surface', surfaceId: 'flow' })
  expect(await host.tools.execute('range', 'inspect', { name: 'inspect', input: { target: text } })).toMatchObject({ kind: 'read', data: { writable: true } })
  expect(await host.tools.execute('range', 'out-of-scope-batch', { name: 'batch', input: { operations: [
    { name: 'text.replace', input: { target: text, content: 'MUST NOT WRITE' } },
    { name: 'object.insert', input: { target: outside, kind: 'text', text: 'NO' } },
  ] } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(await host.internalAPI.read(initial.documentId)).toEqual(initial)
  await host.tools.beginRun({ runId: 'whole', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }] })
  const whole = await host.tools.describeRun('whole'), wholeNames = whole.map(tool => tool.name)
  expect(wholeNames).toEqual(expect.arrayContaining(['object.insert', 'object.update', 'batch']))
  expect(wholeNames.some(name => name.startsWith('build.'))).toBe(false)
  expect(wholeNames).not.toContain('job.status')
  expect(wholeNames).not.toContain('compute.run')
  expect(JSON.stringify(whole.find(tool => tool.name === 'batch')!.schema)).toContain('object.insert')
  expect((await host.tools.describe()).map(tool => tool.name)).toEqual(expect.arrayContaining(wholeNames))

  await host.tools.beginRun({ runId: 'parent', actor: 'agent', documents: [{ documentId: initial.documentId,
    writable: [{ kind: 'course-instance', surfaceId: 'flow', instanceId: 'box' }] }] })
  const parent = await host.tools.issueTarget('parent', initial.documentId, { kind: 'course-instance', surfaceId: 'flow', instanceId: 'box' })
  const frozenCatalog = await host.tools.describeRun('parent')
  expect(frozenCatalog.map(tool => tool.name)).toContain('object.insert')
  expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision, actor: 'human', operationId: 'remove-parent',
    mutation: { type: 'command', command: captureComponentOperation(project, [{ type: 'instance.remove', instanceId: 'box' }]) } })).toMatchObject({ status: 'applied' })
  const removed = await host.internalAPI.read(initial.documentId)
  expect(await host.tools.execute('parent', 'late-insert', { name: 'object.insert', input: { target: parent, kind: 'text', text: 'NO' } })).toMatchObject({ kind: 'error' })
  expect(await host.internalAPI.read(initial.documentId)).toEqual(removed)
  expect(removed.undoDepth).toBe(1)
  // The catalog describes the frozen grant; current target validation owns the actual write boundary.
  expect(await host.tools.describeRun('parent')).toEqual(frozenCatalog)
})

it('discovers a deferred tool, sends its real schema on the next turn and executes it in the same run without widening the grant', async () => {
  const { directory, host } = await workspace()
  const session = await host.internalAPI.create({ kind: 'course-v10', project: currentProject(), resources: { assets: {}, components: {} } }, 'current.h5lesson')
  const observed: { names: string[]; bytes: number; payloadBytes: number }[] = []
  const complete = (request: ModelRequest, index: number, call?: { name: string; input: unknown }): Extract<ModelEvent, { type: 'response.completed' }> => {
    const calls = call ? [{ id: `load-${index}`, type: 'function' as const, function: { name: call.name, arguments: JSON.stringify(call.input) } }] : []
    return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r-${index}`, actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
      toolCalls: calls.map(item => ({ id: item.id, name: item.function.name, argumentsText: item.function.arguments })), assistant: { role: 'assistant', content: calls.length ? '' : '名称已更新', ...(calls.length ? { tool_calls: calls } : {}) } }
  }
  const provider: ModelProvider = { async *stream(request) {
    const index = observed.length
    observed.push({ names: request.tools?.map(tool => tool.name) ?? [], bytes: Buffer.byteLength(JSON.stringify(request.tools)), payloadBytes: Buffer.byteLength(serializeModelRequest(request)) })
    const reference = JSON.parse(String(request.messages[1].content).split('：')[1])[0]
    yield complete(request, index, index < 2 ? { name: 'tools.load', input: { families: ['layout'], names: ['course.configure', 'not.a.tool'] } }
      : index === 2 ? { name: 'course.configure', input: { target: reference.target, settings: { title: '已发现并调用' } } } : undefined)
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, diagnoseRequestPrefix: true,
    runs: new ExecutionRunStore(path.join(directory, 'family-runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'family-events') }) })
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
    auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const grant = { documentId: session.documentId, writable: [{ kind: 'document' as const }] }
  const started = await engine.start({ conversationId: 'c', taskId: 't', instruction: '查看当前组件插入工具', documents: [grant], selection, permission: 'workspace' })
  const result = await engine.wait(started.runId)
  expect(result.status).toBe('completed')
  expect(result.input.permission).toBe('workspace')
  expect(result.input.documents).toEqual([grant])
  expect(observed).toHaveLength(4)
  expect(observed[0].names).toEqual(expect.arrayContaining(['tools.load', 'object.insert', 'object.update', 'object.layout']))
  expect(observed[0].names).not.toContain('task.finish')
  expect(observed[0].names).not.toContain('course.configure')
  expect(observed[1].names).toEqual(expect.arrayContaining(['course.configure', 'object.author']))
  expect(observed[1].names.slice(0, observed[0].names.length)).toEqual(observed[0].names)
  expect(observed.slice(1).map(value => value.names)).toEqual(Array(3).fill(observed[1].names))
  expect(observed[1].bytes).toBeGreaterThan(observed[0].bytes)
  expect(observed.slice(1).map(value => value.bytes)).toEqual(Array(3).fill(observed[1].bytes))
  expect(result.requests.map((request, index) => request.payload?.serializedBytes === observed[index]?.payloadBytes)).toEqual([true, true, true, true])
  expect(result.tools.filter(tool => tool.call.name === 'tools.load').map(tool => tool.result)).toEqual(Array(2).fill(expect.objectContaining({ kind: 'read', data: expect.objectContaining({
    unavailable: [{ name: 'not.a.tool', code: 'unknown-tool', message: expect.any(String) }],
  }) })))
  expect(result.messages.filter(message => String(message.content).startsWith('宿主当前工作记录'))).toHaveLength(2)
  expect(result.requests.slice(1).every(request => request.payload?.prefix?.stableBytes !== undefined)).toBe(true)
  expect(result.requests.every(request => request.firstEventWaitMs !== undefined && request.firstContentWaitMs !== undefined)).toBe(true)
  expect(await host.internalAPI.read(session.documentId)).toMatchObject({ revision: 1, undoDepth: 1, model: { project: { title: '已发现并调用' } } })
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
  expect((await host.tools.describeRun('creation')).map(tool => tool.name)).not.toContain('document.export')
  const available = await host.tools.loadToolFamilies('creation', ['layout', 'navigation', 'build'])
  expect(available.some(item => item.family === 'build')).toBe(true)
  const project = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('新作品'), resources: { assets: {}, components: {} } }, 'new.glx')
  await host.tools.attachRunDocument('creation', project.documentId, true, 'initialize')
  expect((await host.tools.describeRun('creation')).map(tool => tool.name)).toEqual(expect.arrayContaining(['file.save', 'document.export', 'course.configure', 'surface.configure']))

  await host.tools.beginRun({ runId: 'unrequested', actor: 'agent', documents: [{ documentId: project.documentId, writable: [{ kind: 'document' }] }] })
  const direct = (await host.tools.describeRun('unrequested')).map(tool => tool.name)
  expect(direct).toContain('document.export')
  expect(direct).not.toContain('course.configure')
  await host.tools.beginRun({ runId: 'readonly-delivery', actor: 'agent', documents: [{ documentId: project.documentId, writable: [] }] })
  await host.tools.loadToolFamilies('readonly-delivery', ['build', 'layout'])
  expect((await host.tools.describeRun('readonly-delivery')).map(tool => tool.name)).toContain('document.export')
  const readonly = await host.tools.issueTarget('readonly-delivery', project.documentId, { kind: 'document' })
  expect(await host.tools.execute('readonly-delivery', 'no-export-grant', { name: 'document.export', input: { target: readonly, format: 'html' } })).toMatchObject({ kind: 'error' })
})

it('keeps creation available for an empty formal project while hiding unrelated long-tail schemas until discovery', async () => {
  const { host } = await workspace()
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('空作品'), resources: { assets: {}, components: {} } }, 'empty.glx')
  await host.tools.beginRun({ runId: 'empty', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }] })
  const first = await host.tools.describeRun('empty')
  expect(first.map(tool => tool.name)).toEqual(expect.arrayContaining(['object.insert', 'object.update']))
  expect(first.map(tool => tool.name)).not.toContain('object.author')
  expect(JSON.stringify(first.find(tool => tool.name === 'batch')!.schema)).not.toContain('object.author')
  const resolved = await host.tools.resolveRunTool('empty', 'object.author')
  expect(resolved?.schema).toHaveProperty('properties')
  expect((await host.tools.describeRun('empty')).map(tool => tool.name)).toContain('object.author')
  expect(JSON.stringify((await host.tools.describeRun('empty')).find(tool => tool.name === 'batch')!.schema)).toContain('object.author')
})
