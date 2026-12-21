// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { compileWorkflowPlan, workflowTaskIdentity } from '../../src/core/tools/WorkflowIntent'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ToolResult } from '../../src/shared/workbench/tools'

// These tests settle only the named job's unread-artifact condition. They never
// turn adoption into a quality/save guarantee or assert that the run is done.
const job = 'delegate-content-one', foreignJob = 'delegate-content-other', artifactName = 'cards/first panel.html'
const source = delegationArtifactSource(job, artifactName), foreignSource = delegationArtifactSource(foreignJob, artifactName)
const read = (data: unknown): ToolResult => ({ kind: 'read', data })
const tool = (name: string, input: unknown, result: ToolResult, index: number): ExecutionToolRecord => ({
  callId: 'call-' + index, providerCallId: 'provider-' + index, requestId: 'request-' + index,
  call: { name, input }, state: 'returned', result, receiptTime: index + 1,
})
const run = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({
  schemaVersion: 1, runId: 'parent-run', version: 1, status: 'running', createdAt: 1, updatedAt: 9,
  input: { conversationId: 'conversation', taskId: 'task', instruction: '采用子任务局部内容并继续编辑',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] },
  messages: [], initialMessageCount: 0, requests: [], tools,
})
const view = (owner: string, snapshot: Record<string, unknown>, index = 1) => tool('file.read', { source: 'jobs', job: owner, waitMs: 5000 },
  read({ kind: 'delegation', jobId: owner, status: 'ready', terminal: true,
    snapshot: { jobId: owner, status: 'ready', terminal: true, ...snapshot } }), index)
function pending() {
  return run(tool('delegate.agent', { goal: '制作一个局部内容', outputs: [artifactName] }, read({ job, status: 'running' }), 0),
    view(job, { artifacts: [{ name: artifactName, source }] }))
}
const evidenceDirectory = process.env.GUOLING_DELEGATION_SETTLEMENT_EVIDENCE_DIR?.trim()
if (evidenceDirectory) mkdirSync(resolve(evidenceDirectory), { recursive: true })
function audit(filename: string) {
  const cases: unknown[] = []
  return (label: string, record: ExecutionRunRecord, shouldRemain: boolean) => {
    const issues = executionCompletionIssues(record)
    const matching = issues.filter(issue => issue.kind === 'delegation' && issue.job === job)
    if (evidenceDirectory) {
      cases.push({ label, expectedJobConditionRemains: shouldRemain, input: record, jobIssues: matching, allIssues: issues })
      writeFileSync(join(evidenceDirectory, filename + '.json'), JSON.stringify({ phase: process.env.GUOLING_DELEGATION_SETTLEMENT_PHASE ?? 'unspecified',
        job, source, scope: 'Only this job condition is asserted. Other completion and quality issues remain independent.', cases }, null, 2) + '\n', 'utf8')
    }
    expect.soft(matching, label).toHaveLength(shouldRemain ? 1 : 0)
  }
}

it('credits an explicit document delivery only when the job owner confirms a commit or no change', () => {
  const check = audit('direct-adoption')
  check('ready alone still needs artifact consumption', pending(), true)
  const launch = tool('delegate.agent', { goal: '修改指定页面', delivery: 'document', target: { path: 'cards/index.html' } },
    read({ job, status: 'running' }), 0)
  for (const status of ['committed', 'no-change', 'failed', 'unknown']) {
    const documentDelivery = { documentId: 'lesson', epoch: 'epoch', status, revision: 1,
      commits: status === 'committed' ? [{ operationId: 'adopt', revision: 1, status: 'applied' }] : [] }
    check(status, run(launch, view(job, { documentDelivery })), !['committed', 'no-change'].includes(status))
    check('foreign ' + status, run(launch, view(foreignJob, { documentDelivery })), true)
  }
})

it('settles only an actual same-job file.save written receipt, including archived receipts', () => {
  const check = audit('artifact-save')
  for (const name of ['file.save', 'artifact.save']) {
    const saved = (owner: string, status: string) => run(...pending().tools, tool(name,
      { source: delegationArtifactSource(owner, artifactName), destination: 'candidate.html' },
      read({ status, sourceKind: 'delegation', sourceId: owner + '@' + artifactName, path: 'C:/fixture/candidate.html', version: 'owner-version' }), 2))
    check(name + ' same job written', saved(job, 'written'), false)
    check(name + ' foreign job written', saved(foreignJob, 'written'), true)
    for (const status of ['rejected', 'unknown']) check(name + ' ' + status, saved(job, status), true)
  }
})

