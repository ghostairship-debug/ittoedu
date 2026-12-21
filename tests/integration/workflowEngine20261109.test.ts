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
const graph = (nodes: WorkflowNode[]): WorkflowDefinition => ({ schemaVersion: 1, name: 'integration workflow', nodes })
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

it('keeps a direct task at one provider request without creating workflow state', async () => {
  const h = await fixture(request => {
    expect(request.messages.some(message => String(message.content).startsWith('当前 Workflow 阶段'))).toBe(false)
    return { content: '直接回答即可。' }
  })
  const ended = await h.run()
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toBeUndefined()
  expect(h.requests).toHaveLength(1)
  expect(ended.tools).toEqual([])
})

it('checkpoints each agent admission and advances natural finals through the same run with dependency output', async () => {
  const h = await fixture(async (request, turn) => {
    const stage = currentStage(request), persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
    expect(persisted?.status).toBe('running')
    expect(persisted?.workflow?.activeNodeId).toBe(stage.current!.id)
    expect(persisted?.workflow?.nodes[stage.current!.id]).toMatchObject({ status: 'running', runId: h.runId })
    if (turn === 1) {
      expect(stage.current).toMatchObject({ id: 'understand', task: '确认需要保留的原始结构' })
      return { content: '保留表格与人工批注；只修改已指定段落。' }
    }
    expect(turn).toBe(2)
    expect(stage.current).toMatchObject({ id: 'finish', task: '根据前阶段成果完成交付' })
    expect(JSON.stringify(stage.current!.inputs)).toContain('保留表格与人工批注')
    expect(persisted?.workflow?.nodes.understand.status).toBe('succeeded')
    return { content: '指定修改及保全检查已完成。' }
  })
  const ended = await h.run({ workflow: stages() })
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', nodes: { understand: { status: 'succeeded' }, finish: { status: 'succeeded' } } })
  expect(h.requests).toHaveLength(2)
  expect(ended.tools).toEqual([])
  expect((await new ExecutionRunStore(h.runsDirectory).read(ended.runId))?.workflow).toEqual(ended.workflow)
})

it('requires review before an old tool graph can dispatch after steering accepted at the first drive checkpoint', async () => {
  const definition = graph([{ id: 'write', kind: 'tool', call: {
    name: 'file.write', input: { path: 'cancelled-before-start.txt', mode: 'create', content: 'obsolete instruction' },
  } }])
  const replacement = graph([agent('explain', '按新要求只说明计划，不写文件')])
  const h = await fixture(async (request, turn) => {
    const stage = currentStage(request)
    if (turn === 1) {
      expect(stage.needsReview).toBe(true)
      expect(stage.current).toBeNull()
      expect(JSON.stringify(request.messages)).toContain('不要写文件，只说明计划')
      const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
      expect(persisted?.workflow?.nodes.write).toEqual({ status: 'pending' })
      expect(persisted?.tools).toEqual([])
      expect(await readdir(h.workspaceRoot)).toEqual([])
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, definition: replacement, reason: '用户已撤回写文件要求' } }] }
    }
    expect(turn).toBe(2)
    expect(stage.needsReview).toBe(false)
    expect(stage.current?.id).toBe('explain')
    return { content: '计划已说明，按新要求不生成文件。' }
  })
  const boundary = h.engine as unknown as { checkpoint(record: ExecutionRunRecord): Promise<void> }
  const checkpoint = boundary.checkpoint.bind(boundary), entered = deferred(), release = deferred()
  let held = false
  vi.spyOn(boundary, 'checkpoint').mockImplementation(async record => {
    await checkpoint(record)
    if (!held && record.status === 'running' && !record.requests.length && !record.tools.length) {
      held = true; entered.resolve(); await release.promise
    }
  })
  cleanups.push(async () => release.resolve())
  const execute = vi.spyOn(h.files, 'execute')
  const started = await h.engine.start(h.input({ workflow: definition }), undefined, h.prepared)
  await entered.promise
  await h.engine.steer(started.runId, 'before-workflow-dispatch', '不要写文件，只说明计划')
  release.resolve()
  const ended = await h.engine.wait(started.runId)
  if (h.providerErrors.length) throw h.providerErrors[0]
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ revision: 2, status: 'completed', definition: replacement,
    reviewedInput: { runId: ended.runId, steeringCount: 1 }, nodes: { explain: { status: 'succeeded' } } })
  expect(ended.workflow?.nodes.write).toBeUndefined()
  expect(execute).not.toHaveBeenCalled()
  expect(await readdir(h.workspaceRoot)).toEqual([])
  expect(h.requests).toHaveLength(2)
})

