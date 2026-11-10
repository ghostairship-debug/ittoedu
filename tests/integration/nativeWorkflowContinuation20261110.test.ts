// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { WorkflowDefinition } from '../../src/shared/workbench/workflow'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

const marker = '共享约定、目标、来源版本和成果如下：\n'
const selection: ModelSelection = { model: 'native-continuation-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const definition: WorkflowDefinition = { schemaVersion: 2, name: 'One isolated worker', nodes: [
  { id: 'local', kind: 'worker', task: 'INITIAL_LOCAL_TASK', shared: 'ORIGINAL_LOCAL_SHARED',
    inputs: { original: 'ORIGINAL_LOCAL_INPUT' }, capabilityProfile: 'general', skills: ['local-skill'] },
] }
function complete(request: ModelRequest, calls: ModelToolCall[] = [], content = 'Done'): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: request.requestId + '-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, raw: { fixture: true } },
    assistant: { role: 'assistant', content, ...(calls.length ? { tool_calls: toolCalls.map(call => ({
      id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function briefs(request: ModelRequest): any[] {
  return request.messages.flatMap(message => {
    if (message.role !== 'user' || typeof message.content !== 'string') return []
    const index = message.content.indexOf(marker)
    if (index < 0) return []
    try { return [JSON.parse(message.content.slice(index + marker.length))] } catch { return [] }
  })
}
async function fixture(provider: ModelProvider) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-native-continuation-')), workspaceRoot = path.join(directory, 'workspace')
  await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  let engine!: ExecutionEngine
  const runner = new NativeTaskRunner({ engine: () => engine })
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'), nativeRunner: runner })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  host.tools.configureHostServices({ jobs, delegation: {
    availability: () => ({ ready: false, reason: 'No external model' }), nativeAvailable: () => delegation.nativeAvailable(),
    startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    resumeNative: input => delegation.resumeNative(input), readArtifact: (...args) => delegation.readArtifact(...args),
    cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
    cancelRun: runId => delegation.cancelRun(runId),
  } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files, runs, events })
  return { directory, workspaceRoot, host, engine, runs, runner, delegation,
    close: async () => { await engine.shutdown(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }) } }
}

it('uses the real in-flight journal to distinguish ordinary delegates from valid, stale and forged schema2 worker identities', async () => {
  const h = await fixture({ async *stream() { throw new Error('No model request in identity checks') } })
  const record: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, createdAt: 1, updatedAt: 1,
    input: { conversationId: 'parent', taskId: 'parent', instruction: 'PARENT_FULL_REQUIREMENT', selection, documents: [],
      permission: 'workspace', workspaceRoot: h.workspaceRoot }, status: 'running', messages: [], initialMessageCount: 0,
    requests: [{ requestId: 'actual-model-request', state: 'completed' }], tools: [], workflow: createWorkflow(definition) }
  record.workflow!.reviewedInput = { runId: record.runId, steeringCount: 0 }
  const ordinaryCall = { callId: 'ordinary-call', providerCallId: 'provider-call', requestId: 'actual-model-request',
    state: 'executing' as const, call: { name: 'delegate.agent', input: { goal: 'ordinary', delivery: 'text' } } }
  try {
    // Completed, paused and newly steered graphs must not prevent a genuine ordinary call.
    for (const state of ['completed', 'paused', 'review'] as const) {
      record.workflow!.status = state === 'review' ? 'running' : state
      record.workflow!.nodes.local = { status: state === 'completed' ? 'succeeded' : 'pending' }
      record.steering = state === 'review' ? [{ submissionId: 'new-goal', text: 'New user goal', acceptedAt: 2, appliedAt: 3 }] : undefined
      record.tools = [structuredClone(ordinaryCall)]
      await h.runs.save(record)
      const raw = await h.engine.workflowHandoff(record.runId, { callId: ordinaryCall.callId })
      const normalized = h.host.tools.operationIdentity(record.runId, ordinaryCall.callId)
      expect(raw).toBeUndefined()
      const source = await h.runner.requirements(record.runId, { callId: normalized, intent: { goal: 'ordinary', delivery: 'text' } })
      expect(JSON.parse(new TextDecoder().decode(source.bytes)).instruction).toBe('PARENT_FULL_REQUIREMENT')
    }
    record.steering = undefined; record.workflow!.status = 'running'
    record.tools = [{ ...ordinaryCall, origin: 'host', callId: 'programmatic-parent:ptc:1' }]
    await h.runs.save(record)
    expect(await h.engine.workflowHandoff(record.runId, { callId: 'programmatic-parent:ptc:1' })).toBeUndefined()
    await expect(h.engine.workflowHandoff(record.runId, { callId: 'programmatic-parent:ptc:1', nodeId: 'local' })).rejects.toThrow('身份已失效')
    const workerCall = { ...ordinaryCall, origin: 'host' as const, callId: 'parent:workflow:local:attempt:0', requestId: 'workflow:1',
      call: { name: 'delegate.agent', input: { goal: 'INITIAL_LOCAL_TASK', delivery: 'text' } } }
    record.workflow!.nodes.local = { status: 'running', runId: 'parent', callId: workerCall.callId }
    record.tools = [workerCall]; await h.runs.save(record)
    for (const callId of [workerCall.callId, h.host.tools.operationIdentity('parent', workerCall.callId)]) {
      const source = await h.runner.requirements('parent', { callId, intent: { goal: 'INITIAL_LOCAL_TASK', delivery: 'text' } })
      const text = new TextDecoder().decode(source.bytes)
      expect(JSON.parse(text).mode).toBe('isolated'); expect(text).not.toContain('PARENT_FULL_REQUIREMENT')
    }
    record.tools[0]!.state = 'returned'; await h.runs.save(record)
    await expect(h.engine.workflowHandoff('parent', { callId: workerCall.callId })).rejects.toThrow('当前执行回执')
    record.tools[0]!.state = 'executing'; delete record.workflow!.nodes.local.callId; await h.runs.save(record)
    await expect(h.engine.workflowHandoff('parent', { callId: workerCall.callId })).rejects.toThrow('身份已失效')
    await expect(h.engine.workflowHandoff('parent', { callId: 'unrecorded-forged-call' })).rejects.toThrow('当前执行回执')
    record.workflow!.nodes.local.callId = workerCall.callId
    record.steering = [{ submissionId: 'cancel-old-node', text: 'New user goal', acceptedAt: 2 }]
    await h.runs.save(record)
    await expect(h.engine.workflowHandoff('parent', { callId: workerCall.callId })).rejects.toThrow('身份已失效')
  } finally { await h.close() }
})

