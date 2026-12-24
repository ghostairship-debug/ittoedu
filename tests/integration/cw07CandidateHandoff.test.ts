// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import * as analysis from '../../src/main/workbench/htmlImport/htmlResourceAnalysis'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { prepareExecutionContentOutput } from '../../src/core/tools/ToolTargets'
import { compileWorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionCompletionIssues, executionExitDecision, type SettledExecutionRun } from '../../src/main/workbench/execution/executionOutcome'
import { bindGlxWorkflowNode, workflowContextData, workflowUnfinished } from '../../src/main/workbench/execution/workflowExecution'
import {
  createWorkflow, parseWorkflowControl, resolveWorkflowInput, reviseWorkflow,
  validateWorkflowDefinition, validateWorkflowState, workflowReplacementTarget,
} from '../../src/main/workbench/execution/workflowGraph'
import { checkCandidateDispatch, workflowPendingTargets } from '../../src/main/workbench/execution/workflowPendingTargets'
import { repairWorkflowChecks } from '../../src/main/workbench/execution/workflowRepair'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { WorkflowDefinition, WorkflowNode } from '../../src/shared/workbench/workflow'

const graph = (...nodes: WorkflowNode[]): WorkflowDefinition => ({ name: '报名页和海报', schemaVersion: 2, nodes })
const ref = (node: string, key: string) => ({ $ref: { node, path: ['data', key] } })
const poster: WorkflowNode = { id: 'poster', kind: 'tool',
  call: { name: 'file.write', input: { mode: 'create', path: 'poster.html', content: '<h1>艺术节</h1>' } } }
const candidate: WorkflowNode = { id: 'c1', reviewFor: 'index.html', kind: 'tool', needs: ['poster'],
  call: { name: 'file.read', input: { path: 'candidate.html', view: 'raw' } } }
const correction: WorkflowNode = { id: 'fix', continuesFrom: 'c1', kind: 'tool', needs: ['c1'],
  call: { name: 'file.patch', input: { path: 'candidate.html', expectedVersion: ref('c1', 'version'),
    oldText: '报名', newText: '报名，满额转候补' } } }
const verify: WorkflowNode = { id: 'verify', kind: 'tool', needs: ['fix'],
  call: { name: 'file.read', input: { path: 'candidate.html', view: 'raw' } } }
const publish: WorkflowNode = { id: 'publish', kind: 'tool', needs: ['verify'],
  call: { name: 'file.write', input: { mode: 'create', path: 'index.html', content: ref('verify', 'text') } } }
const initial = graph(poster, candidate)
const amended = graph(...initial.nodes, correction, verify, publish)
const revision = { action: 'revise', definition: amended, revision: 1, reason: '补齐满额规则，复验后发布网页' }

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

