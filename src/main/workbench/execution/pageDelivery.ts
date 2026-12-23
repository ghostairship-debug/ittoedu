import type { ViewCheckReceipt } from '../../../core/tools/ViewActionTools'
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

export function observedPage(result?: ToolResult) {
  const id = read(result)?.identity
  return id && { documentId: id.documentId, epoch: id.epoch, revision: id.revision }
}

export function pageVerdict({ page, missing, observations, checked }: PageInspection) {
  const frames = observations.map(read)
  const last = read(checked)
  const check = last?.check
  const step = check?.steps.at(-1)
  const action = last?.actionReceipt
  const number = step ? '第 ' + (step.index + 1) + ' 步' : '交互'
  const id = page.identity
  const all = [...frames, last, read(check?.initial), ...(check?.steps.map(s => read(s.result)) ?? [])]
  if (all.some(frame => frame?.identity && (!id || frame.identity.documentId !== id.documentId
    || frame.identity.epoch !== id.epoch || frame.identity.revision !== id.revision)))
    return { status: 'partial', detail: '检查期间页面版本已变，已保留当前稿。' } as const
  if (action?.application === 'unknown' || action?.dispatch === 'dispatched' && action.observation === 'failed')
    return { status: 'partial', detail: number + '的操作结果不明，没有重复执行。' } as const
  const fault = all.flatMap(frame => frame?.errors ?? []).find(e => e.level !== 'warning')
  if (missing?.length || fault || check?.status === 'failed')
    return { status: 'failed', detail: missing?.length ? '缺少资源：' + missing.join('、')
      : fault ? '运行错误：' + fault.message : number + '未达到预期结果。' } as const
  if (!id || frames.some(frame => !frame?.identity || frame.readyState !== 'complete'))
    return { status: 'partial', detail: '未确认当前版本加载完成。' } as const
  if ((page.steps !== undefined || checked) && check?.status !== 'passed') {
    const why = step?.result.kind === 'error' ? step.result.message
      : step?.expectation?.reason === 'text-not-observed' ? '未匹配预期文字' : '未确认预期结果'
    return { status: 'partial', detail: '可先试用。' + number + '未核实，' + why + '。' } as const
  }
  return { status: 'passed', detail: '网页预览加载成功。' + (check ? '本次交互检查通过。' : '未测试交互。') } as const
}
