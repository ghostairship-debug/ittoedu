import { committedFact, currentSave, saveFact } from '../../../core/tools/modelToolResult'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { PageReview } from './htmlCreation'
import { draftMetadata, failedImages, framesOf, missingPageResources, pageIdentity, readPageFrame as read, verifyEffectiveDraftIdentity,
  type EffectivePageDraft, type pageDeliveryTimingBreakdown } from './effectivePageDraft'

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

export function inspectPage(page: PageReview, draft: EffectivePageDraft, observations: PageInspection['observations'],
  checked?: ToolResult, requiredViews: 1 | 2 = 1): PageInspection {
  const failures = framesOf(observations, checked).flatMap(failedImages)
  if (draft.status !== 'stale') draft.failedImages = [...new Set(failures)]
  const effectiveDraft = draftMetadata(draft)
  return { page, source: draft.source, missing: effectiveDraft.missing, effectiveDraft,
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

export function pageVerdict({ page, source, effectiveDraft, observations, checked, missing: reported, requiredViews = 1 }: PageInspection) {
  const frames = observations.map(read)
  const last = read(checked)
  const check = last?.check
  const step = check?.steps.at(-1)
  const action = last?.actionReceipt
  const number = step ? '第 ' + (step.index + 1) + ' 步' : '交互'
  const draft = { ...page, source }
  const all = framesOf(observations, checked)
  const missing = missingPageResources(source, [...reported ?? [], ...effectiveDraft?.missing ?? [], ...all.flatMap(failedImages)])
  if (effectiveDraft && (effectiveDraft.status === 'stale' || effectiveDraft.callId !== page.callId
      || verifyEffectiveDraftIdentity(draft, effectiveDraft) === 'stale')
    || observations.some(result => observationChanged(draft, result)) || observationChanged(draft, checked))
    return { status: 'partial', detail: '检查期间页面版本已变，已保留当前稿，结果未验。' } as const
  if (action?.application === 'unknown' || action?.dispatch === 'dispatched' && action.observation === 'failed')
    return { status: 'partial', detail: number + '的操作结果不明，没有重复执行。' } as const
  const fault = all.flatMap(frame => frame?.errors ?? []).find(e => e.level !== 'warning')
  if (missing?.length || fault || check?.status === 'failed')
    return { status: 'failed', detail: missing?.length ? '缺少资源：' + missing.join('、')
      : fault ? '运行错误：' + fault.message : number + '未达到预期结果。' } as const
  if (!pageIdentity(page.identity) || effectiveDraft && (effectiveDraft.status !== 'verified' || !pageIdentity(effectiveDraft.identity))
    || frames.length < requiredViews || frames.some(frame => !pageIdentity(frame?.identity) || frame?.readyState !== 'complete')
    || check?.status === 'passed' && all.some(frame => !pageIdentity(frame?.identity)))
    return { status: 'partial', detail: '未确认当前版本加载完成，已保留当前稿，结果未验。' } as const
  if ((page.steps !== undefined || checked) && check?.status !== 'passed') {
    const why = step?.result.kind === 'error' ? step.result.message
      : step?.expectation?.reason === 'text-not-observed' ? '未匹配预期文字' : '未确认预期结果'
    return { status: 'partial', detail: '可先试用。' + number + '未核实，' + why + '。' } as const
  }
  return { status: 'passed', detail: '网页预览加载成功。' + (check ? '本次交互检查通过。' : '未测试交互。') } as const
}
