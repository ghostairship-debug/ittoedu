// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { boundedToolResult } from '../../src/core/tools/modelDeliveryBudget'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createDocumentJournal } from '../../src/main/workbench/documentJournal'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { callTool, residentMcpFixture } from '../helpers/residentMcpFixture'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selection: ModelSelection = { model: 'local-receipt-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused-local-fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
} }
function complete(request: ModelRequest, name?: string, input?: unknown): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = name ? [{ id: request.requestId, name, argumentsText: JSON.stringify(input) }] : []
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'local-response',
    actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: calls.length ? '' : '已收到操作结果。', ...(calls.length ? { tool_calls: calls.map(call => ({
      id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText },
    })) } : {}) } }
}

it('projects canonical receipts through public MCP and built-in messages while retaining raw transactions and authored reads', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-model-receipt-'))
  let mcp: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
  const host = new DocumentHostService(path.join(directory, 'documents'))
  let engine: ExecutionEngine | undefined
  try {
    const workspaceRoot = path.join(directory, 'workspace')
    await mkdir(workspaceRoot)
    const document = await host.createGlx(createGlxModel({ title: 'Receipt', entry: 'index.html', files: {
      'index.html': Buffer.from('<link href="theme.css" rel="stylesheet"><main>Receipt</main>'),
      'theme.css': Buffer.from('.lesson { color: red; }'),
    } }))
    const originalExecute = host.tools.execute.bind(host.tools), gatewayReplies: ToolResult[] = []
    const execute = vi.spyOn(host.tools, 'execute').mockImplementation(async (...args) => {
      const result = await originalExecute(...args)
      if (args[2].name === 'file.patch') gatewayReplies.push(result)
      return result
    })
    mcp = await residentMcpFixture({ host, directory, workspaceRoot })
    mcp.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId }
    const client = await mcp.connect('receipt-projection')
    await callTool(client, 'workbench.state')
    const read = await callTool(client, 'file.read', { source: 'project', path: 'theme.css' })
    expect(read.isError, JSON.stringify(read.structuredContent.result)).toBe(false)
    expect(read.structuredContent.result.data.content).toBe('.lesson { color: red; }')
    const externalCss = '.lesson { color: blue; }'
    const reply = await callTool(client, 'file.patch', { source: 'project', path: 'theme.css', oldText: 'red', newText: 'blue' })
    expect(reply.isError, JSON.stringify(reply.structuredContent.result)).toBe(false)
    const external = gatewayReplies[0]!
    expect(external).toMatchObject({ kind: 'read', data: { path: 'theme.css', status: 'applied', documentId: document.documentId } })
    const expectedExternal = modelToolResult('file.patch', external)
    expect(reply.structuredContent.result).toEqual(expectedExternal)
    expect(reply.content).toEqual([])

    let turns = 0
    const requests: ModelRequest[] = []
    const builtinCss = '.lesson { color: green; }'
    const provider: ModelProvider = { async *stream(request) {
      requests.push(structuredClone(request))
      yield ++turns === 1 ? complete(request, 'file.read', { source: 'project', path: 'theme.css' })
        : turns === 2 ? complete(request, 'file.patch', { source: 'project', path: 'theme.css', oldText: 'blue', newText: 'green' })
          : complete(request)
    } }
    const runs = new ExecutionRunStore(path.join(directory, 'runs'))
    engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs,
      events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
    const started = await engine.start({ conversationId: 'receipt-projection', taskId: 'receipt-projection',
      instruction: 'Apply the theme', selection, workspaceRoot, permission: 'workspace',
      documents: [{ documentId: document.documentId, writable: [{ kind: 'document' }] }] })
    const finished = await engine.wait(started.runId)
    expect(finished.status).toBe('completed')
    const tool = finished.tools.find(item => item.call.name === 'file.patch')!
    const builtin = gatewayReplies[1]!
    expect(tool.result).toEqual(builtin)
    expect((await runs.read(started.runId))!.tools.find(item => item.call.name === 'file.patch')!.result).toEqual(builtin)
    const message = requests.at(-1)!.messages.find(item => item.role === 'tool' && item.tool_call_id === tool.providerCallId)!
    expect(JSON.parse(String(message.content))).toEqual(modelToolResult('file.patch', builtin))

    const journal = await createDocumentJournal({ directory: path.join(directory, 'documents') }).inspect(document.documentId)
    expect(finished.tools[0]?.result).toMatchObject({ kind: 'read', data: { content: externalCss } })
    for (const [index, css] of [externalCss, builtinCss].entries()) {
      const raw = gatewayReplies[index]
      if (raw.kind !== 'read') throw new Error('Expected an original-file receipt')
      const data = raw.data as { operationId: string; path: string; version: string }
      expect(data).toMatchObject({ documentId: document.documentId, epoch: document.epoch,
        beforeRevision: index, revision: index + 1, persistence: 'recoverable', status: 'applied',
        path: 'theme.css', version: expect.any(String) })
      const original = await host.internalAPI.lookup(document.documentId, data.operationId)
      expect(original).toMatchObject({ status: 'applied', beforeRevision: index, revision: index + 1,
        projectSource: { path: data.path, version: data.version } })
      expect(journal?.operations.find(item => item.operationId === data.operationId)?.result).toEqual(original)
      const snapshot = host.registry.get(document.documentId).readRevision(index + 1)!
      expect(modelToProjectData(snapshot.model).files['theme.css']).toBe(css)
      expect(raw.data).not.toHaveProperty('input')
      expect(JSON.stringify(raw)).not.toContain(css)
    }
    const authored = { kind: 'read' as const, data: { text: '作者原文',
      receipt: { appliedChanges: { changes: [{ value: 'authored value' }] } }, appliedChanges: 'authored field' } }
    expect(modelToolResult('file.read', authored)).toBe(authored)
    expect(modelToolResult('file.patch', authored)).toBe(authored)
    const large = { ...authored, data: { ...authored.data, text: authored.data.text.repeat(12_000) } }
    const original = structuredClone(large)
    for (const name of ['file.read', 'file.patch']) {
      const delivered = modelToolResult(name, large)
      expect(delivered).toEqual(boundedToolResult(name, large))
      expect(delivered).toMatchObject({ modelDelivery: { complete: false } })
      expect(large).toEqual(original)
    }
    const current = await host.internalAPI.read(document.documentId)
    expect(current).toMatchObject({ revision: 2, undoDepth: 2 })
    expect(modelToProjectData(current.model).files['theme.css']).toBe(builtinCss)
    expect(execute.mock.calls.filter(args => args[2].name === 'file.patch')).toHaveLength(2)
  } finally {
    vi.restoreAllMocks()
    await engine?.shutdown()
    await mcp?.close()
    await closeTestDocuments(host)
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

it.each(['committed', 'not_committed', 'unchanged', 'unknown'] as const)(
  'projects %s HTML/original bytes through both message exits without changing raw run results', async commit => {
    const directory = await mkdtemp(path.join(tmpdir(), 'creation-apply-input-'))
    let mcp: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
    const host = new DocumentHostService(path.join(directory, 'documents'))
    let engine: ExecutionEngine | undefined
    try {
      const workspaceRoot = path.join(directory, 'workspace')
      await mkdir(workspaceRoot)
      const document = await host.createGlx(createGlxModel({ title: 'Input' }))
      const source = '<html><body>原件正文不能随回执回传</body></html>'
      // A retained pre-migration operation can still contain its raw request.
      const data = { commit, usability: commit === 'not_committed' ? 'unusable' : commit === 'unknown' ? 'unverified' : 'usable',
        delivery: 'not_requested', insertedIds: [], diagnostics: [{ code: 'fixture-diagnostic', level: 'warning', message: '下一步读取目标', repairable: true }],
        input: { intent: 'content', target: { kind: 'instance', instanceId: 'fixture-target' },
          source: { kind: 'html', html: source, original: { filename: 'experiment.html', mimeType: 'text/html', bytes: new TextEncoder().encode(source) } } },
        ...(commit === 'committed' ? { receipt: { status: 'applied', documentId: document.documentId, operationId: 'fixture-operation',
          beforeRevision: 0, revision: 1, persistence: 'recoverable', appliedChanges: { affectedTargets: ['fixture-target'],
            changes: [{ path: ['instances', 'fixture-target', 'data'], exists: true, value: source }] } } } : {}) }
      const raw: ToolResult = { kind: 'read', data: { ...data, path: 'pages/02-实验.html' } }
      const before = structuredClone(raw)
      const originalExecute = host.tools.execute.bind(host.tools)
      vi.spyOn(host.tools, 'execute').mockImplementation(async (...args) =>
        args[2].name === 'file.patch' ? raw : originalExecute(...args))
      // The host result is a fixture; the two public message carriers and raw run persistence are real.
      mcp = await residentMcpFixture({ host, directory, workspaceRoot })
      mcp.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId }
      const client = await mcp.connect(`input-${commit}`)
      await callTool(client, 'workbench.state')

      const input = { source: 'project', path: 'index.html', oldText: 'fixture', newText: 'updated' }
      const reply = await callTool(client, 'file.patch', input)
      const expected = modelToolResult('file.patch', raw)
      expect(reply.structuredContent.result).toEqual(expected)
      expect(reply.content).toEqual([])

      let turns = 0
      const provider: ModelProvider = { async *stream(request) {
        yield ++turns === 1 ? complete(request, 'file.patch', input) : complete(request)
      } }
      const runs = new ExecutionRunStore(path.join(directory, 'runs'))
      engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs,
        events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
      const started = await engine.start({ conversationId: `input-${commit}`, taskId: `input-${commit}`,
        instruction: 'Apply the content', selection, workspaceRoot, permission: 'workspace',
        documents: [{ documentId: document.documentId, writable: [{ kind: 'document' }] }] })
      const finished = await engine.wait(started.runId)
      const tool = finished.tools.find(item => item.call.name === 'file.patch')!
      const message = finished.messages.find(item => item.role === 'tool' && item.tool_call_id === tool.providerCallId)!
      expect(JSON.parse(String(message.content))).toEqual(expected)
      // wait() reads the existing JSON checkpoint: compare every raw value in that carrier, including all byte indices.
      expect(tool.result).toEqual(JSON.parse(JSON.stringify(raw)))
      expect((await runs.read(started.runId))!.tools.find(item => item.call.name === 'file.patch')!.result).toEqual(JSON.parse(JSON.stringify(raw)))
      expect(JSON.stringify(expected)).not.toContain(source)
      expect(expected).not.toHaveProperty('data.input')
      expect((expected as any).data).toMatchObject({ commit: data.commit, usability: data.usability, diagnostics: data.diagnostics, path: 'pages/02-实验.html' })
      expect(raw).toEqual(before)
      expect((raw as any).data.input.source.original.bytes).toEqual(new TextEncoder().encode(source))
    } finally {
      vi.restoreAllMocks()
      await engine?.shutdown()
      await mcp?.close()
      await closeTestDocuments(host)
      await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
