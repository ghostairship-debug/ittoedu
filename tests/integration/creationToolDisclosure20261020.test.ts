// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { batchInputSchema, describeTools, toolRegistration } from '../../src/core/tools/ToolCatalog'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { serializeChatGPTResponsesRequest, CHATGPT_RESPONSES_BASE_URL } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelSelection, ModelJsonObject } from '../../src/shared/workbench/modelProvider'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelEvent, ModelProvider } from '../../src/shared/workbench/modelProvider'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5 }) })

it('keeps mixed discovery separate from the actual GLX document and programmatic grant', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'creation-disclosure-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'documents'))
  const edit = (id: string, revision: number, title: string) => ({
    operationId: id, expectedRevision: revision, operations: [{ op: 'page.update', pageId: 'start', patch: { title } }],
  })
  try {
    await host.tools.beginRun({ runId: 'new', actor: 'agent', documents: [], fileAccess: { workspaceRoot: root, permission: 'workspace' } })
    await host.tools.loadToolFamilies('new', ['layout'], ['project.edit', 'missing.tool'])
    const first = await host.tools.describeRun('new')
    expect(first.map(tool => tool.name)).not.toContain('project.edit')
    await host.tools.loadToolFamilies('new', ['layout'], ['missing.tool', 'project.edit'])
    expect(await host.tools.describeRun('new')).toEqual(first)
    expect(await host.tools.execute('new', 'no-target', { name: 'project.edit', input: edit('not-authorized', 0, 'NO WRITE') }))
      .toMatchObject({ kind: 'error' })
    expect(host.registry.size).toBe(0)
    const document = await host.createGlx(createGlxModel({ title: 'Original' }))
    await host.tools.attachRunDocument('new', document.documentId, true, 'initialize')
    expect((await host.tools.describeRun('new')).map(tool => tool.name)).toContain('project.edit')
    expect(await host.tools.execute('new', 'configure', { name: 'project.edit', input: edit('new', 0, 'Ready') }))
      .toMatchObject({ kind: 'read', data: { status: 'applied' } })
    await host.tools.stop('new')
    await host.tools.beginRun({ runId: 'external', actor: 'external', documents: [{ documentId: document.documentId, writable: [{ kind: 'document' }] }] })
    const call = { name: 'project.edit', input: edit('direct', 1, 'External direct') }
    expect(await host.tools.execute('external', 'direct', call)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const definitions = describeTools(['project.edit']).map(tool => ({
      name: tool.name, description: tool.description, inputSchema: tool.schema as ModelJsonObject,
    }))
    const runner = new ProgrammaticToolRunner({ async execute(input) {
      await input.call('project.edit', edit('programmatic', 2, 'Programmatic direct'))
      return { status: 'completed', value: 'done' }
    } })
    expect(await runner.execute({ runId: 'external', callId: 'ptc', code: '', definitions,
      executeTool: (callId, operation) => host.tools.execute('external', callId, operation) })).toMatchObject({ kind: 'read', data: { status: 'completed' } })
    const current = await host.internalAPI.read(document.documentId)
    expect(current.revision).toBe(3)
    expect(modelToProjectData(current.model).deck.pages[0].title).toBe('Programmatic direct')
    await host.tools.stop('external')
  } finally { await closeTestDocuments(host) }
})

it('serializes current professional inputs while canonical parsers still reject invalid edits', () => {
  const tools = describeTools(['project.edit', 'html.update', 'text.replace'])
  const valid = [
    { name: 'html.update', input: { target: 'object', text: 'A note' } },
    { name: 'text.replace', input: { target: 'button', content: '下一步' } },
  ]
  for (const operation of valid) expect(toolRegistration(operation.name)!.inputSchema.safeParse(operation.input).success).toBe(true)
  expect(batchInputSchema.safeParse({ operations: valid }).success).toBe(true)
  expect(batchInputSchema.safeParse({ operations: [{ ...valid[1], input: { target: 'button', content: 10 } }] }).success).toBe(false)
  expect(toolRegistration('project.edit')!.inputSchema.safeParse({ operationId: 'bad', expectedRevision: 0,
    operations: [{ op: 'block.resize', blockId: 'item', w: -1, h: 200 }] }).success).toBe(false)
  expect(tools.map(tool => tool.name).sort()).toEqual(['html.update', 'project.edit', 'text.replace'])
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const input = { selection, messages: [{ role: 'user' as const, content: 'fixture' }], tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.schema as ModelJsonObject })) }
  const chat = JSON.parse(serializeModelRequest(input))
  const oauth = JSON.parse(serializeChatGPTResponsesRequest({ ...input, selection: { ...selection,
    connection: { ...selection.connection, protocol: 'chatgpt-responses', baseURL: CHATGPT_RESPONSES_BASE_URL, auth: { kind: 'oauth', credentialRef: 'fixture' } } } }))
  expect(chat.tools.map((tool: any) => tool.function.parameters)).toEqual(oauth.tools.map((tool: any) => tool.parameters))
  expect(oauth).not.toHaveProperty('prompt_cache_key')
})

