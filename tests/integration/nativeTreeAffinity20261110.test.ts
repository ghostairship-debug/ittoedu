// @vitest-environment node
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionAffinityConversation, type ExecutionAffinityIdentity } from '../../src/main/workbench/execution/executionSessionAffinity'
import { NativeTaskRunner, type NativeTaskRequest } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ChatGPTResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { providerSessionAffinityHeaders } from '../../src/main/workbench/providers/providerSessionAffinity'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
const selection: ModelSelection = { model: 'gpt-6-luna', connection: { id: 'fixture', revision: 1, provider: 'openai',
  protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

it('consumes one OAuth routing hint across actual native siblings and cold resume without copying parent history', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'native-affinity-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const rootSent = deferred(), releaseRoot = deferred()
  const wire: Array<{ body: string; sessionId: string | null }> = []
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const index = wire.length
    wire.push({ body: String(init?.body), sessionId: new Headers(init?.headers).get('session-id') })
    if (index === 0) { rootSent.resolve(); await releaseRoot.promise }
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      id: `fixture-${index}`, status: 'completed', model: 'fixture', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '冻结目标的文字结果已完成。' }] }],
    } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const provider = new ChatGPTResponsesProvider({ fetch,
    credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'fixture' }) })
  const makeEngine = () => {
    const host = new DocumentHostService(path.join(directory, 'documents'))
    return new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
      runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  }
  let engine = makeEngine()
  cleanups.push(async () => { releaseRoot.resolve(); await engine.shutdown() })
  let override: ModelSelection | undefined
  const runner = new NativeTaskRunner({ engine: () => engine, resolveSelection: async (_requested, inherited) => structuredClone(override ?? inherited) })
  const parent = await engine.start({ conversationId: 'root-conversation', taskId: 'root', instruction: '协调独立的文字分析。',
    selection, documents: [], permission: 'workspace', workspaceRoot: directory, capabilityProfile: 'general',
    context: [{ role: 'assistant', content: 'PRIVATE_PARENT_HISTORY_MUST_NOT_BE_FORKED' }] })
  await rootSent.promise
  const request = async (jobId: string): Promise<NativeTaskRequest> => {
    const copyRoot = path.join(directory, jobId); await mkdir(copyRoot)
    return { runId: parent.runId, jobId, taskId: jobId, copyRoot, permission: 'workspace', sources: [],
      intent: { goal: `独立局部目标 ${jobId}`, delivery: 'text', capabilityProfile: 'general' } }
  }
  const firstRequest = await request('first'), first = await runner.run(firstRequest)
  const second = await runner.run(await request('second'))
  expect(first, JSON.stringify(first)).toMatchObject({ status: 'verified', candidateComplete: true })
  expect(second).toMatchObject({ status: 'verified', candidateComplete: true })
  const firstRecord = (await engine.read(first.childRunId!))!, secondRecord = (await engine.read(second.childRunId!))!
  expect(firstRecord.input.conversationId).not.toBe(secondRecord.input.conversationId)
  expect(firstRecord.input.conversationId).not.toBe(parent.input.conversationId)
  expect(firstRecord.delegatedBy).toEqual({ runId: parent.runId, jobId: 'first' })
  const expected = providerSessionAffinityHeaders({ selection, sessionAffinity: { key: 'conversation:root-conversation:main' } })['session-id']
  expect(wire.slice(0, 3).map(item => item.sessionId)).toEqual([expected, expected, expected])
  for (const item of wire.slice(1, 3)) {
    expect(item.body).not.toContain('PRIVATE_PARENT_HISTORY_MUST_NOT_BE_FORKED')
    const body = JSON.parse(item.body)
    // Help text may name a related operation. Check actual callable schemas.
    const names = body.tools.map((t: { name: string }) => t.name)
    for (const name of ['office.inspect', 'project.apply']) expect(names).not.toContain(modelToolWireName(name))
    for (const key of ['sessionAffinity', 'prompt_cache_key', 'previous_response_id']) expect(body).not.toHaveProperty(key)
  }
  override = structuredClone(selection); override.model = 'gpt-6.1-sol'
  expect(await runner.run(await request('other-model'))).toMatchObject({ status: 'verified' })
  expect(wire[3].sessionId).not.toBe(expected)
  override = undefined
  releaseRoot.resolve(); expect((await engine.wait(parent.runId)).status).toBe('completed')
  await engine.shutdown()
  engine = makeEngine()
  const resumed = await runner.run({ ...firstRequest, resumeRunId: first.childRunId, userInitiatedResume: true })
  expect(resumed, JSON.stringify(resumed)).toMatchObject({ status: 'verified' })
  const resumedRecord = (await engine.read(resumed.childRunId!))!
  expect(resumedRecord.taskContinuedFrom).toBe(first.childRunId)
  expect(resumedRecord.input.conversationId).toBe(firstRecord.input.conversationId)
  expect(wire[4].sessionId).toBe(expected)
  expect(wire[4].body).not.toContain('PRIVATE_PARENT_HISTORY_MUST_NOT_BE_FORKED')
  expect(wire).toHaveLength(5)
  console.info('NATIVE_TREE_AFFINITY', JSON.stringify({ transportRequests: wire.length, sameTreeMainHint: true,
    differentModelIsolated: true, coldResumeStable: true, parentHistoryCopied: false, liveProviderCalls: 0 }))
}, 30_000)

it('uses only complete Main-owned delegation or same-conversation task lineage and falls back on broken metadata', async () => {
  const root: ExecutionAffinityIdentity = { runId: 'root', conversationId: 'root-conversation' }
  const child: ExecutionAffinityIdentity = { runId: 'child', conversationId: 'child-conversation', delegatedBy: { runId: 'root', jobId: 'job' } }
  const resumed: ExecutionAffinityIdentity = { runId: 'resumed', conversationId: 'child-conversation', taskContinuedFrom: 'child' }
  const byId = new Map([root, child].map(item => [item.runId, item]))
  const read = async (id: string) => byId.get(id) ?? null
  expect(await executionAffinityConversation(resumed, read)).toBe('root-conversation')
  expect(await executionAffinityConversation({ ...resumed, conversationId: 'unrelated' }, read)).toBe('unrelated')
  expect(await executionAffinityConversation({ ...child, delegatedBy: { runId: 'root', jobId: '' } }, read)).toBe('child-conversation')
  expect(await executionAffinityConversation(child, async () => null)).toBe('child-conversation')
  expect(await executionAffinityConversation(child, async () => { throw new Error('unreadable archive') })).toBe('child-conversation')
  expect(await executionAffinityConversation(child, async () => ({ ...root, runId: 'wrong' }))).toBe('child-conversation')
  expect(await executionAffinityConversation(child, async () => ({ ...root, delegatedBy: { runId: 'child', jobId: 'cycle' } }))).toBe('child-conversation')
  // A plain conversation-history continuation has no same-task identity to traverse.
  expect(await executionAffinityConversation({ runId: 'unrelated', conversationId: 'own' }, read)).toBe('own')
})
