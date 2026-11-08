// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { executionAuditWarnings, executionCompletionIssues, executionExitDecision, runningExecutionJobs } from '../../src/main/workbench/execution/executionOutcome'
import { projectModelJobSnapshot } from '../../src/core/tools/modelToolResult'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
const tool = (name: string, data: unknown, index: number): ExecutionToolRecord => ({ callId: 'call-'+index, providerCallId: 'provider-'+index,
  requestId: 'request', call: { name, input: name === 'delegate.agent' ? { delivery: 'document', target: { path: 'pages/04.html' } } : {} },
  state: 'returned', result: { kind: 'read', data } })
const run = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({ schemaVersion: 1, runId: 'native-page', version: 1,
  status: 'partial', createdAt: 1, updatedAt: 1, input: { conversationId: 'c', taskId: 't', instruction: '制作指定页面',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] }, messages: [], initialMessageCount: 0, requests: [], tools })
const delivery = { documentId: 'lesson', epoch: 'epoch', revision: 3, target: { kind: 'course-surface', surfaceId: 'page4' },
  status: 'committed', commits: [{ operationId: 'actual-child-operation', revision: 3, status: 'applied' }] }
const ready = { job: 'child-job', status: 'ready', terminal: true, documentDelivery: delivery, artifacts: [] }
const jobView = (documentDelivery = delivery) => ({ kind: 'delegation', jobId: 'child-job', status: 'ready', terminal: true,
  snapshot: { jobId: 'child-job', status: 'ready', terminal: true, documentDelivery, artifacts: [] } })
describe('native formal page outcome uses actual job-owner receipts', () => {
  it.each(['job.wait', 'job.status'])('settles a directly committed child page from the actual nested %s owner receipt', name => {
    const record = run(tool('delegate.agent', { job: 'child-job', status: 'preparing' }, 0), tool(name, jobView(), 1))
    const original = structuredClone(record)
    expect(executionCompletionIssues(record)).toEqual([])
    expect(runningExecutionJobs(record)).toEqual([])
    expect(executionExitDecision(record).status).toBe('completed')
    expect(executionAuditWarnings(record)).toEqual([])
    expect(projectModelJobSnapshot(ready)).toMatchObject({ documentDelivery: delivery })
    expect(record).toEqual(original)
  })
  it.each(['delegate.agent', 'delegate.resume'])('settles the same job from a flat %s reply without inventing a HostJobView', name => {
    for (const record of [run(tool('delegate.agent', { job: 'child-job', status: 'preparing' }, 0), tool(name, ready, 1)), run(tool(name, ready, 0))]) {
      expect(executionCompletionIssues(record)).toEqual([])
      expect(executionExitDecision(record).status).toBe('completed')
      expect(executionAuditWarnings(record)).toEqual([])
    }
  })
  it('does not settle from another job or an author-data read pretending to be the job owner', () => {
    for (const receipt of [
      tool('job.wait', { ...jobView(), jobId: 'other' }, 1),
      tool('job.status', { ...jobView(), jobId: 'other' }, 1),
      tool('delegate.agent', { ...ready, job: 'other' }, 1),
      tool('delegate.resume', { ...ready, job: 'other' }, 1),
      tool('job.status', { ...jobView(), kind: 'image' }, 1),
      tool('delegate.agent', { ...ready, kind: 'image' }, 1),
      tool('project.read', ready, 1), tool('project.read', jobView(), 1),
    ]) {
      expect(executionCompletionIssues(run(tool('delegate.agent', { job: 'child-job', status: 'preparing' }, 0), receipt)))
        .toEqual(expect.arrayContaining([expect.objectContaining({ job: 'child-job' })]))
    }
  })
  it('keeps no-change factual instead of manufacturing a write or forcing a file artifact', () => {
    const data = jobView({ ...delivery, status: 'no-change', commits: [] })
    expect(executionCompletionIssues(run(tool('delegate.agent', { job: 'child-job', status: 'preparing' }, 0), tool('job.status', data, 1)))).toEqual([])
    expect((projectModelJobSnapshot(data.snapshot) as typeof data.snapshot).documentDelivery.commits).toEqual([])
  })
})
