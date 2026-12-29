// @vitest-environment node
import { expect, it, vi } from 'vitest'
import type { HostToolCoordinator } from '../../src/core/tools/HostToolServices'
import { ordinaryJobCall, readJobArtifactPage } from '../../src/core/tools/ordinaryJobs'
import * as toolResults from '../../src/core/tools/modelToolResult'
import { committedFact, modelToolResult, savedFilePath, serviceToolOutcome } from '../../src/core/tools/modelToolResult'
import { executionCompletionIssues, executionExitDecision, runningExecutionJobs, trustedRunDocumentIds } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

const record = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({
  schemaVersion: 1, runId: 'parent', version: 1, status: 'running', createdAt: 1, updatedAt: 1,
  input: { conversationId: 'conversation', taskId: 'task', instruction: '生成并另存',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] },
  messages: [], initialMessageCount: 0, requests: [], tools,
})
const tool = (name: string, input: unknown, data: unknown): ExecutionToolRecord => ({
  callId: name, providerCallId: name, requestId: 'request', call: { name, input }, state: 'returned', result: { kind: 'read', data },
})

const poll = (jobId: string, status: string, callId: string, kind = 'delegation', detail?: 'diagnostic') => ({
  ...tool('file.read', { source: 'jobs', job: jobId }, { kind, jobId, status, terminal: status !== 'running', detail,
    snapshot: { jobId, status } }), callId,
})

it('retires a temporary unknown only from the same owner terminal view, leaving independent effects intact', () => {
  const unknown = poll('delegate-one', 'unknown', 'uncertain')
  const cancelled = poll('delegate-one', 'cancelled', 'confirmed')
  const run = record(unknown, poll('delegate-two', 'cancelled', 'foreign'),
    poll('delegate-one', 'cancelled', 'different-kind', 'compute'),
    poll('delegate-one', 'cancelled', 'diagnostic', 'delegation', 'diagnostic'))
  expect(executionExitDecision(run)).toMatchObject({ status: 'continue', remaining: [{ status: 'unknown' }] })
  const cancel = tool('local.run', { job: 'delegate-one', cancel: true },
    { kind: 'delegation', jobId: 'delegate-one', status: 'unknown', terminal: true, snapshot: { stopped: true } })
  expect(executionCompletionIssues(record(cancel, poll('delegate-one', 'running', 'still-running'))))
    .toContainEqual(expect.objectContaining({ status: 'unknown' }))
  expect(executionCompletionIssues(record(cancel, cancelled))).toEqual([])
  run.tools.push(cancelled)
  expect(executionExitDecision(run)).toMatchObject({ status: 'completed', remaining: [] })
  expect(unknown.result).toMatchObject({ data: { status: 'unknown' } })
  const independent = tool('delegate.agent', { goal: 'new task' }, { job: 'delegate-one', status: 'unknown' })
  expect(executionCompletionIssues(record(independent, unknown, cancelled))).toContainEqual(
    expect.objectContaining({ callId: independent.callId, status: 'unknown' }))
})

it('settles interleaved polling by job and preserves the ready producer until its own artifact is read', () => {
  const first = 'delegate-one', second = 'delegate-two'
  const start = tool('delegate.agent', { goal: 'make' }, { job: first, status: 'running' })
  const run = record(start, poll(second, 'running', 'other'), poll(first, 'running', 'wait'), poll(first, 'unknown', 'temp'),
    poll(second, 'unknown', 'uncertain'), poll(first, 'ready', 'ready'), poll(second, 'cancelled', 'cancelled'))
  expect(executionCompletionIssues(run).filter(issue => issue.job)).toEqual([
    expect.objectContaining({ job: first, callId: start.callId, receiptCallId: 'ready', status: 'unverified' }),
  ])
  expect(runningExecutionJobs(run)).toEqual([])
  run.tools.push(tool('file.read', { source: 'artifact' }, { job: first, status: 'read', verifiedBytes: true }))
  expect(executionCompletionIssues(run)).toEqual([])
})

it('scans repeated job views linearly during settlement', () => {
  const views = vi.spyOn(toolResults, 'jobViewReceipt')
  const measure = (count: number) => {
    const run = record(tool('delegate.agent', { goal: 'make' }, { job: 'delegate-one', status: 'running' }),
      ...Array.from({ length: count }, (_, i) => poll('delegate-one', 'running', String(i))))
    views.mockClear()
    expect(executionExitDecision(run).remaining.filter(issue => issue.job)).toMatchObject([
      { callId: 'delegate.agent', receiptCallId: String(count - 1), status: 'pending' },
    ])
    return views.mock.calls.length
  }
  try {
    const small = measure(100)
    expect(small).toBeGreaterThan(0)
    expect(measure(200)).toBeLessThanOrEqual(2 * small)
  } finally { views.mockRestore() }
})

