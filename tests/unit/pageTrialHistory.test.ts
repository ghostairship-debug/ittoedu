// @vitest-environment node
import { expect, it } from 'vitest'
import { executeViewCheck } from '../../src/core/tools/ViewActionTools'
import { previousPageTrial } from '../../src/main/workbench/execution/pageDelivery'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

const history = (...tools: ExecutionToolRecord[]) => ({
  runId: 'trial', input: { workspaceRoot: process.cwd() }, tools,
} as ExecutionRunRecord)

async function trial(page: string, label: string, outcome: 'shown' | 'applied' | 'unknown' | 'missing', current = false): Promise<ExecutionToolRecord> {
  const callId = page + '-' + label
  const input = { ...(!current && { path: page }), steps: [
    { action: 'click' as const, target: { label }, expect: { text: '本次讲评' } },
  ] }
  const view = { source: 'isolated-html-preview', identity: { documentId: page, epoch: 'e', revision: 1, loadId: page } }
  const initial = { ...view, structure: ['上一份讲评'], elements: outcome === 'missing' ? [] : [
    { tag: 'button', role: 'button', text: label, label, editable: false, handle: 'button' },
  ] }
  const receipt = { dispatch: 'dispatched', goal: 'unverified' }
  const result = await executeViewCheck(input, async () => ({ kind: 'read', data: initial }), async () =>
    outcome === 'shown' ? { kind: 'read', data: { ...view, structure: ['本次讲评'],
      elements: [{ tag: 'output', role: 'status', text: '本次讲评', label: '本次讲评', handle: 'result' }],
      actionReceipt: { ...receipt, application: 'applied', observation: 'complete' } } }
      : { kind: 'error', code: 'html-action-observation-failed', message: '未取得动作后画面',
        data: { actionReceipt: { ...receipt, application: outcome, observation: 'failed' } } }, () => null)
  return { callId, providerCallId: callId, requestId: callId, state: 'returned', call: { name: 'view.check', input }, result }
}

it.each(['applied', 'unknown'] as const)('keeps the latest reset without borrowing the preceding feedback (%s)', async outcome => {
  const first = await trial('lesson.html', '提交', 'shown')
  const reset = await trial('lesson.html', '重置', outcome, true)
  const other = await trial('other.html', '提交', 'shown')
  const record = history(first, reset, other)
  const handoff = previousPageTrial(record, 'edit', 'lesson.html')
  expect(handoff).toMatchObject({ callId: reset.callId, evidence: { status: 'unverified', fault: 'dispatched_unverified',
    appliedSteps: outcome === 'applied' ? [0] : [], steps: [{ target: '重置' }] } })
  expect(handoff?.evidence).not.toHaveProperty('visible')
  expect(previousPageTrial(record, 'edit', 'other.html')).toMatchObject({
    callId: other.callId, evidence: { status: 'passed', visible: '本次讲评' },
  })
})

it('distinguishes an unavailable control from a first action missing its resulting frame', async () => {
  const missed = await trial('a.html', '重置', 'missing')
  const sent = await trial('b.html', '重置', 'applied')
  const record = history(missed, sent)
  expect(previousPageTrial(record, 'edit', 'a.html')?.evidence).toMatchObject({
    fault: 'not_dispatched', appliedSteps: [], observationStep: -1, visible: '上一份讲评',
  })
  expect(previousPageTrial(record, 'edit', 'b.html')?.evidence).toMatchObject({
    fault: 'dispatched_unverified', appliedSteps: [0],
  })
})
