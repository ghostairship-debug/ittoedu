// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { buildCreationWorkflow } from '../../src/main/workbench/execution/creationWorkflow'
import { executionCompletionIssues, type SettledExecutionTool } from '../../src/main/workbench/execution/executionOutcome'
import type { CreationCandidate, CreationReviewContext, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'

// The original readonly answer and its unverified gate remain unchanged. This
// tests receipt consumption, not a new review or an upgrade of that old verdict.
const original = JSON.parse(readFileSync(new URL('../fixtures/creationReviewOriginalCandidate20261110.json', import.meta.url), 'utf8')) as {
  provenance: { runId: string }; candidate: CreationCandidate; context: CreationReviewContext
  legacy: { review: CreationReviewIntent; reply: ToolResult; result: ToolResult }
}
const data = (reply: ToolResult) => (reply as { kind: 'read'; data: { jobId: string; snapshot: { jobId: string; runId: string } } }).data
const receipt = (callId: string, name: string, input: unknown, result: ToolResult, sourceRunId: string): SettledExecutionTool => ({
  callId, providerCallId: callId, requestId: 'workflow:receipt-owner', origin: 'host', state: 'returned',
  call: { name, input }, result, sourceRunId,
})

it.each([false, true])('consumes only the original replyNode Job despite an extra inline reply (recovered=%s)', recovered => {
  const originalBefore = JSON.stringify(original), originalRun = original.provenance.runId
  const currentRun = recovered ? 'current-continuation' : originalRun
  const receiptRun = recovered ? 'recovered-result-owner' : originalRun
  const originalJob = data(original.legacy.reply).jobId, otherJob = 'delegate-unrelated-inline-reply'
  const definition = buildCreationWorkflow({ project: original.candidate.project, design: original.context.design,
    units: [{ name: '原比较与建议', task: original.context.task, paths: original.candidate.scopes.map(scope => scope.path),
      review: original.legacy.review }] })
  const record = langGraphHostRecord('.', definition.nodes, currentRun)
  record.workflow!.runtime!.ownerRunId = originalRun
  const checker = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')!
  const gate = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'workflow.review-gate'
    && (node.call.input as { mode?: string }).mode === 'review')!
  Object.assign(record.workflow!.nodes[checker.id]!, { status: 'succeeded', runId: originalRun, callId: 'original-launch',
    resultRunId: receiptRun, resultCallId: 'original-ready-receipt' })
  Object.assign(record.workflow!.nodes[gate.id]!, { status: 'succeeded', runId: currentRun, callId: 'original-gate' })
  const inlineReply = structuredClone(original.legacy.reply)
  data(inlineReply).jobId = otherJob; data(inlineReply).snapshot.jobId = otherJob
  const gateInput = { mode: 'review', candidate: structuredClone(original.candidate), review: structuredClone(original.legacy.review),
    attempt: 0, replyNode: checker.id, reply: inlineReply }
  record.tools = [
    receipt('original-launch', 'workflow.interaction-review', { goal: '检查原候选', sources: [] },
      { kind: 'read', data: { job: originalJob, status: 'preparing' } }, originalRun),
    receipt('other-launch', 'workflow.interaction-review', { goal: '另一独立检查', sources: [] },
      { kind: 'read', data: { job: otherJob, status: 'preparing' } }, currentRun),
    // A flattened continuation can contain the same callId under another run.
    // It cannot substitute for the graph's original resultRunId owner.
    ...(recovered ? [receipt('original-ready-receipt', 'file.read', { source: 'jobs', job: otherJob },
      structuredClone(inlineReply), currentRun)] : []),
    receipt('original-ready-receipt', 'file.read', { source: 'jobs', job: originalJob }, structuredClone(original.legacy.reply), receiptRun),
    receipt('original-gate', 'workflow.review-gate', gateInput, structuredClone(original.legacy.result), currentRun),
  ]
  const before = structuredClone(record)
  expect(executionCompletionIssues(record).filter(issue => issue.job).map(issue => issue.job)).toEqual([otherJob])
  expect(record).toEqual(before)

  const unavailable = structuredClone(record)
  unavailable.tools = unavailable.tools.filter(tool => !(tool.callId === 'original-ready-receipt'
    && (tool as SettledExecutionTool).sourceRunId === receiptRun))
  expect(new Set(executionCompletionIssues(unavailable).flatMap(issue => issue.job ? [issue.job] : [])))
    .toEqual(new Set([originalJob, otherJob]))
  expect(JSON.stringify(original)).toBe(originalBefore)
})
