import { describe, expect, it } from 'vitest'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { WorkflowNodeState } from '../../src/shared/workbench/workflow'
import { settleWorkflowTool } from '../../src/main/workbench/execution/workflowExecution'

const identity = { callId: 'original-call', runId: 'original-run', jobId: 'delegate-original',
  resultCallId: 'original-wait', resultRunId: 'original-run', startedAt: 1 }
const node = (): WorkflowNodeState => ({ status: 'running', ...identity })
const receipt = (name: string, data: unknown): ExecutionToolRecord => ({
  origin: 'host', callId: 'original-wait', providerCallId: 'original-wait', requestId: 'workflow:1',
  call: { name, input: { job: 'delegate-original' } }, state: 'returned', result: { kind: 'read', data },
})
const job = (failure?: unknown, status = 'failed') => ({ job: 'delegate-original', jobId: 'delegate-original',
  status, terminal: true, stopped: false,
  reason: 'unknown permission invalid: diagnostic prose must not decide the class', ...(failure ? { failure } : {}) })

describe('workflow settlement from original delegation failure facts', () => {
  it.each([
    { phase: 'preparation', code: 'ENOENT', kind: 'protocol' },
    { phase: 'preparation', code: 'delegation-preparation-failed', kind: 'protocol' },
    { phase: 'preparation', code: 'file-not-authorized', kind: 'permission' },
    { phase: 'preparation', code: 'job-not-authorized', kind: 'permission' },
    { phase: 'preparation', code: 'EACCES', kind: 'permission' },
    { phase: 'execution', code: 'EPERM', kind: 'permission' },
    { phase: 'execution', code: 'delegation-execution-failed', kind: 'business' },
    { phase: 'execution', code: 'artifact-missing', kind: 'business' },
    { phase: 'preparation', code: 'resume-execution-unknown', kind: 'unknown' },
  ])('uses $phase/$code for both wait and recovered direct receipts', ({ phase, code, kind }) => {
    const snapshot = job({ phase, code })
    for (const tool of [
      receipt('job.wait', { kind: 'delegation', job: snapshot.job, status: snapshot.status, terminal: true, snapshot }),
      receipt('delegate.agent', snapshot),
    ]) {
      const state = node()
      settleWorkflowTool(state, tool, 5)
      expect(state).toMatchObject({ ...identity, status: 'failed', finishedAt: 5, failureKind: kind })
      expect(state.output).toBeUndefined()
      expect(state.attempt).toBeUndefined()
    }
  })
  it('keeps unknown owner outcomes unknown even with a preparation failure', () => {
    const snapshot = job({ phase: 'preparation', code: 'ENOENT' }, 'unknown'), state = node()
    settleWorkflowTool(state, receipt('job.wait', { kind: 'delegation', status: 'unknown', terminal: true, snapshot }), 5)
    expect(state).toMatchObject({ ...identity, status: 'failed', failureKind: 'unknown' })
  })
  it('does not adopt failure metadata from another job owner or infer a phase for historical receipts', () => {
    for (const [kind, snapshot] of [
      ['delegation', job()], ['compute', job({ phase: 'preparation', code: 'file-not-authorized' })],
    ] as const) {
      const state = node()
      settleWorkflowTool(state, receipt('job.wait', { kind, status: 'failed', terminal: true, snapshot }), 5)
      expect(state).toMatchObject({ ...identity, status: 'failed', failureKind: 'business' })
    }
  })
  it('retains existing direct tool-code classification and does not turn stopped work into pending work', () => {
    const state = node(), tool = receipt('file.read', {})
    tool.result = { kind: 'error', code: 'invalid-input', message: 'unknown permission diagnostic' }
    settleWorkflowTool(state, tool, 5)
    expect(state).toMatchObject({ ...identity, status: 'failed', failureKind: 'protocol' })
    const stopped = node()
    settleWorkflowTool(stopped, receipt('job.wait', { kind: 'delegation', status: 'cancelled', terminal: true,
      snapshot: { ...job(undefined, 'cancelled'), stopped: true } }), 5)
    expect(stopped).toMatchObject({ ...identity, status: 'failed', failureKind: 'business' })
    expect(stopped.attempt).toBeUndefined()
  })
})
