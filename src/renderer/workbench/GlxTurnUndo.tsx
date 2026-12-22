import { useEffect, useState } from 'react'
import type { ConversationRecord } from '../../shared/workbench/conversations'
import type { ElementChangeView, ExecutionDesktopAPI } from '../../shared/workbench/executionDesktop'

/** Same host operation as the floating card, bound to the visible user turn. */
export function GlxTurnUndo({ api, conversation, busy }: {
  api: ExecutionDesktopAPI; conversation: ConversationRecord; busy: boolean
}) {
  const last = conversation.messages.at(-1)
  const submissionId = conversation.messages.findLast(message => message.role === 'user')?.messageId
  const [view, setView] = useState<ElementChangeView>()
  const [writing, setWriting] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!submissionId || !api.elementChange || conversation.element || busy || writing) return
    let live = true
    void api.elementChange(submissionId).then(change => {
      if (live) setView(change)
    }, () => { if (live) setView(undefined) })
    return () => { live = false }
  }, [submissionId, last?.messageId, api, conversation.element, busy, writing])
  useEffect(() => setNotice(''), [submissionId])
  if (!view || !submissionId || view.submissionId !== submissionId || !api.revertElement
    || view.state === 'none' || view.state === 'pending') return null
  const redo = view.state === 'undone'
  const apply = async () => {
    setWriting(true)
    setNotice('')
    try {
      const result = await api.revertElement!({ submissionId, direction: redo ? 'redo' : 'undo' })
      if (result.status === 'applied') setView(result.change)
      else setNotice(result.status === 'unavailable' ? result.message : '保留后续修改，跳过 ' + result.fields.join('、'))
    } catch { setNotice('尚未确认写入结果，请先核对当前稿。') }
    finally { setWriting(false) }
  }
  return <div className="execution-timeline__card" aria-label="本次工程修改">
    <button type="button" disabled={busy || writing || !!view.unavailable} onClick={() => void apply()}>
      {redo ? '重做这次 AI 修改' : '撤回这次 AI 修改'}
    </button>
    <span role="status">{notice || view.unavailable || view.fields.filter(name => name.startsWith('跳过 ')).join('、')}</span>
    <details><summary>涉及的字段</summary>{view.fields.join('、')}</details>
  </div>
}
