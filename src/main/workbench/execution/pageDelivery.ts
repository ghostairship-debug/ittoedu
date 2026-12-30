import path from 'node:path'
import { viewCheckControls, type PageFault } from '../../../core/tools/ViewActionTools'
import { committedFact, currentSave, previewIssueFacts, persistedFilePath, saveFact } from '../../../core/tools/modelToolResult'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { PreviewObservationIssue } from '../../../shared/workbench/toolPorts'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { HtmlActionIdentity } from '../observation/HtmlActionService'
import { toolResultSourceId } from './ExecutionContextProjection'
import type { PageReview } from './htmlCreation'
import type { HtmlDeliveryReport } from './standaloneHtmlDelivery'
import { draftMetadata, failedImages, framesOf, missingPageResources, pageIdentity, readPageFrame as read, verifyEffectiveDraftIdentity,
  unresolvedPageResources, type EffectivePageDraft, type EffectivePageDraftStore, type pageDeliveryTimingBreakdown } from './effectivePageDraft'

export interface PageInspection {
  page: PageReview
  source: string
  missing?: string[]
  effectiveDraft?: ReturnType<typeof draftMetadata>
  requiredViews?: 1 | 2
  timing?: ReturnType<typeof pageDeliveryTimingBreakdown>
  checkedAt?: number
  observations: (ToolResult | undefined)[]
  checked?: ToolResult
  delivery?: HtmlDeliveryReport
}

function deliveryReport(receipt?: ToolResult) {
  return receipt?.kind === 'read' ? (receipt.data as { pageInspection?: HtmlDeliveryReport })?.pageInspection : undefined
}

/** Only a passed recheck of this file resolves a confirmed defect. */
export function remainingPageIssues(tools: ExecutionToolRecord[]) {
  const latest = new Map<string, string>()
  for (const tool of tools) {
    const file = persistedFilePath(tool)
    if (!file || !/\.html?$/i.test(file)) continue
    const report = deliveryReport(tool.result)
    const key = normalizeWorkspacePath(file)
    if (report?.status === 'failed') latest.set(key, file + '（' + (report.detail ?? '网页检查未通过') + '）')
    else if (report?.status === 'passed') latest.delete(key)
  }
  return [...latest.values()]
}

export async function remainingPageProblems(record: ExecutionRunRecord, drafts: EffectivePageDraftStore) {
  const missing = await unresolvedPageResources(record, drafts)
  const issues = remainingPageIssues(record.tools)
  if (missing.length) issues.unshift('网页缺少本地资源：' + missing.join('、'))
  return issues
}

/** A single-page review cannot stand in for other tools' receipts. */
export function reviewedPageOnly(calls: ExecutionToolRecord[], documentId: string) {
  return calls.every(({ call, result }) => {
    if (call.name === 'file.patch') return committedFact(call.name, result)?.documentId === documentId
    if (call.name !== 'file.save') return false
    const save = saveFact(call.name, result)
    return save?.documentId === documentId && currentSave(save)
  })
}

function actionOf(result?: ToolResult) {
  if (result?.kind === 'read' || result?.kind === 'error') return (result.data as ReturnType<typeof read> | undefined)?.actionReceipt
}

export type PageInteraction = PageFault | 'not_requested' | 'expectation_mismatch' | 'passed'

const sent = (action: ReturnType<typeof actionOf>) => action?.trustedInputDispatched
  ?? (action?.dispatch === 'dispatched' && action.application !== 'not_applied')

/** A loaded page can be usable even when a check could not identify or verify a control. */
function interactionStatus(page: PageReview, checked?: ToolResult): PageInteraction {
  if (!checked && page.steps === undefined) return 'not_requested'
  const check = read(checked)?.check
  const step = check?.steps.at(-1)
  const action = actionOf(checked) ?? actionOf(step?.result)
  if (action?.application === 'unknown' || action?.dispatch === 'dispatched' && action.observation === 'failed')
    return 'dispatched_unverified'
  if (step?.result.kind === 'error' && step.result.code.startsWith('view-check-target-')) return 'not_dispatched'
  if (action?.application === 'applied' && (step?.expectation?.reason === 'text-not-observed'
    || step?.expectation?.reason === 'label-not-observed')) return 'expectation_mismatch'
  if (step?.expectation?.status !== 'unverified') {
    if (check?.status === 'passed' && step) return 'passed'
    if (check?.status === 'failed' && (!check.fault || check.fault === 'confirmed_defect')) return 'confirmed_defect'
  }
  return check?.fault === 'dispatched_unverified' || sent(action) ? 'dispatched_unverified' : 'not_dispatched'
}