it('does not let a delayed workflow control acknowledge steering absent from its provider input', async () => {
  const definition = graph([{ id: 'old-write', kind: 'tool', call: {
    name: 'file.write', input: { path: 'unreviewed.txt', mode: 'create', content: 'old provider plan' },
  } }])
  const replacement = graph([agent('explain', '只解释处理方案，不创建文件')])
  const h = await fixture(async (request, turn) => {
    expect(request.tools?.find(tool => tool.name === 'workflow')).toMatchObject({ name: 'workflow', inputSchema: { type: 'object' } })
    if (turn === 1) {
      expect(JSON.stringify(request.messages)).not.toContain('取消文件生成，只解释方案')
      return { calls: [{ name: 'workflow', input: { action: 'start', definition } }] }
    }
    const stage = currentStage(request)
    if (turn === 2) {
      expect(stage.needsReview).toBe(true)
      expect(stage.current).toBeNull()
      expect(JSON.stringify(request.messages)).toContain('取消文件生成，只解释方案')
      const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
      expect(persisted?.workflow?.reviewedInput).toEqual({ runId: h.runId, steeringCount: 0 })
      expect(persisted?.workflow?.nodes['old-write']).toEqual({ status: 'pending' })
      expect(persisted?.tools.filter(tool => tool.call.name === 'file.write')).toEqual([])
      expect(await readdir(h.workspaceRoot)).toEqual([])
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, definition: replacement, reason: '按新输入撤回文件生成计划' } }] }
    }
    expect(turn).toBe(3)
    expect(stage.needsReview).toBe(false)
    expect(stage.current?.id).toBe('explain')
    return { content: '根据最新要求只说明方案，没有创建文件。' }
  })
  const effectTargets = h.host.tools.effectTargets.bind(h.host.tools), entered = deferred(), release = deferred()
  let held = false
  vi.spyOn(h.host.tools, 'effectTargets').mockImplementation(async (...args) => {
    if (!held && args[1].name === 'workflow') { held = true; entered.resolve(); await release.promise }
    return effectTargets(...args)
  })
  cleanups.push(async () => release.resolve())
  const execute = vi.spyOn(h.files, 'execute')
  const started = await h.engine.start(h.input({ orchestration: 'workflow' }), undefined, h.prepared)
  await entered.promise
  const accepted = await h.engine.steer(started.runId, 'during-control-preflight', '取消文件生成，只解释方案')
  expect(accepted.steering?.find(value => value.submissionId === 'during-control-preflight')?.messageIndex).toBeUndefined()
  release.resolve()
  const ended = await h.engine.wait(started.runId)
  if (h.providerErrors.length) throw h.providerErrors[0]
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', revision: 2, definition: replacement,
    reviewedInput: { runId: ended.runId, steeringCount: 1 } })
  expect(execute).not.toHaveBeenCalled()
  expect(await readdir(h.workspaceRoot)).toEqual([])
  expect(h.requests).toHaveLength(3)
})

it('retries a confirmed failed read only after an explicit retry and preserves both attempt receipts', async () => {
  const definition = graph([{ id: 'read', kind: 'tool', call: { name: 'file.read', input: { path: 'arriving.txt' } } }])
  let firstCallId = ''
  const h = await fixture(async (_request, turn) => {
    const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
    if (turn === 1) {
      expect(persisted?.workflow?.nodes.read.status).toBe('failed')
      firstCallId = persisted!.workflow!.nodes.read.callId!
      expect(persisted!.tools.find(tool => tool.callId === firstCallId)?.result).toMatchObject({ kind: 'error', code: 'file-tool-failed' })
      await h.seed('arriving.txt', 'material arrived after the first read')
      return { calls: [{ name: 'workflow', input: { action: 'retry', node: 'read', reason: '材料已到达；重新读取同一路径' } }] }
    }
    expect(turn).toBe(2)
    expect(persisted?.workflow?.nodes.read).toMatchObject({ status: 'succeeded', attempt: 1 })
    const successful = persisted!.tools.find(tool => tool.callId === persisted!.workflow!.nodes.read.callId)!
    expect(successful.callId).not.toBe(firstCallId)
    expect(successful.result).toMatchObject({ kind: 'read', data: { text: 'material arrived after the first read' } })
    return { content: '已读取后来到达的材料。' }
  })
  const execute = vi.spyOn(h.files, 'execute')
  const ended = await h.run({ workflow: definition })
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ revision: 2, status: 'completed', nodes: { read: { status: 'succeeded', attempt: 1 } } })
  expect(ended.tools.find(tool => tool.callId === firstCallId)?.result?.kind).toBe('error')
  expect(execute.mock.calls.filter(([, name]) => name === 'file.read')).toHaveLength(2)
  expect(h.requests).toHaveLength(2)
})

