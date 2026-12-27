// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionAuditWarnings, executionCompletionIssues, type SettledExecutionRun } from '../../src/main/workbench/execution/executionOutcome'
import { captureCreationCandidate } from '../../src/main/workbench/execution/creationWorkflow'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

const paths = ['index.html', 'page-2.html', 'page-3.html']
const pages = paths.map((path, index) => ({ id: index ? 'page-' + (index + 1) : 'start',
  title: '作业 ' + (index + 1), path, width: 1280, height: 720 }))
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })
const selection: ModelSelection = { model: 'native-contract-no-network', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
function completed(request: ModelRequest, calls: ModelToolCall[] = []): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: request.requestId + '-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls,
    assistant: { role: 'assistant', content: calls.length ? '按原调用继续。' : '本生产尝试结束；完成程度以宿主原回执为准。',
      ...(calls.length ? { tool_calls: toolCalls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}
function refs(request: ModelRequest): Array<{ target: string; writable: Array<{ target: string }> }> {
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith('本次固定文档与权限'))!
  const text = String(message.content)
  return JSON.parse(text.slice(text.indexOf('：') + 1))
}
function signal() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { release, ready }
}
const runtimeIssues = (record: ExecutionRunRecord) => executionCompletionIssues(record).filter(issue => issue.name === '组件运行')
const failedRuntime = (runId: string): ObservationResult['runtimeDiagnostics'] => [{
  runScopeId: runId, instanceId: 'save', inputId: 2, appliedInputId: 1, generation: 1, status: 'failed',
  issues: [{ phase: 'update', impact: 'instance', inputId: 2, message: '提交按钮未安装' }],
}]
const readPages = (): ModelToolCall[] => paths.map(path => ({ name: 'file.read', input: { source: 'project', path } }))
const patchPages = (oldText: string, newText: string): ModelToolCall[] => paths.map(path => ({
  name: 'file.patch', input: { source: 'project', path, oldText, newText },
}))

async function fixture(legacyCompletedStatus = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'native-contract-completion-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  cleanups.push(() => closeTestDocuments(host))
  const opened = await host.createGlx(createGlxModel({ title: '三页作业', entry: paths[0]!, files: {
    ...Object.fromEntries(paths.map(name => [name, Buffer.from('<main>原始正文</main><p>引导文字</p><button id="save">提交</button>')])),
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: pages.map(page => page.id) }] })),
  } }))
  const filename = path.join(workspaceRoot, 'draft.glx')
  await host.internalAPI.save(opened.documentId, filename)
  const session = host.registry.get(opened.documentId), snapshot = () => session.read()
  const commits: unknown[] = [], off = session.subscribeCommits(value => commits.push(value))
  cleanups.push(async () => off())
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  let engine!: ExecutionEngine, mode: 'blocked' | 'ordinary' | 'fixed' = 'blocked', parentTurns = 0, childTurns = 0
  let sending = signal(), parentGate = signal(), runningChild = false
  let beforeCheck: ReturnType<typeof snapshot> | undefined, beforeCommits = 0
  const errors: unknown[] = []
  // Inject deterministic runtime facts at the observation port only. Dispatch, source edits,
  // completion, delegation receipts and saving all use the real document and execution services.
  const observations: ObservationServicePort = {
    async observe({ runId, documentId, epoch, revision, locationId }) {
      return { source: 'isolated-published', identity: { documentId, epoch, revision, locationId, viewGeneration: runId + ':preview' },
        coverage: { width: 1280, height: 720 }, structure: ['提交按钮'], diagnostics: [],
        runtimeDiagnostics: mode === 'blocked' ? failedRuntime(runId) : [] }
    },
    async readResource() { throw new Error('State checks do not request an image') },
  }
  const provider: ModelProvider = { async *stream(request) {
    try {
      if (!runningChild) {
        const turn = ++parentTurns
        if (turn === 1) yield completed(request, readPages())
        else if (turn === 2) {
          sending.release()
          await parentGate.ready
          yield completed(request, [{ name: 'file.save', input: { target: refs(request)[0]!.target } }])
        } else { expect(turn).toBe(3); yield completed(request) }
        return
      }
      const turn = ++childTurns
      if (turn === 1) yield completed(request, readPages())
      else if (turn === 2) yield completed(request, mode === 'fixed'
        ? patchPages('已提交正文', '完整正文') : patchPages('原始正文', '已提交正文'))
      else if (turn === 3) {
        beforeCheck = structuredClone(snapshot()); beforeCommits = commits.length
        yield completed(request, mode === 'ordinary' ? [patchPages('不存在的原文', '不可写入')[0]!]
          : [{ name: 'view.observe', input: { path: paths[0], purpose: 'required', detail: 'state' } }])
      } else if (turn === 4 && mode !== 'fixed') {
        expect(snapshot()).toEqual(beforeCheck); expect(commits).toHaveLength(beforeCommits)
        // A later unrelated commit cannot prove that the failed action was repaired.
        yield completed(request, patchPages('引导文字', '新的说明'))
      } else {
        expect(turn).toBe(mode === 'fixed' ? 4 : 5)
        yield completed(request)
      }
    } catch (error) { errors.push(error); throw error }
  } }
  const runner = new NativeTaskRunner({ engine: () => legacyCompletedStatus ? {
    start: engine.start.bind(engine), resume: engine.resume.bind(engine), read: engine.read.bind(engine),
    wait: async runId => ({ ...await engine.wait(runId), status: 'completed' as const }),
    stop: engine.stop.bind(engine), subscribe: engine.subscribe.bind(engine), message: engine.message.bind(engine),
    workflowHandoff: engine.workflowHandoff.bind(engine),
  } satisfies NativeExecutionEnginePort : engine })
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'), nativeRunner: runner })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export') },
    writer: { writeNew: async () => { throw new Error('No export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ observations, jobs, deliveries, delegation: { availability: () => ({ ready: false, reason: 'No external agent' }),
    nativeAvailable: () => true, startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args), cancelRun: id => delegation.cancelRun(id) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs, events })
  cleanups.push(() => engine.shutdown())
  return { engine, snapshot, async run(next: typeof mode) {
    mode = next; parentTurns = 0; childTurns = 0; sending = signal(); parentGate = signal(); errors.length = 0
    const started = await engine.start({ conversationId: 'contract-' + next, taskId: 'contract-' + next, instruction: '只完成本次明确生产尝试并保存原结果。',
      selection, workspaceRoot, permission: 'full', capabilityProfile: 'glx',
      documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
    const jobId = 'production-' + mode
    try {
      await Promise.race([sending.ready, engine.wait(started.runId).then(record => {
        throw new Error('Parent ended before delegation: ' + JSON.stringify(record.failure))
      })])
      runningChild = true
      const target = { path: paths[0]!, paths }
      const documentGrant = await host.tools.prepareNativeDocument(started.runId, target)
      await delegation.startNative({ runId: started.runId, jobId, taskId: jobId, permission: 'workspace', sources: [], documentGrant,
        intent: { goal: '完成三页的正文并核对提交按钮。', delivery: 'document', target, capabilityProfile: 'glx' } })
      await delegation.wait(started.runId, jobId, 20_000)
    } finally { runningChild = false; parentGate.release() }
    const parent = await engine.wait(started.runId)
    if (errors.length) throw errors[0]
    const job = await delegation.status(parent.runId, jobId)
    expect(job.childRunId, JSON.stringify({ job, parentStatus: parent.status, failure: parent.failure,
      tools: parent.tools.filter(tool => tool.result?.kind === 'error') })).toBeTruthy()
    const child = await engine.read(job.childRunId!)
    expect(child, JSON.stringify(job)).not.toBeNull()
    expect(parentTurns, JSON.stringify(parent.tools)).toBe(3); expect(childTurns, JSON.stringify(job)).toBe(next === 'fixed' ? 4 : 5)
    expect(snapshot().dirty).toBe(false)
    expect(parent.tools.find(tool => tool.call.name === 'file.save')?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
    const disk = modelToProjectData(await host.glx(opened.documentId).load(await readFile(filename)))
    expect(disk).toEqual(modelToProjectData(snapshot().model))
    for (const name of paths) {
      expect(String(disk.files[name])).toContain(next === 'fixed' ? '完整正文' : '已提交正文')
      expect(String(disk.files[name])).toContain('新的说明')
    }
    return { parent, child: child!, job }
  } }
}

it('keeps required runtime failure incomplete through later edits and save, and permits a verified new attempt', async () => {
  const h = await fixture(), failed = await h.run('blocked')
  expect(failed.child.status).toBe('partial')
  expect(runtimeIssues(failed.child)).toEqual([expect.objectContaining({ status: 'unverified', message: expect.stringContaining('提交按钮未安装') })])
  expect(failed.job).toMatchObject({ status: 'ready', candidateComplete: false, documentDelivery: { status: 'committed' } })
  expect(failed.job.documentDelivery!.commits.filter(commit => commit.status === 'applied')).toHaveLength(6)
  expect(failed.child.requests).toHaveLength(5) // The normal final request ends; no forced extra repair round.
  const prepareTarget = vi.fn(async () => { throw new Error('Incomplete production cannot capture newer material') })
  const seal = vi.fn(async () => { throw new Error('Incomplete production cannot seal a candidate') })
  await expect(captureCreationCandidate({ project: 'unused', paths, producer: 'producer',
    production: { kind: 'read', data: failed.job } }, { prepareTarget, seal })).rejects.toMatchObject({ code: 'creation-production-incomplete' })
  expect(prepareTarget).not.toHaveBeenCalled(); expect(seal).not.toHaveBeenCalled()
  const originalRecord = JSON.stringify(await h.engine.read(failed.child.runId))
  const fresh = await h.run('fixed')
  expect(fresh.child.runId).not.toBe(failed.child.runId)
  expect(fresh.child.status).toBe('completed'); expect(runtimeIssues(fresh.child)).toEqual([])
  expect(fresh.job).toMatchObject({ status: 'ready', candidateComplete: true })
  expect(JSON.stringify(await h.engine.read(failed.child.runId))).toBe(originalRecord)
  // A later successful observation of this page supersedes the failure in a joined history.
  const lineage: SettledExecutionRun = { ...fresh.child, tools: [
    ...failed.child.tools.map(tool => ({ ...tool, sourceRunId: failed.child.runId })),
    ...fresh.child.tools.map(tool => ({ ...tool, sourceRunId: fresh.child.runId })),
  ] }
  expect(runtimeIssues(lineage)).toEqual([])
  expect(fresh.child.tools.find(tool => tool.call.name === 'view.observe')?.result)
    .toMatchObject({ kind: 'read', data: { runtimeDiagnostics: [] } })
}, 30_000)

it('keeps an ordinary rejected attempt repairable within the same native Job', async () => {
  const h = await fixture(), result = await h.run('ordinary')
  expect(result.child.status, JSON.stringify(result.child.failure)).toBe('completed')
  expect(runtimeIssues(result.child)).toEqual([])
  expect(result.job).toMatchObject({ status: 'ready', candidateComplete: true })
  expect(executionAuditWarnings(result.child).some(warning => warning.name === 'file.patch')).toBe(true)
}, 30_000)

it('does not upgrade an unresolved runtime failure when a legacy child terminal record is labelled completed', async () => {
  const h = await fixture(true), result = await h.run('blocked')
  expect(result.child.status).toBe('partial') // Original Engine journal is unchanged by the settlement adapter.
  expect(result.job).toMatchObject({ status: 'ready', candidateComplete: false })
}, 30_000)

it('excludes only undispatched patches from unresolved effects when a worker is stopped', () => {
  const queued: ExecutionToolRecord = { callId: 'second', providerCallId: 'second', requestId: 'turn',
    state: 'pending', call: patchPages('初稿', '新要求')[1]! }
  const record: ExecutionRunRecord = { schemaVersion: 1, runId: 'child', version: 1, status: 'stopped', createdAt: 1, updatedAt: 2,
    delegatedBy: { runId: 'parent', jobId: 'pages' },
    input: { conversationId: 'child', taskId: 'child', instruction: '改两页', selection, permission: 'workspace', documents: [] },
    messages: [], initialMessageCount: 0, requests: [], tools: [queued] }
  const issue = (status: ExecutionRunRecord['status'], tool: ExecutionToolRecord = queued) =>
    executionCompletionIssues({ ...record, status, tools: [tool] }).find(item => item.callId === queued.callId)?.status
  expect(issue('stopped')).toBeUndefined()
  expect(issue('running')).toBe('pending')
  expect(issue('interrupted')).toBe('pending')
  expect(issue('stopped', { ...queued, state: 'executing' })).toBe('pending')
  expect(issue('stopped', { ...queued, state: 'returned',
    result: { kind: 'error', code: 'tool-outcome-unknown', message: '未确认' } })).toBe('unknown')
})

it('distinguishes required preview failures from diagnostics and only clears failures on a fresh check of the same page', () => {
  const observation = (callId: string, locationId: string, revision: number, failed = false, purpose = 'required'): ExecutionToolRecord => ({
    callId, providerCallId: callId, requestId: 'r1', state: 'returned', call: { name: 'view.observe', input: { purpose } },
    result: { kind: 'read', data: {
      identity: { documentId: 'doc', epoch: 'epoch', revision, locationId }, runtimeDiagnostics: failed ? failedRuntime('current') : [],
    } },
  })
  const failed = observation('failed', 'start', 2, true)
  const record: ExecutionRunRecord = { schemaVersion: 1, runId: 'current', version: 1, status: 'completed', createdAt: 1, updatedAt: 2,
    input: { conversationId: 'current', taskId: 'current', instruction: 'produce', selection, permission: 'workspace', documents: [] },
    messages: [], initialMessageCount: 0, requests: [], tools: [failed] }
  expect(runtimeIssues(record)).toHaveLength(1)
  const diagnostic = { ...record, tools: [observation('warning', 'start', 2, true, 'diagnostic')] }
  expect(runtimeIssues(diagnostic)).toEqual([])
  expect(executionAuditWarnings(diagnostic)).toContainEqual(expect.objectContaining({ name: '组件运行', callId: 'warning' }))
  record.tools.push(observation('other', 'page-2', 3), observation('older', 'start', 1))
  expect(runtimeIssues(record)).toContainEqual(expect.objectContaining({ callId: failed.callId }))
  record.tools.push(observation('fixed', 'start', 3))
  expect(runtimeIssues(record)).toEqual([])
})