it('allows a normal delegate after schema2 completion and preserves isolated inputs through model and user continuations', async () => {
  let h!: Awaited<ReturnType<typeof fixture>>, rootRunId = '', originalJob = '', modelResumeJob = '', parentTurns = 0
  const observed: any[] = [], providerErrors: unknown[] = []
  const provider: ModelProvider = { async *stream(request) {
    try {
      const receivedBriefs = briefs(request)
      if (receivedBriefs.length) {
        const jobs = await h.delegation.listNative([rootRunId])
        let currentJob: string | undefined
        for (const job of jobs) if (job.childRunId) {
          const child = await h.engine.read(job.childRunId)
          if (child?.requests.some(value => value.requestId === request.requestId)) currentJob = job.jobId
        }
        // Continuation history contains the original brief too. Bind the
        // actual sent local context to this request's current host-owned job.
        const brief = receivedBriefs.findLast(value => value.replyToParentJob === currentJob)
        expect(brief, 'Current child job must receive its own new requirements').toBeDefined()
        observed.push(structuredClone(brief))
        if (brief.goal === 'ORDINARY_AFTER_GRAPH') {
          expect(brief.requirements[0].mode).toBeUndefined()
          expect(brief.requirements[0].text).toContain('PARENT_SENTINEL')
        } else {
          expect(JSON.stringify(request.messages)).not.toContain('PARENT_SENTINEL')
          expect(brief.requirements[0].mode).toBe('isolated')
          expect(brief.sharedBrief).toBe('ORIGINAL_LOCAL_SHARED')
          expect(brief.requirements[0].advisory.workflow.current.inputs.provided).toEqual({ original: 'ORIGINAL_LOCAL_INPUT' })
          expect(brief.capabilityProfile).toBe(brief.goal === 'INITIAL_LOCAL_TASK' ? 'general' : 'office')
          expect(brief.skills).toEqual(brief.goal === 'INITIAL_LOCAL_TASK' ? ['local-skill'] : ['resumed-skill'])
        }
        yield complete(request, [], 'Delivered ' + brief.goal); return
      }
      const current = await h.engine.read(rootRunId)
      originalJob ||= current!.workflow!.nodes.local.jobId!
      const results = current!.tools.filter(tool => tool.state === 'returned' && ['delegate.agent', 'delegate.resume'].includes(tool.call.name))
      const latestJob = () => {
        const result = results.at(-1)?.result
        if (result?.kind !== 'read' || typeof (result.data as { job?: unknown } | null)?.job !== 'string')
          throw new Error('Expected an original delegated job receipt')
        return (result.data as { job: string }).job
      }
      const phase = parentTurns++
      if (phase === 0) yield complete(request, [{ name: 'delegate.agent', input: { goal: 'ORDINARY_AFTER_GRAPH', delivery: 'text' } }])
      else if (phase === 1) yield complete(request, [{ name: 'job.wait', input: { job: latestJob(), milliseconds: 30_000 } }])
      else if (phase === 2) yield complete(request, [{ name: 'delegate.read', input: { job: latestJob(), name: 'report.md' } }])
      else if (phase === 3) yield complete(request, [{ name: 'delegate.resume', input: { job: originalJob, goal: 'MODEL_LOCAL_CONTINUATION',
        delivery: 'text', capabilityProfile: 'office', skills: ['resumed-skill'] } }])
      else if (phase === 4) { modelResumeJob = latestJob(); yield complete(request, [{ name: 'job.wait', input: { job: modelResumeJob, milliseconds: 30_000 } }]) }
      else if (phase === 5) yield complete(request, [{ name: 'delegate.read', input: { job: modelResumeJob, name: 'report.md' } }])
      else yield complete(request, [], 'All original and continued jobs are complete')
    } catch (error) { providerErrors.push(error); throw error }
  } }
  h = await fixture(provider)
  try {
    const parent = await h.engine.start({ conversationId: 'parent', taskId: 'root', instruction: 'PARENT_SENTINEL Complete the scoped tasks',
      selection, documents: [], workspaceRoot: h.workspaceRoot, permission: 'workspace', workflow: definition },
      undefined, async prepared => { rootRunId = prepared.runId })
    const done = await h.engine.wait(parent.runId)
    expect(providerErrors).toEqual([])
    expect(done.status, JSON.stringify({ failure: done.failure, remainingGoal: done.remainingGoal, parentTurns,
      observedGoals: observed.map(brief => brief.goal), tools: done.tools.map(tool => ({
        name: tool.call.name, state: tool.state, result: tool.result })) })).toBe('completed')
    expect(observed.map(brief => brief.goal)).toEqual(['INITIAL_LOCAL_TASK', 'ORDINARY_AFTER_GRAPH', 'MODEL_LOCAL_CONTINUATION'])
    const first = await h.delegation.status(parent.runId, originalJob), resumed = await h.delegation.status(parent.runId, modelResumeJob)
    expect(resumed).toMatchObject({ status: 'ready', resumedFrom: { jobId: originalJob, childRunId: first.childRunId } })
    expect(resumed.childRunId).not.toBe(first.childRunId)
    const user = await h.delegation.resumeFromUser({ runId: parent.runId, jobId: modelResumeJob, submissionId: 'user-follow-up',
      text: 'USER_LOCAL_CONTINUATION', permission: 'workspace' })
    const userDone = await h.delegation.wait(parent.runId, user.jobId, 5000)
    expect(providerErrors).toEqual([])
    expect(userDone, userDone.reason).toMatchObject({ status: 'ready', resumedFrom: { jobId: modelResumeJob, childRunId: resumed.childRunId } })
    expect(observed.at(-1).goal).toContain('USER_LOCAL_CONTINUATION')
    const child = await h.engine.read(userDone.childRunId!)
    expect(child!.input.documents).toEqual([])
    expect(child!.input.capabilityProfile).toBe('office'); expect(child!.input.skills).toEqual(['resumed-skill'])
    expect(JSON.stringify(child!.input)).not.toContain('PARENT_SENTINEL')
  } finally { await h.close() }
}, 30_000)

