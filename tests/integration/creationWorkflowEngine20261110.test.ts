// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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
import { VisualAnalysisService } from '../../src/main/workbench/execution/VisualAnalysisService'
import { executionAuditWarnings, executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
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

async function fixture(review = false, loseSnapshotAcknowledgement = false, mutateAfterGate = false,
  interaction?: 'pass' | 'budget' | 'vision-budget' | 'unknown' | 'forbidden' | 'cancel' | 'runtime-repair', loseReviewAcknowledgement = false) {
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
  const preview = new Map<string, ObservationResult>(), previewCalls: Array<{ runId: string; revision: number; liveRevision: number }> = []
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ0sAAAAASUVORK5CYII=', 'base64')
  const visionSelection = { ...selection, model: 'creation-no-network-vision' }
  const parentSelection: ModelSelection = interaction === 'vision-budget' ? { ...selection,
    connection: { ...selection.connection, capabilities: { ...selection.connection.capabilities, vision: 'unsupported' } } } : selection
  const observations: ObservationServicePort = {
    observe: async () => { throw new Error('Checker must use the frozen runtime port') },
    observeFrozen: async input => {
      if (!input.frozenCandidate) throw new Error('Expected explicit frozen checker identity')
      expect(input.runId).not.toBe(parentRunId)
      // This carrier is a deterministic fixture, not an actual browser runtime.
      // Its known failure follows the actual frozen object input, so a repair
      // must commit a new first-page version before a fresh checker can pass.
      const objectId = input.snapshot.model.project.instances[input.locationId]?.childIds?.[0]
      const object = objectId ? input.snapshot.model.project.instances[objectId] : undefined
      const failed = interaction === 'runtime-repair' && input.locationId === first.id && object?.frame?.width !== 720
      const result: ObservationResult = { source: 'isolated-published', frozenCandidate: input.frozenCandidate,
        identity: { documentId: input.snapshot.documentId, epoch: input.snapshot.epoch, revision: input.snapshot.revision,
          locationId: input.locationId, stateId: input.stateId, viewGeneration: input.runId + ':preview' },
        coverage: { width: 1280, height: 720 }, structure: ['可运行的冻结候选'], diagnostics: [],
        ...(interaction === 'runtime-repair' ? { runtimeDiagnostics: failed ? [{ runScopeId: input.runId,
          instanceId: objectId!, inputId: 2, appliedInputId: 1, generation: 1, status: 'failed' as const,
          issues: [{ phase: 'update' as const, impact: 'instance' as const, inputId: 2,
            message: 'Fixture component input requires width 720; current frozen width is ' + object?.frame?.width }] }] : [] } : {}),
        image: { resourceId: input.runId + ':image:' + previewCalls.length, mimeType: 'image/png', byteLength: png.length, width: 1, height: 1 },
        elements: [{ handle: input.runId + ':button', tag: 'button', role: 'button', label: '验证动作', text: '验证动作', editable: false,
          rect: { x: 20, y: 20, width: 100, height: 40 } }] }
      preview.set(input.runId, result)
      previewCalls.push({ runId: input.runId, revision: input.snapshot.revision, liveRevision: snapshot().revision })
      return structuredClone(result)
    },
    actionIdentity: runId => { const value = preview.get(runId); return value ? { ...value.identity, frozenCandidate: value.frozenCandidate } : null },
    click: async input => {
      const before = preview.get(input.runId)!
      expect(input.handle).toBe(input.runId + ':button')
      if (interaction === 'unknown') throw Object.assign(new Error('Dispatched input acknowledgement is unknown'), {
        code: 'html-action-outcome-unknown', frozenCandidate: before.frozenCandidate,
        actionReceipt: { operationId: input.operationId, dispatch: 'dispatched', application: 'unknown', goal: 'unverified', observation: 'failed' } })
      return { ...structuredClone(before), actionReceipt: { operationId: input.operationId,
        dispatch: 'dispatched', application: 'applied', goal: 'achieved', observation: 'complete' } }
    },
    input: async () => { throw new Error('No text field in this fixture') },
    readResource: async () => ({ mimeType: 'image/png', bytes: png }),
    stopRun: async runId => { preview.delete(runId) },
  }
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    try {
      if (request.selection.model === visionSelection.model) {
        yield completed(request, [], '冻结候选画面清晰。'); return
      }
      const frozenFact = request.messages.find(message => typeof message.content === 'string'
        && message.content.startsWith('本次候选身份与硬性检查预算'))
      if (frozenFact) {
        checks++; observed.push('interaction-checker'); slow.release()
        expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
        expect(request.tools!.map(tool => tool.name)).toEqual(['context.read', 'view.click', 'view.input', 'view.observe'])
        const fact = JSON.parse(String(frozenFact.content).slice(String(frozenFact.content).indexOf('：') + 1))
        const turn = (turns.get(fact.candidateId) ?? 0) + 1; turns.set(fact.candidateId, turn)
        if (interaction === 'cancel') { void engine.stop(parentRunId); yield completed(request, [], '取消后不提交判断。'); return }
        if (interaction === 'vision-budget') {
          yield completed(request, Array.from({ length: 10 }, () => ({ name: 'view.observe', input: { path: fact.scopes[0].path } }))); return
        }
        if (interaction === 'budget' || turn === 1) {
          yield completed(request, [{ name: 'view.observe', input: { path: fact.scopes[0].path } }]); return
        }
        if (turn === 2) {
          if (interaction === 'forbidden') { yield completed(request, [{ name: 'file.write', input: { path: filename, content: 'FORBIDDEN' } }]); return }
          const raw = request.messages.filter(message => message.role === 'tool').at(-1)!
          const data = JSON.parse(String(raw.content)).data
          yield completed(request, [{ name: 'view.click', input: { handle: data.elements[0].handle } }]); return
        }
        if (turn === 3 && (interaction === 'pass' || interaction === 'runtime-repair') && fact.scopes.length > 1) {
          yield completed(request, [{ name: 'view.observe', input: { path: fact.scopes[1].path } }]); return
        }
        const runtimeFailed = interaction === 'runtime-repair' && request.messages.filter(message => message.role === 'tool')
          .some(message => JSON.parse(String(message.content)).data?.runtimeDiagnostics?.some((value: any) => value.status === 'failed'))
        yield completed(request, [], JSON.stringify({ candidateId: fact.candidateId,
          assessments: [{ check: 'interaction', verdict: runtimeFailed ? 'blocking' : 'pass', issues: runtimeFailed ? [{
            severity: 'blocking', scope: fact.scopes[0].path, description: '已知组件输入运行失败；只修复第一部分的实际输入。',
          }] : [] }] })); return
      }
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
              ...(review ? { review: { criteria: interaction ? '实际操作关键按钮并确认结果，其他部分只需可阅读。' : '正文完整且能独立阅读。',
                checks: [interaction ? 'interaction' : 'content'], maxRepairs: 1 } } : {}) },
              { name: '独立第三页', task: 'SLOW_PAGE', paths: paths.slice(2) }] } }])
        } else {
          expect(parentTurns).toBe(2)
          if (loseSnapshotAcknowledgement && !resuming) { yield completed(request, [], '封存回执尚未确认，保留原候选等待恢复。'); return }
          if (loseReviewAcknowledgement && !resuming) { yield completed(request, [], '原检查已结束，回执待恢复。'); return }
          if (mutateAfterGate) { yield completed(request, [], '正式内容在检查后改变，未将新版本当成已验交付。'); return }
          if (interaction && interaction !== 'pass' && interaction !== 'runtime-repair') { yield completed(request, [], '独立检查未通过，保留原候选，不宣称交付合格。'); return }
          if (interaction === 'pass' || interaction === 'runtime-repair') { observed.push('parent:final'); yield completed(request, [], '独立检查与交付状态以原宿主回执为准。'); return }
          const currentRun = await engine.read(parentRunId)
          expect(snapshot().dirty, JSON.stringify({ workflow: currentRun?.workflow, failures: currentRun?.tools.filter(tool => tool.result?.kind === 'error') })).toBe(false)
          expect(snapshot().humanEditingBlocked).toBe(true)
          observed.push('parent:final'); yield completed(request, [], '三页已正式保存，可结束生成。')
        }
        return
      }
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
      const turn = (turns.get(child.replyToParentJob) ?? 0) + 1; turns.set(child.replyToParentJob, turn)
      if (interaction === 'runtime-repair' && child.goal !== 'FAST_GROUP' && child.goal !== 'SLOW_PAGE') {
        expect(refs(request)[0]!.writable).toHaveLength(1)
        const objectPath = paths[0]!.replace(/\.json$/, '') + '/01-文字.data.json'
        if (turn === 1) {
          observed.push('repair:first-page')
          yield completed(request, [{ name: 'project.read', input: { path: objectPath, full: true } }])
        } else if (turn === 2) yield completed(request, [{ name: 'object.update', input: { path: objectPath, properties: { frame: { width: 720 } } } }])
        else {
          expect(turn).toBe(3)
          for (const message of request.messages.filter(message => message.role === 'tool'))
            expect(JSON.parse(String(message.content)).kind, String(message.content)).not.toBe('error')
          yield completed(request)
        }
        return
      }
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
  host.tools.configureHostServices({ deliveries, jobs, ...(interaction ? { observations } : {}),
    delegation: { availability: () => ({ ready: false, reason: 'No external agent' }),
      nativeAvailable: () => true, startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), startReadonly: input => delegation.startReadonly(input),
      startSnapshot: input => delegation.startSnapshot(input), readArtifact: (...args) => delegation.readArtifact(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  const visualAnalysis = new VisualAnalysisService({ frozenSelection: async () => visionSelection, provider,
    observation: { readResource: input => host.tools.readObservationResource(input.runId, input.resourceId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs, events, visualAnalysis })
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
  let missingReview: { runId: string; callId: string } | undefined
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
  const startReview = host.tools.runFrozenReview.bind(host.tools)
  vi.spyOn(host.tools, 'runFrozenReview').mockImplementation(async (...args) => {
    const reply = await startReview(...args)
    if (loseReviewAcknowledgement && !missingReview) {
      missingReview = { runId: args[0], callId: args[1] }
      const data = reply.kind === 'read' ? reply.data as { job?: string } : undefined
      if (!data?.job) throw new Error('Expected original independent checker Job')
      expect(await delegation.wait(args[0], data.job, 30_000)).toMatchObject({ status: 'ready', candidateComplete: true })
      throw Object.assign(new Error('Original checker finished; acknowledgement temporarily unavailable'), { code: 'tool-outcome-unknown' })
    }
    return reply
  })
  vi.spyOn(host.tools, 'lookup').mockImplementation(async (...args) =>
    !resuming && [missing, missingReview].some(value => value?.runId === args[0] && value.callId === args[1]) ? null : lookup(...args))
  return { directory, filename, snapshot, session, get engine() { return engine }, delegation, runs, requests, observed, preview, previewCalls,
    get seals() { return seals },
    get checks() { return checks }, get parentTurns() { return parentTurns },
    async run() {
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: '完成三页普通初版。',
        selection: parentSelection, ...(interaction === 'vision-budget' ? { visionSelection } : {}),
        workspaceRoot, permission: 'full', nativeConcurrencyLimit: 2, capabilityProfile: 'glx',
        documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }],
        inputContext: { id: 'parent-input', capturedAt: Date.now(), instruction: '完成三页普通初版。',
          context: [{ message: { role: 'user', content: 'PARENT_PRIVATE_HISTORY' }, provenance: { kind: 'runtime', id: 'private-parent' } }],
          attachments: [], writeScope: [{ documentId: opened.documentId, targets: [{ kind: 'document' }] }] } }, undefined,
        async record => { parentRunId = record.runId })
      const ended = await engine.wait(record.runId)
      if (interaction) {
        const reportDirectory = 'output/workflow-efficiency-20261110/interaction-engine-runs'
        await mkdir(reportDirectory, { recursive: true })
        await writeFile(path.join(reportDirectory, interaction + '-' + record.runId + '.json'),
          JSON.stringify({ ended, children: (await runs.list()).filter(record => record.frozenReview) }, null, 2))
      }
      if (errors.length) throw errors[0]
      return ended
    },
    async resume(previous: ExecutionRunRecord) {
      await engine.shutdown()
      resuming = true; parentTurns = 0
      engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
        runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }), visualAnalysis })
      const cold = engine; cleanups.push(() => cold.shutdown())
      const started = await cold.resume(previous.runId, { ...previous.input, taskId: 'resume-original-candidate' },
        async record => { parentRunId = record.runId })
      const ended = await cold.wait(started.runId)
      if (interaction) await writeFile(path.join('output/workflow-efficiency-20261110/interaction-engine-runs',
        interaction + '-resumed-' + started.runId + '.json'), JSON.stringify({ ended,
          children: (await runs.list()).filter(record => record.frozenReview) }, null, 2))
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
  for (const tool of candidates) {
    expect(tool.result).toMatchObject({ kind: 'read', data: { candidate: { mechanical: { status: 'passed' } } } })
    const candidate = (tool.result as any).data.candidate
    expect(candidate.files.some((file: any) => Object.keys(file.moduleBindings ?? {}).length > 0)).toBe(true)
    expect(candidate.scopes.every((scope: any) => scope.moduleBindingsVersion === 1)).toBe(true)
  }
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

