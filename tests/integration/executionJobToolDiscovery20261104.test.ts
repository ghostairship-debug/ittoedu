// @vitest-environment node
// Real Engine, Gateway and durable job owners; execution backends are controlled
// in-process fixtures. This does not run Python, an external model, or any UI.
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import type { ComputeBackend, ComputeProcessResult } from '../../src/main/workbench/compute/ComputeBackend'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { CodexDelegationRunner } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'

const continuationTools = ['job.status', 'job.wait', 'job.cancel']
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const action of cleanup.splice(0).reverse()) await action() })
const selection: ExecutionStart['selection'] = { model: 'controlled', connection: { id: 'controlled', revision: 1,
  provider: 'controlled', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'controlled',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
function reply(request: ModelRequest, name?: string, input: unknown = {}): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = name ? [{ id: `${request.requestId}:${name}`, name, argumentsText: JSON.stringify(input) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: 'controlled', nativeResponse: {}, finishReason: name ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: name ? '' : '已结束', ...(name ? { tool_calls: calls.map(call => ({
      id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function lastReceipt(request: ModelRequest): ToolResult {
  const message = request.messages.filter(value => value.role === 'tool').at(-1)
  if (!message || typeof message.content !== 'string') throw new Error('Expected a real projected tool receipt')
  return JSON.parse(message.content) as ToolResult
}
function jobIn(request: ModelRequest): string {
  const receipt = lastReceipt(request)
  expect(receipt.kind).toBe('read')
  if (receipt.kind !== 'read') throw new Error('Expected a producer receipt')
  const job = (receipt.data as { job: string }).job
  expect(job).toMatch(/^(compute|delegate)-[a-f0-9]{64}$/)
  return job
}
const namesIn = (request: ModelRequest) => request.tools?.map(tool => tool.name) ?? []

async function fixture(provider: ModelProvider) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'job-discovery-'))
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace')
  await fs.mkdir(workspaceRoot)
  const registry = new DocumentRegistry({ drivers: [], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No document writes expected') } } })
  const computeStart = vi.fn<ComputeBackend['start']>(async () => ({ done: Promise.resolve({ exitCode: 0, stdout: '42', stderr: '',
    truncated: false, cancelled: false, outputs: [] }), cancel: async () => true }))
  const compute = new ComputeJobService({ directory: path.join(directory, 'compute'),
    backend: { kind: 'pyodide', availability: async () => ({ available: true }), start: computeStart } })
  const delegatedRun = vi.fn<Pick<CodexDelegationRunner, 'run'>['run']>(async (request, options) => {
    const filename = path.join(request.copyRoot, 'answer.txt'), bytes = Buffer.from('owned result')
    await fs.writeFile(filename, bytes)
    const artifacts = [{ path: filename, bytes: bytes.length }]
    const verification = await options.verify({ copyRoot: request.copyRoot, artifacts, summary: 'done' })
    return { taskId: request.taskId, status: verification.accepted ? 'verified' : 'failed',
      configuredModel: 'gpt-6-luna', configuredSpeed: 'priority', account: 'ChatGPT',
      artifacts, verification, reason: verification.detail, externalChangesPossible: true }
  })
  const delegation = new DelegationJobService({ directory: path.join(directory, 'delegation'),
    copyRootBase: path.join(directory, 'copies'), runner: { run: delegatedRun } })
  const images = new ImageGenerationService({ directory: path.join(directory, 'images'),
    provider: { generate: async () => { throw new Error('No image model in this fixture') } } })
  const gateway = new DocumentToolGateway(registry, [], randomUUID, { services: {
    compute, jobs: new HostJobService({ images, compute, delegation }), delegation: {
      availability: () => ({ ready: true, reason: 'controlled fixture' }),
      models: () => ({ job: 'compute-not-a-producer', status: 'ready', stopped: false }),
      startManaged: input => delegation.startManaged(input),
      readArtifact: (runId, jobId, name) => delegation.readArtifact(runId, jobId, name),
      cancel: (runId, jobId) => delegation.cancel(runId, jobId), cancelRun: runId => delegation.cancelRun(runId),
    },
  } })
  const runs = new ExecutionRunStore(path.join(directory, 'runs'))
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  cleanup.push(() => events.flushPending())
  const engine = new ExecutionEngine({ registry, gateway, provider, runs, events })
  const input: ExecutionStart = { conversationId: 'conversation', taskId: 'task', instruction: '完成已授权计算并查看结果',
    selection, permission: 'workspace', workspaceRoot, documents: [] }
  return { engine, gateway, runs, input, compute, computeStart, delegation, delegatedRun }
}

it('reads the exact submitted script from its receipt without scanning message positions or executing again', async () => {
  let turn = 0
  const code = 'print("可供修改的原稿 🧾")\n# ' + 'a'.repeat(13000)
  const provider: ModelProvider = { async *stream(request) {
    if (!turn++) { yield reply(request, 'compute.run', { code, outputNames: [] }); return }
    const last = lastReceipt(request)
    if (turn === 2 && last.kind === 'read') {
      const input = (last.data as { codeRead?: { input?: object } }).codeRead?.input
      if (input) { yield reply(request, 'context.read', { ...input, maxChars: code.length }); return }
    }
    yield reply(request)
  } }
  const h = await fixture(provider)
  const started = await h.engine.start(h.input)
  const ended = await h.engine.wait(started.runId)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['compute.run', 'context.read'])
  expect(ended.tools.find(t => t.call.name === 'context.read')?.result).toMatchObject({ kind: 'read', data: { text: code, truncated: false } })
  expect(h.computeStart).toHaveBeenCalledOnce()
})

it.each(['compute.run', 'delegate.start'] as const)('discloses owned job controls after a named %s receipt is durable', async producer => {
  let turn = 0, job = '', acknowledgedBeforeDisclosure = false
  let initial: string[] = []
  const provider: ModelProvider = { async *stream(request) {
    const names = namesIn(request)
    if (++turn === 1) {
      // A general run already offers its connected job controls. The
      // producer receipt determines which job can actually be managed.
      initial = names
      expect(initial).toEqual(expect.arrayContaining(continuationTools))
      yield reply(request, 'tools.load', { names: producer === 'compute.run' ? [producer] : [producer, 'delegate.read'] }); return
    }
    if (turn === 2) {
      expect(names).toContain(producer)
      expect(names).toEqual(expect.arrayContaining(continuationTools))
      yield reply(request, producer, producer === 'compute.run' ? { code: 'print(42)', outputNames: [] }
        : { goal: 'Produce an answer', materials: [], expectedArtifacts: ['answer.txt'] }); return
    }
    if (turn === 3) {
      expect(acknowledgedBeforeDisclosure).toBe(true)
      expect(names).toEqual(expect.arrayContaining(continuationTools))
      for (const name of ['job.logs', 'delegate.agent', 'local.run']) expect(names.includes(name)).toBe(initial.includes(name))
      job = jobIn(request)
      yield reply(request, 'job.wait', { job, milliseconds: 1000 }); return
    }
    if (turn === 4) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'ready', terminal: true } })
      if (producer === 'delegate.start') { yield reply(request, 'delegate.read', { job, name: 'answer.txt' }); return }
    }
    if (turn === 5) expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { verifiedBytes: true, text: 'owned result' } })
    yield reply(request)
  } }
  const h = await fixture(provider), load = h.gateway.loadToolFamilies.bind(h.gateway)
  const loadSpy = vi.spyOn(h.gateway, 'loadToolFamilies').mockImplementation(async (runId, families, names = []) => {
    if (names.includes('job.wait')) {
      const persisted = await h.runs.read(runId)
      expect(persisted?.tools.find(tool => tool.call.name === producer)).toMatchObject({ state: 'returned', receiptTime: expect.any(Number),
        result: { kind: 'read', data: { job: expect.stringMatching(/^(compute|delegate)-/) } } })
      acknowledgedBeforeDisclosure = true
    }
    return load(runId, families, names)
  })
  const started = await h.engine.start(h.input), ended = await h.engine.wait(started.runId)
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['tools.load', producer, 'job.wait', ...(producer === 'delegate.start' ? ['delegate.read'] : [])])
  expect(ended.requests).toHaveLength(producer === 'compute.run' ? 4 : 5)
  expect(loadSpy).toHaveBeenCalledWith(started.runId, [], continuationTools)
  expect(producer === 'compute.run' ? h.computeStart : h.delegatedRun).toHaveBeenCalledOnce()
})

