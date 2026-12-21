// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { connectedOrdinaryTools } from '../../src/core/tools/ordinaryTools'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { CHATGPT_RESPONSES_BASE_URL } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { ordinaryExternalCall } from '../../src/core/tools/ordinaryInput'
import { webSearchSources } from '../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture-model', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'https://fixture.invalid/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' },
} }
it.each(['openai-chat', 'openai-responses', 'chatgpt-responses', 'anthropic-messages'] as const)(
  'keeps the complete %s connection within the static tool budget', protocol => {
    const connection = { ...selection.connection, protocol, ...(protocol === 'chatgpt-responses' ? {
      auth: { kind: 'oauth' as const, credentialRef: 'fixture' }, baseURL: CHATGPT_RESPONSES_BASE_URL } : {}) }
    for (const external of [false, true]) {
      const tools = connectedOrdinaryTools({ web: external, images: external })
      const packet = JSON.parse(serializeModelPayload({ selection: { ...selection, connection, outputLimit: 1024 },
        tools, messages: [{ role: 'user', content: '离线测试' }] }))
      expect(packet).not.toHaveProperty('additional_tools')
      expect(packet.tools).toHaveLength(12)
      expect(Buffer.byteLength(JSON.stringify({ tools: packet.tools }))).toBeLessThanOrEqual(15_000)
    }
  })

const url = 'https://example.invalid/entry'
const hit = { title: '公开来源', url, sourceId: 'result-1' }

async function run(actions: { name: string; input: unknown }[], deny = false, professional = false) {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-external-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const host = new DocumentHostService(join(root, 'journal'))
  const search = vi.fn(async () => ({ status: 'results', results: [hit] }))
  const open = vi.fn(async () => ({ status: 'opened', text: '离线网页替身', source: hit }))
  const generate = vi.fn(async () => { throw new Error('不应重复发送图片作业') })
  const imageConnection = vi.fn(() => { throw new Error('未授权的图片连接') })
  host.tools.configureHostServices({ web: { search, open }, images: { selection: imageConnection, run: generate,
    async read() { throw Object.assign(new Error('无此作业'), { code: 'unknown-image-job' }) }, async stop() { throw new Error('无此作业') },
    async readResource() { throw new Error('无此资源') } } })
  const approvals: string[] = [], packets: ModelRequest[] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(request) {
      const step = actions[packets.length]
      const calls = step ? [{ id: 'call-' + packets.length, name: step.name, argumentsText: JSON.stringify(step.input) }] : []
      packets.push(structuredClone(request))
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'offline-' + packets.length,
        actualModel: 'fixture', nativeResponse: {}, finishReason: step ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: step ? '' : '已核对实际结果。', ...(step ? { tool_calls: calls.map(call => ({
          id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    } } })
  engine.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval') {
      if (event.data.toolName) approvals.push(event.data.toolName)
      void engine.decide({ runId: event.runId, callId: event.itemId, decision: deny ? 'deny' : 'allow' })
    }
  })
  const { runId } = await engine.start({ conversationId: 'demo', taskId: 'task', instruction: '核对资料', selection,
    documents: [], workspaceRoot: root, permission: deny && !professional ? 'ask' : 'workspace',
    ...(professional && { orchestration: 'workflow' as const }) })
  const record = await engine.wait(runId)
  return { record, packets, approvals, search, open, generate, imageConnection }
}

const search = { name: 'file.grep', input: { source: 'web', query: '资料' } }
const create = { name: 'file.write', input: { mode: 'create', kind: 'image', prompt: '海岸线' } }

it('does not dispatch external services based on local content, path or a hidden service name', () => {
  expect(ordinaryExternalCall('file.write', { mode: 'create', path: 'asset.png', content: '生成一张图片' })).toBeUndefined()
  expect(ordinaryExternalCall('file.read', { path: url })).toBeUndefined()
  expect(ordinaryExternalCall('image.generate', { prompt: '海岸线' })).toBeUndefined()
  expect(() => ordinaryExternalCall('file.write', { ...create.input, path: 'x.png' })).toThrow()
  expect(() => ordinaryExternalCall('file.grep', { ...search.input, path: 'secret.md' })).toThrow()
  expect(ordinaryExternalCall('file.write', { ...create.input, references: ['approved'] }))
    .toEqual({ name: 'image.edit', input: { prompt: '海岸线', references: ['approved'] } })
})

it('uses the same tool definitions and real source references for search, open and unavailable image generation', async () => {
  const f = await run([search, { name: 'file.read', input: { source: 'web', sourceId: hit.sourceId } }, create])
  expect(f.search).toHaveBeenCalledWith(expect.objectContaining({ query: '资料' }))
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({ sourceId: hit.sourceId }))
  expect(webSearchSources(f.record.tools[0].call.name, f.record.tools[0].result)).toEqual([{ title: hit.title, url }])
  expect(f.approvals).toContain('image.generate')
  expect(f.imageConnection).toHaveBeenCalledOnce()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[2].result).toMatchObject({ kind: 'error' })
  const definitions = f.packets.map(packet => JSON.parse(serializeModelRequest(packet)).tools)
  expect(definitions.length).toBeGreaterThanOrEqual(4)
  for (const tools of definitions) {
    expect(tools).toEqual(definitions[0])
    expect(tools.length).toBeLessThanOrEqual(12)
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThanOrEqual(15_000)
  }
})

it('rejects image service work before any image delivery or file operation on denial', async () => {
  const f = await run([create], true)
  expect(f.approvals, JSON.stringify(f.record.tools[0])).toEqual(['image.generate'])
  expect(f.imageConnection).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[0].result).toMatchObject({ kind: 'error', code: 'user-denied' })
})

it('requires a separate image decision on the built-in professional path under workspace permission', async () => {
  const f = await run([{ name: 'tools.load', input: { names: ['image.generate'] } },
    { name: 'image.generate', input: { prompt: '海岸线' } }], true, true)
  expect(f.approvals, JSON.stringify(f.record.tools[1]?.result)).toEqual(['image.generate'])
  expect(f.imageConnection).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.record.tools[1].result).toMatchObject({ kind: 'error', code: 'user-denied' })
})
