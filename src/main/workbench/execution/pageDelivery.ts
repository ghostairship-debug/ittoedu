import type { PageFault, ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
import { previewIssueFacts } from '../../../core/tools/modelToolResult'
import type { PreviewObservationIssue } from '../../../shared/workbench/toolPorts'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { HtmlActionObservation } from '../observation/HtmlActionService'
import type { PageReview } from './htmlCreation'

export interface PageInspection {
  page: PageReview
  source: string
  missing?: string[]
  observations: (ToolResult | undefined)[]
  checked?: ToolResult
}

type Observed = Partial<HtmlActionObservation> & { check?: ViewCheckReceipt }
function read(result?: ToolResult): Observed | undefined {
  return result?.kind === 'read' ? result.data as Observed : undefined
}

function actionOf(result?: ToolResult) {
  if (result?.kind === 'read' || result?.kind === 'error') return (result.data as Observed | undefined)?.actionReceipt
}

export function observedPage(result?: ToolResult) {
  const id = read(result)?.identity
  return id && { documentId: id.documentId, epoch: id.epoch, revision: id.revision }
}

function blockingIssue(issue: PreviewObservationIssue) {
  switch (issue.kind) {
    case 'control-center-covered': return issue.target + ' 中心被 ' + issue.blockedBy + ' 遮挡'
    case 'control-center-hit-other': return issue.target + ' 中心命中另一控件 ' + issue.hitTarget
    case 'image-load-failed': return '图片加载失败：' + issue.target
    case 'clipped-control': return !issue.scrollable && issue.visibleFraction < 0.25
      ? issue.target + ' 严重裁切，仅显示 ' + Math.round(issue.visibleFraction * 100) + '%' : undefined
    case 'runtime-error': return issue.message
  }
}

export function pageVerdict({ page, missing, observations, checked }: PageInspection): {
  status: 'passed' | 'partial' | 'failed'; detail: string; fault?: PageFault; issue?: PreviewObservationIssue; versionChanged?: true
} {
  const frames = observations.map(read)
  const last = read(checked)
  const check = last?.check
  const steps = check?.steps ?? []
  const step = steps.at(-1)
  const action = actionOf(checked) ?? actionOf(step?.result)
  const number = step ? '第 ' + (step.index + 1) + ' 步' : '交互'
  const id = page.identity
  // Each load is independent. Only frames on the action path can contain
  // transient obstructions that a later step resolves.
  const samples = [
    ...frames.map(frame => ({ frame, next: undefined })),
    { frame: read(check?.initial), next: steps[0] },
    ...steps.map((s, i) => ({ frame: read(s.result), next: steps[i + 1] })),
    { frame: last, next: check?.observationStep === undefined ? undefined : steps[check.observationStep + 1] },
  ]
  const all = samples.map(sample => sample.frame)
  const actions = [actionOf(checked), ...frames.map(f => f?.actionReceipt), ...steps.map(s => actionOf(s.result))]
  const stale = (other?: PageReview['identity']) => other && (!id || other.documentId !== id.documentId
    || other.epoch !== id.epoch || other.revision !== id.revision)
  if (all.some(frame => stale(frame?.identity)) || steps.some(s => stale(s.before) || s.expectation?.reason === 'version-changed')) {
    const sent = check?.fault === 'dispatched_unverified' || actions.some(a =>
      a?.trustedInputDispatched ?? (a?.dispatch === 'dispatched' && a.application !== 'not_applied'))
    return { status: 'partial', versionChanged: true, fault: sent ? 'dispatched_unverified' : 'not_dispatched',
      detail: '检查期间页面版本已变，已保留当前稿。' }
  }
  const target = step?.target?.label
  let problem: { issue: PreviewObservationIssue; detail: string } | undefined
  for (const { frame, next } of samples) {
    if (!frame?.identity || frame.readyState && frame.readyState !== 'complete') continue
    const { observationIssues, quickFacts } = previewIssueFacts(frame)
    for (const issue of [...(observationIssues ?? []), ...(quickFacts?.issues ?? [])]) {
      if (issue.kind === 'control-center-covered' || issue.kind === 'control-center-hit-other') {
        // Background controls are allowed behind a modal. A blocked attempt
        // to operate one still has its own covered-element receipt below.
        if (issue.modalBackground) continue
        if (next && (issue.target !== next.target?.label ||
          issue.targetRole && next.target.role && issue.targetRole !== next.target.role)) continue
      }
      const detail = blockingIssue(issue)
      if (!detail) continue
      const size = frame.viewport ?? frame.observationScope?.viewport
      const evidence = { issue, detail: (size ? size.width + '×' + size.height + ' ' : '') + detail + '。' }
      if ('target' in issue && (issue.target === next?.target?.label || issue.target === target))
        return { status: 'failed', fault: 'confirmed_defect', ...evidence }
      problem ??= evidence
    }
  }
  if (actions.some(a => a?.reason === 'covered-element'))
    return { status: 'failed', fault: 'confirmed_defect', detail: '交互目标被遮挡，无法完成操作。' }
  if (action?.application === 'unknown' || action?.dispatch === 'dispatched' && action.observation === 'failed')
    return { status: 'partial', fault: 'dispatched_unverified', detail: number + '的操作结果不明，没有重复执行。' }
  if (problem) return { status: 'failed', fault: 'confirmed_defect', ...problem }
  const fault = all.flatMap(frame => frame?.errors ?? []).find(e => e.level !== 'warning')
  const unresolved = step?.result.kind === 'error' && step.result.code.startsWith('view-check-target-')
    || step?.expectation?.status === 'unverified'
  if (missing?.length || fault || check?.status === 'failed' && !unresolved && (!check.fault || check.fault === 'confirmed_defect'))
    return { status: 'failed', fault: 'confirmed_defect', detail: missing?.length ? '缺少资源：' + missing.join('、')
      : fault ? '运行错误：' + fault.message : number + '未达到预期结果。' } as const
  if (!id || frames.some(frame => !frame?.identity || frame.readyState !== 'complete'))
    return { status: 'partial', detail: '未确认当前版本加载完成。' } as const
  if ((page.steps !== undefined || checked) && check?.status !== 'passed') {
    const why = step?.result.kind === 'error' ? step.result.message
      : step?.expectation?.reason === 'text-not-observed' ? '未匹配预期文字' : '未确认预期结果'
    return { status: 'partial', fault: check?.fault ?? (action?.dispatch === 'dispatched' ? 'dispatched_unverified' : 'not_dispatched'),
      detail: '可先试用。' + number + '未核实，' + why + '。' }
  }
  return { status: 'passed', detail: '网页预览加载成功。' + (check ? '本次交互检查通过。' : '未测试交互。') } as const
}