it('refuses retry of an unknown write even when the file exists, preserving its original operation without replay', async () => {
  const definition = graph([{ id: 'write', kind: 'tool', call: {
    name: 'file.write', input: { path: 'uncertain.txt', mode: 'create', content: 'one actual publication' },
  } }])
  let firstCallId = ''
  const h = await fixture(async (request, turn) => {
    const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
    if (turn === 1) {
      expect(persisted?.workflow?.nodes.write.status).toBe('failed')
      firstCallId = persisted!.workflow!.nodes.write.callId!
      expect(executionCompletionIssues(persisted!).some(issue => issue.status === 'unknown')).toBe(true)
      expect(await h.text('uncertain.txt')).toBe('one actual publication')
      return { calls: [{ name: 'workflow', input: { action: 'retry', node: 'write', reason: '重新尝试未知结果写入' } }] }
    }
    expect(turn).toBe(2)
    expect(lastReceipt(request)).toMatchObject({ kind: 'error', code: 'workflow-invalid' })
    expect(persisted?.workflow?.nodes.write).toMatchObject({ status: 'failed', callId: firstCallId })
    expect(persisted?.workflow?.nodes.write.attempt ?? 0).toBe(0)
    return { content: '原文件可能已写入，但回执未知；没有重新执行写入。' }
  })
  const execute = h.files.execute.bind(h.files)
  let actualWrites = 0
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const result = await execute(...args)
    if (args[1] === 'file.write') { actualWrites++; throw new AgentFileOutcomeUnknown('Fixture lost acknowledgement after the actual file publication') }
    return result
  })
  const ended = await h.run({ workflow: definition })
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.revision).toBe(1)
  expect(ended.workflow?.nodes.write).toMatchObject({ status: 'failed', callId: firstCallId })
  expect(executionCompletionIssues(ended).some(issue => issue.status === 'unknown')).toBe(true)
  expect(actualWrites).toBe(1)
  expect(ended.tools.filter(tool => tool.call.name === 'file.write')).toHaveLength(1)
  expect(await h.text('uncertain.txt')).toBe('one actual publication')
  expect(h.requests).toHaveLength(2)
})

it('normalizes exact provider aliases in a dynamic parallel file graph, forwarding receipts and writing once', async () => {
  const definition = graph([
    { id: 'source', kind: 'tool', call: { name: 'file.read', input: { path: 'source.txt' } } },
    { id: 'flag', kind: 'tool', call: { name: 'file.read', input: { path: 'flag.txt' } } },
    { id: 'write', kind: 'tool', needs: ['source', 'flag'], when: { node: 'flag', path: ['data', 'text'], equals: 'ALLOW' },
      call: { name: 'file.write', input: { mode: 'create', path: 'result.txt', content: ref('source', 'data', 'text') } } },
    { id: 'unselected', kind: 'tool', needs: ['flag'], when: { node: 'flag', path: ['data', 'text'], equals: 'DENY' },
      call: { name: 'file.write', input: { mode: 'create', path: 'unselected.txt', content: 'must not run' } } },
  ])
  const h = await fixture(async (_request, turn) => {
    if (turn === 1) return { calls: [{ name: 'workflow', input: { action: 'start', definition: {
      ...definition, nodes: definition.nodes.map(node => node.kind === 'tool'
        ? { ...node, call: { ...node.call, name: node.call.name === 'file.read' ? 'file_read_c978089e' : 'file_write_939ec007' } } : node),
    } } }] }
    expect(await h.text('result.txt')).toBe('原文件内容')
    return { content: '文件已按条件生成。' }
  })
  await h.seed('source.txt', '原文件内容'); await h.seed('flag.txt', 'ALLOW')
  const execute = h.files.execute.bind(h.files)
  let activeReads = 0, peakReads = 0, writes = 0
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    const [context, name, , operationId] = args
    const persisted = await new ExecutionRunStore(h.runsDirectory).read(context.runId)
    const admitted = Object.values(persisted!.workflow!.nodes).find(node => node.callId
      && h.host.tools.operationIdentity(context.runId, node.callId) === operationId)
    expect(admitted).toMatchObject({ status: 'running', runId: context.runId })
    if (name === 'file.write') writes++
    if (name !== 'file.read') return execute(...args)
    peakReads = Math.max(peakReads, ++activeReads)
    try { await new Promise(resolve => setTimeout(resolve, 20)); return await execute(...args) }
    finally { activeReads-- }
  })
  const ended = await h.run({ orchestration: 'workflow' })
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', nodes: { source: { status: 'succeeded' }, flag: { status: 'succeeded' }, write: { status: 'succeeded' }, unselected: { status: 'skipped' } } })
  expect(ended.workflow!.definition).toEqual(definition)
  expect(peakReads).toBe(2)
  expect(writes).toBe(1)
  expect(await h.text('result.txt')).toBe('原文件内容')
  expect((await readdir(h.workspaceRoot)).sort()).toEqual(['flag.txt', 'result.txt', 'source.txt'])
  expect(h.requests.length).toBeLessThanOrEqual(2)
  expect(ended.tools.filter(tool => tool.origin === 'host' && tool.call.name === 'file.write')).toHaveLength(1)
  for (const node of Object.values(ended.workflow!.nodes)) expect(node.output).toBeUndefined()
})

