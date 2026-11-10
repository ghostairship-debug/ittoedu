// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'creation-no-network', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unsupported' } } }
function completed(request: ModelRequest, calls: ModelToolCall[] = [], content = '本项候选已提交。'): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: request.requestId + '-call-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls,
    usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20, raw: { fixture: true } },
    assistant: { role: 'assistant', content,
      ...(calls.length ? { tool_calls: toolCalls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}
function refs(request: ModelRequest): Array<{ target: string; writable: Array<{ target: string }> }> {
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith('本次固定文档与权限'))!
  return JSON.parse(String(message.content).split('：')[1]!)
}
function brief(request: ModelRequest): { goal: string; replyToParentJob: string } | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) : undefined
}
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }

async function fixture(review = false, loseSnapshotAcknowledgement = false, mutateAfterGate = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-engine-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const project = createBlankCourseProjectV10('三页可编辑初版')
  const first = testContainerInstance(project, 0); first.name = '第一部分'
  appendRootContainers(project, { id: 'second', kind: 'slide', title: '第二部分', childIds: [] },
    { id: 'third', kind: 'slide', title: '第三部分', childIds: [] })
  const opened = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'draft.glx')
  const filename = path.join(workspaceRoot, 'draft.glx')
  await host.internalAPI.save(opened.documentId, filename)
  const session = host.registry.get(opened.documentId), snapshot = () => session.read()
  const paths = componentProjectFiles(project, { assets: {}, components: {} }).filter(file => file.kind === 'structure'
    && file.target?.kind === 'container' && file.target.container.kind === 'surface').map(file => file.path)
  expect(paths).toHaveLength(3)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const observed: string[] = [], errors: unknown[] = [], turns = new Map<string, number>(), requests: ModelRequest[] = []
  const slow = gate(); cleanups.push(async () => slow.release())
  let engine!: ExecutionEngine, parentTurns = 0, checks = 0, humanAttempts = 0, parentRunId = '', resuming = false, seals = 0
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    try {
      if (request.tools?.length === 0) {
        checks++; observed.push('checker'); slow.release()
        expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
        const raw = request.messages[1]!.content
        const source = JSON.parse(typeof raw === 'string' ? raw : String((raw as any[])[0].text))
        const candidate = JSON.parse(source.goal.split('\n')[1])
        expect(source.sources.some((file: any) => file.name.endsWith('__creation_candidate.json'))).toBe(false)
        yield completed(request, [], JSON.stringify({ candidateId: candidate.candidateId,
          assessments: [{ check: 'content', verdict: 'pass', issues: [] }] }))
        return
      }
      const child = brief(request)
      if (!child) {
        if (++parentTurns === 1) {
          if (resuming) { yield completed(request, [{ name: 'workflow', input: { action: 'resume' } }]); return }
          yield completed(request, [{ name: 'workflow', input: { action: 'start', preset: 'creation',
            project: refs(request)[0]!.target, design: { mode: 'open', summary: '三个可独立阅读的部分，使用自然阅读顺序。' },
            units: [{ name: '两页成组', task: 'FAST_GROUP', paths: paths.slice(0, 2),
              ...(review ? { review: { criteria: '正文完整且能独立阅读。', checks: ['content'], maxRepairs: 1 } } : {}) },
              { name: '独立第三页', task: 'SLOW_PAGE', paths: paths.slice(2) }] } }])
        } else {
          expect(parentTurns).toBe(2)
          if (loseSnapshotAcknowledgement && !resuming) { yield completed(request, [], '封存回执尚未确认，保留原候选等待恢复。'); return }
          if (mutateAfterGate) { yield completed(request, [], '正式内容在检查后改变，未将新版本当成已验交付。'); return }
          const currentRun = await engine.read(parentRunId)
          expect(snapshot().dirty, JSON.stringify({ workflow: currentRun?.workflow, failures: currentRun?.tools.filter(tool => tool.result?.kind === 'error') })).toBe(false)
          expect(snapshot().humanEditingBlocked).toBe(true)
          observed.push('parent:final'); yield completed(request, [], '三页已正式保存，可结束生成。')
        }
        return
      }
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
      const turn = (turns.get(child.replyToParentJob) ?? 0) + 1; turns.set(child.replyToParentJob, turn)
      if (turn === 1) {
        expect(snapshot().humanEditingBlocked).toBe(true)
        const current = snapshot()
        expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
          operationId: 'human-' + (++humanAttempts), actor: 'human', mutation: { type: 'undo' } }))
          .toMatchObject({ status: 'denied', code: 'generation-in-progress' })
        if (review && child.goal === 'SLOW_PAGE') await slow.promise
        observed.push('produce:' + child.goal)
        yield completed(request, refs(request)[0]!.writable.map((value, index) => ({ name: 'object.insert',
          input: { target: value.target, kind: 'text', text: child.goal + ' 完整正文 ' + (index + 1), width: 700, height: 100, x: 60, y: 80 } })))
      } else {
        expect(turn).toBe(2)
        for (const message of request.messages.filter(message => message.role === 'tool'))
          expect(JSON.parse(String(message.content)).kind, String(message.content)).not.toBe('error')
        yield completed(request)
      }
    } catch (error) { errors.push(error); slow.release(); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }),
    readonlyRunner: new ReadonlyTaskRunner({ provider, parentSelection: async runId => (await engine.read(runId))?.input.selection ?? null }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export') },
    build: { build: async () => { throw new Error('No export') } },
    writer: { writeNew: async () => { throw new Error('No export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries, jobs,
    delegation: { availability: () => ({ ready: false, reason: 'No external agent' }),
      nativeAvailable: () => true, startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), startReadonly: input => delegation.startReadonly(input),
      startSnapshot: input => delegation.startSnapshot(input), readArtifact: (...args) => delegation.readArtifact(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs, events })
  const firstEngine = engine
  cleanups.push(async () => { slow.release(); await firstEngine.shutdown() })
  if (mutateAfterGate) {
    const boundary = engine as unknown as { executeCreationHost(...args: any[]): Promise<any> }
    const execute = boundary.executeCreationHost.bind(boundary)
    vi.spyOn(boundary, 'executeCreationHost').mockImplementation(async (...args) => {
      const result = await execute(...args)
      if (args[1].call.name === 'workflow.review-gate' && args[1].call.input.mode === 'delivery' && result.kind === 'read') {
        const target = await host.tools.issueTarget(parentRunId, opened.documentId, { kind: 'course-surface', surfaceId: first.id })
        const outcome = await host.tools.execute(parentRunId, 'writer-after-delivery-gate', { name: 'object.insert',
          input: { target, kind: 'text', text: '检查之后的另一条真实写入', width: 400, height: 80, x: 80, y: 280 } })
        expect(outcome.kind, JSON.stringify(outcome)).not.toBe('error')
      }
      return result
    })
  }
  let missing: { runId: string; callId: string } | undefined
  const seal = host.tools.sealWorkflowSources.bind(host.tools), lookup = host.tools.lookup.bind(host.tools)
  vi.spyOn(host.tools, 'sealWorkflowSources').mockImplementation(async (...args) => {
    seals++
    const reply = await seal(...args)
    if (loseSnapshotAcknowledgement && !missing) {
      missing = { runId: args[0], callId: args[1] }
      const data = reply.kind === 'read' ? reply.data as { job?: string } : undefined
      if (!data?.job) throw new Error('Fixture expected an original snapshot Job')
      expect(await delegation.wait(args[0], data.job, 5000)).toMatchObject({ status: 'ready', candidateComplete: true })
      throw Object.assign(new Error('Original snapshot sealed, acknowledgement temporarily unavailable'), { code: 'tool-outcome-unknown' })
    }
    return reply
  })
  vi.spyOn(host.tools, 'lookup').mockImplementation(async (...args) =>
    !resuming && missing?.runId === args[0] && missing.callId === args[1] ? null : lookup(...args))
  return { directory, filename, snapshot, session, get engine() { return engine }, delegation, runs, requests, observed,
    get seals() { return seals },
    get checks() { return checks }, get parentTurns() { return parentTurns },
    async run() {
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: '完成三页普通初版。',
        selection, workspaceRoot, permission: 'full', nativeConcurrencyLimit: 2, capabilityProfile: 'glx',
        documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }],
        inputContext: { id: 'parent-input', capturedAt: Date.now(), instruction: '完成三页普通初版。',
          context: [{ message: { role: 'user', content: 'PARENT_PRIVATE_HISTORY' }, provenance: { kind: 'runtime', id: 'private-parent' } }],
          attachments: [], writeScope: [{ documentId: opened.documentId, targets: [{ kind: 'document' }] }] } }, undefined,
        async record => { parentRunId = record.runId })
      const ended = await engine.wait(record.runId)
      if (errors.length) throw errors[0]
      return ended
    },
    async resume(previous: ExecutionRunRecord) {
      await engine.shutdown()
      resuming = true; parentTurns = 0
      engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
        runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
      const cold = engine; cleanups.push(() => cold.shutdown())
      const started = await cold.resume(previous.runId, { ...previous.input, taskId: 'resume-original-candidate' },
        async record => { parentRunId = record.runId })
      const ended = await cold.wait(started.runId)
      if (errors.length) throw errors[0]
      return ended
    } }
}

