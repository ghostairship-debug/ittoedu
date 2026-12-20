// @vitest-environment node
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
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
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

// Only passive measurement is supplied. The original document-program detector,
// assembler, Gateway batch planner and DocumentSession transaction all run.
vi.mock('../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement.js', async () => {
  const { sourceProgramAssembly } = await import('../../src/core/contentApply/assembly/htmlAssembly')
  const { prepareMeasurementDocument } = await import('../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument')
  return { measureHtmlAtDesignViewport: async (input: HtmlDesignMeasurementRequest) => {
    const prepared = prepareMeasurementDocument(input)
    if (!prepared.documentProgramReason) throw new Error('Only the original p22 whole program needs measurement in this fixture')
    return sourceProgramAssembly(input.viewport, { html: input.html }, prepared.documentProgramReason)
  } }
})

const original = JSON.parse(readFileSync(new URL('../fixtures/nativeDeclarationProgram20261110.json', import.meta.url), 'utf8')) as {
  pageNames: string[]; operations: Array<{ path: string; intent: string; content: string }>
}
// Text alone can now be rendered in place. A required table without a measured
// slot still cannot be fulfilled by the opaque program in this fixture.
const unresolved = original.operations.map((op, index) => index ? op : { ...op, content: op.content
  + '<guoling-native>{"nativeType":"table","inputs":{"table":{"rows":[["a","b"]]}}}</guoling-native>' })
const code = 'html-native-declaration-unfulfilled'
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
const marker = '共享约定、目标、来源版本和成果如下：\n'
function childBrief(request: ModelRequest): { replyToParentJob: string } | undefined {
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) : undefined
}
const nativeIssues = (record: ExecutionRunRecord) => executionCompletionIssues(record).filter(issue => issue.code === code)

