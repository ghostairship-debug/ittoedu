// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describeTools, visibleRunToolNames } from '../../src/core/tools/ToolCatalog'
import { workflowTool } from '../../src/core/tools/WorkflowTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExternalMcpService } from '../../src/main/workbench/external/ExternalMcpService'
import { mcpObjectInputSchema } from '../../src/main/workbench/external/mcpObjectInputSchema'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { createCurrentSelectionFixture } from '../helpers/g20CurrentSelectionFixture'
import { callTool, residentMcpFixture, type ResidentToolReply } from '../helpers/residentMcpFixture'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
const object = { kind: 'course-instance' as const, instanceId: 'scene-text', surfaceId: 'page' }
const range = { ...object, dataPath: ['content'], from: 0, to: 2 }

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'focused-disclosure-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const workspaceRoot = path.join(directory, 'space')
  await mkdir(workspaceRoot)
  await writeFile(path.join(workspaceRoot, 'input.txt'), 'sample')
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const snapshot = await host.internalAPI.create(createCurrentSelectionFixture().model, 'focus.glx')
  return { directory, host, snapshot, workspaceRoot }
}

it.each(['object', 'range', 'explicit-workflow'] as const)('discloses real definitions on demand for %s and keeps the captured grants', async focus => {
  const { directory, host, snapshot, workspaceRoot } = await fixture()
  host.tools.configureHostServices({ skills: new BundledSkillService(bundledSkills) })
  const requests: ModelRequest[] = []
  const calls = [
    { name: 'tools.load', input: {} },
    { name: 'tools.load', input: { names: ['file.list', 'workflow', 'project.apply'] } },
    { name: 'file.list', input: {} },
    { name: 'workflow', input: focus === 'explicit-workflow' ? { action: 'start', definition: { schemaVersion: 1, name: 'read',
      nodes: [{ id: 'reference', kind: 'tool', call: { name: 'file.read', input: { path: 'input.txt' } } }] } } : { action: 'status' } },
  ]
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length, call = calls[index]
    requests.push(structuredClone(request))
    const toolCalls = call ? [{ id: 'call-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: 'response-' + index,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: call ? '' : '已核对。', ...(call ? { tool_calls: toolCalls.map(item => ({
        id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText },
      })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  cleanup.push(() => engine.shutdown())
  const documents = [{ documentId: snapshot.documentId, writable: [{ kind: 'document' as const }], selection: [focus === 'range' ? range : object] }]
  const start = await engine.start({ conversationId: 'focused', taskId: 'focused', instruction: '核对选中内容、工作区文件与 workflow 状态。',
    selection, documents, permission: 'workspace', workspaceRoot, ...(focus === 'explicit-workflow' ? { orchestration: 'workflow' as const } : { skills: ['edit-content'] }) })
  const run = await engine.wait(start.runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  const initial = requests[0]!.tools!, names = initial.map(item => item.name)
  expect(names).toEqual(expect.arrayContaining(['read', 'text.replace', 'object.compose', 'file.read', 'programmatic.execute', 'tools.load']))
  expect(names).not.toContain('object.insert')
  expect(names.filter(name => name.startsWith('file.') && name !== 'file.save')).toEqual(['file.read'])
  expect(names.includes('workflow')).toBe(focus === 'explicit-workflow')
  expect(names.includes('project.apply')).toBe(focus !== 'range')
  if (focus !== 'range') {
    const schema = JSON.stringify(initial.find(tool => tool.name === 'project.apply')!.inputSchema)
    for (const field of ['edits', 'content', 'from']) expect(schema).toContain('"' + field + '"')
    expect(schema).not.toContain('pagesFrom')
  }
  expect(requests[1]!.tools).toEqual(initial)
  expect(run.tools[0]!.result).toMatchObject({ kind: 'read', data: { loaded: [],
    tools: expect.arrayContaining([{ name: 'file.list' }, { name: 'workflow' }]) } })
  expect(run.tools[1]!.result).toMatchObject({ kind: 'read', data: { unavailable: [] } })
  for (const request of requests.slice(2)) {
    expect(request.tools).toContainEqual(workflowTool)
    expect(request.tools!.find(tool => tool.name === 'project.apply')!.inputSchema).toEqual(describeTools(['project.apply'])[0]!.schema)
    expect(request.tools!.some(tool => tool.name === 'file.list')).toBe(true)
    expect(request.tools!.some(tool => tool.name === 'file.write')).toBe(false)
  }
  expect(JSON.stringify(run.tools[2]!.result)).toContain('input.txt')
  expect(run.tools[3]!.result).toMatchObject({ kind: 'read' })
  if (focus === 'explicit-workflow') expect(run.workflow?.status).toBe('completed')
  expect(run.input.documents).toEqual(documents)
  expect(run.input.permission).toBe('workspace')
})