it('runs one bounded independent interaction checker through the original Engine, Job and frozen Gateway without formal write authority', async () => {
  const h = await fixture(true, false, false, 'pass'), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), tools: ended.tools })).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).toBe('completed')
  expect(child.input.permission).toBe('read-only')
  expect(child.input.documents).toEqual([])
  expect(child.frozenReview?.budgetExhausted).not.toBe(true)
  expect(child.tools.map(tool => tool.call.name)).toEqual(['view.observe', 'view.click', 'view.observe'])
  expect(h.checks).toBe(4)
  expect(h.observed.indexOf('interaction-checker')).toBeLessThan(h.observed.indexOf('produce:SLOW_PAGE'))
  const review = ended.tools.find(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review')!
  expect(review.result).toMatchObject({ kind: 'read', data: { verdict: 'pass', next: 'accept',
    hostReview: { childRunId: child.runId, candidateId: child.frozenReview!.candidateId } } })
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  expect(h.preview.size).toBe(0)
  expect(h.previewCalls).toHaveLength(2)
  expect(h.previewCalls.some(call => call.liveRevision > call.revision)).toBe(true)
  await expect(h.engine.resume(child.runId, child.input)).rejects.toThrow('不能冷恢复或重放')
}, 40_000)

it('consumes a known frozen runtime defect through one scoped repair and a new independent check before saving', async () => {
  const h = await fixture(true, false, false, 'runtime-repair'), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), workflow: ended.workflow,
    failures: ended.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  const children = await h.runs.list(), checkers = children.filter(record => record.frozenReview)
  expect(checkers).toHaveLength(2)
  const first = checkers.find(record => record.frozenReview!.scopes.length === 2)!
  const repaired = checkers.find(record => record.frozenReview!.scopes.length === 1)!
  expect(first.status).toBe('completed'); expect(repaired.status).toBe('completed')
  expect(first.requests).toHaveLength(4); expect(repaired.requests).toHaveLength(3)
  expect(first.frozenReview!.candidateId).not.toBe(repaired.frozenReview!.candidateId)
  expect(repaired.frozenReview!.scopes[0]!.path).toBe(first.frozenReview!.scopes[0]!.path)
  expect(repaired.frozenReview!.scopes[0]!.version).not.toBe(first.frozenReview!.scopes[0]!.version)
  expect(executionCompletionIssues(first)).toEqual([])
  expect(executionAuditWarnings(first)).toEqual(expect.arrayContaining([expect.objectContaining({ name: '组件运行' })]))
  expect(executionCompletionIssues({ ...first, frozenReview: undefined })).toEqual(expect.arrayContaining([expect.objectContaining({ name: '组件运行' })]))
  const reviewGates = ended.tools.filter(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review')
  expect(reviewGates).toHaveLength(2)
  expect(reviewGates[0]!.result).toMatchObject({ kind: 'read', data: { verdict: 'blocking', next: 'repair',
    repairTarget: { paths: [first.frozenReview!.scopes[0]!.path] }, hostReview: { childRunId: first.runId } } })
  expect(reviewGates[1]!.result).toMatchObject({ kind: 'read', data: { verdict: 'pass', next: 'accept', hostReview: { childRunId: repaired.runId } } })
  const repairs = children.filter(record => record.delegatedBy && !record.frozenReview && record.tools.some(tool => tool.call.name === 'object.update'))
  expect(repairs).toHaveLength(1)
  expect(repairs[0]!.input.documents[0]!.writable).toHaveLength(1)
  expect(repairs[0]!.tools.map(tool => tool.call.name)).toEqual(['project.read', 'object.update'])
  expect(repairs[0]!.tools[1]!.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(h.observed.filter(value => value === 'repair:first-page')).toHaveLength(1)
  expect(h.previewCalls).toHaveLength(3) // First two scopes, then only the repaired scope.
  expect(h.checks).toBe(7); expect(h.seals).toBe(3)
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  if (disk.kind !== 'course-v10') throw new Error('Expected editable project')
  expect(disk.project.rootIds.map(id => disk.project.instances[disk.project.instances[id]!.childIds![0]!]!.frame!.width)).toEqual([720, 700, 700])
  expect(h.preview.size).toBe(0)
}, 40_000)

it.each(['budget', 'vision-budget', 'unknown', 'forbidden'] as const)('keeps an incomplete frozen interaction check unqualified (%s)', async mode => {
  const h = await fixture(true, false, false, mode), ended = await h.run()
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.status).toBe('paused')
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(0)
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).not.toBe('completed')
  expect(child.input.documents).toEqual([])
  expect(h.snapshot()).toMatchObject({ dirty: true, humanEditingBlocked: false })
  expect(h.preview.size).toBe(0)
  if (mode === 'budget' || mode === 'vision-budget') {
    expect(child.requests).toHaveLength(child.frozenReview!.limits.requests)
    expect(child.frozenReview!.budgetExhausted).toBe(true)
    if (mode === 'vision-budget') {
      expect(child.requests.filter(request => request.kind === 'visual-analysis')).toHaveLength(7)
      expect(h.requests.filter(request => request.selection.model === 'creation-no-network-vision')).toHaveLength(7)
      expect(h.checks).toBe(1)
    }
  } else if (mode === 'unknown') {
    expect(child.tools.filter(tool => tool.call.name === 'view.click')).toHaveLength(1)
    expect(child.tools.find(tool => tool.call.name === 'view.click')?.result).toMatchObject({ kind: 'error',
      code: 'html-action-outcome-unknown', data: { frozenCandidate: { candidateId: child.frozenReview!.candidateId },
        actionReceipt: { application: 'unknown' } } })
  } else {
    expect(child.tools.find(tool => tool.call.name === 'file.write')?.result).toMatchObject({ kind: 'error', code: 'frozen-review-tool-not-authorized' })
    expect((await new CourseV10Driver().load(await readFile(h.filename))).kind).toBe('course-v10')
    expect(child.tools.some(tool => tool.result?.kind === 'document-operation')).toBe(false)
  }
}, 40_000)

