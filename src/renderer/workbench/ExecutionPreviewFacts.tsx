import { memo } from 'react'
import { saveFact, savedFilePath } from '../../core/tools/modelToolResult'
import { isHtmlActionTool, type ViewCheckReceipt } from '../../core/tools/ViewActionTools'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../shared/workbench/execution'
import type { ActionReceiptFacts, PreviewDelta } from '../../shared/workbench/toolPorts'
import type { ToolResult } from '../../shared/workbench/tools'
import { isViewObservationTool } from '../../shared/workbench/viewObservation'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { DismissibleError } from '../ui/DismissibleError'

function observation(result?: ToolResult) {
  if (result?.kind === 'read' || result?.kind === 'error')
    return result.data as { actionReceipt?: ActionReceiptFacts; check?: ViewCheckReceipt
      identity?: Pick<PreviewDelta, 'documentId' | 'epoch' | 'revision' | 'bindingVersion'> } | undefined
}

// A new page can be written before it has a document session. Its writer
// records the verified preview identity once the saved source is opened.
function writtenPreview(run: ExecutionRunRecord, preview: PreviewDelta) {
  for (const tool of run.tools) {
    if (tool.state !== 'returned' || tool.call.name !== 'file.write' || tool.result?.kind !== 'read') continue
    const path = savedFilePath(tool)
    if (!path) continue
    const { effectiveDraft } = tool.result.data as {
      effectiveDraft?: { callId: string; path: string; status: string; identity?: ExecutionToolRecord['hostExpectedDocument'] }
    }
    const id = effectiveDraft?.identity
    if (!id || effectiveDraft?.status !== 'verified' || effectiveDraft.callId !== tool.callId || effectiveDraft.path !== path
      || id.documentId !== preview.documentId || id.epoch !== preview.epoch || id.revision !== preview.revision) continue
    const file = path.replace(/\\/g, '/'), root = run.input.workspaceRoot?.replace(/\\/g, '/').replace(/\/+$/, '')
    return root && file.startsWith(root + '/') ? file.slice(root.length + 1) : file.split('/').pop()
  }
}

// The next action can return without any late DOM event. Its receipt then
// supersedes the previous action's deltas, but only within this live preview.
function latestAction(run: ExecutionRunRecord, last: PreviewDelta) {
  for (let i = run.tools.length - 1; i >= 0; --i) {
    const tool = run.tools[i]!
    if (tool.state !== 'returned' || !(isViewObservationTool(tool.call.name) || isHtmlActionTool(tool.call.name))) continue
    const data = observation(tool.result)
    const current = data?.identity
    const steps = data?.check?.steps
    if (last.kind !== 'closed' && tool.receiptTime !== undefined && tool.receiptTime >= last.at
      && current?.documentId === last.documentId && current.epoch === last.epoch
      && current.revision === last.revision && current.bindingVersion === last.bindingVersion) {
      const step = steps?.at(-1)
      const receipt = observation(step?.result)?.actionReceipt ?? data?.actionReceipt
      if (receipt?.operationId || step) return { receipt, target: step?.target?.label, at: tool.receiptTime }
    }
    if (!last.operationId) continue
    const match = steps?.find(step => observation(step.result)?.actionReceipt?.operationId === last.operationId)
    if (match) return { receipt: observation(match.result)?.actionReceipt, target: match.target?.label }
    if (data?.actionReceipt?.operationId === last.operationId) return { receipt: data.actionReceipt }
  }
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
  const written = writtenPreview(run, last)
  const action = latestAction(run, last)
  const operation = action ? action.receipt?.operationId : last.operationId
  const error = recent.findLast(item => item.kind === 'error' && item.operationId === operation)
  const change = recent.findLast(item => item.kind === 'change' && item.operationId === operation)
  const time = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
  const name = ({ documentId, sessionId }: PreviewDelta) => sessionId === last.sessionId && written
    || run.documentPaths?.[documentId]?.split(/[\\/]/).pop()
    || tabs?.find(item => item.kind === 'document' && item.documentId === documentId)?.name || '预览'
  return <section aria-label="预览记录" className="execution-timeline__card execution-timeline__preview">
    <div className="execution-timeline__preview-heading"><strong>{name(last)} · 版本 {last.revision}</strong>
      {last.viewport && <span>{last.viewport.width} × {last.viewport.height}</span>}
      <span>{last.kind === 'closed' ? '观察截至' : action?.at !== undefined ? '收到回执' : '最近观察'} {time(action?.at ?? last.at)}</span></div>
    <div>{written ? '预览时已保存' : saved ? '此版已保存' : '此版保存未确认'}{tab?.dirty && ' · 当前稿有未保存的修改'} · {action?.target &&
      <>“<span className="execution-timeline__preview-target" title={action.target}>{action.target}</span>”</>}{actionLabel(action?.receipt)}</div>
    {error && <DismissibleError key={error.sessionId + ':' + error.at} message={'预览异常 · ' + error.text} dismissLabel="关闭预览异常" />}
    {change && <div className="execution-timeline__preview-change">观察到的变化 · {change.text}</div>}
    <details><summary>查看观察记录</summary>
      <div className="execution-timeline__preview-log" tabIndex={0}>
        {[...history].reverse().map((item, index) => <div key={index}>{name(item)} · 版本 {item.revision} · {time(item.at)} · {item.kind === 'error' && '异常 · '}{item.text}</div>)}
      </div>
    </details>
  </section>
})