it('executes an input tool graph before any final provider reply through the real file gateway', async () => {
  const h = await fixture(async () => {
    expect(await h.text('created.txt')).toBe('created by workflow')
    return { content: '生成完成。' }
  })
  const ended = await h.run({ workflow: graph([{ id: 'write', kind: 'tool', call: {
    name: 'file.write', input: { path: 'created.txt', mode: 'create', content: 'created by workflow' },
  } }]) })
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.nodes.write.status).toBe('succeeded')
  expect(ended.tools.filter(tool => tool.call.name === 'file.write')).toHaveLength(1)
  expect(await h.text('created.txt')).toBe('created by workflow')
  expect(h.requests.length).toBeLessThanOrEqual(1)
})

it('does not let a model-authored tool graph exceed a read-only task grant', async () => {
  const definition = graph([{ id: 'write', kind: 'tool', call: { name: 'file.write', input: { path: 'denied.txt', mode: 'create', content: 'denied' } } }])
  const h = await fixture((_request, turn) => turn === 1
    ? { calls: [{ name: 'workflow', input: { action: 'start', definition } }] }
    : { content: '当前只读权限不允许写入。' })
  const ended = await h.run({ permission: 'read-only', orchestration: 'workflow' })
  expect(await readdir(h.workspaceRoot)).toEqual([])
  expect(ended.input.permission).toBe('read-only')
  // Capability validation can reject the graph before it becomes runnable.
  expect(ended.workflow).toBeUndefined()
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['workflow'])
  expect(ended.tools[0].result).toMatchObject({ kind: 'error', code: 'workflow-invalid',
    message: expect.stringMatching(/只读.*file\.write/) })
})

it('rejects a malformed dynamic graph before dispatching any file operation', async () => {
  const definition = graph([{ id: 'write', kind: 'tool', needs: ['absent'], call: { name: 'file.write', input: { path: 'bad.txt', mode: 'create', content: 'bad' } } }])
  const h = await fixture((request, turn) => {
    if (turn === 1) return { calls: [{ name: 'workflow', input: { action: 'start', definition } }] }
    expect(lastReceipt(request)).toMatchObject({ kind: 'error' })
    return { content: '依赖不存在，未执行该图。' }
  })
  const ended = await h.run({ orchestration: 'workflow' })
  expect(ended.workflow).toBeUndefined()
  expect(ended.tools[0].result).toMatchObject({ kind: 'error', code: 'workflow-invalid' })
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['workflow'])
  expect(await readdir(h.workspaceRoot)).toEqual([])
})

it('keeps an output-limited response in the same agent stage until a natural final succeeds', async () => {
  const h = await fixture(async (request, turn) => {
    const stage = currentStage(request)
    if (turn === 1) {
      expect(stage.current?.id).toBe('understand')
      return { content: '尚未说完的判断', finishReason: 'length' }
    }
    if (turn === 2) {
      expect(stage.current?.id).toBe('understand')
      expect((await h.runs.read(h.runId))?.workflow?.nodes.finish.status).toBe('pending')
      return { content: '完整判断：保留人工批注。' }
    }
    expect(turn).toBe(3)
    expect(stage.current?.id).toBe('finish')
    expect(JSON.stringify(stage.current?.inputs)).toContain('完整判断：保留人工批注')
    return { content: '按完整判断交付。' }
  })
  const ended = await h.run({ workflow: stages() })
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  expect(ended.requests[0].finishReason).toBe('length')
  expect(h.requests).toHaveLength(3)
})