it.each(['ordinary-read', 'forged-job', 'foreign-run'] as const)('does not discover controls for %s data', async scenario => {
  let turn = 0
  const producer = scenario === 'ordinary-read' ? 'delegate.models' : 'compute.run'
  const provider: ModelProvider = { async *stream(request) {
    if (++turn === 1) { yield reply(request, 'tools.load', { names: [producer] }); return }
    if (turn === 2) { yield reply(request, producer, producer === 'compute.run' ? { code: 'print(42)', outputNames: [] } : {}); return }
    expect(namesIn(request)).toEqual(expect.arrayContaining(continuationTools))
    yield reply(request)
  } }
  const h = await fixture(provider), execute = h.gateway.execute.bind(h.gateway)
  const loadSpy = vi.spyOn(h.gateway, 'loadToolFamilies')
  if (scenario !== 'ordinary-read') vi.spyOn(h.gateway, 'execute').mockImplementation(async (runId, callId, call) => {
    const result = await execute(runId, callId, call)
    if (call.name !== 'compute.run' || result.kind !== 'read') return result
    // Fault injection at the receipt boundary. The real owner's receipt remains
    // bound to the original invocation and must reject this replacement data.
    return { kind: 'read', data: { ...result.data as object, status: 'ready',
      ...(scenario === 'forged-job' ? { job: `compute-${'0'.repeat(64)}` } : { runId: 'foreign-run' }) } }
  })
  const started = await h.engine.start(h.input), ended = await h.engine.wait(started.runId)
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['tools.load', producer])
  expect(loadSpy.mock.calls.some(([, , names]) => names?.includes('job.wait'))).toBe(false)
})