async function fixture() {
  // Run the same HTML extractor in-process. The sandbox disallows the TS worker loader.
  vi.spyOn(analysis, 'analyzeHtmlResources').mockImplementation(async input => extractHtmlResources(input))
  const directory = await mkdtemp(path.join(tmpdir(), 'cw07-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }))
  const root = path.join(directory, 'workspace')
  await mkdir(root)
  const seed = langGraphHostRecord(root, initial.nodes)
  const input = { ...seed.input, taskId: randomUUID(), instruction: '先交海报，网页还需满额转候补规则。' }
  const requests: ModelRequest[] = []
  const open = (steps: unknown[] = [], answer = '完成', onFirstRequest?: () => Promise<void>) => {
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const files = new AgentFileService(host)
    const operations = vi.spyOn(files, 'execute')
    const runs = new ExecutionRunStore(path.join(directory, 'runs'))
    const provider: ModelProvider = { async *stream(request) {
      requests.push(structuredClone(request))
      if (requests.length === 1) await onFirstRequest?.()
      const action = steps.shift()
      const calls = action ? [{ id: randomUUID(), name: 'workflow', argumentsText: JSON.stringify(action) }] : []
      yield { type: 'response.completed', sequence: 1, requestId: request.requestId, responseId: request.requestId,
        actualModel: input.selection.model, nativeResponse: {}, finishReason: action ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: action ? '' : answer, ...(action ? {
          tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
            function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    } }
    const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs,
      events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
    cleanups.push(() => engine.shutdown())
    return { engine, runs, operations, host }
  }
  return { root, input, open, requests }
}

function context(request: ModelRequest) {
  const message = request.messages.findLast(message => String(message.content).startsWith('当前 Workflow 结果'))
  const text = String(message?.content)
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

const tool = (callId: string, name: string, output: unknown): ExecutionToolRecord => ({
  callId, providerCallId: callId, requestId: 'workflow:1', call: { name, input: {} }, state: 'returned', result: { kind: 'read', data: output },
})

const c1: WorkflowNode = { id: 'c1', kind: 'worker', task: '提出网页候选', reviewFor: '网页' }
const e1: WorkflowNode = { id: 'e1', kind: 'worker', task: '仅探索满额状态的来源', needs: ['c1'], continuesFrom: 'c1' }
function worker(record: ExecutionRunRecord, id: string, version: string, body: string) {
  const job = 'delegate-' + id, source = job + '@report.md'
  const launch = tool('launch-' + id, 'delegate.agent', { job, status: 'running' })
  const read = tool('read-' + id, 'file.read', { status: 'read', job, version, verifiedBytes: true, source, name: 'report.md', text: body })
  read.call.input = { source: 'artifact', sourceId: source }
  record.tools.push({ ...launch, origin: 'host' }, { ...read, origin: 'host' })
  record.workflow!.nodes[id] = { status: 'succeeded', runId: record.runId, callId: launch.callId,
    resultRunId: record.runId, resultCallId: read.callId, jobId: job }
}
function candidateRecord() {
  const record = langGraphHostRecord(process.cwd(), [c1])
  worker(record, 'c1', 'v1', '报名页缺少满额状态')
  record.workflow!.status = 'completed'
  record.status = 'partial'
  return record
}
function propose(record: ExecutionRunRecord, ...additions: WorkflowNode[]) {
  const next = graph(...record.workflow!.definition.nodes, ...additions)
  return accept(record, next, { definition: next })
}
function accept(record: ExecutionRunRecord, next: WorkflowDefinition, payload: object) {
  const state = record.workflow!
  const control = tool(randomUUID(), 'workflow', undefined)
  control.state = 'executing'
  delete control.result
  control.call.input = { action: 'revise', ...payload, revision: state.revision, reason: '查漏' }
  record.tools.push(control)
  const revised = reviseWorkflow(state, next, state.revision, '查漏', { record, controlCallId: control.callId })
  record.workflow = revised
  control.result = { kind: 'read', data: workflowContextData(record, new Map([[record.runId, record]])) }
  control.state = 'returned'
  return revised
}

function succeeded(record: ExecutionRunRecord, id: string, output: unknown) {
  const graph = record.workflow!, node = graph.definition.nodes.find(node => node.id === id)!
  if (node.kind !== 'tool') throw new Error('Expected a host tool')
  const receipt: ExecutionToolRecord = { ...tool(id, node.call.name, output), requestId: 'workflow:' + graph.revision,
    origin: 'host', call: structuredClone(node.call) }
  graph.nodes[id] = { status: 'succeeded', runId: record.runId, callId: receipt.callId }
  record.tools.push(receipt)
  return receipt
}

function withInput(node: WorkflowNode, changes: object): WorkflowNode {
  if (node.kind !== 'tool') throw new Error('expected tool')
  return { ...node, call: { ...node.call, input: { ...node.call.input as object, ...changes } } }
}

const pageDraft = { path: path.resolve('candidate.html'), version: 'v1', text: '报名', offset: 0 }
const direct: WorkflowNode = { id: 'publish', kind: 'tool', needs: ['c1'], continuesFrom: 'c1',
  call: { name: 'file.write', input: { path: 'index.html', mode: 'create', content: ref('c1', 'text') } } }
const reread: WorkflowNode = { id: 'reread', kind: 'tool', needs: ['publish'],
  call: { name: 'file.read', input: { path: 'index.html' } } }
const required: WorkflowNode = { id: 'play', kind: 'tool', needs: ['publish'],
  call: { name: 'view.check', input: { path: 'index.html', purpose: 'required',
    steps: [{ action: 'click', target: { label: '报名' } }] } } }

function pageRecord() {
  const record = langGraphHostRecord(process.cwd(), [{ ...candidate, needs: [] }])
  succeeded(record, 'c1', { ...pageDraft })
  record.workflow!.status = 'completed'
  return record
}
function written(record: ExecutionRunRecord, result: object = {}) {
  const saved = { path: path.resolve('index.html'), saved: true, status: 'written', afterVersion: 'v1', ...result }
  succeeded(record, 'publish', saved).call.input = { mode: 'create', path: 'index.html', content: pageDraft.text }
  return saved
}
function reviseNodes(record: ExecutionRunRecord, nodes: WorkflowNode[]) {
  const definition = graph(...nodes)
  return accept(record, definition, { definition })
}

const namedPublish: WorkflowNode = { ...direct, call: { name: 'file.write',
  input: { mode: 'create', name: 'index.html', content: ref('c1', 'text') } } }

const beforeEdit = { documentId: 'P', epoch: 'current', revision: 7 }
const editProject: WorkflowNode = { id: 'edit', kind: 'tool', needs: ['draft'], continuesFrom: 'draft',
  call: { name: 'project.edit', input: { operationId: 'change', expectedRevision: ref('draft', 'revision'),
    operations: [{ op: 'page.update', pageId: 'A', patch: {} }] } } }
const saveProject: WorkflowNode = { id: 'save', kind: 'tool', needs: ['edit'],
  call: { name: 'file.save', input: { target: ref('draft', 'target') } } }
function projectRecord(): SettledExecutionRun {
  const record: SettledExecutionRun = langGraphHostRecord(process.cwd(), [
    { id: 'draft', kind: 'tool', reviewFor: 'P', call: { name: 'file.read', input: { path: 'festival.glx' } } },
  ])
  succeeded(record, 'draft', { ...beforeEdit, target: 'P-handle', path: path.resolve('festival.glx') })
  record.currentDocuments = { P: { ...beforeEdit, dirty: false }, Q: { epoch: 'other', revision: 7, dirty: false } }
  record.workflow!.status = 'completed'
  return record
}

describe('V2 candidate references', () => {
  it('keeps unmarked V2 workflows on the existing revision and restore path', () => {
    const legacy = createWorkflow(graph(poster))
    legacy.nodes.poster.status = 'succeeded'
    legacy.status = 'completed'
    expect(reviseWorkflow(legacy, graph(poster, { ...poster, id: 'second' }), 1, '追加').status).toBe('running')
    expect(validateWorkflowState(legacy)).toEqual(legacy)
  })

  it('preserves both references through control parsing and strict history loading', () => {
    expect(parseWorkflowControl(revision)).toMatchObject({ definition: amended })
    const record = pageRecord()
    const revised = propose(record, correction, verify, publish)
    expect(validateWorkflowState(revised, 'history').definition).toEqual(revised.definition)
  })

  it('reserves candidate references for V2', () => {
    expect(() => validateWorkflowDefinition({ schemaVersion: 1, name: '旧', nodes: [c1] })).toThrow(/schemaVersion/)
  })

  it.each(['   ', 1])('rejects invalid reference %j in either field', bad => {
    expect(() => validateWorkflowDefinition({ ...graph(c1), nodes: [{ ...c1, reviewFor: bad }] })).toThrow()
    expect(() => validateWorkflowDefinition({ ...graph(c1), nodes: [c1, { ...e1, continuesFrom: bad }] })).toThrow()
  })

  it('rejects reviewFor on a write and duplicate candidate roots for one target', () => {
    expect(() => validateWorkflowDefinition(graph({ ...poster, reviewFor: '海报' }))).toThrow(/reviewFor/)
    expect(() => validateWorkflowDefinition(graph(c1, { ...c1, id: 'copy' }))).toThrow(/duplicate/)
  })

  it('requires an accepted revision before a successor can take over', () => {
    expect(() => createWorkflow(graph(c1, e1))).toThrow(/revision/)
  })

  it('requires a known direct dependency with the same review target', () => {
    expect(() => validateWorkflowDefinition(graph(c1, { ...e1, continuesFrom: 'unknown' }))).toThrow()
    expect(() => validateWorkflowDefinition(graph(c1, { ...e1, reviewFor: '海报' }))).toThrow()
    expect(() => validateWorkflowDefinition(graph(c1, { ...e1, reviewFor: '网页', needs: [] }))).toThrow()
    const other = { ...c1, id: 'other', reviewFor: '海报' }
    expect(() => validateWorkflowDefinition(graph(c1, other,
      { ...e1, reviewFor: '网页', continuesFrom: 'other', needs: ['other'] }))).toThrow()
  })

  it('refuses a poster read borrowing only the candidate offset', () => {
    const record = pageRecord()
    const other: WorkflowNode = { id: 'r', kind: 'tool', needs: ['c1'], continuesFrom: 'c1',
      call: { name: 'file.read', input: { path: 'poster.html', offset: ref('c1', 'offset') } } }
    expect(() => propose(record, other)).toThrow(/candidate|continuesFrom/)
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it('requires the current graph revision and the original control and candidate receipts', () => {
    const record = candidateRecord(), state = record.workflow!
    expect(() => reviseWorkflow(state, graph(c1, e1), 1, '没有原回执')).toThrow(/evidence/)
    expect(() => reviseWorkflow(state, graph(c1, e1), 0, '过期')).toThrow(/conflict/)
    record.tools.pop()
    expect(() => propose(record, e1)).toThrow(/candidate|receipt/)
  })

  it('keeps inherited exploration pending and only accepts a revision against the latest evidence', () => {
    const record = candidateRecord()
    const state = propose(record, e1)
    worker(record, 'e1', 'evidence-v2', '满额时应转候补')
    state.status = 'completed'
    expect(validateWorkflowState(state, 'history')).toEqual(state)
    expect(workflowUnfinished(state)).toEqual([])
    expect(workflowContextData(record, new Map([[record.runId, record]]))?.pendingTargets).toMatchObject([
      { target: '网页', nodeId: 'e1', version: 'evidence-v2', revision: 2, canContinue: true },
    ])
    expect(executionExitDecision(record).remaining).toContainEqual(expect.objectContaining({ code: 'workflow-target-pending' }))
    expect(() => propose(record, { ...e1, id: 'stale' })).toThrow(/current candidate/)
    expect(propose(record, { ...e1, id: 'next', needs: ['e1'], continuesFrom: 'e1', reviewFor: '网页' }).revision).toBe(3)
  })

  it('does not infer which of two candidate targets a plan worker should take over', () => {
    const prior = compileWorkflowPlan({ tasks: [{ name: '网页', task: '起稿' }, { name: '海报', task: '排版' }] })
    const [page, poster] = prior.nodes
    page.reviewFor = 'index.html'
    poster.reviewFor = 'poster.html'
    const record = langGraphHostRecord(process.cwd(), prior.nodes)
    worker(record, page.id, 'v1', '报名页')
    worker(record, poster.id, 'v2', '海报')
    record.workflow!.status = 'completed'
    const plan = { tasks: [{ name: '复核', task: '复核两件', after: ['网页', '海报'] }] }
    const next = graph(...prior.nodes, ...compileWorkflowPlan(plan, prior).nodes)
    expect(() => accept(record, next, { plan })).toThrow(/ambiguous/)
  })

  it('binds plan.after to the original candidate and consumes only the matching sealed job, path and version', () => {
    const prior = compileWorkflowPlan({ tasks: [{ name: '网页', task: '按排期起稿' }] })
    const draft = prior.nodes[0]
    draft.reviewFor = 'index.html'
    const record = langGraphHostRecord(process.cwd(), prior.nodes)
    worker(record, draft.id, 'v1', '报名页缺少满额状态')
    record.workflow!.status = 'completed'
    const plan = { tasks: [{ name: '补齐规则', task: '满额转候补', after: ['网页'], output: { path: 'index.html' } }] }
    const tail = compileWorkflowPlan(plan, prior).nodes
    const state = accept(record, graph(draft, ...tail), { plan })
    const [producer, publicationNode] = tail
    expect(state.definition.nodes[1].continuesFrom).toBe(draft.id)
    const job = 'delegate-repair', source = job + '@index.html'
    const launch = tool('producer', 'delegate.agent', { job, status: 'running' })
    const result = tool('sealed', 'file.read', { jobId: job, kind: 'delegation', terminal: true, status: 'ready',
      snapshot: { jobId: job, status: 'ready', artifacts: [{ name: 'index.html', digest: 'v2', source }] } })
    result.call.input = { source: 'jobs', job, waitMs: 30000 }
    record.tools.push({ ...launch, origin: 'host' }, { ...result, origin: 'host' })
    state.nodes[producer.id] = { status: 'succeeded', runId: record.runId, callId: launch.callId, jobId: job,
      resultRunId: record.runId, resultCallId: result.callId }
    const saved = { path: path.resolve('index.html'), status: 'written', sourceKind: 'delegation', sourceId: source, version: 'sha256:v2' }
    const publication = succeeded(record, publicationNode.id, saved)
    publication.call.input = { source, destination: 'index.html' }
    state.status = 'completed'
    expect(workflowPendingTargets(record)).toEqual([])
    saved.version = 'sha256:v1'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    saved.version = 'sha256:v2'
    saved.sourceId = 'delegate-sibling@index.html'
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it.each(['plan', 'definition'])('rejects %s publishing from the original draft after exploration took over', variant => {
    const prior = compileWorkflowPlan({ tasks: [{ name: '网页', task: '起稿' }] }), [draft] = prior.nodes
    draft.reviewFor = 'index.html'
    const record = langGraphHostRecord(process.cwd(), prior.nodes)
    worker(record, draft.id, 'v1', '旧稿')
    record.workflow!.status = 'completed'
    const exploration = { ...e1, needs: [draft.id], continuesFrom: draft.id }
    propose(record, exploration)
    worker(record, exploration.id, 'v2', '满额转候补')
    record.workflow!.status = 'completed'
    const plan = { tasks: [{ name: '发布', task: '发布网页', after: ['网页'], output: { path: 'index.html' } }] }
    const next = graph(draft, exploration, ...compileWorkflowPlan(plan, prior).nodes)
    expect(() => accept(record, next, variant === 'plan' ? { plan } : { definition: next })).toThrow(/candidate/)
  })
})

describe('Partial delivery and explicit continuation', () => {
  it('cold opens a completed phase without dispatch, then continues the same task and publishes only the corrected page', async () => {
    const { root, input, open, requests } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '<p>报名</p>')
    const first = open()
    const started = await first.engine.start({ ...input, workflow: initial })
    const original = await first.engine.wait(started.runId)
    expect(original.status, JSON.stringify(original.failure)).toBe('partial')
    expect(original.workflow, JSON.stringify(original.tools)).toMatchObject({ status: 'completed', revision: 1, nodes: { poster: { status: 'succeeded' }, c1: { status: 'succeeded' } } })
    expect(workflowUnfinished(original.workflow!)).toEqual([])
    expect(requests).toHaveLength(1)
    const [pending] = context(requests[0]).pendingTargets
    expect(pending).toMatchObject({ target: 'index.html', nodeId: 'c1', canContinue: true, revision: 1,
      version: expect.any(String), sourceId: expect.stringContaining(original.runId) })
    expect(await readFile(path.join(root, 'poster.html'), 'utf8')).toBe('<h1>艺术节</h1>')
    await first.engine.shutdown()
    const cold = open([{ action: 'status' }, revision])
    await cold.engine.recover()
    expect(await cold.runs.read(original.runId)).toMatchObject({ status: 'partial', workflow: original.workflow })
    expect(cold.operations).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
    const resumed = await cold.engine.resume(original.runId, { ...input, taskId: randomUUID() })
    const result = await cold.engine.wait(resumed.runId)
    expect(context(requests[1]).pendingTargets).toEqual([pending])
    expect(context(requests[1]).results.c1.output.data.text).toBe('<p>报名</p>')
    expect(JSON.stringify(requests[1].messages)).toContain('满额转候补')
    expect(result.tools.map(t => t.call.name), JSON.stringify(result.tools.map(t => t.result))).toEqual([
      'workflow', 'workflow', 'file.patch', 'file.read', 'file.write',
    ])
    expect(result.taskContinuedFrom).toBe(original.runId)
    expect(result.workflow).toMatchObject({ revision: 2, status: 'completed', runtime: original.workflow!.runtime,
      nodes: { c1: original.workflow!.nodes.c1, poster: original.workflow!.nodes.poster, publish: { status: 'succeeded' } } })
    expect(result.status, JSON.stringify(result.tools.map(t => t.result))).toBe('completed')
    expect(context(requests.at(-1)!).pendingTargets).toBeUndefined()
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe('<p>报名，满额转候补</p>')
    expect(cold.operations.mock.calls.map(([, name, args]) => [name, (args as { path: string }).path])).toEqual([
      ['file.patch', 'candidate.html'], ['file.read', 'candidate.html'], ['file.write', 'index.html'],
    ])
    const saved = await new ExecutionRunStore(path.join(root, '..', 'runs')).read(result.runId)
    expect(saved?.workflow?.definition.nodes).toEqual(amended.nodes)
    expect(saved?.workflow?.nodes.c1).toEqual(original.workflow!.nodes.c1)
  }, 30_000)

  it('keeps the poster and the pending page when the assistant gives up', async () => {
    const { root, input, open } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '<p>报名</p>')
    const { engine } = open([], '海报已交付。网页仍缺满额规则，暂时放弃。')
    const result = await engine.wait((await engine.start({ ...input, workflow: initial })).runId)
    expect(result.status).toBe('partial')
    expect(workflowPendingTargets(result)).toMatchObject([{ target: 'index.html', nodeId: 'c1' }])
    expect(await readFile(path.join(root, 'poster.html'), 'utf8')).toBe('<h1>艺术节</h1>')
    await expect(readFile(path.join(root, 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)

  it('records the user’s scope change without claiming that the cancelled page was published', async () => {
    const { root, input, open } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '<p>报名</p>')
    const change = '保留海报，取消网页。'
    let runId: string
    const { engine, runs } = open([], '保留已交付的海报。', async () => {
      await engine.steer(runId, randomUUID(), change)
    })
    const started = await engine.start({ ...input, workflow: initial }, undefined, async record => { runId = record.runId })
    const result = await engine.wait(started.runId)
    expect(result.status).toBe('partial')
    const saved = await runs.read(started.runId)
    expect(saved?.steering).toMatchObject([{ text: change, appliedAt: expect.any(Number) }])
    expect(saved?.messages).toContainEqual({ role: 'user', content: change })
    expect(await readFile(path.join(root, 'poster.html'), 'utf8')).toBe('<h1>艺术节</h1>')
    await expect(readFile(path.join(root, 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)

  it('acknowledges the retired interrupted task.finish(partial) without a new request', async () => {
    const { input, open, requests } = await fixture()
    const cold = open()
    const previous = langGraphHostRecord(input.workspaceRoot!, [poster])
    delete previous.workflow
    previous.status = 'interrupted'
    previous.failure = { code: 'application-interrupted', message: '历史中断' }
    previous.tools = [tool('old', 'task.finish', { status: 'partial' })]
    await cold.runs.save(previous)
    const resumed = await cold.engine.resume(previous.runId, input)
    expect((await cold.engine.wait(resumed.runId)).status).toBe('partial')
    expect(requests).toHaveLength(0)
    expect(cold.operations).not.toHaveBeenCalled()
  })

  /** Simulate only the retired finish record. The inherited graph and the
   * current document grant are validated by resume/start in the real engine. */
  it('retains the new selection when an interrupted historical finish also has a live candidate', async () => {
    const { input, open, requests } = await fixture()
    const cold = open(), previous = langGraphHostRecord(input.workspaceRoot!, [{ ...candidate, needs: [] }])
    previous.workflow!.nodes.c1 = { status: 'succeeded', runId: previous.runId, callId: 'candidate' }
    previous.workflow!.status = 'completed'
    previous.tools.push({ ...tool('candidate', 'file.read', { path: path.join(input.workspaceRoot!, 'candidate.html'),
      version: 'r7', text: '尚缺满额规则' }), origin: 'host', call: candidate.call })
    previous.status = 'interrupted'
    previous.failure = { code: 'application-interrupted', message: '上次运行中断' }
    previous.tools.push(tool('old', 'task.finish', { status: 'partial' }))
    await cold.runs.save(previous)
    const doc = await cold.host.internalAPI.create({ kind: 'markdown', source: '当前稿', resources: { assets: {}, components: {} } }, '稿件.md')
    const range = { kind: 'markdown-range' as const, from: 0, to: 2 }
    const contentOutput = prepareExecutionContentOutput(doc, range)!
    const resumed = await cold.engine.resume(previous.runId, { ...input, contentOutput,
      documents: [{ documentId: doc.documentId, writable: [range], selection: [range] }] })
    const result = await cold.engine.wait(resumed.runId)
    expect(result.input.contentOutput).toMatchObject(contentOutput)
    expect(result.input.documents[0]).toMatchObject({ writable: [range], selection: [range] })
    expect(requests, JSON.stringify(result.failure)).toHaveLength(1)
    expect(result.status).toBe('partial')
  })
})

describe('Eligibility to continue', () => {
  it('does not offer a failed worker as a candidate', () => {
    const failed = candidateRecord()
    failed.workflow!.nodes.c1 = { status: 'failed', failureKind: 'business' }
    failed.workflow!.status = 'paused'
    expect(workflowPendingTargets(failed)).toEqual([])
    expect(() => propose(failed, e1)).toThrow()
  })

  it('leaves a paused graph paused even when the candidate itself succeeded', () => {
    const record = candidateRecord()
    record.workflow!.status = 'paused'
    expect(workflowPendingTargets(record)).toMatchObject([{ canContinue: false }])
    expect(() => propose(record, e1)).toThrow()
  })

  it('respects a creation quality failure after the graph phase completes', () => {
    const paused = candidateRecord()
    paused.failure = { code: 'creation-quality-unverified', message: '未通过' }
    expect(workflowPendingTargets(paused)[0].canContinue).toBe(false)
    expect(() => propose(paused, e1)).toThrow()
  })

  it('does not offer a frozen review as an editable candidate', () => {
    const record = candidateRecord()
    record.frozenReview = { candidateId: 'c1', sourceJob: 'delegate-c1', scopes: [],
      limits: { requests: 1, actions: 1, tools: 1 } }
    expect(workflowPendingTargets(record)).toMatchObject([{ canContinue: false }])
    expect(() => propose(record, e1)).toThrow()
  })

  it('preserves an unknown write as an unresolved operation in settlement and context', () => {
    const unknown = candidateRecord()
    unknown.tools.push({ ...tool('unknown', 'file.write', null), result: { kind: 'error', code: 'tool-outcome-unknown', message: '待核实' } })
    const issues = executionCompletionIssues(unknown)
    expect(issues.some(item => item.status === 'unknown')).toBe(true)
    expect(issues.some(item => item.code === 'workflow-target-pending')).toBe(false)
    expect(() => propose(unknown, e1)).toThrow()
    expect(workflowContextData(unknown, new Map([[unknown.runId, unknown]]))?.pendingTargets?.[0].canContinue).toBe(false)
  })

  it('waits for an outstanding write even when the workflow has finished', () => {
    const record = pageRecord(), write = tool('write', 'file.write', null)
    write.state = 'executing'
    delete write.result
    record.tools.push(write)
    expect(workflowPendingTargets(record)).toMatchObject([{ canContinue: false }])
    expect(() => propose(record, direct)).toThrow()
  })

  it('does not mistake a later undispatched read in the same assistant batch for a failed operation', () => {
    const record = pageRecord(), definition = graph(...record.workflow!.definition.nodes, direct)
    const control = tool('revise', 'workflow', null), read = tool('read', 'file.read', null)
    control.state = 'executing'
    control.call.input = { action: 'revise', revision: 1, reason: '接手', definition }
    read.state = 'pending'
    delete control.result
    delete read.result
    record.tools.push(control, read)
    expect(reviseWorkflow(record.workflow!, definition, 1, '接手', { record, controlCallId: control.callId }).revision).toBe(2)
    read.state = 'executing'
    expect(() => reviseWorkflow(record.workflow!, definition, 1, '接手', { record, controlCallId: control.callId })).toThrow()
  })
})

describe('GLX edit and save identity', () => {
  it.each(['project', 'documentId', 'target'])('rejects project Q in %s even with P’s expectedRevision', key => {
    const record = projectRecord(), node = structuredClone(editProject)
    if (node.kind !== 'tool') throw new Error('missing edit')
    Object.assign(node.call.input as object, { [key]: key === 'target' ? 'Q-handle' : 'Q' })
    expect(() => propose(record, node)).toThrow(/candidate|document/)
  })

  it('carries the original document, epoch and revision into host dispatch', async () => {
    const record = projectRecord()
    propose(record, editProject)
    const call = { name: 'project.edit', input: { expectedRevision: 7, operationId: 'change',
      operations: [{ op: 'page.update', pageId: 'A', patch: {} }] } }
    const bound = await bindGlxWorkflowNode(record, 'edit', call, new Map([[record.runId, record]]),
      {} as DocumentHostService['tools'])
    expect(bound?.expectedDocument).toEqual(beforeEdit)
  })

  it('settles the actual renewed project and save handles across runs with the same binding', async () => {
    const record = projectRecord(), previous = { ...record, tools: record.tools.slice() }
    record.runId = randomUUID()
    record.tools = previous.tools.map(t => ({ ...t, sourceRunId: previous.runId }))
    const edit = withInput(editProject, { project: ref('draft', 'target') })
    const state = propose(record, edit, saveProject)
    const sources = new Map([[previous.runId, previous], [record.runId, record]])
    const issueTarget = vi.fn(async () => 'renewed-P')
    const gateway = { issueTarget } as unknown as DocumentHostService['tools']
    const current = { ...beforeEdit, revision: 8 }
    const bind = async (node: WorkflowNode, output: object) => {
      if (node.kind !== 'tool') throw new Error('expected tool')
      const call = { name: node.call.name, input: resolveWorkflowInput(node.call.input, () => previous.tools[0].result) }
      const bound = await bindGlxWorkflowNode(record, node.id, call, sources, gateway)
      expect(bound?.call.input).toMatchObject({ [node.id === 'edit' ? 'project' : 'target']: 'renewed-P' })
      return Object.assign(succeeded(record, node.id, output), { call: bound!.call, hostExpectedDocument: bound!.expectedDocument })
    }
    const applied = await bind(edit, { ...current, status: 'applied', beforeRevision: 7, operationId: 'change', persistence: 'recoverable' })
    expect(applied.hostExpectedDocument).toEqual(beforeEdit)
    const saved = await bind(saveProject, { ...current, status: 'saved', savedRevision: 8, currentRevision: 8, dirty: false })
    expect(saved.hostExpectedDocument).toEqual(current)
    expect(issueTarget).toHaveBeenCalledWith(record.runId, 'P', { kind: 'document' })
    record.currentDocuments!.P = { ...current, dirty: false }
    state.status = 'completed'
    expect(executionExitDecision(record).status).toBe('completed')
  })

  it('requires both the saved edit and a passing check of that revision', () => {
    const record = projectRecord()
    const check = withInput({ ...required, needs: ['save'] }, { path: 'festival.glx' })
    const state = propose(record, editProject, saveProject, check)
    const current = { ...beforeEdit, revision: 8 }
    succeeded(record, 'edit', { ...current, beforeRevision: 7 })
    record.currentDocuments!.P = { ...current, dirty: false }
    expect(workflowPendingTargets(record)).toHaveLength(1)
    const saved = { ...current, status: 'saved', savedRevision: 8, currentRevision: 8, dirty: false }
    succeeded(record, 'save', saved).call.input = { target: 'P-handle' }
    expect(workflowPendingTargets(record)).toHaveLength(1)
    const playback = { status: 'passed', initial: { kind: 'read', data: { identity: current } }, steps: [] }
    succeeded(record, 'play', { check: playback })
    state.status = 'completed'
    expect(workflowPendingTargets(record)).toEqual([])
    playback.initial.data.identity = beforeEdit
    expect(workflowPendingTargets(record)).toHaveLength(1)
    playback.initial.data.identity = current
    record.currentDocuments!.P.revision++
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'P', canContinue: false }])
  })

  it.each([
    { reason: 'another document', documentId: 'Q' },
    { reason: 'a reopened session', epoch: 'reopened' },
    { reason: 'a previous revision', savedRevision: 7 },
    { reason: 'unsaved changes', dirty: true },
  ])('does not discharge a GLX edit on a save reporting $reason', ({ reason, ...difference }) => {
    const record = projectRecord()
    const state = propose(record, editProject, saveProject)
    const current = { ...beforeEdit, revision: 8 }
    succeeded(record, 'edit', { ...current, beforeRevision: 7 })
    record.currentDocuments!.P = { ...current, dirty: false }
    succeeded(record, 'save', { ...current, status: 'saved', savedRevision: 8, currentRevision: 8,
      dirty: false, ...difference }).call.input = { target: 'P-handle' }
    state.status = 'completed'
    expect(workflowPendingTargets(record), reason).toHaveLength(1)
  })

  it('sees a later GLX commit and save even after the document session closes', () => {
    const record = projectRecord()
    const state = propose(record, editProject, saveProject, { ...required, needs: ['save'],
      call: { name: 'view.check', input: { purpose: 'required' } } })
    const current = { ...beforeEdit, revision: 8 }
    record.currentDocuments!.P = { ...current, dirty: false }
    succeeded(record, 'edit', { ...current, beforeRevision: 7, operationId: 'change', status: 'applied', persistence: 'recoverable' })
    const saved = { ...current, status: 'saved', path: path.resolve('festival.glx'), savedRevision: 8, currentRevision: 8, dirty: false }
    succeeded(record, 'save', saved).call.input = { target: 'P-handle' }
    succeeded(record, 'play', { check: { status: 'passed', initial: { kind: 'read', data: { identity: current } }, steps: [] } })
    state.status = 'completed'
    expect(workflowPendingTargets(record)).toEqual([])
    record.tools.push(tool('later-edit', 'project.edit', { ...current, beforeRevision: 8, revision: 9,
      status: 'applied', operationId: 'next', persistence: 'recoverable' }))
    delete record.currentDocuments
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'P', canContinue: false }])
    record.tools.push(tool('later-save', 'file.save', { ...saved, revision: 9, currentRevision: 9, savedRevision: 9 }))
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'P', canContinue: false }])
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it('invalidates an earlier candidate on a save from a reopened session at the same path', () => {
    const record = projectRecord()
    delete record.currentDocuments
    record.tools.push(tool('reopened', 'file.save', { documentId: 'new', epoch: 'new-session', path: 'festival.glx',
      status: 'saved', savedRevision: 1, currentRevision: 1, dirty: false }))
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'P', canContinue: false }])
  })
})

describe('Page publication and source freshness', () => {
  it.each(['direct', 'after fix'])('rechecks a pending %s publication even when its ID is unchanged', variant => {
    const record = pageRecord()
    const state = variant === 'direct' ? propose(record, direct) : propose(record, correction, verify, publish)
    const changed = structuredClone(state.definition.nodes)
    const node = changed.at(-1)!
    if (node.kind !== 'tool') throw new Error('missing publication')
    Object.assign(node.call.input as object, { path: 'wrong.html' })
    expect(() => reviseNodes(record, changed)).toThrow(/candidate|publication|target/)
  })

  it('rejects a revision selecting c1.text instead of a new read after fix', () => {
    const record = pageRecord()
    expect(() => propose(record, correction, { ...publish, needs: ['c1', 'fix'], call: direct.call }))
      .toThrow(/candidate|publication|repair/)
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it('requires an explicit handoff even for a named write to the same target', () => {
    const record = pageRecord()
    const write: WorkflowNode = { id: 'publish', kind: 'tool', needs: ['c1'],
      call: { name: 'file.write', input: { mode: 'create', kind: 'html', name: 'index', content: '报名' } } }
    expect(() => propose(record, write)).toThrow(/candidate|publication|continuesFrom/)
  })

  it('blocks a direct reference to the previous draft after exploration takes over', async () => {
    const record = pageRecord()
    const state = propose(record, e1)
    worker(record, 'e1', 'v2', '满额时应转候补')
    state.status = 'completed'
    const stale: WorkflowNode = { id: 'stale', kind: 'tool', needs: ['e1'],
      call: { name: 'file.write', input: { mode: 'create', path: 'index.html', content: ref('c1', 'text') } } }
    const call = { name: 'file.write', input: { mode: 'create', path: 'index.html', content: pageDraft.text } }
    await expect(checkCandidateDispatch(state, stale, call, async () => record)).rejects.toThrow(/candidate|publication/)
    expect(() => propose(record, stale)).toThrow(/candidate|publication/)
  })

  it.each([
    { condition: 'dirty', dirty: true },
    { condition: 'truncated', truncated: true },
    { condition: 'partial', offset: 1 },
    { condition: 'projected', view: 'author', authoring: { rawLength: 42 } },
  ])('rejects a $condition reread before the corrected page is written', async ({ condition, ...read }) => {
    const record = pageRecord(), state = propose(record, correction, verify, publish)
    succeeded(record, 'fix', { path: pageDraft.path, beforeVersion: 'v1', afterVersion: 'v2', saved: true })
    succeeded(record, 'verify', { ...pageDraft, version: 'v2', text: '候补', ...read })
    const call = { name: 'file.write', input: { mode: 'create', path: 'index.html', content: '候补' } }
    await expect(checkCandidateDispatch(state, publish, call, async () => record), condition)
      .rejects.toThrow(/candidate|raw|incomplete/)
  })

  it('does not publish bytes that differ from the selected read', async () => {
    const record = pageRecord(), state = propose(record, direct)
    const call = { name: 'file.write', input: { mode: 'create', path: 'index.html', content: '另一个稿件' } }
    await expect(checkCandidateDispatch(state, direct, call, async () => record)).rejects.toThrow(/candidate|source/)
  })

  it.each(['file.patch', 'file.write'])('blocks stale publication before dispatch after ordinary %s', async name => {
    const { root, input, open } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '报名')
    const fix: WorkflowNode = { id: 'fix', kind: 'tool', needs: ['c1'], call: name === 'file.patch' ? correction.call
      : { name, input: { path: 'candidate.html', mode: 'replace', expectedVersion: ref('c1', 'version'), content: '报名，满额转候补' } } }
    const definition = graph(...initial.nodes, fix, { ...direct, needs: ['c1', 'fix'] })
    const { engine, operations } = open([{ ...revision, definition }])
    const result = await engine.wait((await engine.start({ ...input, workflow: initial })).runId)
    expect(result.workflow?.nodes.fix?.status, JSON.stringify(result.tools)).toBe('succeeded')
    expect(await readFile(path.join(root, 'candidate.html'), 'utf8')).toBe('报名，满额转候补')
    expect(result.workflow?.nodes.publish).toMatchObject({ status: 'failed', error: expect.stringMatching(/candidate|stale/) })
    expect(operations.mock.calls.some(([, , args]) => (args as { path?: string }).path === 'index.html')).toBe(false)
    await expect(readFile(path.join(root, 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(result.status).not.toBe('completed')
  }, 30_000)

  it('also checks the reread before overwriting an existing publication', async () => {
    const record = pageRecord()
    const overwrite = withInput(publish, { mode: 'replace', expectedVersion: 'existing-index' })
    const state = propose(record, correction, verify, overwrite)
    succeeded(record, 'fix', { path: pageDraft.path, beforeVersion: 'v1', afterVersion: 'v2', saved: true })
    const draft = { ...pageDraft, version: 'v2', text: '候补' }
    succeeded(record, 'verify', draft)
    const call = { name: 'file.write', input: { mode: 'replace', path: 'index.html', expectedVersion: 'existing-index', content: draft.text } }
    const dispatch = () => checkCandidateDispatch(state, overwrite, call, async () => record)
    await expect(dispatch()).resolves.toBeUndefined()
    record.tools.push(tool('late', 'file.patch', { path: pageDraft.path, beforeVersion: 'v2', afterVersion: 'v3', saved: true }))
    await expect(dispatch()).rejects.toThrow(/stale candidate/)
  })

  it('blocks dispatch when a user edits the opened candidate without another tool receipt', async () => {
    const record: SettledExecutionRun = pageRecord(), state = propose(record, direct)
    const live = { htmlPath: pageDraft.path, fileVersion: pageDraft.version, epoch: 'opened', revision: 1, dirty: false }
    record.currentDocuments = { D: live }
    const call = { name: 'file.write', input: { path: 'index.html', mode: 'create', content: pageDraft.text } }
    const dispatch = () => checkCandidateDispatch(state, direct, call, async () => record)
    await expect(dispatch()).resolves.toBeUndefined()
    live.revision++
    live.dirty = true
    await expect(dispatch()).rejects.toThrow(/candidate|stale/)
    live.dirty = false
    live.fileVersion = 'v2'
    await expect(dispatch()).rejects.toThrow(/candidate|stale/)
  })

  it('leaves an already delivered page intact when the user later edits its source', () => {
    const record: SettledExecutionRun = pageRecord(), state = propose(record, direct)
    written(record)
    state.status = 'completed'
    expect(executionExitDecision(record).status).toBe('completed')
    record.currentDocuments = { D: { htmlPath: pageDraft.path, fileVersion: 'v1', epoch: 'opened', revision: 2, dirty: true } }
    expect(executionExitDecision(record).status).toBe('completed')
  })

  it('publishes a clean already-open HTML candidate to a new disk file', async () => {
    const { root, input, open } = await fixture()
    const source = path.join(root, 'candidate.html')
    await writeFile(source, '<p>报名</p>')
    const { engine, host } = open([{ ...revision, definition: graph(...initial.nodes, direct) }])
    await host.open(source)
    const result = await engine.wait((await engine.start({ ...input, workflow: initial })).runId)
    const receipt = (id: string) => result.tools.find(tool => tool.callId === result.workflow?.nodes[id]?.callId)?.result
    expect(receipt('c1')).toMatchObject({ kind: 'read', data: { version: expect.stringMatching(/^document:/), dirty: false } })
    expect(receipt('publish')).toMatchObject({ kind: 'read', data: { afterVersion: expect.stringMatching(/^sha256:/), saved: true } })
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe('<p>报名</p>')
    expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  }, 30_000)

  it.each(['author', 'raw'])('preserves manual edits in an open candidate read as %s', async view => {
    const { root, input, open } = await fixture()
    const button = '<button id="signup">报名</button>'
    const edit = { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'button', index: 0, attributes: { id: 'signup' } }],
      textIndex: 0, baseline: '报名' }, overrides: { text: '报名已满' } }
    const source = button + '<script id="cw-html-authoring-records" type="application/json">'
      + JSON.stringify({ version: 1, records: { signup: edit } }) + '</script>'
    const file = path.join(root, 'candidate.html'), target = path.join(root, 'index.html')
    await writeFile(file, source)
    const workflow = graph(poster, withInput(candidate, { view }))
    const { host, engine } = open([{ ...revision, definition: graph(...workflow.nodes, direct) }])
    await host.open(file)
    const result = await engine.wait((await engine.start({ ...input, workflow })).runId)
    const read = result.tools.find(tool => tool.callId === result.workflow?.nodes.c1.callId)?.result
    expect(read).toMatchObject({ kind: 'read', data: { view, dirty: false, truncated: false,
      version: expect.stringMatching(/^document:/), text: view === 'raw' ? source : button } })
    if (view === 'author') {
      expect(read).toMatchObject({ data: { authoring: { rawLength: source.length, edits: [{ text: '报名已满' }] } } })
      expect(result.status).not.toBe('completed')
      expect(JSON.stringify(result.tools.find(tool => tool.call.name === 'workflow')?.result)).toMatch(/raw/)
      await expect(readFile(target, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } else {
      expect(result.status, JSON.stringify(result.failure)).toBe('completed')
      expect(await readFile(target, 'utf8')).toBe(source)
    }
  }, 30_000)

  it('publishes the current candidate to the same index.html selected by file preflight', async () => {
    const createIndex = { mode: 'create', kind: 'html', name: 'index' }
    const { root } = await fixture()
    const files = new AgentFileService(new DocumentHostService(path.join(root, 'documents')))
    const record = langGraphHostRecord(root, [{ ...candidate, needs: [] }])
    const read = succeeded(record, 'c1', { ...pageDraft, path: path.join(root, 'candidate.html') })
    record.workflow!.status = 'completed'
    const current: WorkflowNode = { ...direct, call: { name: 'file.write', input: { ...createIndex, content: ref('c1', 'text') } } }
    const call = { name: current.call.name, input: resolveWorkflowInput(current.call.input, () => read.result) }
    const scope = await files.preflightMutation({ runId: record.runId, workspaceRoot: root, permission: 'workspace' },
      'file.write', call.input)
    expect(scope.paths).toEqual([path.join(root, 'index.html')])
    const state = propose(record, current)
    await expect(checkCandidateDispatch(state, current, call, async () => record)).resolves.toBeUndefined()
    succeeded(record, current.id, { path: scope.paths[0], status: 'written', saved: true, afterVersion: pageDraft.version }).call = call
    state.status = 'completed'
    expect(executionExitDecision(record).status).toBe('completed')
  })
})

describe('Delivery evidence', () => {
  it.each(['skipped', 'failed', 'missing receipt'] as const)('keeps a publication with outcome %s undelivered', outcome => {
    const record = pageRecord(), state = propose(record, direct)
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'index.html', canContinue: false }])
    state.nodes.publish = outcome === 'missing receipt'
      ? { status: 'succeeded', runId: record.runId, callId: 'awaiting-receipt' }
      : { status: outcome }
    state.status = outcome === 'failed' ? 'paused' : 'completed'
    expect(workflowPendingTargets(record)).toMatchObject([{ target: 'index.html' }])
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it.each([
    { reason: 'another version', afterVersion: 'v2' },
    { reason: 'another target', path: path.resolve('poster.html') },
    { reason: 'an unsaved draft', saved: false },
  ])('does not close the target on a write reporting $reason', ({ reason, ...difference }) => {
    const record = pageRecord(), state = propose(record, direct)
    written(record, difference)
    state.status = 'completed'
    expect(workflowPendingTargets(record), reason).toHaveLength(1)
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it('invalidates a source changed between the verified read and publication', () => {
    const record = pageRecord(), state = propose(record, direct)
    record.tools.push(tool('intervening', 'file.patch', { path: pageDraft.path, beforeVersion: 'v1',
      afterVersion: 'v2', status: 'written', saved: true }))
    written(record)
    state.status = 'completed'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    expect(executionExitDecision(record).status).not.toBe('completed')
  })

  it('accepts a passed webpage check only for the published path and version', () => {
    const record = pageRecord(), state = propose(record, direct, required)
    const saved = written(record)
    const frame = { path: saved.path, version: saved.afterVersion }
    const check = { status: 'passed', initial: { kind: 'read', data: frame }, steps: [] }
    succeeded(record, 'play', { check })
    state.status = 'completed'
    expect(executionExitDecision(record).status).toBe('completed')
    frame.version = 'v2'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    frame.version = saved.afterVersion
    frame.path = 'poster.html'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    frame.path = saved.path
    check.status = 'unverified'
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it('binds an opened HTML preview to its clean session version, including a subsequent reread', () => {
    const record: SettledExecutionRun = pageRecord(), state = propose(record, direct, required, reread)
    const saved = written(record)
    const identity = { documentId: 'html', epoch: 'preview', revision: 1 }
    const frame = { path: saved.path, identity }
    succeeded(record, 'play', { check: { status: 'passed', initial: { kind: 'read', data: frame }, steps: [] } })
    succeeded(record, 'reread', { path: saved.path, version: 'document:html:preview:1', dirty: false })
    state.status = 'completed'
    record.currentDocuments = { html: { ...identity, dirty: false } }
    expect(executionExitDecision(record).status).toBe('completed')
    record.currentDocuments.html.revision++
    record.currentDocuments.html.dirty = true
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it('accepts a clean reread of the session opened by a named HTML creation', async () => {
    const { root, input, open } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '<p>报名</p>')
    const definition = graph(...initial.nodes, { ...direct, call: { name: 'file.write',
      input: { mode: 'create', name: 'index.html', content: ref('c1', 'text') } } }, reread)
    const { engine } = open([{ ...revision, definition }])
    const result = await engine.wait((await engine.start({ ...input, workflow: initial })).runId)
    const write = result.tools.find(t => t.callId === result.workflow?.nodes.publish?.callId)
    const read = result.tools.find(t => t.callId === result.workflow?.nodes.reread?.callId)
    expect(write?.result, JSON.stringify(result.tools)).toMatchObject({ kind: 'read',
      data: { afterVersion: expect.stringMatching(/^sha256:/), version: expect.stringMatching(/^document:/) } })
    expect(read?.result).toMatchObject({ kind: 'read', data: { dirty: false,
      version: write?.result?.kind === 'read' && (write.result.data as { version: string }).version } })
    expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  }, 30_000)

  it('requires a successful grep hit on the exact saved version and path', () => {
    const record = pageRecord(), state = propose(record, direct, { ...reread, id: 'publish:check',
      call: { name: 'file.grep', input: { path: 'index.html', query: '报名' } } })
    const saved = written(record)
    const hit = { path: saved.path, version: saved.afterVersion, offset: 0, matchLength: 2 }
    const grep = { path: saved.path, query: '报名', matches: [hit], failedCount: 0, failed: [] }
    succeeded(record, 'publish:check', grep)
    state.status = 'completed'
    expect(executionExitDecision(record).status).toBe('completed')
    hit.version = 'v0'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    hit.version = saved.afterVersion
    hit.path = 'poster.html'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    hit.path = saved.path
    grep.failedCount = 1
    expect(workflowPendingTargets(record)).toHaveLength(1)
    grep.failedCount = 0
    grep.matches = []
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it('verifies an HTML-only preview against its host file binding without using the frame as proof of origin', () => {
    const record: SettledExecutionRun = pageRecord(), state = propose(record, direct, required)
    const saved = written(record)
    const identity = { documentId: 'html', epoch: 'opened', revision: 1 }
    const frame = { source: 'isolated-html-preview', identity }
    succeeded(record, 'play', { check: { status: 'passed', initial: { kind: 'read', data: frame }, steps: [] } })
    state.status = 'completed'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    const live = { ...identity, dirty: false, htmlPath: saved.path, fileVersion: saved.afterVersion }
    record.currentDocuments = { html: live }
    expect(executionExitDecision(record).status).toBe('completed')
    live.fileVersion = 'other'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    live.fileVersion = saved.afterVersion
    live.htmlPath = path.resolve('poster.html')
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it.each(['disk', 'live'])('a one-character reread cannot settle a matching %s version', async binding => {
    const { root, input, open } = await fixture()
    const html = '<p>报名</p>'
    await writeFile(path.join(root, 'candidate.html'), html)
    const definition = graph(...initial.nodes, binding === 'live' ? namedPublish : direct, withInput(reread, { view: 'raw', limit: 1 }))
    const { engine } = open([{ ...revision, definition }])
    const result = await engine.wait((await engine.start({ ...input, workflow: initial })).runId)
    const receipt = (id: string) => result.tools.find(tool => tool.callId === result.workflow?.nodes[id].callId)?.result
    const write = receipt('publish')
    const saved = write?.kind === 'read' && write.data as { version?: string; afterVersion: string }
    if (!saved) throw new Error('missing publication')
    expect(saved.afterVersion).toMatch(/^sha256:/)
    if (binding === 'live') expect(saved.version).toMatch(/^document:/)
    expect(receipt('reread')).toMatchObject({ kind: 'read', data: { text: '<', truncated: true, nextCursor: expect.any(String),
      version: binding === 'live' ? saved.version : saved.afterVersion } })
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe(html)
    expect(result.status).toBe('partial')
  }, 30_000)
})

describe('Required checks and host repairs', () => {
  it.each([reread, required, { ...reread, id: 'publish:check',
    call: { name: 'file.grep', input: { path: 'index.html', query: '报名' } } }])('prevents removing accepted $id', check => {
    const record = pageRecord(), state = propose(record, direct, check)
    written(record)
    expect(() => reviseNodes(record, state.definition.nodes.slice(0, -1))).toThrow(/check|verification/)
  })

  it('prevents downgrading a required view check to diagnostic', () => {
    const record = pageRecord(), state = propose(record, direct, required)
    const changed = structuredClone(state.definition.nodes)
    const play = changed.at(-1)!
    if (play.kind !== 'tool') throw new Error('missing check')
    Object.assign(play.call.input as object, { purpose: 'diagnostic' })
    expect(() => reviseNodes(record, changed)).toThrow(/check|verification/)
  })

  it('keeps the second action and its expectation in an accepted required check', () => {
    const record = pageRecord()
    const first = { action: 'click', target: { label: '报名' }, expect: { text: '姓名' } }
    const check = withInput(required, { steps: [first, { action: 'click', target: { label: '提交' }, expect: { text: '候补' } }] })
    const state = propose(record, direct, check)
    expect(() => reviseNodes(record, [...state.definition.nodes.slice(0, -1), withInput(check, { steps: [first] })])).toThrow(/check/)
  })

  it('keeps an accepted required check behind a pending worker', () => {
    const record = pageRecord()
    const review: WorkflowNode = { id: 'review', kind: 'worker', needs: ['publish'], task: '核对发布页' }
    const state = propose(record, direct, review, { ...required, needs: ['review'] })
    written(record)
    expect(() => reviseNodes(record, state.definition.nodes.slice(0, -2))).toThrow(/check|verification/)
  })

  it('keeps an equivalent path spelling for a pending reread', () => {
    const record = pageRecord(), state = propose(record, direct, reread)
    written(record)
    const updated = reviseNodes(record, [...state.definition.nodes.slice(0, -1), withInput(reread, { path: './index.html' })])
    expect(updated.nodes.reread.status).toBe('pending')
  })

  function repairCheck(record: ExecutionRunRecord, id: string, call: { name: string; input: Record<string, string> }) {
    const state = record.workflow!
    const failed = succeeded(record, id, null)
    failed.result = { kind: 'error', code: 'read-failed', message: '读取失败' }
    state.nodes[id].status = 'failed'
    state.nodes[id].failureKind = 'business'
    state.status = 'paused'
    record.workflow = repairWorkflowChecks(state, { action: 'revise', revision: state.revision, reason: '复读',
      repairs: [{ node: id, call }] }, new Map([[record.runId, record]]))
    return record.workflow.replacements![id]
  }

  function replaceRead(record: ExecutionRunRecord, id: string, file: string) {
    const replacement = repairCheck(record, id, { name: 'file.read', input: { path: file } })
    const output = { ...pageDraft, path: path.resolve(file) }
    succeeded(record, replacement, output)
    record.workflow!.status = 'completed'
    return { replacement, output }
  }

  it('retains the pending replacement of a failed publication check', () => {
    const record = pageRecord()
    const check = { name: 'file.grep', input: { path: 'index.html', query: '报名' } }
    propose(record, direct, { ...reread, id: 'publish:check', call: check })
    written(record)
    const replacement = repairCheck(record, 'publish:check', check)
    const nodes = record.workflow!.definition.nodes
    expect(record.workflow!.nodes[replacement].status).toBe('pending')
    expect(() => reviseNodes(record, nodes.map(node =>
      node.id === replacement ? withInput(node, { query: '名' }) : node))).toThrow(/required check/)
  })

  it('redirects a pending publication to the repaired verification of the corrected draft', () => {
    const record = pageRecord()
    propose(record, correction, verify, publish)
    succeeded(record, 'fix', { path: pageDraft.path, status: 'written', saved: true, beforeVersion: 'v1', afterVersion: 'v2' })
      .call.input = { path: pageDraft.path, expectedVersion: 'v1', oldText: '报名', newText: '报名，满额转候补' }
    const { output } = replaceRead(record, 'verify', 'candidate.html')
    output.version = 'v2'
    output.text = '报名，满额转候补'
    succeeded(record, 'publish', { path: path.resolve('index.html'), saved: true, status: 'written', afterVersion: 'v2' })
      .call.input = { mode: 'create', path: 'index.html', content: output.text }
    expect(executionExitDecision(record).status).toBe('completed')
  })

  it('uses a repaired post-save read and still validates its path and version', () => {
    const record = pageRecord()
    propose(record, direct, reread)
    written(record)
    const { output } = replaceRead(record, 'reread', './index.html')
    expect(executionExitDecision(record).status).toBe('completed')
    output.version = 'v0'
    expect(workflowPendingTargets(record)).toHaveLength(1)
    output.version = 'v1'
    output.path = 'poster.html'
    expect(workflowPendingTargets(record)).toHaveLength(1)
  })

  it('resumes and publishes once after LangGraph follows two host replacements', async () => {
    const { root, input, open } = await fixture()
    await writeFile(path.join(root, 'candidate.html'), '<p>候补</p>')
    const steps: unknown[] = ['missing-B.html', 'candidate.html'].map((path, i) => ({
      action: 'revise', revision: i + 1, reason: '更正读取位置',
      repairs: [{ node: 'c1', call: { name: 'file.read', input: { path, view: 'raw' } } }],
    }))
    const { engine, operations } = open(steps)
    const start = graph(withInput({ ...candidate, needs: [] }, { path: 'missing-A.html' }))
    const first = await engine.wait((await engine.start({ ...input, workflow: start })).runId)
    const state = first.workflow!
    expect(state.status, JSON.stringify(first.tools)).toBe('completed')
    expect(Object.keys(state.replacements!)).toHaveLength(2)
    const id = workflowReplacementTarget(state, 'c1')
    expect(state.nodes[id].status).toBe('succeeded')
    expect(workflowPendingTargets(first)).toMatchObject([{ target: 'index.html', nodeId: id, canContinue: true }])
    const definition = graph(...state.definition.nodes, withInput({ ...direct, needs: [id], continuesFrom: id }, { content: ref(id, 'text') }))
    steps.push({ ...revision, revision: state.revision, definition })
    const result = await engine.wait((await engine.resume(first.runId, { ...input, taskId: randomUUID() })).runId)
    expect(result.workflow?.nodes.publish?.status, JSON.stringify([result.failure, result.tools])).toBe('succeeded')
    expect(operations.mock.calls.filter(([, name]) => name === 'file.write')).toHaveLength(1)
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe('<p>候补</p>')
    expect(result.status).toBe('completed')
  }, 30_000)

  it('retains the redirected required check after repairing a failed candidate read', () => {
    const record = langGraphHostRecord(process.cwd(), [
      withInput({ ...candidate, needs: [] }, { path: 'missing.html' }),
      { id: 'c1:check', kind: 'tool', needs: ['c1'], call: { name: 'file.read', input: { path: ref('c1', 'path') } } },
    ])
    const id = repairCheck(record, 'c1', { name: 'file.read', input: { path: 'candidate.html' } })
    const state = propose(record, poster)
    expect(state.definition.nodes.find(node => node.id === 'c1:check')).toMatchObject({
      needs: [id], call: { input: { path: ref(id, 'path') } },
    })
    expect(() => reviseNodes(record, state.definition.nodes.filter(node => node.id !== 'c1:check')))
      .toThrow(/required check c1:check/)
  })
})

it('blocks continuation and dispatch after editing an HTML candidate read by author handle', async () => {
  const record: SettledExecutionRun = langGraphHostRecord(process.cwd(), [
    { ...candidate, needs: [], call: { name: 'file.read', input: { target: 'handle', view: 'author' } } },
  ])
  succeeded(record, 'c1', { target: 'handle', view: 'author', text: pageDraft.text, version: 'document:D:opened:1' })
  const live = { htmlPath: pageDraft.path, epoch: 'opened', revision: 1, dirty: false }
  record.currentDocuments = { D: live }
  const completed = record.workflow!
  completed.status = 'completed'
  const state = propose(record, direct)
  const canContinue = () => workflowPendingTargets({ ...record, workflow: completed })[0].canContinue
  const call = { name: 'file.write', input: { path: 'index.html', mode: 'create', content: pageDraft.text } }
  const dispatch = () => checkCandidateDispatch(state, direct, call, async () => record)
  expect(canContinue()).toBe(true)
  await expect(dispatch()).resolves.toBeUndefined()
  live.dirty = true
  expect(canContinue()).toBe(false)
  await expect(dispatch()).rejects.toThrow(/stale candidate/)
  live.dirty = false
  live.revision++
  record.continuationDocumentIds = new Map([['D', 'reopened']])
  record.currentDocuments = { reopened: live }
  expect(canContinue()).toBe(false)
  await expect(dispatch()).rejects.toThrow(/stale candidate/)
})

it('allows revision of a clean HTML object read with epoch and revision only in its version', async () => {
  const { root, input, open, requests } = await fixture()
  await writeFile(path.join(root, 'candidate.html'), '<p>报名</p>')
  const workflow = graph(poster, withInput(candidate, { detail: 'object', view: 'raw' }))
  const { engine } = open([{ ...revision, definition: graph(...workflow.nodes, direct) }])
  const result = await engine.wait((await engine.start({ ...input, workflow })).runId)
  const read = context(requests[0]).results.c1.output.data
  expect(read).toMatchObject({ documentId: expect.any(String), version: expect.stringMatching(/^document:/), dirty: false })
  expect(read.epoch).toBeUndefined()
  expect(read.revision).toBeUndefined()
  expect(context(requests[0]).pendingTargets).toMatchObject([{ nodeId: 'c1', canContinue: true }])
  expect(result.workflow).toMatchObject({ revision: 2, nodes: { publish: { status: 'succeeded' } } })
}, 30_000)
