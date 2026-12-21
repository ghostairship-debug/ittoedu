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

const retiredControls = ['job.status', 'job.wait', 'job.logs', 'job.cancel', 'delegate.read', 'tools.load', 'context.read']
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
      if (input) { yield reply(request, 'file.read', { ...input, maxChars: code.length }); return }
    }
    yield reply(request)
  } }
  const h = await fixture(provider)
  const started = await h.engine.start(h.input)
  const ended = await h.engine.wait(started.runId)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['compute.run', 'file.read'])
  const historical = ended.tools.find(t => t.origin !== 'host' && t.call.name === 'file.read'
    && (t.call.input as { source?: unknown })?.source === 'history')
  expect(historical?.result).toMatchObject({ kind: 'read', data: { text: code, truncated: false } })
  expect(h.computeStart).toHaveBeenCalledOnce()
})

it('keeps the connected tools fixed while the submitted job and its logs remain readable', async () => {
  let turn = 0, job = ''
  let opening: ModelRequest['tools']
  const provider: ModelProvider = { async *stream(request) {
    if (++turn === 1) {
      opening = structuredClone(request.tools)
      expect(namesIn(request)).toEqual(expect.arrayContaining(['compute.run', 'file.list', 'file.read']))
      expect(namesIn(request).filter(name => retiredControls.includes(name))).toEqual([])
      yield reply(request, 'compute.run', { code: 'print(42)', outputNames: [] }); return
    }
    expect(request.tools).toEqual(opening)
    if (turn === 2) {
      job = jobIn(request)
      yield reply(request, 'file.read', { source: 'jobs', job, waitMs: 1000 }); return
    }
    if (turn === 3) {
      expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { status: 'ready', terminal: true,
        output: { entries: [{ stream: 'stdout', message: '42' }] } } })
      yield reply(request, 'file.read', { source: 'jobs', job, after: 0 }); return
    }
    expect(lastReceipt(request)).toMatchObject({ kind: 'read', data: { entries: [{ stream: 'stdout', message: '42' }] } })
    yield reply(request)
  } }
  const h = await fixture(provider)
  const started = await h.engine.start(h.input), ended = await h.engine.wait(started.runId)
  expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
  expect(ended.tools.filter(tool => tool.origin !== 'host').map(tool => tool.call.name)).toEqual(['compute.run', 'file.read', 'file.read'])
  expect(h.computeStart).toHaveBeenCalledOnce()
})

it('enforces the original job owner when reading, waiting or cancelling through the fixed tools', async () => {
  const foreign = 'compute-foreign-owner'
  const h = await fixture({ async *stream(request) { yield reply(request) } })
  await h.compute.start({ runId: 'foreign-run', jobId: foreign, language: 'python', code: 'print(1)', outputNames: [] })
  expect(await h.compute.wait('foreign-run', foreign, 1000)).toMatchObject({ status: 'ready', stopped: false })
  await h.gateway.beginRun({ runId: 'reader', actor: 'agent', documents: [],
    fileAccess: { workspaceRoot: h.input.workspaceRoot!, permission: 'workspace' } })
  try {
    expect(await h.gateway.execute('reader', 'list', { name: 'file.list', input: { source: 'jobs' } }))
      .toMatchObject({ kind: 'read', data: { entries: [] } })
    for (const [index, call] of [
      { name: 'file.read', input: { source: 'jobs', job: foreign } },
      { name: 'file.read', input: { source: 'jobs', job: foreign, waitMs: 0 } },
      { name: 'file.read', input: { source: 'jobs', job: foreign, after: 0 } },
      { name: 'compute.run', input: { job: foreign, cancel: true } },
    ].entries()) expect(await h.gateway.execute('reader', 'inspect-' + index, call))
      .toMatchObject({ kind: 'error', code: 'job-not-authorized' })
    expect(await h.compute.status('foreign-run', foreign)).toMatchObject({ status: 'ready', stopped: false })
    expect(h.computeStart).toHaveBeenCalledOnce()
  } finally { await h.gateway.stop('reader') }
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
    expect(await h.gateway.execute('owned', 'bounded-wait', { name: 'file.read', input: { source: 'jobs', job, waitMs: 0 } }))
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
