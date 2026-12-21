import { committedFact, contentApplyFact, currentSave, saveFact } from '../../../core/tools/modelToolResult'
import type { ContentApplyDiagnostic } from '../../../core/contentApply/planning/types'
import type { ViewCheckInput, ViewCheckReceipt, ViewCheckStepResult } from '../../../core/tools/ViewActionTools'
import { workflowTaskIdentity, type WorkflowPlan } from '../../../core/tools/WorkflowIntent'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ObservationResult, SaveReceipt } from '../../../shared/workbench/toolPorts'
import type { ToolResult } from '../../../shared/workbench/tools'

type ReadResult = Extract<ToolResult, { kind: 'read' }>
type ReviewFrame = { tool: ExecutionToolRecord; result: ReadResult; step: number }
type ReviewEvidence = { frames: ReviewFrame[]; failures: string[]; complete: boolean }
type PlaybackCheck = { available: boolean; mode?: 'reveal' | 'entry'; input?: ViewCheckInput }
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

function collectRoute(evidence: ReviewEvidence, failedFrames: Set<ReviewFrame>, tool: ExecutionToolRecord | undefined,
  suggestion: PlaybackCheck, saved: SaveReceipt, kind: 'reveal' | 'choice'): void {
  const input = suggestion.input, page = input && 'path' in input ? input.path : kind === 'choice' ? '选择反馈' : '作者导航'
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
      if (step === failed) failedFrames.add(same ?? frame)
    }
    if (!frame || step === failed) {
      const detail = input.steps[step.index] ? reportStep(input.steps[step.index]!, step, frame) : '第 ' + (step.index + 1) + ' 步缺少预期'
      evidence.failures.push(page + ' · ' + detail)
    }
  }
  if (check.steps.length < input.steps.length)
    evidence.failures.push(page + ' · 第 ' + (last.index + 2) + ' 步起未执行')
}

/** Select already captured route evidence from the completed high-level Slides delivery. */
export function completedSlideReviewEvidence(record: ExecutionRunRecord): ReviewEvidence | undefined {
  const state = record.workflow
  if (state?.status !== 'completed' || state.definition.schemaVersion !== 2) return
  const assemblies = state.definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'project.apply'
    && node.call.input && typeof node.call.input === 'object' && 'pagesFrom' in node.call.input)
  if (assemblies.length !== 1) return
  const assembly = assemblies[0]!
  if (assembly.kind !== 'tool') return
  const applyTool = returnedTool(record, assembly.id, 'project.apply')
  const apply = contentApplyFact('project.apply', applyTool?.result)
  const commit = committedFact('project.apply', applyTool?.result)
  if (applyTool?.result?.kind !== 'read' || apply?.commit !== 'committed' || !commit || apply.usability === 'unusable') return
  const assembled = applyTool.call.input as { project: string; firstPage: string; pagesFrom: string }
  const taskId = assembly.id.slice(0, -':slides'.length)
  const creation = returnedTool(record, taskId + ':create-slides', 'file.write')
    ?? returnedTool(record, taskId + ':create-slides', 'file.create') // persisted workflows
  const data = applyTool.result.data as { targets?: unknown[]; pageDiagnostics?: (ContentApplyDiagnostic & { path: string })[];
    playbackChecks?: Record<'reveal' | 'choice', PlaybackCheck> }
  if (!data.targets?.length || !data.playbackChecks) return
  const declared = record.tools.some(tool => {
    if (tool.call.name !== 'workflow' || tool.notInvokedReason || tool.result?.kind === 'error') return false
    const command = tool.call.input as { action?: string; plan?: WorkflowPlan } | null
    return (command?.action === 'start' || command?.action === 'revise') && command.plan?.tasks?.some(task => {
      const output = task.output, slides = output?.slides
      if (!output || !slides?.save || workflowTaskIdentity(task.name) !== taskId
        || output.path.replace(/\\/g, '/') !== assembled.pagesFrom) return false
      if ('project' in slides) return slides.project === assembled.project
      if (creation?.result?.kind !== 'read') return false
      const opened = creation.result.data as { target?: string; course?: { surfaces?: { path: string }[] } }
      return opened.target === assembled.project && opened.course?.surfaces?.[0]?.path === assembled.firstPage
    })
  })
  if (!declared) return
  const saveTool = returnedTool(record, taskId + ':save-slides', 'file.save')
  const saved = saveFact('file.save', saveTool?.result)
  if (!saved || !currentSave(saved) || !saved.epoch || saved.documentId !== commit.documentId || saved.savedRevision !== commit.revision
    || (saveTool?.call.input as { target?: string } | null)?.target !== assembled.project) return
  const evidence: ReviewEvidence = { frames: [], failures: [], complete: false }, failedFrames = new Set<ReviewFrame>()
  const located = (data.pageDiagnostics ?? []).filter(issue => issue.level === 'error')
  const issues = new Set([...located.map(issue => issue.path + ' · ' + issue.message),
    ...apply.diagnostics.filter(issue => issue.level === 'error' && !located.some(page => page.message === issue.message && page.code === issue.code))
      .map(issue => (issue.file ?? assembled.pagesFrom) + ' · ' + issue.message)])
  evidence.failures.push(...[...issues].slice(0, 4).map(message => message.length <= 350 ? message : message.slice(0, 349) + '…'))
  if (issues.size > 4) evidence.failures.push('另有 ' + (issues.size - 4) + ' 条装配错误，见原装配回执。')
  for (const kind of ['reveal', 'choice'] as const) {
    const suggestion = data.playbackChecks[kind]
    if (suggestion?.available === false) continue
    if (!suggestion) return
    collectRoute(evidence, failedFrames, returnedTool(record, taskId + ':check-' + kind, 'view.check'), suggestion, saved, kind)
  }
  if (!evidence.frames.length && !evidence.failures.length) return
  // When both routes fail, keep both failure pictures and one successful comparison in playback order.
  if (evidence.frames.length > 3) {
    const matched = evidence.frames.filter(frame => !failedFrames.has(frame))
    const comparison = matched.find(frame => showsContent((frame.tool.call.input as ViewCheckInput).steps[frame.step]?.expect)) ?? matched[0]
    evidence.frames = evidence.frames.filter(frame => frame === comparison || failedFrames.has(frame))
  }
  evidence.complete = evidence.frames.length > 0 && !evidence.failures.length
  return evidence
}