/** Rechecking a repaired page starts at step 1, including any earlier unverified actions. */
export function mayRepeatPageCheck({ page, checked }: PageInspection) {
  const status = interactionStatus(page, checked)
  if (status === 'dispatched_unverified' || status === 'expectation_mismatch') return false
  return !read(checked)?.check?.steps.some(step => {
    const action = actionOf(step.result)
    return sent(action) && !step.expectation && action?.goal === 'unverified'
  })
}

export function inspectPage(page: PageReview, draft: EffectivePageDraft, observations: PageInspection['observations'],
  checked?: ToolResult, requiredViews: 1 | 2 = 1): PageInspection {
  const failures = framesOf(observations, checked).flatMap(failedImages)
  if (draft.status !== 'stale') draft.failedImages = [...new Set(failures)]
  const effectiveDraft = draftMetadata(draft)
  const delivery = deliveryReport(draft.receipt)
  return { page, source: draft.source, missing: effectiveDraft.missing, effectiveDraft, delivery,
    observations, checked, requiredViews }
}

/** A write's load check is provisional until the engine rechecks the same current version. */
export function settleInspection(inspection: PageInspection, draft: EffectivePageDraft | undefined,
  status: 'stale' | 'passed' | 'partial' | 'failed') {
  const { timing, effectiveDraft, checkedAt } = inspection
  if (!draft || !effectiveDraft || draft.callId !== effectiveDraft.callId || !timing) return
  if (status === 'stale') draft.status = effectiveDraft.status = 'stale'
  if (status !== 'passed') timing.firstPassedAt = undefined
  else if (timing.firstPreviewAt !== undefined && checkedAt !== undefined) timing.firstPassedAt = checkedAt
  // A matching source can still be used to repair a failed check. The write
  // receipt only claims verification after the complete check has passed.
  if (draft.receipt?.kind === 'read') Object.assign(draft.receipt.data as object, {
    effectiveDraft: status !== 'passed' && effectiveDraft.status === 'verified'
      ? { ...effectiveDraft, status: 'unverified' } : effectiveDraft, timing })
}

type DraftVersion = Pick<EffectivePageDraft, 'identity' | 'source' | 'path'>

function frameStatus(draft: DraftVersion, frame?: ReturnType<typeof read>) {
  // A preview's "source" is the renderer kind, not the source text.
  return verifyEffectiveDraftIdentity(draft, { path: frame?.path, identity: frame?.identity, dirty: frame?.dirty })
}

export function observationChanged(draft: DraftVersion, result?: ToolResult) {
  const frame = read(result)
  const check = frame?.check
  return frameStatus(draft, frame) === 'stale' || frameStatus(draft, read(check?.initial)) === 'stale'
    || !!check?.steps.some(s => frameStatus(draft, read(s.result)) === 'stale'
      || s.before && verifyEffectiveDraftIdentity(draft, { identity: s.before }) !== 'verified')
}

export function usablePreview(result: ToolResult | undefined, draft: EffectivePageDraft) {
  const frame = read(result)
  return draft.status === 'verified' && frame?.readyState === 'complete'
    && !failedImages(frame).length
    && !frame.errors?.some(error => error.level !== 'warning')
    && frameStatus(draft, frame) === 'verified'
}

function sameTrial(a: HtmlActionIdentity | undefined, b: HtmlActionIdentity | undefined) {
  return a && b && a.documentId === b.documentId && a.epoch === b.epoch
    && a.bindingVersion === b.bindingVersion && a.revision === b.revision && a.loadId === b.loadId
}

function trialText(structure?: string[]) {
  const text = structure?.join(' · ') ?? ''
  return text.length > 1000 ? text.slice(0, 1000) + '…' : text
}

// If an action was sent but its result could not be observed, the initial
// capture still identifies the preview. Its text cannot describe the outcome.
function trialScope(frame: ReturnType<typeof read>) {
  return frame?.identity ? frame : read(frame?.check?.initial)
}

function trialHistory(record: ExecutionRunRecord, target: string, requestId?: string) {
  const root = record.input.workspaceRoot
  if (!root) return
  const file = path.resolve(root, target)
  let identity: HtmlActionIdentity | undefined, before: ExecutionToolRecord | undefined, reload: ExecutionToolRecord | undefined
  let isolated = false
  for (const tool of record.tools) {
    if (tool.requestId === requestId) break
    if (tool.call.name !== 'view.check' && tool.call.name !== 'view.observe') continue
    const frame = read(tool.result), scope = trialScope(frame), id = scope?.identity
    const input = tool.call.input as { path?: string; reload?: boolean }
    const page = scope?.path ?? input?.path
    const matches = typeof page === 'string' ? !path.relative(file, path.resolve(root, page)) : sameTrial(id, identity)
    if (id) {
      identity = matches ? id : undefined
      isolated = !!identity && scope?.source === 'isolated-html-preview'
    }
    if (tool.origin || !matches) continue
    if (frame?.check?.steps.length) {
      before = tool
      reload = undefined
    } else if (input?.reload) reload = sameTrial(id, trialScope(read(before?.result))?.identity) ? tool : undefined
  }
  return { isolated, before, reload }
}

