import { useEffect, useState } from 'react'
import { DismissibleError } from '../ui/DismissibleError'
import type { ConversationRecord } from '../../shared/workbench/conversations'
import type { ElementChangeView, ExecutionDesktopAPI } from '../../shared/workbench/executionDesktop'

/** Same host operation as the floating card, bound to the visible user turn. */
export function GlxTurnUndo({ api, conversation, busy }: {
  api: ExecutionDesktopAPI; conversation: ConversationRecord; busy: boolean
}) {
  const last = conversation.messages.at(-1)
  const submissionId = conversation.messages.findLast(message => message.role === 'user')?.messageId
  const [view, setView] = useState<ElementChangeView & { stale?: boolean }>()
  const [writing, setWriting] = useState(false)
  const [notice, setNotice] = useState<{ submissionId: string; message: string }>()
  useEffect(() => {
    if (!submissionId || !api.elementChange || conversation.element || busy || writing) return
    let live = true
    void api.elementChange(submissionId).then(change => {
      if (live) setView(change)
    }, () => { if (live) setView(undefined) })
    return () => { live = false }
  }, [submissionId, last?.messageId, api, conversation.element, busy, writing])
  useEffect(() => {
    if (!view?.epoch || view.submissionId !== submissionId || view.state === 'none' || view.state === 'pending') return
    return window.desktopAPI?.documents?.subscribe?.(event => {
      if (event.type === 'closed') {
        if (event.epoch === view.epoch) setView(undefined)
        return
      }
      // The host plans against the live draft on click. Invalidate once, without
      // reading the whole GLX project again on every edit.
      if (event.type === 'state' || writing || view.stale) return
      const head = event.type === 'changed' ? event.snapshot : event.head
      if (head.epoch === view.epoch && head.revision > (view.revision ?? -1)) {
        setNotice(undefined)
        setView(current => current === view ? { ...view, stale: true } : current)
      }
    })
  }, [submissionId, view, writing])
  if (!submissionId || !api.revertElement || conversation.element) return null
  const message = notice?.submissionId === submissionId ? notice.message : undefined
  if (!view || view.submissionId !== submissionId || view.state === 'none' || view.state === 'pending')
    return <DismissibleError message={message} onDismiss={() => setNotice(undefined)} />
  const redo = view.state === 'undone'
  const apply = async () => {
    setWriting(true)
    setNotice(undefined)
    try {
      const result = await api.revertElement!({ submissionId, direction: redo ? 'redo' : 'undo' })
      if (result.status === 'applied') setView(result.change)
      else setNotice({ submissionId, message: result.status === 'unavailable'
        ? result.message : '保留后续修改，跳过 ' + result.fields.join('、') })
    } catch { setNotice({ submissionId, message: '尚未确认写入结果，请先核对当前稿。' }) }
    finally { setWriting(false) }
  }
  return <div className="execution-timeline__card" aria-label="本次工程修改">
    <button type="button" disabled={busy || writing || (!!view.unavailable && !view.stale)} onClick={() => void apply()}>
      {redo ? '重做这次 AI 修改' : '撤回这次 AI 修改'}
    </button>
    <span role="status">{view.stale ? '工程已更新，点击时会重新核对并保留后续修改。'
      : message || view.unavailable || view.fields.filter(name => name.startsWith('跳过 ')).join('、')}</span>
    <details><summary>{view.stale ? '上次核对的字段' : '涉及的字段'}</summary>{view.fields.join('、')}</details>
  </div>
}