it('recognizes the host draft and project receipts but never counts an ordinary author read as a commit', () => {
  const receipt = { documentId: 'draft', operationId: 'write', beforeRevision: 0, revision: 1,
    status: 'applied', persistence: 'recoverable' }
  const draft = tool('file.write', { mode: 'create', content: '初稿' }, { documentResult: receipt, saved: false })
  const mutation = { ...receipt, appliedChanges: { affectedTargets: [], changes: [{ path: ['source'], exists: true, value: '初稿' }] } }
  const projected = modelToolResult('file.write', { kind: 'read', data: { documentResult: mutation, saved: false } })
  expect(projected).toEqual({ kind: 'read', data: { saved: false, documentResult: receipt } })
  expect(JSON.stringify(projected)).not.toContain('初稿')
  expect(mutation.appliedChanges.changes[0].value).toBe('初稿')
  const project = { ...receipt, documentId: 'project', operationId: 'patch', projectSource: { path: 'index.html', version: 'v2' } }
  const patch = tool('file.patch', { source: 'project', path: 'index.html' }, { documentResult: project, saved: false })
  const read = tool('file.read', { path: 'task.glx' }, { kind: 'glx-v2', path: 'task.glx', documentId: 'opened' })
  const opened = tool('file.read', { path: 'notes.md', detail: 'object' }, { kind: 'markdown', path: 'notes.md', documentId: 'notes' })
  const text = tool('file.read', { path: 'plain.txt' }, { kind: 'text', path: 'plain.txt', documentId: 'plain' })
  expect(trustedRunDocumentIds(record(draft, patch, read, opened, text))).toEqual(['draft', 'project', 'opened', 'notes'])
  expect(committedFact('file.write', draft.result)).toEqual(receipt)
  expect(committedFact('file.patch', patch.result)).toEqual(project)
  expect(modelToolResult('file.patch', patch.result!)).toEqual(patch.result)
  expect(committedFact('file.patch', { kind: 'read', data: { documentResult: { documentId: 'project', operationId: 'patch',
    status: 'conflict', code: 'stale-revision', message: '原件已有新修改', applied: false } } })).toBeNull()
  expect(committedFact('file.read', draft.result)).toBeNull()
  expect(committedFact('file.read', patch.result)).toBeNull()
})

it('separates a generated image from its original application conflict and ignores diagnostic reads', () => {
  const job = 'image-one'
  const start = tool('image.generate', { prompt: 'fixture' }, { job, status: 'running' })
  const receipt = { documentId: 'draft', operationId: 'insert-image', beforeRevision: 4, revision: 5,
    status: 'applied', persistence: 'recoverable' }
  const generation = { job, status: 'ready' }
  const read = (application: unknown, detail?: 'diagnostic') => tool('file.read', { source: 'jobs', job, detail },
    { kind: 'image', jobId: job, terminal: true, status: 'ready', detail,
      snapshot: { generation, application, save: { status: 'not_requested' } } })
  const conflict = read({ status: 'not_applied', reason: '目标已手动修改' })
  expect(committedFact('file.read', conflict.result)).toBeNull()
  expect(executionCompletionIssues(record(start, conflict))).toContainEqual(expect.objectContaining({
    job, status: 'failed', message: '目标已手动修改' }))
  expect(modelToolResult('file.read', conflict.result!)).toMatchObject({
    data: { snapshot: { generation, application: { status: 'not_applied' }, save: { status: 'not_requested' } } } })
  const applied = { status: 'applied', receipt: { ...receipt, privateData: 'hidden' } }
  const diagnostic = read(applied, 'diagnostic')
  expect(committedFact('file.read', diagnostic.result)).toBeNull()
  expect(runningExecutionJobs(record(start, diagnostic))).toMatchObject([{ job }])
  const completed = read(applied)
  expect(committedFact('file.read', completed.result)).toMatchObject(receipt)
  expect(JSON.stringify(modelToolResult('file.read', completed.result!))).not.toContain('hidden')
  expect(executionCompletionIssues(record(start, completed))).toEqual([])
})