it('keeps the producer receipt and allows explicit tools.load after automatic disclosure fails', async () => {
  let turn = 0, job = '', attempted = 0, acknowledged: ToolResult | undefined
  const provider: ModelProvider = { async *stream(request) {
    if (++turn === 1) { yield reply(request, 'tools.load', { names: ['compute.run'] }); return }
    if (turn === 2) { yield reply(request, 'compute.run', { code: 'print(42)', outputNames: [] }); return }
    if (turn === 3) {
      expect(attempted).toBe(1)
      expect(namesIn(request)).toContain('job.wait')
      job = jobIn(request)
      yield reply(request, 'tools.load', { names: ['job.wait'] }); return
    }
    if (turn === 4) {
      expect(namesIn(request)).toContain('job.wait')
      yield reply(request, 'job.wait', { job, milliseconds: 1000 }); return
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'ready', terminal: true } })
    yield reply(request)
  } }
  const h = await fixture(provider), load = h.gateway.loadToolFamilies.bind(h.gateway)
  vi.spyOn(h.gateway, 'loadToolFamilies').mockImplementation(async (runId, families, names = []) => {
    if (names.length === 3 && names.includes('job.wait')) {
      attempted++
      acknowledged = (await h.runs.read(runId))?.tools.find(tool => tool.call.name === 'compute.run')?.result
      expect(acknowledged).toMatchObject({ kind: 'read', data: { job: expect.stringMatching(/^compute-/) } })
      throw new Error('injected discovery failure')
    }
    return load(runId, families, names)
  })
  const started = await h.engine.start(h.input), ended = await h.engine.wait(started.runId)
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(ended.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'compute.run', 'tools.load', 'job.wait'])
  expect(ended.tools.find(tool => tool.call.name === 'compute.run')?.result).toEqual(acknowledged)
  expect(h.computeStart).toHaveBeenCalledOnce()
})