async function fixture(legacyCompletedStatus = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'native-contract-completion-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const project = createBlankCourseProjectV10('Required native declaration'), first = structuredClone(project.instances[project.rootIds[0]])
  project.instances = {}; project.rootIds = original.pageNames.map((name, index) => {
    const id = `page-${index + 1}`; project.instances[id] = { ...structuredClone(first), id, name, childIds: [] }; return id
  })
  project.entry = { rootInstanceId: project.rootIds[0] }
  const opened = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'draft.glx')
  await host.internalAPI.save(opened.documentId, path.join(workspaceRoot, 'draft.glx'))
  const session = host.registry.get(opened.documentId), snapshot = () => session.read() as ComponentProjectSnapshot
  const commits: unknown[] = [], off = session.subscribeCommits(value => commits.push(value))
  cleanups.push(async () => off())
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  let engine!: ExecutionEngine, mode: 'native' | 'ordinary' | 'fixed' = 'native', parentTurns = 0, childTurns = 0, jobId = ''
  let beforeRejected: ComponentProjectSnapshot | undefined, beforeCommits = 0
  const errors: unknown[] = [], paths = original.operations.map(operation => operation.path)
  const provider: ModelProvider = { async *stream(request) {
    try {
      const child = childBrief(request)
      if (!child) {
        const turn = ++parentTurns
        if (turn === 1) yield completed(request, paths.map(value => ({ name: 'project.read', input: { path: value } })))
        else if (turn === 2) yield completed(request, [{ name: 'delegate.agent', input: { goal: '完成三页的正文和必要原生声明。',
          delivery: 'document', target: { project: refs(request)[0]!.target, path: paths[0], paths } } }])
        else if (turn === 3) {
          const reply = request.messages.filter(value => value.role === 'tool').at(-1)!
          jobId = String(JSON.parse(String(reply.content)).data.job)
          yield completed(request, [{ name: 'job.wait', input: { job: jobId, milliseconds: 30_000 } }])
        } else if (turn === 4) yield completed(request, [{ name: 'file.save', input: { target: refs(request)[0]!.target } }])
        else { expect(turn).toBe(5); yield completed(request) }
        return
      }
      jobId = child.replyToParentJob
      const turn = ++childTurns
      const insert = (text: string): ModelToolCall[] => refs(request)[0]!.writable.map(value => ({ name: 'object.insert',
        input: { target: value.target, kind: 'text', text, width: 700, height: 80, x: 20, y: 30 } }))
      if (turn === 1) yield completed(request, insert('先前已实际提交的正文'))
      else if (turn === 2) yield completed(request, paths.map(value => ({ name: 'project.read', input: { path: value, full: true } })))
      else if (turn === 3) {
        beforeRejected = structuredClone(snapshot()); beforeCommits = commits.length
        if (mode === 'fixed') yield completed(request, insert('新的明确生产尝试：原生标题和引导正文'))
        else yield completed(request, [{ name: 'project.apply', input: { operations: mode === 'native' ? unresolved
          : [{ path: paths[0], intent: 'insert', content: '{ invalid source' }] } }])
      } else if (turn === 4 && mode !== 'fixed') {
        // No partial mutation or History entry from the original three-operation batch.
        expect(snapshot()).toEqual(beforeRejected); expect(commits).toHaveLength(beforeCommits)
        const reply = request.messages.filter(value => value.role === 'tool').at(-1)!
        const result = JSON.parse(String(reply.content))
        if (mode === 'native') {
          expect(result).toMatchObject({ kind: 'read', data: { commit: 'not_committed', insertedIds: [],
            diagnostics: expect.arrayContaining([expect.objectContaining({ code, level: 'error' })]) } })
          expect(result.data.operations).toHaveLength(3)
        } else expect(JSON.stringify(result)).not.toContain(code)
        // A later real same-scope commit cannot prove the rejected declaration was replaced.
        yield completed(request, insert('随后仍成功提交的其他正文'))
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
    build: { build: async () => { throw new Error('No export') } },
    writer: { writeNew: async () => { throw new Error('No export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ jobs, deliveries, delegation: { availability: () => ({ ready: false, reason: 'No external agent' }),
    nativeAvailable: () => true, startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
    readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args), cancelRun: id => delegation.cancelRun(id) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs, events })
  cleanups.push(() => engine.shutdown())
  return { engine, snapshot, async run(next: typeof mode) {
    mode = next; parentTurns = 0; childTurns = 0; jobId = ''; errors.length = 0
    const started = await engine.start({ conversationId: 'contract-' + next, taskId: 'contract-' + next, instruction: '只完成本次明确生产尝试并保存原结果。',
      selection, workspaceRoot, permission: 'full', capabilityProfile: 'glx',
      documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
    const parent = await engine.wait(started.runId)
    if (errors.length) throw errors[0]
    const job = await delegation.status(parent.runId, jobId)
    expect(job.childRunId, JSON.stringify({ job, parentStatus: parent.status, failure: parent.failure,
      tools: parent.tools.filter(tool => tool.result?.kind === 'error') })).toBeTruthy()
    const child = await engine.read(job.childRunId!)
    expect(child, JSON.stringify(job)).not.toBeNull()
    expect(parentTurns).toBe(5); expect(childTurns).toBe(next === 'fixed' ? 4 : 5)
    expect(snapshot().dirty).toBe(false)
    expect(parent.tools.find(tool => tool.call.name === 'file.save')?.result).toMatchObject({ kind: 'read', data: { status: 'saved' } })
    return { parent, child: child!, job }
  } }
}

it('keeps prior-body → unfulfilled native table → later commit/save incomplete, and permits an explicit new production attempt', async () => {
  const h = await fixture(), failed = await h.run('native')
  expect(failed.child.status).toBe('partial')
  expect(nativeIssues(failed.child)).toEqual([expect.objectContaining({ name: 'project.apply', status: 'unverified', code })])
  expect(failed.job).toMatchObject({ status: 'ready', candidateComplete: false, documentDelivery: { status: 'committed' } })
  expect(failed.job.documentDelivery!.commits.filter(commit => commit.status === 'applied')).toHaveLength(6)
  expect(failed.child.requests).toHaveLength(5) // The normal final request ends; no forced extra repair round.
  const prepareTarget = vi.fn(async () => { throw new Error('Incomplete production cannot capture newer material') })
  const seal = vi.fn(async () => { throw new Error('Incomplete production cannot seal a candidate') })
  await expect(captureCreationCandidate({ project: 'unused', paths: original.operations.map(value => value.path), producer: 'producer',
    production: { kind: 'read', data: failed.job } }, { prepareTarget, seal })).rejects.toMatchObject({ code: 'creation-production-incomplete' })
  expect(prepareTarget).not.toHaveBeenCalled(); expect(seal).not.toHaveBeenCalled()
  const originalRecord = JSON.stringify(await h.engine.read(failed.child.runId))
  const fresh = await h.run('fixed')
  expect(fresh.child.runId).not.toBe(failed.child.runId)
  expect(fresh.child.status).toBe('completed'); expect(nativeIssues(fresh.child)).toEqual([])
  expect(fresh.job).toMatchObject({ status: 'ready', candidateComplete: true })
  expect(JSON.stringify(await h.engine.read(failed.child.runId))).toBe(originalRecord)
  // Settlement provenance, not erasing the old receipt, separates a new attempt.
  const lineage: SettledExecutionRun = { ...fresh.child, tools: [
    ...failed.child.tools.map(tool => ({ ...tool, sourceRunId: failed.child.runId })),
    ...fresh.child.tools.map(tool => ({ ...tool, sourceRunId: fresh.child.runId })),
  ] }
  expect(nativeIssues(lineage)).toEqual([])
  expect(executionAuditWarnings(lineage).some(warning => warning.callId === nativeIssues(failed.child)[0]!.callId)).toBe(true)
}, 30_000)

it('keeps an ordinary rejected attempt repairable within the same native Job', async () => {
  const h = await fixture(), result = await h.run('ordinary')
  expect(result.child.status, JSON.stringify(result.child.failure)).toBe('completed')
  expect(nativeIssues(result.child)).toEqual([])
  expect(result.job).toMatchObject({ status: 'ready', candidateComplete: true })
  expect(executionAuditWarnings(result.child).some(warning => warning.name === 'project.apply')).toBe(true)
}, 30_000)

it('does not upgrade an original rejection when a legacy child terminal record is labelled completed', async () => {
  const h = await fixture(true), result = await h.run('native')
  expect(result.child.status).toBe('partial') // Original Engine journal is unchanged by the settlement adapter.
  expect(result.job).toMatchObject({ status: 'ready', candidateComplete: false })
}, 30_000)

it('matches only the original returned deterministic required-declaration rejection, preserving warnings and unapplied ancestry', () => {
  const applied: ExecutionToolRecord = { callId: 'body', providerCallId: 'body', requestId: 'r1', state: 'returned', call: { name: 'object.insert', input: {} },
    result: { kind: 'document-operation', affected: [], result: { documentId: 'doc', operationId: 'body', status: 'applied', revision: 1, beforeRevision: 0, persistence: 'recoverable' } } }
  const rejected: ExecutionToolRecord = { callId: 'declaration', providerCallId: 'declaration', requestId: 'r2', state: 'returned', call: { name: 'project.apply', input: {} },
    result: { kind: 'read', data: { commit: 'not_committed', usability: 'partial', delivery: 'not_requested', insertedIds: [],
      diagnostics: [{ code, level: 'error', message: 'Required declaration was not materialized', file: original.operations[0]!.path }] } } }
  const record: ExecutionRunRecord = { schemaVersion: 1, runId: 'current', version: 1, status: 'completed', createdAt: 1, updatedAt: 2,
    input: { conversationId: 'current', taskId: 'current', instruction: 'produce', selection, permission: 'workspace', documents: [] },
    messages: [], initialMessageCount: 0, requests: [], tools: [applied, rejected] }
  expect(nativeIssues(record)).toHaveLength(1)
  for (const diagnostic of [{ code: 'insertion-container-overflow', level: 'warning' }, { code: 'content-region-overflow', level: 'warning' },
    { code: 'ordinary-invalid-input', level: 'error' }, { code, level: 'warning' }]) {
    const changed = structuredClone(record), tool = changed.tools[1]!
    if (tool.result?.kind !== 'read') throw new Error('Expected receipt')
    tool.result.data = { ...(tool.result.data as object), diagnostics: [{ ...diagnostic, message: 'Original diagnostic remains visible' }] }
    expect(nativeIssues(changed)).toEqual([])
  }
  expect(nativeIssues({ ...record, tools: [applied, { ...rejected, notInvokedReason: 'steering' }] })).toEqual([])
})