it('keeps focused MCP file discovery distinct from read-only authorization', async () => {
  const { directory, host, snapshot, workspaceRoot } = await fixture()
  const mcp = await residentMcpFixture({ directory, host, workspaceRoot, settings: { permission: 'read-only' } })
  cleanup.push(mcp.close)
  const { documentId, epoch, revision } = snapshot
  mcp.ui.state = { workspaceId: 'space', activeDocumentId: documentId, selection: { documentId, epoch, revision, targets: [range] } }
  const client = await mcp.connect()
  const names = async () => (await client.listTools()).tools.map(tool => tool.name)
  expect((await callTool(client, 'workbench.state')).isError).toBe(false)
  const initial = await names()
  expect(initial).toContain('file.read')
  expect(initial).not.toContain('file.list')
  const directoryReply = await callTool(client, 'tools.load')
  const directoryNames = directoryReply.structuredContent.result.data.tools.map((tool: { name: string }) => tool.name)
  expect(directoryNames).toContain('file.list')
  expect(directoryNames).not.toContain('file.write')
  expect(await names()).toEqual(initial)
  const expanded = await callTool(client, 'tools.load', { names: ['file.list', 'file.write'] })
  expect(expanded.structuredContent.result.data).toMatchObject({ tools: [{ name: 'file.list', inputSchema: expect.any(Object) }],
    unavailable: [{ name: 'file.write' }] })
  expect((await names()).filter(name => !initial.includes(name))).toEqual(['file.list'])
  expect(JSON.stringify((await callTool(client, 'file.list')).structuredContent.result)).toContain('input.txt')
})

it('exposes composition for GLX contexts and on demand elsewhere', () => {
  for (const profile of ['general', 'office', 'glx', 'glx-page', 'content-edit', 'text'] as const) {
    const allowed = ['object.compose']
    expect(visibleRunToolNames(allowed, new Set(), profile)).toEqual(profile === 'general' || profile === 'office' ? [] : allowed)
    expect(visibleRunToolNames(allowed, new Set(), profile, new Set(allowed))).toEqual(allowed)
  }
})

it('lets a fixed ACP client expand the focused project writer and apply its full input through tools.call', async () => {
  const { directory, host, snapshot, workspaceRoot } = await fixture()
  const conversations = new ConversationStore({ directory: path.join(directory, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath: await realpath(workspaceRoot), managed: false, authorization: 'user-selected' })
  const { conversationId } = await conversations.createConversation({ workspaceId: 'space', conversationId: 'focused' })
  const service = new ExternalMcpService({
    settings: { read: async () => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask' }), update: async () => { throw new Error('unexpected write') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: value => realpath(value), uiState: async () => ({ workspaceId: 'space' }), appendEvent: async () => undefined,
    confirm: async () => { throw new Error('unexpected approval') }, transportToken: 'test-private-token',
    managedConversation: { workspaceId: 'space', conversationId, linkRun: async () => conversationId },
  })
  cleanup.push(() => service.close())
  await service.start()
  const { sessionId } = await service.initialize({ name: 'fixed', version: '1' })
  const call = { requestId: 1, delivery: Promise.resolve(true), notify: () => undefined }
  const list = async () => (await service.request(sessionId, { ...call, method: 'tools/list', params: {} }) as { tools: { name: string; inputSchema: unknown }[] }).tools
  const invoke = async (name: string, input: object) => await service.request(sessionId,
    { ...call, method: 'tools/call', params: { name, arguments: input } }) as ResidentToolReply
  const initial = (await list()).map(tool => tool.name)
  expect(initial).toEqual(expect.arrayContaining(['tools.load', 'tools.call']))
  expect(initial).not.toContain('project.apply')
  await service.prepareManagedTask({ documents: [{ documentId: snapshot.documentId, writable: [{ kind: 'document' }], selection: [object] }] })
  const focused = (await list()).find(tool => tool.name === 'project.apply')!.inputSchema
  expect(focused).toHaveProperty('properties.edits')
  expect(focused).not.toHaveProperty('properties.operations')
  const expanded = await invoke('tools.load', { names: ['project.apply'] })
  expect(expanded.structuredContent.result.data.tools).toMatchObject([
    { name: 'project.apply', inputSchema: mcpObjectInputSchema(describeTools(['project.apply'])[0]!.schema) },
  ])
  expect(expanded.structuredContent.result.data.tools[0].inputSchema).toHaveProperty('properties.operations')
  expect((await invoke('tools.call', { name: 'project.read', input: { path: 'project.json' } })).isError).toBe(false)
  const applied = await invoke('tools.call', { name: 'project.apply', input: {
    operations: [{ path: 'project.json', content: JSON.stringify({ title: 'Via ACP' }) }],
  } })
  expect(applied.isError, JSON.stringify(applied.structuredContent.result)).toBe(false)
  expect(await host.internalAPI.read(snapshot.documentId)).toMatchObject({ model: { project: { title: 'Via ACP' } }, undoDepth: 1 })
})
