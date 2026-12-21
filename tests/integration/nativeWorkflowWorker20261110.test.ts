// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { NativeDocumentGrant, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const selection: ModelSelection = { model: 'native-worker-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused', auth: { kind: 'api-key', credentialRef: 'unused' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } }
const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
  input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
const deferred = <T = void>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const launch = (service: DelegationJobService, jobId: string, taskId = jobId) => service.startNative({
  runId: 'parent', jobId, taskId, permission: 'workspace', intent: { goal: jobId, outputs: ['candidate.md'] }, sources: [] })

it('freezes each accepted call before queuing and gives workers only their own complete inputs and capabilities', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-worker-context-'))
  const first = deferred(), started: string[] = [], children = new Map<string, ExecutionRunRecord>(), captured = new Map<string, any>()
  const parent = record('parent', { conversationId: 'parent-session', taskId: 'parent-task', instruction: 'PRIVATE_PARENT_INSTRUCTION',
    documents: [], permission: 'workspace', selection, capabilityProfile: 'glx', skills: ['parent-only-skill'] })
  parent.messages = [{ role: 'assistant', content: 'PRIVATE_PARENT_HISTORY' }]
  parent.steering = [{ submissionId: 'parent-adjustment', text: 'PRIVATE_PARENT_ADJUSTMENT', acceptedAt: 1, appliedAt: 2 }]
  const longText = 'worker material\n' + '完整来源'.repeat(14000) + '\nWORKER_INPUT_TAIL'
  const handoffs = new Map<string, { name: string; revision: number; current: { id: string; task: string; inputs: Record<string, unknown> };
    context: { mode: string; shared: string; capabilityProfile?: string; skills?: string[] } }>([
    ['call-one', { name: 'workers', revision: 2, current: { id: 'worker-one', task: 'one', inputs: { own: 1 } },
      context: { mode: 'isolated', shared: 'Only shared rule' } }],
    ['call-two', { name: 'workers', revision: 2, current: { id: 'worker-two', task: 'two', inputs: { own: longText } },
      context: { mode: 'isolated', shared: 'Frozen shared rule', capabilityProfile: 'office', skills: ['documents'] } }],
  ])
  const handoff = vi.fn<NonNullable<NativeExecutionEnginePort['workflowHandoff']>>(async (_runId, selector) =>
    structuredClone(handoffs.get(selector!.callId)))
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared) => {
    const child = record(`child-${input.taskId}`, input); children.set(child.runId, child)
    await onPrepared?.(child)
    started.push(input.taskId)
    const marker = '共享约定、目标、来源版本和成果如下：\n'
    const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
    const source = brief.requirements[0]
    expect(source.mode).toBe('isolated')
    expect(source.textSource).toBe('goal')
    expect(source).not.toHaveProperty('text')
    expect(source).not.toHaveProperty('sharedBrief')
    if (source.advisory.workflow.current?.task !== undefined)
      expect(source.advisory.workflow.current.task).not.toBe(brief.goal)
    if (source.advisory.workflow.context?.shared !== undefined)
      expect(source.advisory.workflow.context.shared).not.toBe(brief.sharedBrief)
    expect(source.path).toBe('inputs/__task_requirements.json')
    const text = await fs.readFile(path.join(input.workspaceRoot!, source.path), 'utf8')
    const complete = JSON.parse(text)
    captured.set(input.taskId, complete)
    expect(complete).toMatchObject({ instruction: brief.goal, sharedBrief: brief.sharedBrief,
      advisory: { workflow: { current: { task: brief.goal }, context: { shared: brief.sharedBrief } } } })
    for (const secret of ['PRIVATE_PARENT_INSTRUCTION', 'PRIVATE_PARENT_HISTORY', 'PRIVATE_PARENT_ADJUSTMENT', 'parent-only-skill', 'PRIVATE_PARENT_FOCUS'])
      expect(input.instruction + text).not.toContain(secret)
    expect(input.context).toBeUndefined(); expect(input.documents).toEqual([])
    expect(input.instruction).not.toContain('WORKER_INPUT_TAIL')
    expect(input.conversationId).not.toBe(parent.input.conversationId)
    await fs.writeFile(path.join(input.workspaceRoot!, '__task_requirements.json'), input.taskId)
    return child
  })
  const engine: NativeExecutionEnginePort = { start, resume: async () => { throw new Error('No resume') },
    read: async id => id === 'parent' ? parent : children.get(id) ?? null, workflowHandoff: handoff,
    wait: async id => { if (id === 'child-call-one') await first.promise; return { ...children.get(id)!, status: 'completed' } },
    stop: async id => { first.resolve(); return children.has(id) ? { ...children.get(id)!, status: 'stopped' } : null },
    subscribe: () => () => {}, message: async () => parent }
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    maxConcurrentNativePerRun: 1, nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const startJob = (jobId: string, taskId: string) => service.startNative({ runId: 'parent', jobId, taskId,
    permission: 'workspace', sources: [{ source: 'task-target:parent', name: '__task_target_context.json', mimeType: 'application/json',
      bytes: new TextEncoder().encode('{"focus":"PRIVATE_PARENT_FOCUS"}') }], intent: { goal: jobId, outputs: ['__task_requirements.json'],
      sharedBrief: 'IGNORED_INTENT_SHARED', capabilityProfile: 'glx', skills: ['ignored-intent-skill'] } })
  try {
    await startJob('one', 'call-one'); await expect.poll(() => started).toEqual(['call-one'])
    expect(await startJob('two', 'call-two')).toMatchObject({ status: 'preparing', scheduling: 'queued' })
    expect(handoff.mock.calls).toEqual([['parent', { callId: 'call-one' }], ['parent', { callId: 'call-two' }]])
    const second = handoffs.get('call-two')!
    second.current.inputs.own = 'LATE_INPUT'
    second.context.shared = 'LATE_SHARED'
    await startJob('two', 'call-two')
    expect(handoff).toHaveBeenCalledTimes(2)
    first.resolve()
    expect(await service.wait('parent', 'two', 5000)).toMatchObject({ status: 'ready', childRunId: 'child-call-two' })
    expect(captured.get('call-two')).toMatchObject({ instruction: 'two', userAdjustments: [], sharedBrief: 'Frozen shared rule',
      advisory: { workflow: { current: { id: 'worker-two', inputs: { own: longText } } } } })
    expect(children.get('child-call-one')!.input).toMatchObject({ capabilityProfile: 'general', skills: [] })
    expect(children.get('child-call-two')!.input).toMatchObject({ capabilityProfile: 'office', skills: ['documents'] })
    expect(children.get('child-call-two')!.input.instruction).not.toContain('IGNORED_INTENT_SHARED')
    expect(children.get('child-call-two')!.input.instruction).not.toContain('ignored-intent-skill')
    expect(await service.readArtifact('parent', 'two', '__task_requirements.json')).toMatchObject({ childRunId: 'child-call-two' })
  } finally {
    first.resolve(); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('persists cancellation before admission while a different operation on the same parent still executes', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-worker-pre-cancel-'))
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), request.jobId)
    return { taskId: request.taskId, status: 'verified', artifacts: [], reason: 'fixture', externalChangesPossible: true }
  })
  const requirements = vi.fn(async () => createNativeTaskRequirementsSource({ runId: 'parent', input: { instruction: 'legacy' } }))
  const options = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: { available: () => true, run, requirements, message: async () => {} } }
  const original = new DelegationJobService(options)
  let reopened: DelegationJobService | undefined
  try {
    await original.cancelPending('parent', 'cancelled-operation')
    reopened = new DelegationJobService(options)
    expect(await launch(reopened, 'cancelled-operation')).toMatchObject({ status: 'cancelled', stopped: true, executionStarted: false })
    expect(run).not.toHaveBeenCalled(); expect(requirements).not.toHaveBeenCalled()
    await launch(reopened, 'new-operation')
    expect(await reopened.wait('parent', 'new-operation', 5000)).toMatchObject({ status: 'ready', stopped: false })
    expect(run).toHaveBeenCalledOnce()
    expect(new TextDecoder().decode((await reopened.readArtifact('parent', 'new-operation', 'candidate.md')).bytes)).toBe('new-operation')
  } finally {
    await reopened?.cancelRun('parent'); await original.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('cancels a pending call-specific capture and ignores its late source without closing parent admission', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-worker-capture-cancel-'))
  const entered = deferred(), late = deferred<PreparedTaskSource>()
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    await fs.writeFile(path.join(request.copyRoot, 'candidate.md'), request.jobId)
    return { taskId: request.taskId, status: 'verified', artifacts: [], reason: 'fixture', externalChangesPossible: true }
  })
  const source = () => createNativeTaskRequirementsSource({ runId: 'parent', input: { instruction: 'legacy' } })
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: { available: () => true, run, message: async () => {}, requirements: async (_runId, accepted) => {
      if (accepted?.callId === 'old-call') { entered.resolve(); return late.promise }
      return source()
    } } })
  try {
    const pending = launch(service, 'old-job', 'old-call')
    await entered.promise
    await service.cancelPending('parent', 'old-job'); await pending
    late.resolve(source())
    expect(await service.wait('parent', 'old-job', 5000)).toMatchObject({ status: 'cancelled', stopped: true, executionStarted: false })
    expect(run).not.toHaveBeenCalled()
    await launch(service, 'new-job', 'new-call')
    expect(await service.wait('parent', 'new-job', 5000)).toMatchObject({ status: 'ready' })
    expect(run.mock.calls.map(([request]) => request.taskId)).toEqual(['new-call'])
  } finally {
    late.resolve(source()); await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('routes cancellation of a started worker through its original child run and rejects its late candidate', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-worker-running-cancel-'))
  const entered = deferred(), finished = deferred<ExecutionRunRecord>()
  const parent = record('parent', { conversationId: 'parent', taskId: 'parent', instruction: 'parent', selection,
    documents: [], permission: 'workspace' })
  let child: ExecutionRunRecord | undefined
  const stop = vi.fn(async (id: string) => {
    expect(id).toBe('the-original-child')
    child = { ...child!, status: 'stopped' }; finished.resolve(child); return child
  })
  const engine: NativeExecutionEnginePort = {
    start: async (input, _continuation, onPrepared) => {
      child = record('the-original-child', input); await onPrepared?.(child)
      await fs.writeFile(path.join(input.workspaceRoot!, 'candidate.md'), 'late output')
      return child
    }, resume: async () => { throw new Error('No resume') }, read: async id => id === 'parent' ? parent : child ?? null,
    wait: async () => { entered.resolve(); return finished.promise }, stop, subscribe: () => () => {}, message: async () => parent,
  }
  const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  try {
    await launch(service, 'running-worker'); await entered.promise
    await service.cancelPending('parent', 'running-worker')
    expect(stop).toHaveBeenCalledOnce()
    expect(await service.status('parent', 'running-worker')).toMatchObject({ status: 'cancelled', stopped: true,
      childRunId: 'the-original-child', artifacts: [] })
    await expect(service.readArtifact('parent', 'running-worker', 'candidate.md')).rejects.toMatchObject({ code: 'artifact-not-ready' })
  } finally {
    if (child) finished.resolve({ ...child, status: 'stopped' })
    await service.cancelRun('parent')
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it.each(['completed', 'running', 'foreign-child', 'changed-seal', 'document-grant-missing'] as const)(
  'cold settlement verifies original child and sealed bytes without replay (%s)', async mode => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-worker-cold-'))
    const parent = record('parent', { conversationId: 'parent', taskId: 'parent', instruction: 'parent', selection,
      documents: [], permission: 'workspace' })
    const documentGrant: NativeDocumentGrant = { documentId: 'original-document', epoch: 'original-epoch', revision: 7,
      target: { kind: 'course-surface', surfaceId: 'original-page' }, parentLease: 'original-parent-lease' }
    let child!: ExecutionRunRecord
    const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared, options) => {
      if (mode === 'document-grant-missing') expect(options?.documentGrant).toEqual(documentGrant)
      child = { ...record('original-child', input), delegatedBy: options?.delegatedBy }
      await onPrepared?.(child)
      await fs.writeFile(path.join(input.workspaceRoot!, 'candidate.md'), 'original sealed body')
      return child
    })
    const resume = vi.fn<NativeExecutionEnginePort['resume']>(async () => { throw new Error('No resume') })
    const read = vi.fn<NativeExecutionEnginePort['read']>(async id => id === 'parent' ? parent : id === child?.runId ? child : null)
    const wait = vi.fn<NativeExecutionEnginePort['wait']>(async () => { child.status = 'completed'; return child })
    const stop = vi.fn<NativeExecutionEnginePort['stop']>(async () => child)
    const engine: NativeExecutionEnginePort = { start, resume, read, wait, stop, subscribe: () => () => {}, message: async () => parent }
    const options = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
      nativeRunner: new NativeTaskRunner({ engine: () => engine }) }
    const first = new DelegationJobService(options)
    let reopened: DelegationJobService | undefined
    try {
      if (mode === 'document-grant-missing') await first.startNative({ runId: 'parent', jobId: 'cold-job', taskId: 'original-call',
        permission: 'workspace', sources: [], documentGrant,
        intent: { goal: 'Finish original page', delivery: 'document', target: { path: 'original-page' } } })
      else await launch(first, 'cold-job', 'original-call')
      expect(await first.wait('parent', 'cold-job', 5000)).toMatchObject({ status: 'ready', childRunId: 'original-child' })
      const [jobFolder] = await fs.readdir(options.directory)
      const filename = path.join(options.directory, jobFolder!, 'state.json')
      const stored = JSON.parse(await fs.readFile(filename, 'utf8'))
      // Reproduce the crash window after the original child and artifact are durable,
      // but before their final job state replaces the accepted running receipt.
      stored.status = 'running'; stored.terminal = false; stored.artifacts = []
      delete stored.candidateComplete
      if (mode === 'document-grant-missing') {
        // A live page grant reached Engine.start, but neither this accepted job
        // nor its child persists it. Frozen document bindings cannot restore a lease.
        expect(stored).not.toHaveProperty('documentGrant')
        delete stored.documentDelivery; delete stored.summary
        expect(child.input.documents).toEqual([{ documentId: 'original-document', epoch: 'original-epoch', revision: 7,
          writable: [documentGrant.target], selection: [documentGrant.target] }])
      }
      await fs.writeFile(filename, JSON.stringify(stored))
      if (mode === 'running') child.status = 'running'
      if (mode === 'foreign-child') child.delegatedBy = { runId: 'parent', jobId: 'different-job' }
      if (mode === 'changed-seal') {
        const sealed = path.join(options.directory, jobFolder!, 'artifacts')
        const [file] = await fs.readdir(sealed)
        await fs.writeFile(path.join(sealed, file!), 'changed sealed bytes')
      }
      const frozenDocuments = structuredClone(child.input.documents)
      read.mockClear()
      reopened = new DelegationJobService(options)
      const result = await reopened.status('parent', 'cold-job')
      expect(start).toHaveBeenCalledOnce()
      expect(resume).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(wait).toHaveBeenCalledOnce()
      if (mode === 'document-grant-missing') {
        expect(read.mock.calls).toEqual([['parent'], ['original-child']])
        expect(result.reason).toContain('缺少持久化目标回执')
        expect(result.reason).toContain('未恢复写权或用当前页面替代原目标')
        expect(result).not.toHaveProperty('documentDelivery')
        expect(child.input.documents).toEqual(frozenDocuments)
      }
      if (mode === 'completed') {
        expect(result).toMatchObject({ status: 'ready', childRunId: 'original-child', candidateComplete: true })
        expect(new TextDecoder().decode((await reopened.readArtifact('parent', 'cold-job', 'candidate.md')).bytes)).toBe('original sealed body')
      } else {
        expect(result).toMatchObject({ status: 'unknown', artifacts: [] })
        await expect(reopened.readArtifact('parent', 'cold-job', 'candidate.md')).rejects.toMatchObject({ code: 'artifact-not-ready' })
      }
    } finally {
      await reopened?.cancelRun('parent'); await first.cancelRun('parent')
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }
  })