it('resumes through a fresh RunStore after an unknown model response without replaying completed file writes', async () => {
  const definition = graph([
    { id: 'write', kind: 'tool', call: { name: 'file.write', input: { path: 'once.txt', mode: 'create', content: 'exactly one admitted write' } } },
    agent('review', '核对已完成写入的回执', ['write']),
  ])
  const h = await fixture(() => ({ failure: { outcome: 'unknown', kind: 'transport', code: 'fixture-lost-response', message: 'Stream lost after request admission' } }))
  const spy = vi.spyOn(h.files, 'execute')
  const failed = await h.run({ workflow: definition })
  expect(failed.status).not.toBe('completed')
  expect(failed.workflow?.nodes.write.status).toBe('succeeded')
  expect(failed.workflow?.nodes.review.status).not.toBe('succeeded')
  expect(failed.workflow?.status).not.toBe('completed')
  expect(h.requests).toHaveLength(1)
  const originalCallId = failed.workflow!.nodes.write.callId
  h.setStep((request, turn) => {
    const stage = currentStage(request)
    expect(stage.current?.id).toBe('review')
    expect(JSON.stringify(stage.current?.inputs)).toContain('once.txt')
    if (turn === 1) {
      expect(stage.needsReview).toBe(true)
      return { calls: [{ name: 'workflow', input: { action: 'resume' } }] }
    }
    expect(turn).toBe(2)
    expect(stage.needsReview).toBe(false)
    return { content: '已经保存，核对完成。' }
  })
  const resumed = await h.run({}, failed, h.coldEngine())
  expect(resumed.status).toBe('completed')
  expect(resumed.workflow?.status).toBe('completed')
  expect(resumed.workflow?.nodes.write.callId).toBe(originalCallId)
  expect(spy.mock.calls.filter(([, name]) => name === 'file.write')).toHaveLength(1)
  expect(await h.text('once.txt')).toBe('exactly one admitted write')
  expect(h.requests).toHaveLength(3)
})

it('does not complete an agent stage from a late response after Stop', async () => {
  const entered = deferred(), late = deferred()
  const h = await fixture(async () => { entered.resolve(); await late.promise; return { content: '这条迟到回复不能完成阶段。' } })
  cleanups.push(async () => late.resolve())
  const started = await h.engine.start(h.input({ workflow: stages() }), undefined, h.prepared)
  await entered.promise
  const stopping = h.engine.stop(started.runId); late.resolve(); await stopping
  const ended = await h.engine.wait(started.runId)
  expect(ended.status).toBe('stopped')
  expect(ended.workflow?.nodes.understand.status).not.toBe('succeeded')
  expect(ended.workflow?.nodes.finish.status).toBe('pending')
  expect(ended.workflow?.status).not.toBe('completed')
  expect(h.requests).toHaveLength(1)
  expect(h.providerErrors).toEqual([])
})

it('rejects stale revisions and attempts to rewrite a completed stage through the exposed workflow tool', async () => {
  const definition = stages()
  const changed = structuredClone(definition); (changed.nodes[0] as Extract<WorkflowNode, { kind: 'agent' }>).task = 'rewrite completed content'
  const h = await fixture((request, turn) => {
    if (turn === 1) return { content: '已确认需保留批注。' }
    expect(currentStage(request).current?.id).toBe('finish')
    if (turn === 2) return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 0, definition, reason: 'stale revision' } }] }
    expect(lastReceipt(request)).toMatchObject({ kind: 'error' })
    if (turn === 3) return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, definition: changed, reason: 'rewrite old stage' } }] }
    expect(turn).toBe(4)
    return { content: '保持已完成阶段，完成剩余交付。' }
  })
  const ended = await h.run({ workflow: definition })
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.revision).toBe(1)
  expect(ended.workflow?.definition).toEqual(definition)
  expect(ended.tools.filter(tool => tool.call.name === 'workflow').map(tool => tool.result?.kind)).toEqual(['error', 'error'])
})

it('persists stage results in the existing run journal and refuses a corrupted graph on cold read', async () => {
  const h = await fixture(() => ({ content: '阶段完成。' })), ended = await h.run({ workflow: stages() })
  const fresh = new ExecutionRunStore(h.runsDirectory)
  expect((await fresh.read(ended.runId))?.workflow).toEqual(ended.workflow)
  const corrupt = structuredClone(ended)
  corrupt.workflow!.definition.nodes[0].needs = ['missing-node']
  corrupt.version++
  await h.runs.save(corrupt, { checkpoint: true })
  const cold = new ExecutionRunStore(h.runsDirectory)
  const checkpointFile = (await readdir(h.runsDirectory)).find(filename => filename.endsWith('.json'))!
  const originalBytes = await readFile(path.join(h.runsDirectory, checkpointFile))
  await expect(cold.read(ended.runId)).rejects.toThrow(/历史运行记录无法读取/)
  expect(cold.recoveryIssues.length).toBeGreaterThan(0)
  expect(await readFile(path.join(h.runsDirectory, checkpointFile))).toEqual(originalBytes)
})