it('settles a local job with its own verified candidate or delivery, separately from document saves', () => {
  const job = 'delegate-one'
  const source = job + '@report.md'
  const start = tool('local.run', { command: 'fixture', outputs: ['report.md'] }, { job, status: 'running' })
  const view = { kind: 'delegation', jobId: job, status: 'ready', terminal: true, snapshot: { executionKind: 'local', exitCode: 0 } }
  const ready = tool('file.read', { source: 'jobs', job }, view)
  const other = tool('file.read', { source: 'artifact', sourceId: 'delegate-other@report.md' },
    { job: 'delegate-other', status: 'read', verifiedBytes: true })
  expect(runningExecutionJobs(record(start))).toMatchObject([{ job, kind: 'delegation' }])
  expect(runningExecutionJobs(record(start, ready))).toEqual([])
  expect(executionCompletionIssues(record(start, ready, other))).toContainEqual(expect.objectContaining({ job, status: 'unverified' }))
  const result = readJobArtifactPage({ job, name: 'report.md' }, {
    artifact: { name: 'report.md', digest: 'v1', byteLength: 3 }, bytes: new TextEncoder().encode('稿') })
  const read = { ...tool('file.read', { source: 'artifact', sourceId: source }, {}), result }
  expect(executionCompletionIssues(record(start, ready, read))).toEqual([])
  const receipt = { sourceKind: 'delegation', sourceId: source, path: 'result.md', version: 'v1', status: 'written' }
  const save = tool('file.save', { source, destination: receipt.path }, receipt)
  expect(executionCompletionIssues(record(start, save))).toEqual([])
  expect(savedFilePath(save)).toBe(receipt.path)
  expect(savedFilePath(tool('file.save', { source }, { ...receipt, purpose: 'assembly' }))).toBeUndefined()
  const unknown = tool('file.save', { source, destination: receipt.path }, { ...receipt, status: 'unknown' })
  expect(executionCompletionIssues(record(start, unknown))).toContainEqual(expect.objectContaining({ name: 'file.save', status: 'unknown' }))
})

it('reads the same bounded output, excludes private request details and keeps explicit diagnostics distinct', () => {
  const data = { kind: 'compute', jobId: 'compute-one', terminal: true, status: 'ready', snapshot: { exitCode: 0, usage: { tokens: 1 } },
    output: { complete: false, source: { tool: 'file.read', input: { source: 'jobs', job: 'compute-one', after: 32 } } } }
  expect(modelToolResult('file.read', { kind: 'read', data })).toEqual({ kind: 'read', data: { ...data, snapshot: { exitCode: 0 } } })
  const diagnostic = { kind: 'read' as const, data: { ...data, detail: 'diagnostic', status: 'unknown' } }
  expect(modelToolResult('file.read', diagnostic)).toEqual(diagnostic)
  expect(serviceToolOutcome('file.read', diagnostic)).toBeNull()
  expect(serviceToolOutcome('file.read', { kind: 'read', data: { ...data, status: 'unknown' } })?.status).toBe('unknown')
  expect(serviceToolOutcome('file.read', { kind: 'read', data: { status: 'unknown', text: 'author' } })).toBeNull()
})

it('directs stop to the existing owner without preparing a second local command or stopping a child task', async () => {
  const job = 'delegate-one'
  const host = { runLocalTool: vi.fn(), jobCancel: vi.fn().mockResolvedValue({ kind: 'read', data: { status: 'cancelled' } }),
    jobStatus: vi.fn().mockResolvedValueOnce({ kind: 'read', data: { snapshot: { executionKind: 'native' } } })
      .mockResolvedValue({ kind: 'read', data: { snapshot: { executionKind: 'local' } } }) }
  const call = (input: unknown) => ordinaryJobCall(host as unknown as HostToolCoordinator, 'parent', 'stop', 'request', { name: 'local.run', input })
  await expect(call({ job, cancel: true, command: 'unexpected' })).rejects.toThrow()
  await expect(call({ job, cancel: true })).rejects.toThrow('本机命令')
  expect(host.jobCancel).not.toHaveBeenCalled()
  expect(await call({ job, cancel: true })).toMatchObject({ kind: 'read', data: { status: 'cancelled' } })
  expect(host.jobCancel).toHaveBeenCalledWith('parent', { kind: 'delegation', jobId: job })
  expect(host.runLocalTool).not.toHaveBeenCalled()
})