it.each([false, true])('delivers grouped editable GLX via real Engine/Job/Session and unlocks only after save (review=%s)', async review => {
  const h = await fixture(review), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), failure: ended.failure, tools: ended.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(ended.workflow?.status, JSON.stringify(ended.tools)).toBe('completed')
  expect(h.parentTurns).toBe(2)
  expect(h.checks).toBe(review ? 1 : 0)
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  expect(h.snapshot().dirty).toBe(false)
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  expect(disk.kind).toBe('course-v10')
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(Object.values(disk.project.instances).filter(instance => instance.data && JSON.stringify(instance.data).includes('完整正文'))).toHaveLength(3)
  const candidates = ended.tools.filter(tool => tool.call.name === 'workflow.candidate')
  expect(candidates).toHaveLength(2)
  for (const tool of candidates) expect(tool.result).toMatchObject({ kind: 'read', data: { candidate: { mechanical: { status: 'passed' } } } })
  const snapshots = ended.tools.filter(tool => tool.call.name === 'workflow.snapshot')
  expect(snapshots).toHaveLength(2)
  expect(JSON.stringify(snapshots.map(tool => tool.call.input))).not.toContain('完整正文')
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  if (review) {
    expect(h.observed.indexOf('checker')).toBeLessThan(h.observed.indexOf('produce:SLOW_PAGE'))
    for (const tamper of ['model-origin', 'different-job']) {
      const altered = structuredClone(ended)
      const gate = altered.tools.find(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review')!
      if (tamper === 'model-origin') delete gate.origin
      else (gate.call.input as any).reply.data.jobId = 'unrelated-job'
      expect(executionCompletionIssues(altered)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'delegate.readonly' })]))
    }
  }
  const state = h.snapshot()
  expect(await h.session.execute({ documentId: state.documentId, epoch: state.epoch, baseRevision: state.revision,
    operationId: 'human-after-delivery', actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
}, 30_000)

it('recovers a sealed candidate after a lost acknowledgement through a cold Engine without repeating production or sealing', async () => {
  const h = await fixture(false, true), first = await h.run()
  expect(first.status).toBe('partial')
  expect(first.tools.some(tool => tool.call.name === 'workflow.candidate' && tool.result?.kind === 'error'
    && tool.result.code === 'creation-snapshot-outcome-unknown')).toBe(true)
  const produced = h.requests.filter(request => brief(request)).length
  const resumed = await h.resume(first)
  expect(resumed.status, JSON.stringify({ issues: executionCompletionIssues(resumed), workflow: resumed.workflow,
    failures: resumed.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(resumed.workflow?.status).toBe('completed')
  expect(resumed.tools.some(tool => tool.call.name === 'workflow.candidate-recover' && tool.result?.kind === 'read')).toBe(true)
  expect(h.requests.filter(request => brief(request))).toHaveLength(produced)
  expect(h.seals).toBe(2)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(Object.values(disk.project.instances).filter(instance => instance.data && JSON.stringify(instance.data).includes('完整正文'))).toHaveLength(3)
}, 40_000)

it('does not save an unreviewed newer version written after the delivery gate', async () => {
  const h = await fixture(false, false, true), ended = await h.run()
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.nodes['delivery:gate'].status).toBe('succeeded')
  expect(ended.workflow?.nodes['delivery:save'].status).not.toBe('succeeded')
  const save = ended.tools.find(tool => tool.call.name === 'file.save')!
  expect(save.hostExpectedDocument).toBeDefined()
  expect((save.call.input as any).expected).toBeUndefined()
  expect(save.result?.kind, JSON.stringify(save.result)).toBe('error')
  expect(h.snapshot()).toMatchObject({ dirty: true, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(JSON.stringify(disk.project)).not.toContain('检查之后的另一条真实写入')
}, 30_000)