it('uses an explicit structured agent result for branching without treating it as extra file authority', async () => {
  const definition = graph([
    agent('decide', '决定作品使用方式'),
    { id: 'write', kind: 'tool', needs: ['decide'], when: { node: 'decide', path: ['mode'], equals: 'open' },
      call: { name: 'file.write', input: { path: 'decision.txt', mode: 'create', content: ref('decide', 'summary') } } },
    { ...agent('unneeded', '仅在需要导航时制作路径', ['decide']), when: { node: 'decide', path: ['mode'], equals: 'navigation' } },
  ])
  const h = await fixture((request, turn) => {
    if (turn === 1) {
      expect(currentStage(request).current?.id).toBe('decide')
      return { calls: [{ name: 'workflow', input: { action: 'complete', output: { mode: 'open', summary: '开放探索无需固定导航' } } }] }
    }
    return { content: '开放体验方案已落实。' }
  })
  const ended = await h.run({ workflow: definition })
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', nodes: {
    decide: { status: 'succeeded', output: { mode: 'open' } }, write: { status: 'succeeded' }, unneeded: { status: 'skipped' },
  } })
  expect(await h.text('decision.txt')).toBe('开放探索无需固定导航')
  expect(h.requests.length).toBeLessThanOrEqual(2)
})

it('hands an unsaved real GLX draft from making to checking before whole-task save settlement', async () => {
  let target = '', documentId = '', originalBytes: Buffer | undefined
  const definition = graph([agent('make', '创作当前 GLX 草稿'), agent('check', '检查前阶段草稿并保存', ['make'])])
  const h = await fixture(async (request, turn) => {
    const stage = currentStage(request)
    if (turn === 1) {
      expect(stage.current?.id).toBe('make')
      return { calls: [{ name: 'file.write', input: { mode: 'create', name: 'stage-draft.glx', kind: 'glx-v2' } }] }
    }
    if (turn === 2) {
      const data = lastReceipt(request).data; target = data.target; documentId = data.documentId
      originalBytes = await readFile(path.join(h.workspaceRoot, 'stage-draft.glx'))
      return { calls: [{ name: 'file.patch', input: { source: 'project', project: target, path: 'index.html',
        oldText: '<!doctype html><meta charset="utf-8">', newText: '<h1>交给检查阶段的原件</h1>' } }] }
    }
    if (turn === 3) {
      expect(stage.current?.id).toBe('make')
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'applied', path: 'index.html' } })
      expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: 1, dirty: true })
      expect(await readFile(path.join(h.workspaceRoot, 'stage-draft.glx'))).toEqual(originalBytes)
      return { content: '本阶段创作稿已完成；交给检查阶段核对并保存。' }
    }
    expect(stage.current?.id).toBe('check')
    if (turn === 4) {
      const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
      expect(persisted?.status).toBe('running')
      expect(persisted?.workflow?.nodes.make.status).toBe('succeeded')
      expect(JSON.stringify(stage.current!.inputs)).toContain('交给检查阶段核对并保存')
      expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: 1, dirty: true })
      expect(executionCompletionIssues(persisted!).some(issue => issue.status === 'unsaved')).toBe(true)
      return { calls: [{ name: 'file.save', input: { target } }] }
    }
    expect(turn).toBe(5)
    expect(lastReceipt(request), JSON.stringify(lastReceipt(request))).toMatchObject({ kind: 'read',
      data: { status: 'saved', savedRevision: 1, currentRevision: 1, dirty: false } })
    expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: 1, dirty: false })
    return { content: '草稿已检查并保存，阶段交接完成。' }
  })
  // The desktop wires this service separately from DocumentHostService. Keep
  // actual saving, operation recovery and destination authorization in its owner.
  h.host.tools.configureHostServices({ deliveries: new DocumentDeliveryService({
    documents: {
      read: id => h.host.registry.get(id).drain(),
      saveWithFact: h.host.saveWithFact.bind(h.host), lookupSave: h.host.lookupSave.bind(h.host),
      withFileLease: (id, work) => h.host.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations: new DocumentDeliveryOperationStore(path.join(h.directory, 'delivery-operations')),
    authorize: async ({ runId }) => {
      if (h.host.tools.runFileAccess(runId)?.permission !== 'workspace') throw new Error('Fixture save requires the existing workspace grant')
    },
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => h.host.tools.runFileAccess(id)),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, id => h.host.tools.runFileAccess(id)),
    writer: workbenchExportWriter,
  }) })
  const ended = await h.run({ workflow: definition })
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', nodes: { make: { status: 'succeeded' }, check: { status: 'succeeded' } } })
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['file.write', 'file.patch', 'file.save'])
  expect(executionCompletionIssues(ended)).toEqual([])
  expect(await readFile(path.join(h.workspaceRoot, 'stage-draft.glx'))).not.toEqual(originalBytes)
  expect(h.requests).toHaveLength(5)
})

