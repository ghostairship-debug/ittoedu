import { memo } from 'react'
import { previewFacts } from '../../core/tools/executionDisplay'
import type { ExecutionRunRecord } from '../../shared/workbench/execution'
import type { ExecutionRunDisplay } from '../../shared/workbench/executionDesktop'
import type { ActionReceiptFacts, PreviewDelta } from '../../shared/workbench/toolPorts'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { DismissibleError } from '../ui/DismissibleError'

// An operation associated with a late change does not prove the change was its intended effect.
function actionLabel(receipt?: Pick<ActionReceiptFacts, 'dispatch' | 'application' | 'goal'>) {
  if (!receipt) return '操作结果未验证'
  if (receipt.dispatch !== 'dispatched') return '操作未发出'
  if (receipt.application === 'not_applied') return '操作未生效'
  if (receipt.goal === 'achieved') return '这一步符合预期'
  if (receipt.goal === 'mismatch') return '这一步的结果与预期不符'
  return '操作已发出，结果未验证'
}

export const ExecutionPreviewFacts = memo(function ExecutionPreviewFacts({ run }: { run: ExecutionRunRecord | ExecutionRunDisplay }) {
  const tabs = useWorkspaceMediaSource().workbookTabs?.tabs
  const history = run.previewDeltas
  const last = history?.at(-1)
  if (!history || !last) return null
  // The preview owner assigns a new session for each page, viewport and revision.
  const recent = history.filter(item => item.sessionId === last.sessionId)
  const tab = tabs?.find(item => item.kind === 'document' && item.documentId === last.documentId)
  const { saved, written, exported, action } = 'messages' in run ? previewFacts(run, last) : run.preview ?? {}
  const operation = action ? action.receipt?.operationId : last.operationId
  const error = recent.findLast(item => item.kind === 'error' && item.operationId === operation)
  const change = recent.findLast(item => item.kind === 'change' && item.operationId === operation)
  const time = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
  const heading = ({ documentId, sessionId, revision }: PreviewDelta) => {
    if (sessionId === last.sessionId && exported) return `${exported.name} · 导出页`
    const name = sessionId === last.sessionId && written || run.documentPaths?.[documentId]?.split(/[\\/]/).pop()
      || tabs?.find(item => item.kind === 'document' && item.documentId === documentId)?.name || '预览'
    return `${name} · 版本 ${revision}`
  }
  const status = exported ? `已从源稿版本 ${exported.sourceRevision} 导出`
    : written ? '预览时已保存' : saved ? '此版已保存' : '此版保存未确认'
  return <section aria-label="预览记录" className="execution-timeline__card execution-timeline__preview">
    <div className="execution-timeline__preview-heading"><strong>{heading(last)}</strong>
      {last.viewport && <span>{last.viewport.width} × {last.viewport.height}</span>}
      <span>{last.kind === 'closed' ? '观察截至' : action?.at !== undefined ? '收到回执' : '最近观察'} {time(action?.at ?? last.at)}</span></div>
    <div>{status}{tab?.dirty && ' · 当前稿有未保存的修改'} · {action?.target &&
      <>“<span className="execution-timeline__preview-target" title={action.target}>{action.target}</span>”</>}{actionLabel(action?.receipt)}</div>
    {error && <DismissibleError key={error.sessionId + ':' + error.at} message={'预览异常 · ' + error.text} dismissLabel="关闭预览异常" />}
    {change && <div className="execution-timeline__preview-change">观察到的变化 · {change.text}</div>}
    <details><summary>查看观察记录</summary>
      <div className="execution-timeline__preview-log" tabIndex={0}>
        {[...history].reverse().map((item, index) => <div key={index}>{heading(item)} · {time(item.at)} · {item.kind === 'error' && '异常 · '}{item.text}</div>)}
      </div>
    </details>
  </section>
})