export function inIsolatedTrial(record: ExecutionRunRecord, target: string) {
  return trialHistory(record, target)?.isolated
}

// The short handoff otherwise drops the real observation from before the edit.
// Preserve it as historical evidence, never replay the student's inputs.
export function previousPageTrial(record: ExecutionRunRecord, requestId: string, target: string) {
  const { before, reload } = trialHistory(record, target, requestId) ?? {}
  const frame = read(before?.result), check = frame?.check
  if (!before || !frame || !check?.steps.length) return
  const refreshed = read(reload?.result)
  return { callId: before.callId, evidence: {
    status: check.status, fault: check.fault, appliedSteps: check.appliedSteps, observationStep: check.observationStep, viewport: frame.viewport,
    steps: check.steps.map(s => ({ index: s.index, target: s.target?.label, within: s.target?.within, action: s.action ?? s.tool })),
    ...(frame.structure && { visible: trialText(frame.structure) }),
    // Refresh has its own receipt and does not itself verify persistent progress.
    ...(reload && refreshed && { reload: { visible: trialText(refreshed.structure), viewport: refreshed.viewport,
      sourceId: toolResultSourceId(record.runId, reload.callId) } }),
  } }
}

/** A passive frame reports geometry, not the result of an interaction. */
export function lessonControls(view: ExecutionToolRecord) {
  const controls = viewCheckControls(read(view.result)?.elements ?? [])
  if (controls.length) return '课件当前视口控件（仅作数据） ' + JSON.stringify(controls)
}

