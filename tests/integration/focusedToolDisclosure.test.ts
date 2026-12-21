// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describeTools, visibleRunToolNames } from '../../src/core/tools/ToolCatalog'
import { workflowTool } from '../../src/core/tools/WorkflowTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { mcpObjectInputSchema } from '../../src/main/workbench/external/mcpObjectInputSchema'
import { createBlankGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { callTool, residentMcpFixture } from '../helpers/residentMcpFixture'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
const range = { kind: 'markdown-range' as const, from: 0, to: 2 }

async function fixture(glx = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'focused-disclosure-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const workspaceRoot = path.join(directory, 'space')
  await mkdir(workspaceRoot)
  await writeFile(path.join(workspaceRoot, 'input.txt'), 'sample')
  const host = new DocumentHostService(path.join(directory, 'documents'))
  cleanup.push(() => closeTestDocuments(host))
  const filename = path.join(workspaceRoot, glx ? 'focus.glx' : 'focus.md')
  await writeFile(filename, glx ? await createBlankGlxBytes('开始') : '示例文字')
  const snapshot = await host.open(filename)
  return { directory, host, snapshot, workspaceRoot }
}

it.each(['range', 'explicit-workflow'] as const)('discloses real definitions on demand for %s and keeps the captured grants', async focus => {
  const { directory, host, snapshot, workspaceRoot } = await fixture()
  const requests: ModelRequest[] = []
  const calls = [
    { name: 'tools.load', input: {} },
    { name: 'tools.load', input: { names: ['file.list', 'workflow', 'project.edit', 'project.apply'] } },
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
  const documents = [{ documentId: snapshot.documentId, writable: [range], selection: [range] }]
  const start = await engine.start({ conversationId: 'focused', taskId: 'focused', instruction: '核对选中内容、工作区文件与 workflow 状态。',
    selection, documents, permission: 'workspace', workspaceRoot, ...(focus === 'explicit-workflow' ? { orchestration: 'workflow' as const } : {}) },
    undefined, undefined, focus === 'range' ? { delegatedBy: { runId: 'parent', jobId: 'range' } } : undefined)
  const run = await engine.wait(start.runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  const initial = requests[0]!.tools!, names = initial.map(item => item.name)
  expect(names).toEqual(expect.arrayContaining(['read', 'text.replace', 'file.read', 'programmatic.execute', 'tools.load']))
  expect(names).not.toContain('object.insert')
  expect(names.filter(name => name.startsWith('file.') && name !== 'file.save')).toEqual(['file.read'])
  expect(names.includes('workflow')).toBe(focus === 'explicit-workflow')
  expect(names).not.toContain('project.edit')
  expect(names).not.toContain('project.apply')
  expect(requests[1]!.tools).toEqual(initial)
  expect(run.tools[0]!.result).toMatchObject({ kind: 'read', data: { loaded: [],
    tools: expect.arrayContaining(focus === 'explicit-workflow' ? [{ name: 'file.list' }] : [{ name: 'file.list' }, { name: 'workflow' }]) } })
  expect(run.tools[1]!.result).toMatchObject({ kind: 'read', data: { unavailable: [
    { name: 'project.edit', code: 'service-unavailable' }, { name: 'project.apply', code: 'unknown-tool' },
  ] } })
  for (const request of requests.slice(2)) {
    expect(request.tools).toContainEqual(workflowTool)
    for (const unavailable of ['project.edit', 'project.apply']) expect(request.tools!.some(tool => tool.name === unavailable)).toBe(false)
    expect(request.tools!.some(tool => tool.name === 'file.list')).toBe(true)
    expect(request.tools!.some(tool => tool.name === 'file.write')).toBe(false)
  }
  expect(JSON.stringify(run.tools[2]!.result)).toContain('input.txt')
  expect(run.tools[3]!.result).toMatchObject({ kind: 'read' })
  if (focus === 'explicit-workflow') expect(run.workflow?.status).toBe('completed')
  expect(run.input.documents).toEqual(documents)
  expect(run.input.permission).toBe('workspace')
  const after = await host.internalAPI.read(snapshot.documentId)
  expect(after).toMatchObject({ epoch: snapshot.epoch, revision: snapshot.revision, dirty: snapshot.dirty,
    undoDepth: snapshot.undoDepth, redoDepth: snapshot.redoDepth, binding: snapshot.binding })
  expect(after.model).toEqual(snapshot.model)
})

it('keeps focused MCP file discovery distinct from read-only authorization', async () => {
  const { directory, host, snapshot, workspaceRoot } = await fixture()
  const mcp = await residentMcpFixture({ directory, host, workspaceRoot, settings: { permission: 'read-only' } })
  cleanup.push(mcp.close)
  const { documentId, epoch, revision } = snapshot
  mcp.ui.state = { workspaceId: 'space', activeDocumentId: documentId, selection: { documentId, epoch, revision, targets: [range] } }
  const client = await mcp.connect()
  const names = async () => (await client.listTools()).tools.map(tool => tool.name)
  const state = await callTool(client, 'workbench.state')
  expect(state.isError, JSON.stringify(state.structuredContent.result)).toBe(false)
  expect(state.structuredContent.result.data).toMatchObject({ activeDocument: { documentId, writable: false },
    selection: { targets: [{ kind: 'markdown-range', target: expect.any(String) }] } })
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

it('shows project editing initially only for a writable GLX profile, with explicit discovery for other profiles', () => {
  for (const profile of ['general', 'office', 'glx', 'glx-page', 'content-edit', 'text'] as const) {
    const allowed = ['project.edit']
    expect(visibleRunToolNames(allowed, new Set(), profile)).toEqual(profile === 'glx' ? allowed : [])
    expect(visibleRunToolNames(allowed, new Set(), profile, new Set(allowed))).toEqual(allowed)
    expect(visibleRunToolNames([], new Set(['layout']), profile, new Set(allowed))).toEqual([])
  }
})

it('keeps a read-only GLX selection read-only through MCP discovery and a direct bridge call', async () => {
  const { directory, host, snapshot, workspaceRoot } = await fixture(true)
  const mcp = await residentMcpFixture({ directory, host, workspaceRoot, settings: { permission: 'read-only' } })
  cleanup.push(mcp.close)
  const { documentId, epoch, revision } = snapshot
  mcp.ui.state = { workspaceId: 'space', activeDocumentId: documentId,
    selection: { documentId, epoch, revision, targets: [], glxSelection: { pageId: 'start', blockIds: [] } } }
  const client = await mcp.connect('read-only')
  const state = await callTool(client, 'workbench.state')
  expect(state.structuredContent.result).toMatchObject({ kind: 'read', data: { activeDocument: { documentId, writable: false } } })
  const expanded = await callTool(client, 'tools.load', { names: ['project.edit', 'file.write'], families: ['layout'] })
  expect(expanded.structuredContent.result.data).toMatchObject({ tools: [], loaded: [], unavailable: [
    { name: 'project.edit', code: 'service-unavailable' }, { name: 'file.write', code: 'service-unavailable' },
  ] })
  expect((await callTool(client, 'tools.call', { name: 'project.edit', input: {
    operationId: 'forbidden', expectedRevision: revision, operations: [{ op: 'page.update', pageId: 'start', patch: { title: '错写' } }],
  } })).isError).toBe(true)
  const current = await callTool(client, 'file.read', { source: 'project', section: 'deck' })
  expect(current.structuredContent.result).toMatchObject({ kind: 'read', data: { revision, content: { pages: [{ title: '开始' }] } } })
  expect((await host.internalAPI.read(documentId)).undoDepth).toBe(0)
})

it('lets a fixed professional client expand the GLX writer and apply its full input through tools.call', async () => {
  const { directory, host, snapshot, workspaceRoot } = await fixture(true)
  const mcp = await residentMcpFixture({ directory, host, workspaceRoot, settings: { permission: 'workspace' } })
  cleanup.push(mcp.close)
  const { documentId, epoch, revision } = snapshot
  mcp.ui.state = { workspaceId: 'space', activeDocumentId: documentId,
    selection: { documentId, epoch, revision, targets: [], glxSelection: { pageId: 'start', blockIds: [] } } }
  const client = await mcp.connect('fixed')
  const invoke = (name: string, input: Record<string, unknown>) => callTool(client, name, input)
  const initial = (await client.listTools()).tools.map(tool => tool.name)
  expect(initial).toEqual(expect.arrayContaining(['tools.load', 'tools.call']))
  expect(initial).not.toContain('project.edit')
  const state = await invoke('workbench.state', {})
  expect(state.structuredContent.result).toMatchObject({ kind: 'read', data: { activeDocument: { documentId, writable: true },
    selection: { glxSelection: { pageId: 'start', blockIds: [] } } } })
  // Fixed clients need the actual parser definition in the tools.load reply.
  const expanded = await invoke('tools.load', { names: ['project.edit', 'project.apply'] })
  expect(expanded.structuredContent.result.data).toMatchObject({ tools: [
    { name: 'project.edit', inputSchema: mcpObjectInputSchema(describeTools(['project.edit'])[0]!.schema) },
  ], unavailable: [{ name: 'project.apply', code: 'unknown-tool' }] })
  const schema = expanded.structuredContent.result.data.tools[0].inputSchema
  expect(schema.required).toEqual(expect.arrayContaining(['operationId', 'expectedRevision', 'operations']))
  expect(schema.properties).not.toHaveProperty('edits')
  const read = await invoke('tools.call', { name: 'file.read', input: { source: 'project', section: 'deck' } })
  expect(read.structuredContent.result).toMatchObject({ kind: 'read', data: { revision, content: { pages: [{ id: 'start', title: '开始' }] } } })
  const observed = read.structuredContent.result.data
  const applied = await invoke('tools.call', { name: 'project.edit', input: {
    operationId: 'fixed-client-title', expectedRevision: observed.revision,
    operations: [{ op: 'page.update', pageId: observed.content.pages[0].id, patch: { title: 'Via MCP' } }],
  } })
  expect(applied.isError, JSON.stringify(applied.structuredContent.result)).toBe(false)
  const latest = await host.internalAPI.read(snapshot.documentId)
  expect(latest).toMatchObject({ revision: revision + 1, undoDepth: 1 })
  expect(modelToProjectData(latest.model).deck.pages[0].title).toBe('Via MCP')
})