it('cancels an old-round write after workflow.start without inventing an attempted delivery or partial result', async () => {
  const definition = graph([agent('organize', '整理当前文字并回答')])
  const h = await fixture((request, turn) => {
    if (turn === 1) return { calls: [
      { name: 'workflow', input: { action: 'start', definition } },
      { name: 'file.write', input: { path: 'obsolete.txt', mode: 'create', content: 'must never be dispatched' } },
    ] }
    expect(turn).toBe(2)
    expect(currentStage(request).current?.id).toBe('organize')
    return { content: '整理完成，无需生成文件。' }
  })
  const execute = vi.spyOn(h.files, 'execute')
  const ended = await h.run({ orchestration: 'workflow' })
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  expect(ended.tools).toHaveLength(2)
  expect(ended.tools[1]).toMatchObject({ notInvokedReason: 'workflow', state: 'returned',
    call: { name: 'file.write' }, result: { kind: 'read', data: { status: 'not-started' } } })
  expect(execute).not.toHaveBeenCalled()
  expect(executionCompletionIssues(ended)).toEqual([])
  expect(await readdir(h.workspaceRoot)).toEqual([])
  expect(h.requests).toHaveLength(2)
})

it('does not seal an agent stage when stop arrives inside its settlement barrier', async () => {
  const h = await fixture(() => ({ content: '这是停止前刚返回的旧阶段结果。' }))
  const gate = holdStageSettlement(h.engine)
  const started = await h.engine.start(h.input({ workflow: stages() }), undefined, h.prepared)
  await gate.entered.promise
  const stopped = h.engine.stop(started.runId)
  gate.release.resolve()
  await stopped
  const ended = await h.engine.wait(started.runId)
  expect(h.providerErrors).toEqual([])
  expect(ended.status).toBe('stopped')
  expect(ended.workflow?.nodes.understand.status).not.toBe('succeeded')
  expect(ended.workflow?.nodes.understand.finishedAt).toBeUndefined()
  expect(ended.workflow?.nodes.finish.status).toBe('pending')
  expect(h.requests).toHaveLength(1)
})

it('reopens the same agent stage for steering accepted during settlement and passes only the revised result onward', async () => {
  const h = await fixture(async (request, turn) => {
    if (turn === 1) return { content: '旧判断：替换全部原始表格。' }
    const stage = currentStage(request)
    if (turn === 2) {
      expect(stage.current?.id).toBe('understand')
      expect(stage.needsReview).toBe(true)
      expect(JSON.stringify(request.messages)).toContain('保留表格，改为只修改标题')
      const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
      expect(persisted?.workflow?.nodes.understand).toMatchObject({ status: 'running' })
      expect(persisted?.workflow?.nodes.understand.finishedAt).toBeUndefined()
      return { calls: [{ name: 'workflow', input: { action: 'resume' } }] }
    }
    if (turn === 3) {
      expect(stage.current?.id).toBe('understand')
      expect(stage.needsReview).toBe(false)
      return { content: '新判断：保留原始表格，仅修改标题。' }
    }
    expect(turn).toBe(4)
    expect(stage.current?.id).toBe('finish')
    expect(JSON.stringify(stage.current!.inputs)).toContain('新判断：保留原始表格')
    expect(JSON.stringify(stage.current!.inputs)).not.toContain('旧判断')
    return { content: '已按更新后的范围完成。' }
  })
  const gate = holdStageSettlement(h.engine)
  const started = await h.engine.start(h.input({ workflow: stages() }), undefined, h.prepared)
  await gate.entered.promise
  await h.engine.steer(started.runId, 'during-stage-settlement', '保留表格，改为只修改标题')
  gate.release.resolve()
  const ended = await h.engine.wait(started.runId)
  if (h.providerErrors.length) throw h.providerErrors[0]
  expect(ended.status).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  expect(ended.workflow?.nodes.understand.messageIndex).toBe(ended.requests[2].assistantMessageIndex)
  expect(h.requests).toHaveLength(4)
})

