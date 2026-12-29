// @vitest-environment node
import { expect, it } from 'vitest'
import { executionExitDecision } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'

const observed = (callId: string, revision: number, failed: boolean): ExecutionToolRecord => ({
  callId, providerCallId: callId, requestId: 'request', call: { name: 'view.observe', input: {} }, state: 'returned',
  result: { kind: 'read', data: {
    source: 'isolated-published', identity: { documentId: 'course', epoch: 'epoch', revision, locationId: 'page' },
    image: { resourceId: callId, mimeType: 'image/png', width: 1, height: 1, byteLength: 1 },
    coverage: { width: 1, height: 1 }, structure: [], diagnostics: [],
    runtimeDiagnostics: failed ? [{ runScopeId: 'view', instanceId: 'quiz', inputId: 2, appliedInputId: 1,
      generation: 1, status: 'failed', issues: [{ phase: 'update', impact: 'instance', inputId: 2, message: 'invalid options' }] }] : [],
  } satisfies ObservationResult },
})
const run = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({ schemaVersion: 1, runId: 'run', version: 1,
  status: 'running', createdAt: 1, updatedAt: 1, input: { conversationId: 'conversation', taskId: 'task', instruction: '完成当前页面',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] }, messages: [], initialMessageCount: 0, requests: [], tools })

it.each([true, false])('requires the same actual viewport, identity and a current revision for recovery (image=%s)', image => {
  const desktop = { width: 1280, height: 800 }, phone = { width: 390, height: 844 }
  const capture = (id: string, revision: number, viewport = desktop, epoch = 'epoch', stateId = 'intro'): ExecutionToolRecord => ({
    ...observed(id, revision, false),
    ...(id === 'failed' ? { observationFailure: { message: '脚本异常' } } : {}),
    result: { kind: 'read', data: { identity: { documentId: 'html', epoch, revision, locationId: 'page', stateId },
      readyState: 'complete', errors: id === 'failed' ? [{ level: 'error' }] : [],
      ...(image ? { image: { resourceId: id }, coverage: { viewport } } : { viewport }) } },
  })
  const record = run(capture('failed', 3))
  for (const attempt of [capture('mobile', 3, phone), capture('late', 2), capture('reopened', 4, desktop, 'other'),
    capture('other-state', 4, desktop, 'epoch', 'outro')]) {
    record.tools.push(attempt)
    expect(executionExitDecision(record)).toMatchObject({ status: 'continue',
      remaining: [{ status: 'unverified', callId: 'failed' }] })
  }
  record.tools.push(capture('fixed', 4))
  expect(executionExitDecision(record)).toMatchObject({ status: 'completed', remaining: [] })
})

it('keeps a newer author revision failure when an older healthy observation returns later', () => {
  const result = executionExitDecision(run(observed('new-failed', 3, true), observed('late-old-healthy', 2, false)))
  expect(result.remaining).toEqual([expect.objectContaining({ name: '组件运行', receiptCallId: 'new-failed',
    message: expect.stringContaining('文档版本 3') })])
})

it('does not revive an obsolete author revision failure after the newer revision was observed healthy', () => {
  const result = executionExitDecision(run(observed('new-healthy', 3, false), observed('late-old-failed', 2, true)))
  expect(result.remaining).toEqual([])
})

it('allows a real later observation of the same author revision to confirm runtime recovery', () => {
  const result = executionExitDecision(run(observed('failed', 3, true), observed('recovered', 3, false)))
  expect(result.remaining).toEqual([])
})

const diagnostic = (tool: ExecutionToolRecord): ExecutionToolRecord => ({ ...tool,
  call: { ...tool.call, input: { purpose: 'diagnostic' } } })

it.each([3, 4])('keeps required runtime failure responsibility when a diagnostic observation still fails at revision %s', revision => {
  const result = executionExitDecision(run(observed('required-failed', 3, true), diagnostic(observed('diagnostic-failed', revision, true))))
  expect(result.remaining).toEqual([expect.objectContaining({ name: '组件运行', receiptCallId: 'diagnostic-failed' })])
  expect(result.warnings).toEqual([])
})

it('releases required responsibility after observed health without upgrading a subsequent optional failure', () => {
  const result = executionExitDecision(run(observed('required-failed', 3, true),
    diagnostic(observed('diagnostic-recovered', 4, false)), diagnostic(observed('optional-failed', 5, true))))
  expect(result.remaining).toEqual([])
  expect(result.warnings).toEqual([expect.objectContaining({ name: '组件运行', receiptCallId: 'optional-failed' })])
})

it('keeps a local runtime warning out of the direct delivery requirements', () => {
  const warning = observed('local-warning', 3, true)
  const data = (warning.result as { data: ObservationResult }).data
  data.runtimeDiagnostics![0]!.status = 'partial'
  data.runtimeDiagnostics![0]!.issues[0]!.impact = 'local'
  expect(executionExitDecision(run(warning))).toMatchObject({ status: 'completed', remaining: [],
    warnings: [expect.objectContaining({ receiptCallId: 'local-warning' })] })
})

it('reuses a required action recheck only for the same authored result and viewport', () => {
  const checked = (id: string, status: 'matched' | 'mismatch', width: number, purpose = 'required'): ExecutionToolRecord => ({
    ...observed(id, 3, false), call: { name: 'view.check', input: { purpose,
      steps: [{ action: 'click', target: { label: '继续' }, expect: { label: '第二幕' } }] } },
    result: { kind: 'read', data: { check: { steps: [{ index: 0, tool: 'view.click',
      before: { documentId: 'course', epoch: 'epoch', locationId: 'page', revision: 3 },
      viewport: { width, height: 600 }, target: { label: '继续', role: 'button' },
      expectation: { status }, result: { kind: 'read', data: { actionReceipt: {
        dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified',
      } } },
    }] } } },
  })
  const required = checked('required', 'mismatch', 400)
  const unrelated = checked('wide-pass', 'matched', 1200)
  expect(executionExitDecision(run(required, unrelated)).remaining).toMatchObject([{ code: 'preview-expectation-unmet', receiptCallId: 'required' }])
  expect(executionExitDecision(run(required, unrelated, checked('narrow-pass', 'matched', 400))).remaining).toEqual([])
  expect(executionExitDecision(run(checked('probe', 'mismatch', 400, 'diagnostic'))).remaining).toEqual([])
})
