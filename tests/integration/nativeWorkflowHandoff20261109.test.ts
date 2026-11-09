// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const selection: ModelSelection = { model: 'native-workflow-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused', auth: { kind: 'api-key', credentialRef: 'unused' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } }
const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
  input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
const requirementsParent = () => ({ runId: 'parent', input: { instruction: '原任务要求，子任务只负责委派目标。' }, steering: [] })
const launch = (service: DelegationJobService, jobId: string) => service.startNative({ runId: 'parent', jobId, taskId: jobId,
  permission: 'workspace', intent: { goal: jobId, outputs: ['candidate.md'] }, sources: [] })
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it('lets the native child read every original dependency byte from its relocated requirements file', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'native-workflow-full-'))
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const longText = 'BEGIN\n' + '原始交接'.repeat(18000) + '\nTAIL_SENTINEL'
  const workflow = { name: 'workflow original', revision: 4, status: 'running', current: { id: 'stage-A', task: '读取完整结果',
    inputs: { previous: { status: 'succeeded', sourceId: 'run:parent:tool:previous', output: { text: longText } } } },
    nodes: [{ id: 'previous', kind: 'agent', status: 'succeeded' }, { id: 'stage-A', kind: 'agent', status: 'running' }] }
  const parent = record('parent', { conversationId: 'parent-conversation', taskId: 'parent-task', instruction: '原始要求',
    documents: [], workspaceRoot: path.join(directory, 'parent'), permission: 'workspace', selection })
  parent.messages.push({ role: 'assistant', content: 'UNRELATED_PARENT_HISTORY_DO_NOT_COPY' })
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared) => {
    child = record('child', input); await onPrepared?.(child)
    const marker = '共享约定、目标、来源版本和成果如下：\n'
    const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
    const frozen = brief.requirements[0]
    expect(frozen.path).toBe('inputs/__task_requirements.json')
    expect(frozen.advisory.workflow.modelDelivery.read).toEqual({ tool: 'file.read', input: { path: frozen.path } })
    expect(input.instruction).not.toContain('TAIL_SENTINEL')
    expect(input.instruction).not.toContain('UNRELATED_PARENT_HISTORY_DO_NOT_COPY')
    expect(input.instruction).not.toContain('"tool":"context.read"')
    expect(input.documents).toEqual([]); expect(input.context).toBeUndefined()
    const access = { runId: 'child', workspaceRoot: input.workspaceRoot!, permission: 'workspace' as const }
    let text = '', cursor: string | undefined, pages = 0
    do {
      const read = await files.execute(access, 'file.read', { path: frozen.path, limit: 16000, ...(cursor ? { cursor } : {}) }, `read-${pages}`)
      const data = read.data as { text: string; nextCursor?: string }
      text += data.text; cursor = data.nextCursor; pages++
    } while (cursor)
    expect(pages).toBeGreaterThan(2)
    expect(JSON.parse(text).advisory.workflow).toEqual(workflow)
    expect(JSON.parse(text).advisory.workflow.current.inputs.previous.output.text).toBe(longText)
    expect('sha256:' + createHash('sha256').update(new TextEncoder().encode(text)).digest('hex')).toBe(frozen.version)
    await fs.writeFile(path.join(input.workspaceRoot!, '__task_requirements.json'), '{"reviewed":true}')
    return child
  })
  const handoff = vi.fn(async () => structuredClone(workflow))
  const engine: NativeExecutionEnginePort = { start, resume: async () => { throw new Error('No resume') },
    read: async id => id === 'parent' ? parent : id === 'child' ? child : null, workflowHandoff: handoff,
    wait: async () => ({ ...child, status: 'completed' }), stop: async () => child ? { ...child, status: 'stopped' } : null,
    subscribe: () => () => {}, message: async () => parent }
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  try {
    await service.startNative({ runId: 'parent', jobId: 'complete-handoff', taskId: 'complete-handoff', permission: 'workspace', sources: [],
      intent: { goal: '消费已冻结结果', outputs: ['__task_requirements.json'] } })
    const result = await service.wait('parent', 'complete-handoff', 5000)
    expect(result, result.reason).toMatchObject({ status: 'ready', candidateComplete: true })
    expect(start).toHaveBeenCalledOnce(); expect(handoff).toHaveBeenCalledOnce()
  } finally {
    await service.cancelRun('parent'); files.releaseRun('child')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('freezes the accepted parent stage before capacity queuing and never recaptures an existing job', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'native-workflow-queue-'))
  const first = deferred<void>(), started: string[] = [], received = new Map<string, any>()
  let stage = 'stage-A', lastSource: PreparedTaskSource | undefined
  const requirements = vi.fn(async () => {
    lastSource = createNativeTaskRequirementsSource(requirementsParent(), { current: { id: stage, inputs: { previous: { output: stage } } } })
    return lastSource
  })
  const run = vi.fn<NativeTaskRunner['run']>(async (request, options) => {
    started.push(request.jobId)
    const source = request.sources.find(value => value.source.startsWith('task-requirements:'))!
    received.set(request.jobId, JSON.parse(await fs.readFile(path.join(request.copyRoot, source.name), 'utf8')))
    if (request.jobId === 'one') await Promise.race([first.promise, new Promise<void>(resolve => {
      if (options?.signal?.aborted) resolve()
      else options?.signal?.addEventListener('abort', () => resolve(), { once: true })
    })])
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), request.jobId)
    return { taskId: request.taskId, status: 'verified', artifacts: [], reason: 'fixture', externalChangesPossible: true }
  })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    maxConcurrentNativePerRun: 1, nativeRunner: { available: () => true, run, message: async () => {}, requirements } })
  try {
    await launch(service, 'one'); await expect.poll(() => started).toEqual(['one'])
    const queued = await launch(service, 'two')
    expect(queued).toMatchObject({ scheduling: 'queued', status: 'preparing' })
    expect(requirements).toHaveBeenCalledTimes(2)
    stage = 'stage-B'; lastSource!.bytes.fill(0)
    await launch(service, 'two')
    expect(requirements).toHaveBeenCalledTimes(2)
    expect(started).toEqual(['one'])
    first.resolve()
    expect(await service.wait('parent', 'two', 5000)).toMatchObject({ status: 'ready' })
    expect(received.get('two').advisory.workflow.current).toEqual({ id: 'stage-A', inputs: { previous: { output: 'stage-A' } } })
    expect(started).toEqual(['one', 'two'])
  } finally {
    first.resolve(); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('cancels a pending admission capture and ignores its late completion without starting a native child', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'native-workflow-stop-'))
  const entered = deferred<void>(), late = deferred<PreparedTaskSource>()
  const run = vi.fn<NativeTaskRunner['run']>(async request => ({ taskId: request.taskId, status: 'cancelled',
    artifacts: [], reason: 'unexpected runner entry', externalChangesPossible: false }))
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: { available: () => true, run, message: async () => {}, requirements: async () => {
      entered.resolve(); return late.promise
    } } })
  try {
    const pending = launch(service, 'stopped-capture')
    await entered.promise
    await service.cancelRun('parent')
    await pending
    expect(await service.wait('parent', 'stopped-capture', 1000)).toMatchObject({ status: 'cancelled', stopped: true, executionStarted: false })
    late.resolve(createNativeTaskRequirementsSource(requirementsParent(), { current: { id: 'too-late' } }))
    await Promise.resolve(); await Promise.resolve()
    expect(run).not.toHaveBeenCalled()
    expect(await fs.stat(path.join(directory, 'copies')).then(() => true, () => false)).toBe(false)
  } finally {
    late.resolve(createNativeTaskRequirementsSource(requirementsParent()))
    await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('keeps a failed capture in the existing job receipt with its original native intent and does not retry it', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'native-workflow-failure-'))
  const run = vi.fn<NativeTaskRunner['run']>()
  const requirements = vi.fn(async () => { throw new Error('original handoff unavailable') })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: { available: () => true, run, message: async () => {}, requirements } })
  try {
    await launch(service, 'failed-capture')
    const failed = await service.wait('parent', 'failed-capture', 3000)
    expect(failed).toMatchObject({ status: 'failed', executionStarted: false })
    expect(failed.reason).toContain('original handoff unavailable')
    const folders = await fs.readdir(path.join(directory, 'jobs'))
    const stored = JSON.parse(await fs.readFile(path.join(directory, 'jobs', folders[0], 'state.json'), 'utf8'))
    expect(stored.nativeIntent).toEqual({ goal: 'failed-capture', outputs: ['candidate.md'] })
    expect(await launch(service, 'failed-capture')).toMatchObject({ status: 'failed', requestDigest: failed.requestDigest })
    expect(requirements).toHaveBeenCalledOnce(); expect(run).not.toHaveBeenCalled()
  } finally {
    await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
