// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, resolveExportDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelFailure, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode } from '../../src/shared/workbench/workflow'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })
const selection: ModelSelection = { model: 'workflow-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused-workflow-fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
} }
type Reply = { content?: string; calls?: ModelToolCall[]; finishReason?: string; failure?: ModelFailure }
type Step = (request: ModelRequest, turn: number) => Reply | Promise<Reply>
type Stage = { current: null | { id: string; task: string; inputs: Record<string, { status: string; sourceId?: string; output?: unknown }> }; revision: number; needsReview: boolean }
const agent = (id: string, task: string, needs?: string[]): WorkflowNode => ({ id, kind: 'agent', task, ...(needs ? { needs } : {}) })
const graph = (nodes: WorkflowNode[]): WorkflowDefinition => ({ schemaVersion: 2, name: 'integration workflow', nodes })
const ref = (node: string, ...segments: string[]) => ({ $ref: { node, ...(segments.length ? { path: segments } : {}) } })
const stages = () => graph([agent('understand', '确认需要保留的原始结构'), agent('finish', '根据前阶段成果完成交付', ['understand'])])

function response(request: ModelRequest, reply: Reply): ModelEvent {
  if (reply.failure) return { type: 'response.failed', requestId: request.requestId, sequence: 1, failure: reply.failure }
  const calls = (reply.calls ?? []).map((call, index) => ({ id: `${request.requestId}-call-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: reply.finishReason ?? (calls.length ? 'tool_calls' : 'stop'), nativeResponse: {}, toolCalls: calls,
    ...(reply.finishReason === 'length' ? { finishDetails: { reason: 'max_output_tokens', limit: 'output' as const } } : {}),
    assistant: { role: 'assistant', content: reply.content ?? (calls.length ? '' : '已完成当前阶段。'),
      ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function currentStage(request: ModelRequest): Stage {
  const text = request.messages.map(message => message.content).filter((value): value is string => typeof value === 'string' && value.startsWith('当前 Workflow 阶段')).at(-1)
  if (!text) throw new Error('Provider did not receive the current workflow stage')
  return JSON.parse(text.slice(text.indexOf('\n') + 1)) as Stage
}
function lastReceipt(request: ModelRequest): any {
  const message = request.messages.filter(message => message.role === 'tool').at(-1)
  return message ? JSON.parse(String(message.content)) : undefined
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

/** Pause the actual settlement read only while the actual stage finisher owns it. */
function holdStageSettlement(engine: ExecutionEngine) {
  const boundary = engine as unknown as {
    settlementRecord(record: ExecutionRunRecord): Promise<ExecutionRunRecord>
    finishWorkflowAgent(...args: unknown[]): Promise<boolean>
  }
  const settle = boundary.settlementRecord.bind(boundary), finish = boundary.finishWorkflowAgent.bind(boundary)
  const entered = deferred(), release = deferred()
  let inStage = false, held = false
  vi.spyOn(boundary, 'finishWorkflowAgent').mockImplementation(async (...args) => {
    inStage = true
    try { return await finish(...args) } finally { inStage = false }
  })
  vi.spyOn(boundary, 'settlementRecord').mockImplementation(async record => {
    const result = await settle(record)
    if (inStage && !held) { held = true; entered.resolve(); await release.promise }
    return result
  })
  cleanups.push(async () => release.resolve())
  return { entered, release }
}

async function fixture(initialStep: Step) {
  const directory = await mkdtemp(path.join(tmpdir(), 'workflow-engine-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const runsDirectory = path.join(directory, 'runs'), eventsDirectory = path.join(directory, 'events')
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(runsDirectory), requests: ModelRequest[] = [], providerErrors: unknown[] = []
  let step = initialStep, turn = 0, runId = ''
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    if (++turn > 20) throw new Error('Workflow fixture did not reach its intended terminal response')
    try { yield response(request, await step(request, turn)) }
    catch (error) { providerErrors.push(error); throw error }
  } }
  const newEngine = (store: ExecutionRunStore) => {
    const result = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs: store,
      events: new ExecutionEventStore({ directory: eventsDirectory }) })
    cleanups.push(() => result.shutdown())
    return result
  }
  const engine = newEngine(runs)
  const prepared = async (record: ExecutionRunRecord) => { runId = record.runId }
  const input = (patch: Partial<ExecutionStart> = {}, previous?: ExecutionRunRecord): ExecutionStart => ({
    conversationId: randomUUID(), instruction: '按当前授权完成任务，首次合格即交付', selection, documents: [], workspaceRoot, permission: 'workspace',
    ...(previous?.input ?? {}), ...patch, taskId: randomUUID(),
  })
  return { directory, workspaceRoot, runsDirectory, host, files, runs, engine, requests, providerErrors,
    get runId() { return runId }, input, prepared,
    coldEngine: () => newEngine(new ExecutionRunStore(runsDirectory)),
    setStep(value: Step) { step = value },
    async run(patch: Partial<ExecutionStart> = {}, previous?: ExecutionRunRecord, runner = engine) {
      turn = 0
      const started = previous ? await runner.resume(previous.runId, input(patch, previous), prepared) : await runner.start(input(patch), undefined, prepared)
      const ended = await runner.wait(started.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
    async seed(filename: string, content: string) { await writeFile(path.join(workspaceRoot, filename), content, 'utf8') },
    async text(filename: string) { return readFile(path.join(workspaceRoot, filename), 'utf8') },
  }
}

it('runs isolated mechanical branches through the real engine and writes fast output before the slow read settles', async () => {
  const release = deferred(), fastSeen = deferred()
  const h = await fixture(async request => {
    expect(await h.text('fast-out.txt')).toBe('FAST')
    expect(await h.text('slow-out.txt')).toBe('SLOW')
    expect(request.messages.some(message => String(message.content).startsWith('当前 Workflow 结果'))).toBe(true)
    return { content: '两份文件均已生成并核对。' }
  })
  await h.seed('fast.txt', 'FAST'); await h.seed('slow.txt', 'SLOW')
  const execute = h.files.execute.bind(h.files)
  const writes: string[] = []
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const [, name, input] = args
    if (name === 'file.read' && (input as any).path === 'slow.txt') await release.promise
    const result = await execute(...args)
    if (name === 'file.write') {
      writes.push((input as any).path)
      if ((input as any).path === 'fast-out.txt') { fastSeen.resolve(); release.resolve() }
    }
    return result
  })
  cleanups.push(async () => release.resolve())
  const definition = graph([
    { id: 'fast', kind: 'tool', call: { name: 'file.read', input: { path: 'fast.txt' } } },
    { id: 'fast-check', kind: 'tool', needs: ['fast'], call: { name: 'file.write', input: { mode: 'create', path: 'fast-out.txt', content: ref('fast', 'data', 'text') } } },
    { id: 'slow', kind: 'tool', call: { name: 'file.read', input: { path: 'slow.txt' } } },
    { id: 'slow-check', kind: 'tool', needs: ['slow'], call: { name: 'file.write', input: { mode: 'create', path: 'slow-out.txt', content: ref('slow', 'data', 'text') } } },
    { id: 'join', kind: 'tool', needs: ['fast-check', 'slow-check'], call: { name: 'file.read', input: { path: 'fast-out.txt' } } },
  ])
  const ended = await h.run({ workflow: definition })
  await fastSeen.promise
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.runtime?.kind).toBe('langgraph')
  expect(ended.workflow?.status).toBe('completed')
  expect(writes).toEqual(['fast-out.txt', 'slow-out.txt'])
  expect(h.requests).toHaveLength(1)
  expect(ended.tools.every(tool => tool.origin === 'host')).toBe(true)
  expect(ended.workflow!.nodes['fast-check'].finishedAt!).toBeLessThanOrEqual(ended.workflow!.nodes.slow.finishedAt!)
})

it('accepts steering during an admitted effect, retains that receipt and replans only the unstarted suffix', async () => {
  const entered = deferred(), release = deferred()
  const first: WorkflowNode = { id: 'first', kind: 'tool', call: { name: 'file.write', input: { mode: 'create', path: 'first.txt', content: 'retained' } } }
  const old: WorkflowNode = { id: 'later', kind: 'tool', needs: ['first'], call: { name: 'file.write', input: { mode: 'create', path: 'obsolete.txt', content: 'old' } } }
  const replacement: WorkflowNode = { ...old, call: { name: 'file.write', input: { mode: 'create', path: 'replacement.txt', content: 'new' } } }
  const h = await fixture((_request, turn) => turn === 1
    ? { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, definition: graph([first, replacement]), reason: '按新的用户要求调整尚未开始的写入' } }] }
    : { content: '保留已完成文件，后续按新要求完成。' })
  const execute = h.files.execute.bind(h.files)
  let writes = 0
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const result = await execute(...args)
    if (args[1] === 'file.write' && ++writes === 1) { entered.resolve(); await release.promise }
    return result
  })
  cleanups.push(async () => release.resolve())
  const running = h.run({ workflow: graph([first, old]) })
  await entered.promise
  await h.engine.steer(h.runId, 'replace-suffix', '不要写obsolete.txt，接下来改为replacement.txt')
  release.resolve()
  const ended = await running
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.revision).toBe(2)
  expect((await readdir(h.workspaceRoot)).sort()).toEqual(['first.txt', 'replacement.txt'])
  expect(writes).toBe(2)
})

it('retains unknown original publication across a fresh store and never replays it', async () => {
  const h = await fixture(() => ({ content: '原写入回执未知，保留现场等待核对。' }))
  const execute = h.files.execute.bind(h.files)
  let writes = 0
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const result = await execute(...args)
    if (args[1] === 'file.write') { writes++; throw new AgentFileOutcomeUnknown('Lost receipt after publication') }
    return result
  })
  const first = await h.run({ workflow: graph([{ id: 'write', kind: 'tool', call: { name: 'file.write',
    input: { path: 'once.txt', mode: 'create', content: 'published exactly once' } } }]) })
  expect(first.status).toBe('partial')
  expect(first.workflow?.status).toBe('paused')
  expect(first.workflow?.nodes.write.status).toBe('running')
  expect(writes).toBe(1)
  h.setStep((_request, turn) => turn === 1 ? { calls: [{ name: 'workflow', input: { action: 'resume' } }] }
    : { content: '仍未取得原操作的确定回执，没有重新写入。' })
  const resumed = await h.run({}, first, h.coldEngine())
  expect(resumed.status).toBe('partial')
  expect(resumed.workflow?.status).toBe('paused')
  expect(resumed.workflow?.nodes.write.status).toBe('running')
  expect(resumed.workflow?.nodes.write.callId).toBe(first.workflow?.nodes.write.callId)
  expect(resumed.workflow?.nodes.write.runId).toBe(first.workflow?.nodes.write.runId)
  expect(resumed.workflow?.nodes.write.attempt).toBe(first.workflow?.nodes.write.attempt)
  expect(writes).toBe(1)
  expect(await h.text('once.txt')).toBe('published exactly once')
})

it('keeps the coordinator able to revise after a failed branch and pauses only when that owner ends', async () => {
  const failed: WorkflowNode = { id: 'missing', kind: 'tool', call: { name: 'file.read', input: { path: 'missing.txt' } } }
  const recovery: WorkflowNode = { id: 'new-work', kind: 'tool', call: { name: 'file.write',
    input: { path: 'recovered.txt', mode: 'create', content: 'separate acknowledged work' } } }
  const h = await fixture(async (_request, turn) => {
    if (turn === 1) return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1,
      definition: graph([failed, recovery]), reason: '保留原失败身份，补充独立可执行的工作' } }] }
    expect(await h.text('recovered.txt')).toBe('separate acknowledged work')
    return { content: '新增独立工作已完成；原缺失资料仍未解决，保留其失败回执。' }
  })
  const execute = h.files.execute.bind(h.files)
  let originalReads = 0
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    if (args[1] === 'file.read' && (args[2] as any).path === 'missing.txt') originalReads++
    return execute(...args)
  })
  const ended = await h.run({ workflow: graph([failed]) })
  expect(h.requests).toHaveLength(2)
  expect(ended.status).toBe('partial')
  expect(ended.workflow).toMatchObject({ status: 'paused', revision: 2,
    nodes: { missing: { status: 'failed' }, 'new-work': { status: 'succeeded' } } })
  expect(originalReads).toBe(1)
  expect(ended.workflow!.nodes.missing.callId).toBe(ended.tools.find(tool => tool.call.name === 'file.read')!.callId)
})

