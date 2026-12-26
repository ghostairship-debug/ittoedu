import { memo } from 'react'
import { saveFact } from '../../core/tools/modelToolResult'
import { isHtmlActionTool, type ViewCheckReceipt } from '../../core/tools/ViewActionTools'
import type { ExecutionRunRecord } from '../../shared/workbench/execution'
import type { ActionReceiptFacts, PreviewDelta } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'
import { isViewObservationTool } from '../../shared/workbench/viewObservation'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { DismissibleError } from '../ui/DismissibleError'

function observation(result?: ToolResult) {
  if (result?.kind === 'read' || result?.kind === 'error')
    return result.data as { actionReceipt?: ActionReceiptFacts; check?: ViewCheckReceipt } | undefined
}

// An operation associated with a late change does not prove the change was its intended effect.
function actionLabel(receipt?: ActionReceiptFacts) {
  if (!receipt) return '操作结果未验证'
  if (receipt.dispatch !== 'dispatched') return '操作未发出'
  if (receipt.application === 'not_applied') return '操作未生效'
  if (receipt.goal === 'achieved') return '这一步符合预期'
  if (receipt.goal === 'mismatch') return '这一步的结果与预期不符'
  return '操作已发出，结果未验证'
}

export const ExecutionPreviewFacts = memo(function ExecutionPreviewFacts({ run }: { run: ExecutionRunRecord }) {
  const tabs = useWorkspaceMediaSource().workbookTabs?.tabs
  const history = run.previewDeltas
  const last = history?.at(-1)
  if (!history || !last) return null
  // The preview owner assigns a new session for each page, viewport and revision.
  const recent = history.filter(item => item.sessionId === last.sessionId)
  const tab = tabs?.find(item => item.kind === 'document' && item.documentId === last.documentId)
  const binding = run.documentBindings?.[last.documentId]
  const saved = binding?.epoch === last.epoch && binding.savedRevision === last.revision || run.tools.some(tool => {
    const fact = tool.state === 'returned' && saveFact(tool.call.name, tool.result)
    return fact && fact.documentId === last.documentId && fact.epoch === last.epoch && fact.savedRevision === last.revision
  })
  const operation = recent.findLast(item => item.operationId)?.operationId
  let receipt: ActionReceiptFacts | undefined
  let target: string | undefined
  if (operation) for (const tool of run.tools) {
    if (tool.state !== 'returned' || !(isViewObservationTool(tool.call.name) || isHtmlActionTool(tool.call.name))) continue
    const data = observation(tool.result)
    const step = data?.check?.steps.find(item => observation(item.result)?.actionReceipt?.operationId === operation)
    target = step?.target?.label
    receipt = step ? observation(step.result)?.actionReceipt : data?.actionReceipt?.operationId === operation ? data.actionReceipt : undefined
    if (receipt) break
  }
  const error = recent.findLast(item => item.kind === 'error')
  const change = recent.findLast(item => item.kind === 'change')
  const time = (item: PreviewDelta) => new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })
  const name = ({ documentId }: PreviewDelta) => run.documentPaths?.[documentId]?.split(/[\\/]/).pop()
    || tabs?.find(item => item.kind === 'document' && item.documentId === documentId)?.name || '预览'
  return <section aria-label="预览记录" className="execution-timeline__card execution-timeline__preview">
    <div><strong>{name(last)} · 版本 {last.revision}</strong>
      {last.viewport && <> · {last.viewport.width} × {last.viewport.height}</>}
      {' · '}{last.kind === 'closed' ? '观察截至' : '最近观察'} {time(last)}</div>
    <div>{saved ? '此版已保存' : '此版保存未确认'}{tab?.dirty && ' · 当前稿有未保存的修改'} · {target && '“' + target + '”'}{actionLabel(receipt)}</div>
    {error && <DismissibleError key={error.sessionId + ':' + error.at} message={'预览异常 · ' + error.text} dismissLabel="关闭预览异常" />}
    {change && <div>观察到的变化 · {change.text}</div>}
    <details><summary>查看观察记录</summary>
      {history.map((item, index) => <div key={index}>{name(item)} · 版本 {item.revision} · {time(item)} · {item.kind === 'error' && '异常 · '}{item.text}</div>)}
    </details>
  </section>
})