it('recovers the original completed interaction Job after a lost acknowledgement without replaying the checker or preview actions', async () => {
  const h = await fixture(true, false, false, 'pass', true), first = await h.run()
  expect(first.status).toBe('partial')
  expect(first.tools.some(tool => tool.call.name === 'workflow.interaction-review' && tool.result?.kind === 'error'
    && tool.result.code === 'creation-review-outcome-unknown')).toBe(true)
  const beforeChildren = (await h.runs.list()).filter(record => record.frozenReview)
  expect(beforeChildren).toHaveLength(1)
  expect(beforeChildren[0]!.status).toBe('completed')
  const requestCount = h.checks, previewCount = h.previewCalls.length, produced = h.requests.filter(request => brief(request)).length
  const resumed = await h.resume(first)
  expect(resumed.status, JSON.stringify({ issues: executionCompletionIssues(resumed), failure: resumed.failure,
    workflowStatus: resumed.workflow?.status, nodes: resumed.workflow?.nodes,
    errors: resumed.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(resumed.workflow?.status).toBe('completed')
  expect((await h.runs.list()).filter(record => record.frozenReview).map(record => record.runId)).toEqual(beforeChildren.map(record => record.runId))
  expect(h.checks).toBe(requestCount)
  expect(h.previewCalls).toHaveLength(previewCount)
  expect(h.requests.filter(request => brief(request))).toHaveLength(produced)
  expect(h.seals).toBe(2)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
}, 40_000)

it('cancels the same independent checker Job and closes its preview before human editing unlocks', async () => {
  const h = await fixture(true, false, false, 'cancel'), ended = await h.run()
  expect(ended.status).toBe('stopped')
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(0)
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  expect(h.preview.size).toBe(0)
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).toBe('stopped')
}, 40_000)