it('routes view observations and actions through the exact HTML document service without changing its author source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'creation-view-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'documents'))
  const source = '<button>Reveal</button>', filename = path.join(root, 'lesson.html')
  const session = await host.registry.open({ kind: 'file', path: filename, version: null, bindingVersion: 0 },
    async () => ({ kind: 'text', source, resources: { assets: {}, components: {} } }))
  const calls: Array<{ documentId: string; name: string; input: unknown }> = []
  host.tools.configureHostServices({ htmlActions: { async execute(_runId, document, action) {
    calls.push({ documentId: document.documentId, name: action.name, input: action.input })
    return { source: 'isolated-html-preview', identity: { ...document, loadId: 'load' }, structure: ['Revealed'], generation: calls.length,
      ...(action.name === 'html.observe' ? {} : { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
  }, async readResource() { throw new Error('No pixels in this routing test') } } })
  await host.tools.beginRun({ runId: 'view', actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { workspaceRoot: root, permission: 'workspace' } })
  const target = await host.tools.issueTarget('view', session.documentId, { kind: 'document' })
  const inspect = { x: 32.5, y: 18 }
  expect(await host.tools.execute('view', 'observe', { name: 'view.observe', input: { target, query: 'Reveal', inspect } })).toMatchObject({ kind: 'read' })
  expect(calls[0]).toMatchObject({ name: 'html.observe', input: { query: 'Reveal', inspect } })
  for (const step of [{ action: 'click', target: { handle: 'html-handle' } }, { action: 'input', target: { handle: 'html-input' }, value: 'Answer' }]) {
    expect(await host.tools.execute('view', step.action, { name: 'view.check', input: { steps: [step] } }))
      .toMatchObject({ kind: 'read', data: { actionReceipt: { application: 'applied' }, check: { observationStep: 0 } } })
  }
  expect(calls.map(call => call.name)).toEqual(['html.observe', 'html.click', 'html.input'])
  expect(calls.every(call => call.documentId === session.documentId)).toBe(true)
  expect(session.read()).toMatchObject({ revision: 0, model: { source } })
})

it('does not let an ordinary run reach other registrations through a guessed programmatic.execute call', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'creation-ptc-discovery-')); roots.push(root)
  const host = new DocumentHostService(path.join(root, 'documents'))
  const document = await host.internalAPI.create({ kind: 'markdown', source: 'Before', resources: { assets: {}, components: {} } }, 'draft.md')
  let turns = 0, invoked = false
  const provider: ModelProvider = { async *stream(request) {
    const tools = ++turns === 1 ? [{ id: 'ptc', name: 'programmatic.execute', argumentsText: '{"code":"inspect definitions"}' }] : []
    if (turns === 1) {
      const visible = request.tools?.map(tool => tool.name)
      expect(visible).toContain('file.read')
      expect(visible).toContain('file.write')
      expect(visible).not.toContain('programmatic.execute')
      expect(visible).not.toContain('course.configure')
    }
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture', actualModel: 'fixture', nativeResponse: {},
      finishReason: tools.length ? 'tool_calls' : 'stop', toolCalls: tools, assistant: { role: 'assistant', content: tools.length ? '' : 'Definitions checked',
        ...(tools.length ? { tool_calls: tools.map(tool => ({ id: tool.id, type: 'function', function: { name: tool.name, arguments: tool.argumentsText } })) } : {}) } } as ModelEvent
  } }
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
    accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const { ExecutionEngine } = await import('../../src/main/workbench/execution/ExecutionEngine')
  const engine = new ExecutionEngine({ provider, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(root, 'runs')), events: new ExecutionEventStore({ directory: path.join(root, 'events') }),
    programmatic: new ProgrammaticToolRunner({ async execute() {
      invoked = true
      return { status: 'completed', value: 'metadata' }
    } }) })
  const started = await engine.start({ conversationId: 'c', taskId: 't', instruction: 'Inspect tool definitions', selection, workspaceRoot: root,
    contentOutput: { kind: 'content', documentId: document.documentId, target: { kind: 'markdown-range', from: 0, to: 6 } },
    documents: [{ documentId: document.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 6 }] }] })
  const final = await engine.wait(started.runId)
  expect(final.tools[0]?.result, JSON.stringify(final.failure)).toMatchObject({ kind: 'error' })
  expect(invoked).toBe(false)
  await engine.shutdown()
})