it('retains a completed write but replans an unstarted sibling with a new attempt identity and payload after steering', async () => {
  const first: WorkflowNode = { id: 'first', kind: 'tool', call: { name: 'file.write', input: { path: 'first.txt', mode: 'create', content: 'keep the completed first write' } } }
  const second: WorkflowNode = { id: 'second', kind: 'tool', call: { name: 'file.write', input: { path: 'obsolete.txt', mode: 'create', content: 'old second payload' } } }
  const replacement: WorkflowNode = { ...second, call: { name: 'file.write', input: { path: 'replacement.txt', mode: 'create', content: 'new second payload' } } }
  const entered = deferred(), release = deferred()
  let obsoleteCallId = ''
  const h = await fixture(async (request, turn) => {
    if (turn === 1) {
      expect(JSON.stringify(request.messages)).toContain('保留第一项，第二项改写 replacement.txt')
      const persisted = await new ExecutionRunStore(h.runsDirectory).read(h.runId)
      expect(persisted?.workflow?.nodes.first.status).toBe('succeeded')
      expect(persisted?.workflow?.nodes.second).toMatchObject({ status: 'pending', attempt: 1 })
      expect(persisted?.workflow?.nodes.second.callId).toBeUndefined()
      const cancelled = persisted!.tools.find(tool => tool.notInvokedReason === 'steering')!
      expect(cancelled).toMatchObject({ call: { input: { path: 'obsolete.txt' } }, result: { kind: 'read', data: { status: 'not-started' } } })
      obsoleteCallId = cancelled.callId
      expect(await readdir(h.workspaceRoot)).toEqual(['first.txt'])
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, reason: '按已接受调整替换未发起的第二项', definition: graph([first, replacement]) } }] }
    }
    expect(turn).toBe(2)
    expect(await h.text('replacement.txt')).toBe('new second payload')
    return { content: '第一项保留，第二项已按调整完成。' }
  })
  cleanups.push(async () => release.resolve())
  const execute = h.files.execute.bind(h.files), applied: string[] = []
  vi.spyOn(h.files, 'execute').mockImplementation(async (...args) => {
    if (args[1] === 'file.write') {
      const input = args[2] as { path: string }
      if (input.path === 'first.txt') { entered.resolve(); await release.promise }
      applied.push(input.path)
    }
    return execute(...args)
  })
  const started = await h.engine.start(h.input({ workflow: graph([first, second]) }), undefined, h.prepared)
  await entered.promise
  await h.engine.steer(started.runId, 'replace-unstarted-sibling', '保留第一项，第二项改写 replacement.txt，内容采用新要求。')
  release.resolve()
  const ended = await h.engine.wait(started.runId)
  if (h.providerErrors.length) throw h.providerErrors[0]
  expect(ended.status).toBe('completed')
  expect(ended.workflow).toMatchObject({ status: 'completed', revision: 2, nodes: { first: { status: 'succeeded' }, second: { status: 'succeeded', attempt: 1 } } })
  expect(applied).toEqual(['first.txt', 'replacement.txt'])
  expect(await h.text('first.txt')).toBe('keep the completed first write')
  expect((await readdir(h.workspaceRoot)).sort()).toEqual(['first.txt', 'replacement.txt'])
  const replacementReceipt = ended.tools.find(tool => tool.callId === ended.workflow!.nodes.second.callId)!
  expect(replacementReceipt.callId).not.toBe(obsoleteCallId)
  expect(replacementReceipt.call).toEqual(replacement.call)
  expect(ended.tools.find(tool => tool.callId === obsoleteCallId)?.notInvokedReason).toBe('steering')
  expect((await new ExecutionRunStore(h.runsDirectory).read(ended.runId))?.workflow).toEqual(ended.workflow)
})

it('retains the active stage and its dependency across pressure without a summary provider', async () => {
  const h = await fixture((request, turn) => {
    if (turn === 1) return { content: '保留尾页批注' }
    const stage = currentStage(request)
    expect(stage.current?.task).toBe('根据前阶段成果完成交付')
    expect(JSON.stringify(stage.current?.inputs)).toContain('保留尾页批注')
    if (turn === 2) return { content: 'x'.repeat(400_000), calls: [{ name: 'file.list', input: {} }] }
    return { content: '已完成' }
  })
  const ended = await h.run({ workflow: stages(), selection: { ...selection, contextWindow: 110_000 } })
  expect(h.providerErrors).toEqual([])
  expect(ended.status).toBe('completed')
  expect(ended.compacted?.fromMessage).toBeDefined()
  expect(h.requests).toHaveLength(3)
})