it('keeps the condition when the URI is merely authored content, metadata or a path', () => {
  const check = audit('unadopted-sources')
  for (const [field, value] of Object.entries({ content: '<p>' + source + '</p>', path: source, metadata: { note: source } })) {
    check(field, run(...pending().tools, tool('file.write', { mode: 'create', path: 'copy.html', content: '内容', [field]: value },
      read({ saved: true, path: 'copy.html', note: source }), 2)), true)
  }
})

// The program graph consumes the worker's named file when physically creating the GLX.
// A sibling with the same entry name has an independent source, target and receipt.
function programs() {
  const record = run()
  const task = (name: string) => ({ name, task: '制作页面', output: { path: artifactName, program: { create: name + '.glx', save: true as const } } })
  const state = record.workflow = createWorkflow(compileWorkflowPlan({ tasks: [task('甲'), task('乙')] }))
  const create = (name: string, owner: string, artifact: string, offset: number) => {
    const id = workflowTaskIdentity(name), creationId = id + ':create-program'
    const start = tool('delegate.agent', { goal: '制作' + name, outputs: [artifactName] }, read({ job: owner, status: 'running' }), offset)
    const ready = view(owner, { artifacts: [{ name: artifactName, source: artifact }] }, offset + 1)
    start.origin = ready.origin = 'host'
    record.tools.push(start, ready)
    state.nodes[id] = { status: 'succeeded', jobId: owner, callId: start.callId, resultCallId: ready.callId, runId: record.runId }
    const creation = tool('file.write', { mode: 'create', kind: 'glx-v2', destination: name + '.glx', manuscript: { from: artifact } },
      read({ documentId: name, kind: 'glx-v2', operation: { status: 'success' }, operationId: 'adopt-' + name,
        operations: [{ op: 'page.update', pageId: 'start', patch: { title: name } }] }), offset + 2)
    creation.origin = 'host'
    creation.hostCreatedCourse = { projectId: name, fileVersion: 'initial', savedRevision: 0 }
    record.tools.push(creation)
    state.nodes[creationId] = { status: 'succeeded', runId: record.runId, callId: creation.callId }
    return { creation, sealed: ready }
  }
  const { creation, sealed } = create('甲', job, source, 0)
  create('乙', foreignJob, foreignSource, 3)
  return { record, sealed, creation, state }
}

it('requires the matching GLX creation and binding instead of a successful sibling', () => {
  const check = audit('operations')
  check('physical adoption', programs().record, false)
  for (const status of ['failed', 'pending'] as const) {
    const { record, state } = programs()
    state.nodes[workflowTaskIdentity('甲') + ':create-program'].status = status
    check('own creation ' + status, record, true)
  }
  const { record, creation } = programs()
  delete creation.hostCreatedCourse
  check('no physical binding', record, true)
  for (const status of ['failed', 'unknown']) {
    const unconfirmed = programs()
    unconfirmed.creation.result = read({ kind: 'glx-v2', operation: { status } })
    check('creation receipt ' + status, unconfirmed.record, true)
  }
  const ordinary = programs()
  delete ordinary.creation.origin
  check('ordinary writer', ordinary.record, true)
})

it('requires the exact sealed entry of the selected worker, independent of artifact order', () => {
  const check = audit('pages')
  const other = { name: 'other.html', source: delegationArtifactSource(job, 'other.html') }
  const own = { name: artifactName, source }
  const input = (artifacts: typeof own[], candidateComplete = true) => {
    const { record, sealed } = programs()
    sealed.result = view(job, { candidateComplete, artifacts }).result
    return record
  }
  check('named entry second', input([other, own]), false)
  check('missing entry', input([other]), true)
  check('no entries', input([]), true)
  check('incomplete group', input([own], false), true)
  check('foreign same-name entry', input([{ ...own, source: foreignSource }]), true)
  check('ambiguous entry', input([own, own]), true)
})

it('requires verified readback from the same job for file.read and historical delegate.read', () => {
  const check = audit('verified-read')
  for (const name of ['file.read', 'delegate.read']) {
    const readArtifact = (owner: string, verifiedBytes: boolean) => run(...pending().tools, tool(name,
      name === 'file.read' ? { source: 'artifact', sourceId: delegationArtifactSource(owner, artifactName) } : { job: owner, name: artifactName },
      read({ status: 'read', job: owner, name: artifactName, verifiedBytes }), 2))
    check(name + ' foreign verified read', readArtifact(foreignJob, true), true)
    check(name + ' own unverified read', readArtifact(job, false), true)
    check(name + ' own verified read', readArtifact(job, true), false)
  }
})
