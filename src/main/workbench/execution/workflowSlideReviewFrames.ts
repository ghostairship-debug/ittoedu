import { currentSave, saveFact } from '../../../core/tools/modelToolResult'
import type { ViewCheckInput, ViewCheckReceipt, ViewCheckStepResult } from '../../../core/tools/ViewActionTools'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ObservationResult, SaveReceipt } from '../../../shared/workbench/toolPorts'
import type { ToolResult } from '../../../shared/workbench/tools'

type ReadResult = Extract<ToolResult, { kind: 'read' }>
type ReviewFrame = { tool: ExecutionToolRecord; result: ReadResult; step: number }
type ReviewEvidence = { frames: ReviewFrame[]; failures: string[]; complete: boolean }
const showsContent = (expect: ViewCheckInput['steps'][number]['expect']) =>
  expect && ('label' in expect || 'text' in expect || 'stateId' in expect)

function returnedTool(record: ExecutionRunRecord, nodeId: string, name: string): ExecutionToolRecord | undefined {
  const node = record.workflow?.nodes[nodeId]
  if (!node || node.status !== 'succeeded' && !(name === 'view.check' && node.status === 'failed')
    || node.runId !== record.runId || (node.resultRunId ?? node.runId) !== record.runId) return
  return record.tools.find(tool => tool.callId === (node.resultCallId ?? node.callId) && tool.call.name === name
    && tool.origin === 'host' && tool.state === 'returned' && !tool.notInvokedReason)
}

function actionFrame(tool: ExecutionToolRecord, check: ViewCheckReceipt, step: ViewCheckStepResult, saved: SaveReceipt): ReviewFrame | undefined {
  const result = step.result.kind === 'read' && step.result.images?.length ? step.result : check.observationStep === step.index ? tool.result : undefined
  if (result?.kind !== 'read') return
  const observation = result.data as Partial<ObservationResult> | null
  const identity = observation?.identity, declared = result.images?.[0]
  if (identity?.documentId === saved.documentId && identity.epoch === saved.epoch && identity.revision === saved.savedRevision
    && identity.locationId && observation?.actionReceipt?.application === 'applied' && observation.actionReceipt.observation === 'complete'
    && declared?.source === 'observation' && declared.mimeType === 'image/png' && declared.resourceId === observation.image?.resourceId)
    return { tool, result, step: step.index }
}

function reportStep(input: ViewCheckInput['steps'][number], step: ViewCheckStepResult, frame?: ReviewFrame): string {
  const expected = input.expect, observed = frame?.result.data as ObservationResult | undefined
  const location = (id: string, state?: string | null) => state === undefined ? id : id + ' / ' + (state ?? '基础状态')
  const wanted = expected && ('label' in expected ? expected.label : 'text' in expected ? expected.text : location(expected.locationId, expected.stateId))
  const status = expected && 'role' in expected && expected.role === 'status'
    ? observed?.elements?.find(element => element.role === 'status') : undefined
  const actual = observed && expected && 'locationId' in expected
    ? location(observed.identity.locationId, observed.identity.stateId) : status?.text || status?.label || (observed && step.expectation?.actual)
  const reason = step.result.kind === 'error' ? step.result.message : !observed ? '未取得与保存版本对应的动作后画面'
    : actual ? '实见“' + actual + '”' : step.expectation?.status === 'mismatch' ? '对应目标未匹配' : '预期结果未确认'
  return '第 ' + (step.index + 1) + ' 步' + ('label' in input.target ? '“' + input.target.label + '”' : '')
    + (wanted ? '，预期“' + wanted + '”' : '') + '，' + reason
}

function collectRoute(evidence: ReviewEvidence, tool: ExecutionToolRecord,
  input: ViewCheckInput, saved: SaveReceipt, page: string): void {
  const check = tool?.result?.kind === 'read' ? (tool.result.data as { check?: ViewCheckReceipt } | null)?.check : undefined
  if (!input || !tool || !check?.steps.length) {
    const reason = tool?.observationFailure?.message ?? (tool?.result?.kind === 'error' ? tool.result.message
      : check?.initial?.kind === 'error' ? check.initial.message : '未取得动作后观察')
    evidence.failures.push(page + ' · 第 1 步未确认。' + reason)
    return
  }
  if (tool.observationFailure) evidence.failures.push(page + ' · ' + tool.observationFailure.message)
  // The check owner supplies matched/mismatch. Keep the failed step together with the preceding feedback that actually worked.
  const last = check.steps.at(-1)!
  const failed = check.status === 'passed' ? undefined : last
  const matched = check.steps.filter(step => step !== failed && step.expectation?.status === 'matched')
  const representative = matched.findLast(step => showsContent(input.steps[step.index]?.expect)) ?? matched.at(-1)
  const selected = [representative, failed]
  for (const step of selected) {
    if (!step) continue
    const frame = actionFrame(tool, check, step, saved)
    if (frame) {
      const same = evidence.frames.find(previous => (previous.result.data as ObservationResult).image.resourceId === (frame.result.data as ObservationResult).image.resourceId)
      if (!same) evidence.frames.push(frame)
    }
    if (!frame || step === failed) {
      const detail = input.steps[step.index] ? reportStep(input.steps[step.index]!, step, frame) : '第 ' + (step.index + 1) + ' 步缺少预期'
      evidence.failures.push(page + ' · ' + detail)
    }
  }
  if (check.steps.length < input.steps.length)
    evidence.failures.push(page + ' · 第 ' + (last.index + 2) + ' 步起未执行')
}

/** Use only the actual delivery:play actions and the revision saved by the same graph. */
export function completedSlideReviewEvidence(record: ExecutionRunRecord): ReviewEvidence | undefined {
  const state = record.workflow
  if (state?.status !== 'completed' || state.definition.schemaVersion !== 2) return
  const gate = returnedTool(record, 'delivery:gate', 'workflow.review-gate')
  const play = returnedTool(record, 'delivery:play', 'view.check')
  const saved = saveFact('file.save', returnedTool(record, 'delivery:save', 'file.save')?.result)
  if (!gate || !play || !saved || !currentSave(saved) || !saved.epoch) return
  const { entryCheck } = gate.call.input as { entryCheck?: { path: string } }
  const input = play.call.input as ViewCheckInput
  if (!entryCheck || !input.steps?.length || input.purpose !== 'required') return
  const evidence: ReviewEvidence = { frames: [], failures: [], complete: false }
  collectRoute(evidence, play, input, saved, entryCheck.path)
  if (!evidence.frames.length && !evidence.failures.length) return
  evidence.complete = evidence.frames.length > 0 && !evidence.failures.length
  return evidence
}