it.each(['changed', 'missing'] as const)('fails closed on a %s original isolated requirements file without starting another child', async mode => {
  let childRequests = 0
  const provider: ModelProvider = { async *stream(request) {
    if (briefs(request).length) childRequests++
    yield complete(request, [], 'Original task complete')
  } }
  const h = await fixture(provider)
  try {
    const parent = await h.engine.start({ conversationId: 'parent', taskId: 'root', instruction: 'PARENT_SENTINEL',
      selection, documents: [], workspaceRoot: h.workspaceRoot, permission: 'workspace', workflow: definition })
    const done = await h.engine.wait(parent.runId), jobId = done.workflow!.nodes.local.jobId!
    const original = await h.delegation.status(parent.runId, jobId), child = await h.engine.read(original.childRunId!)
    const reference = await h.runner.requirementsReference({ runId: parent.runId, jobId, childRunId: child!.runId, copyRoot: child!.input.workspaceRoot! })
    expect(reference?.mode).toBe('isolated')
    const filename = path.join(child!.input.workspaceRoot!, reference!.path)
    if (mode === 'changed') await fs.writeFile(filename, '{"mode":"isolated","instruction":"Unverified replacement"}')
    else await fs.rm(filename)
    const resumed = await h.delegation.resumeFromUser({ runId: parent.runId, jobId, submissionId: 'rejected-' + mode,
      text: 'Continue only this local task', permission: 'workspace' })
    expect(resumed).toMatchObject({ status: 'failed', executionStarted: false })
    expect(resumed.childRunId).toBeUndefined()
    expect(resumed.reason).toMatch(/冻结需求|__task_requirements/)
    expect(childRequests).toBe(1)
    expect(await h.delegation.status(parent.runId, jobId)).toMatchObject({ status: 'ready', childRunId: child!.runId })
  } finally { await h.close() }
}, 20_000)