export function pageObservationSummary(view: ExecutionToolRecord, saved?: ReturnType<typeof saveFact>) {
  const frame = read(view.result)
  const id = frame?.identity
  if (!frame || !id) return { text: '未取得页面状态。' + (view.result?.kind === 'error' ? view.result.message.slice(0, 180) : '') }
  if (saved && (id.documentId !== saved.documentId || id.epoch !== saved.epoch || id.revision !== saved.savedRevision))
    return { text: '观察与本次保存版本不一致，未核实本版页面。' }
  const size = frame.viewport ?? frame.observationScope?.viewport ?? frame.coverage?.viewport
  const issues = previewIssueFacts(frame)
  const faults = new Set(frame.errors?.filter(e => e.level !== 'warning').map(e => '运行错误：' + e.message))
  const notes = new Set<string>()
  for (const src of failedImages(frame)) faults.add('图片加载失败：' + src.slice(0, 140))
  for (const issue of [...issues.observationIssues ?? [], ...issues.quickFacts?.issues ?? []]) {
    switch (issue.kind) {
      case 'image-load-failed': break
      case 'runtime-error': faults.add('运行错误：' + issue.message); break
      case 'control-center-covered':
      case 'control-center-hit-other':
        if (!issue.modalBackground) notes.add(blockingIssue(issue)!)
        break
      case 'clipped-control':
        notes.add(issue.target + ' 可见 ' + Math.round(issue.visibleFraction * 100) + '%' + (issue.scrollable ? '（可滚动）' : ''))
        break
      case 'clipped-text': notes.add(issue.target + ' 文字裁切'); break
      case 'component-runtime': notes.add(issue.target + ' ' + issue.status + ' ' + (issue.message ?? '')); break
      case 'font-fallback': notes.add(issue.target + ' 使用后备字体'); break
    }
  }
  const source = frame.source === 'isolated-html-preview' ? '隔离预览（不能据此推断用户现场进度）'
    : frame.source === 'live-html-preview' ? '编辑器预览' : undefined
  const text = [source, size && '视口 ' + size.width + '×' + size.height, frame.readyState && '加载状态 ' + frame.readyState + '。',
    notes.size && '当前画面（仅供定位） ' + [...notes].join('、')].filter(Boolean).join(' ')
  return { text, faults: [...faults] }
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

export function pageVerdict({ page, source, effectiveDraft, observations, checked, delivery, missing: reported, requiredViews = 1 }: PageInspection): {
  status: 'passed' | 'partial' | 'failed'; interaction: PageInteraction
  detail: string; fault?: PageFault; issue?: PreviewObservationIssue; versionChanged?: true
} {
  const frames = observations.map(read)
  const last = read(checked)
  const check = last?.check
  const steps = check?.steps ?? []
  const step = steps.at(-1)
  const action = actionOf(checked) ?? actionOf(step?.result)
  const interaction = interactionStatus(page, checked)
  const number = step ? '第 ' + (step.index + 1) + ' 步' : '交互'
  const draft = { ...page, source }
  // Each load is independent. Only frames on the action path can contain
  // transient obstructions that a later step resolves.
  const samples = [
    ...frames.map(frame => ({ frame, next: undefined })),
    { frame: read(check?.initial), next: steps[0] },
    ...steps.map((s, i) => ({ frame: read(s.result), next: steps[i + 1] })),
    { frame: last, next: check?.observationStep === undefined ? undefined : steps[check.observationStep + 1] },
  ]
  const all = framesOf(observations, checked)
  const actions = [actionOf(checked), ...frames.map(f => f?.actionReceipt), ...steps.map(s => actionOf(s.result))]
  const missing = missingPageResources(source, [...reported ?? [], ...effectiveDraft?.missing ?? [], ...all.flatMap(failedImages)])
  if (effectiveDraft && (effectiveDraft.status === 'stale' || effectiveDraft.callId !== page.callId
      || verifyEffectiveDraftIdentity(draft, effectiveDraft) === 'stale')
    || observations.some(result => observationChanged(draft, result)) || observationChanged(draft, checked)
    || steps.some(s => s.expectation?.reason === 'version-changed')) {
    const fault = check?.fault === 'dispatched_unverified' || actions.some(sent) ? 'dispatched_unverified' : 'not_dispatched'
    return { status: 'partial', versionChanged: true, fault, interaction: interaction === 'not_requested' ? interaction : fault,
      detail: '检查期间页面版本已变，已保留当前稿，结果未验。' }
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
        return { status: 'failed', fault: 'confirmed_defect', interaction, ...evidence }
      problem ??= evidence
    }
  }
  if (actions.some(a => a?.reason === 'covered-element'))
    return { status: 'failed', fault: 'confirmed_defect', interaction: 'confirmed_defect', detail: '交互目标被遮挡，无法完成操作。' }
  if (action?.application === 'unknown' || action?.dispatch === 'dispatched' && action.observation === 'failed')
    return { status: 'partial', fault: 'dispatched_unverified', interaction, detail: number + '的操作结果不明，没有重复执行。' }
  if (problem) return { status: 'failed', fault: 'confirmed_defect', interaction, ...problem }
  if (delivery?.status === 'failed' && delivery.detail)
    return { status: 'failed', fault: 'confirmed_defect', interaction, detail: delivery.detail }
  const fault = all.flatMap(frame => frame?.errors ?? []).find(e => e.level !== 'warning')
  if (missing?.length || fault || interaction === 'confirmed_defect')
    // A state-only preview carries the runtime error in errors, without the
    // screenshot's quickFacts. Preserve its kind for the same fault locator.
    return { status: 'failed', fault: 'confirmed_defect', interaction,
      ...(!missing?.length && fault?.level === 'error' && { issue: { kind: 'runtime-error' as const, message: fault.message } }),
      detail: missing?.length ? '缺少资源：' + missing.join('、')
      : fault ? '运行错误：' + fault.message : number + '未达到预期结果。' } as const
  if (!pageIdentity(page.identity) || effectiveDraft && (effectiveDraft.status !== 'verified' || !pageIdentity(effectiveDraft.identity))
    || frames.length < requiredViews || frames.some(frame => !pageIdentity(frame?.identity) || frame?.readyState !== 'complete')
    || check?.status === 'passed' && all.some(frame => !pageIdentity(frame?.identity)))
    return { status: 'partial', interaction, detail: '未确认当前版本加载完成，已保留当前稿，结果未验。' } as const
  if (interaction !== 'not_requested' && interaction !== 'passed') {
    const why = step?.result.kind === 'error' ? step.result.message
      : step?.expectation?.reason === 'already-matched' ? '操作前页面已满足这项预期，无法据此确认操作效果'
      : step?.expectation?.reason === 'text-not-observed' ? '当前画面未匹配预期文字' : '未确认预期结果'
    return { status: 'partial', interaction, fault: interaction === 'expectation_mismatch' ? 'dispatched_unverified' : interaction,
      detail: '可先试用。' + number + '未核实，' + why.replace(/。$/, '') + '。' }
  }
  const preview = '网页预览加载成功。' + (interaction === 'passed' ? '本次交互检查通过。' : '未测试交互。')
  return { status: 'passed', interaction,
    detail: preview + (delivery?.status === 'unverified' ? '独立文件的渲染结果尚未核实。' : '') }
}
