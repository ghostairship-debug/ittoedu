// @vitest-environment node
import { expect, it } from 'vitest'
import { executionExitDecision } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

const page = { documentId: 'page', epoch: 'e' }
const steps = ['展开', '提交'].map(label => ({ action: 'click', target: { label } }))
const tool = (callId: string, name: string, data: unknown, input: unknown = {}): ExecutionToolRecord => ({
  callId, providerCallId: callId, requestId: 'request', call: { name, input }, state: 'returned', result: { kind: 'read', data },
})
function revision(detail?: 'state' | 'final', destination?: string): ExecutionRunRecord {
  const patch = tool('edit', 'file.patch', { path: 'app.js', saved: true, status: 'applied' })
  patch.revisionDelivery = { documentId: page.documentId, path: 'index.html', members: [], destination, check: { detail, steps } }
  const save = tool('save', 'file.save', { ...page, path: 'index.html', status: 'saved', savedRevision: 2, currentRevision: 2, dirty: false })
  return { schemaVersion: 1, runId: 'revision', version: 1, status: 'partial', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'c', taskId: 't', instruction: '保存并实测', documents: [], selection: {} as ExecutionRunRecord['input']['selection'] },
    messages: [], initialMessageCount: 0, requests: [], tools: [patch, save] }
}
function review(host: boolean, detail: 'state' | 'final', imageStep?: number, path = 'index.html') {
  const check = { status: 'passed', observationStep: 1, steps: steps.map(({ target }, index) => ({
    index, target, tool: 'view.click', before: { ...page, revision: 2 },
    result: { kind: 'read', data: { ...(index === imageStep && { image: { resourceId: 'after-click' } }) } },
  })) }
  const receipt = tool(host ? 'edit:revisit' : 'retry', 'view.check', { check }, { path, steps, detail })
  if (host) receipt.origin = 'host'
  return receipt
}

it.each([true, false])('requires the actual last image when explicitly requested (host %s)', host => {
  const record = revision('final')
  record.tools.push(review(host, 'state'))
  expect(executionExitDecision(record).remaining).toContainEqual(expect.objectContaining({ code: 'revision-delivery-pending' }))
  record.tools.push(review(false, 'final', 0))
  expect(executionExitDecision(record).status).toBe('continue')
  record.tools.push(review(false, 'final', 1))
  expect(executionExitDecision(record).status).toBe('completed')
})

it.each([undefined, 'state'] as const)('accepts text-only action facts with detail %s', detail => {
  const record = revision(detail)
  record.tools.push(review(true, detail ?? 'final'))
  expect(executionExitDecision(record).status).toBe('completed')
})

it('does not let a passed review replace a failed or stale export', () => {
  const destination = 'offline.html'
  const record = revision('final', destination)
  const attempt = (status: string, exportedRevision: number) => tool('export-' + status + exportedRevision, 'document.export',
    { ...page, status, path: destination, format: 'html-offline', currentRevision: 2, exportedRevision }, { format: 'html-offline', destination })
  record.tools.push(attempt('generated', 2), attempt('written', 1), review(true, 'final', 1, destination))
  expect(executionExitDecision(record).remaining).toContainEqual(expect.objectContaining({
    code: 'revision-delivery-pending', message: expect.stringContaining('导出 ' + destination),
  }))
  record.tools.push(attempt('written', 2))
  expect(executionExitDecision(record).status).toBe('continue')
  record.tools.push(review(false, 'final', 1, destination))
  expect(executionExitDecision(record).status).toBe('completed')
})