it('preserves current-run ownership checks for all automatically disclosed controls', async () => {
  const foreign = 'compute-foreign-owner'
  let turn = 0, own = ''
  const provider: ModelProvider = { async *stream(request) {
    if (++turn === 1) { yield reply(request, 'tools.load', { names: ['compute.run'] }); return }
    if (turn === 2) { yield reply(request, 'compute.run', { code: 'print(42)', outputNames: [] }); return }
    if (turn === 3) {
      own = jobIn(request)
      expect(namesIn(request)).toEqual(expect.arrayContaining(continuationTools))
      yield reply(request, 'job.status', { job: foreign }); return
    }
    if (turn >= 4 && turn <= 6) expect(lastReceipt(request)).toMatchObject({ kind: 'error', code: 'job-not-authorized' })
    if (turn === 4) { yield reply(request, 'job.wait', { job: foreign, milliseconds: 0 }); return }
    if (turn === 5) { yield reply(request, 'job.cancel', { job: foreign }); return }
    if (turn === 6) { yield reply(request, 'job.wait', { job: own, milliseconds: 1000 }); return }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'ready', terminal: true } })
    yield reply(request)
  } }
  const h = await fixture(provider)
  await h.compute.start({ runId: 'foreign-run', jobId: foreign, language: 'python', code: 'print(1)', outputNames: [] })
  expect(await h.compute.wait('foreign-run', foreign, 1000)).toMatchObject({ status: 'ready', stopped: false })
  const started = await h.engine.start(h.input), ended = await h.engine.wait(started.runId)
  const foreignCalls = ended.tools.filter(tool => (tool.call.input as { job?: string })?.job === foreign)
  expect(foreignCalls.map(tool => tool.call.name)).toEqual(continuationTools)
  for (const tool of foreignCalls) expect(tool.result, JSON.stringify(ended.failure))
    .toMatchObject({ kind: 'error', code: 'job-not-authorized' })
  expect(ended.tools.find(tool => tool.call.name === 'job.wait' && (tool.call.input as { job?: string }).job === own)?.result)
    .toMatchObject({ kind: 'read', data: { status: 'ready', terminal: true } })
  expect(await h.compute.status('foreign-run', foreign)).toMatchObject({ status: 'ready', stopped: false })
  expect(h.computeStart).toHaveBeenCalledTimes(2)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it.each(['compute.run', 'delegate.start'] as const)('looks up the same %s after a bounded wait and Stop without restarting', async producer => {
  const h = await fixture({ async *stream(request) { yield reply(request) } })
  const entered = deferred<void>(), finished = deferred<ComputeProcessResult>()
  h.computeStart.mockImplementation(async () => {
    entered.resolve()
    return { done: finished.promise, cancel: async () => {
      finished.resolve({ exitCode: null, stdout: '', stderr: '', truncated: false, cancelled: true }); return true
    } }
  })
  h.delegatedRun.mockImplementation(async (request, options) => {
    entered.resolve()
    const signal = options.signal
    if (!signal) throw new Error('The real job owner must provide its cancellation signal')
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    return { taskId: request.taskId, status: 'cancelled', configuredModel: 'gpt-6-luna', configuredSpeed: 'priority', account: 'ChatGPT',
      artifacts: [], verification: { accepted: false, detail: 'controlled stop' }, reason: 'controlled stop', externalChangesPossible: false }
  })
  for (const runId of ['owned', 'unrelated']) await h.gateway.beginRun({ runId, actor: 'agent', documents: [],
    fileAccess: { workspaceRoot: h.input.workspaceRoot!, permission: 'workspace' } })
  const call = { name: producer, input: producer === 'compute.run' ? { code: 'wait()', outputNames: [] }
    : { goal: 'wait for stop', materials: [], expectedArtifacts: ['answer.txt'] } }
  try {
    const created = await h.gateway.execute('owned', 'producer', call)
    expect(created.kind).toBe('read')
    if (created.kind !== 'read') throw new Error('Expected a producer job')
    const job = (created.data as { job: string }).job
    await entered.promise
    expect(await h.gateway.execute('owned', 'bounded-wait', { name: 'job.wait', input: { job, milliseconds: 0 } }))
      .toMatchObject({ kind: 'read', data: { jobId: job, terminal: false } })
    expect(await h.gateway.lookup('owned', 'producer', call)).toMatchObject({ kind: 'read', data: { job, runId: 'owned', stopped: false } })
    await h.gateway.stop('owned')
    expect(await h.gateway.lookup('owned', 'producer', call)).toMatchObject({ kind: 'read', data: { job, runId: 'owned', stopped: true } })
    expect(await h.gateway.lookup('unrelated', 'producer', call)).toBeNull()
    expect(await h.gateway.lookup('owned', 'different-call', call)).toBeNull()
    expect(await h.gateway.lookup('owned', 'producer', { ...call, input: { ...call.input, changed: true } }))
      .toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
    expect(producer === 'compute.run' ? h.computeStart : h.delegatedRun).toHaveBeenCalledOnce()
  } finally { await h.gateway.stop('owned'); await h.gateway.stop('unrelated') }
})

it('retains an unknown compute owner outcome through lookup without running the producer again', async () => {
  const h = await fixture({ async *stream(request) { yield reply(request) } })
  h.computeStart.mockResolvedValue({ done: Promise.resolve({ exitCode: null, stdout: '', stderr: '', truncated: false, cancelled: false }),
    cancel: async () => false })
  await h.gateway.beginRun({ runId: 'unknown-owner', actor: 'agent', documents: [],
    fileAccess: { workspaceRoot: h.input.workspaceRoot!, permission: 'workspace' } })
  const call = { name: 'compute.run', input: { code: 'unknown()', outputNames: [] } }
  const created = await h.gateway.execute('unknown-owner', 'producer', call)
  expect(created.kind).toBe('read')
  if (created.kind !== 'read') throw new Error('Expected an existing compute job')
  const job = (created.data as { job: string }).job
  expect(await h.compute.wait('unknown-owner', job, 1000)).toMatchObject({ status: 'unknown', exitCode: null })
  const expected = { kind: 'read', data: { job, runId: 'unknown-owner', status: 'unknown', exitCode: null } }
  expect(await h.gateway.lookup('unknown-owner', 'producer', call)).toMatchObject(expected)
  await h.gateway.stop('unknown-owner')
  expect(await h.gateway.lookup('unknown-owner', 'producer', call)).toMatchObject(expected)
  expect(h.computeStart).toHaveBeenCalledOnce()
})
