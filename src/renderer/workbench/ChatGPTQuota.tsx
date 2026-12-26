import { useEffect, useRef, useState } from 'react'
import { ChevronDown, RefreshCw } from 'lucide-react'
import type { ExecutionConnectionView } from '../../shared/workbench/executionSettings'
import type { ChatGPTUsage, ExecutionSettingsAPI } from '../../shared/workbench/executionSettingsDesktop'
import { useDismissableDetails } from '../ui/useDismissableDetails'
import { chatGPTAccountLabel, remainingPercent, usageResetLabel, usageWindowLabel } from './chatGPTAccounts'
import './chatGPTQuota.css'

/** Mounted for one connection revision. Keep the last successful reading during a refresh. */
export function ChatGPTQuota({ account, query, lastEndedRun }: {
  account: ExecutionConnectionView
  query: NonNullable<ExecutionSettingsAPI['chatGPTUsage']>
  lastEndedRun?: string
}) {
  const { id, revision } = account.connection
  const details = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(details)
  const [reading, setReading] = useState<ChatGPTUsage & { updatedAt: Date }>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(0)

  useEffect(() => {
    let disposed = false, pending = false, lastStarted = 0
    async function refresh() {
      if (document.hidden || pending) return
      pending = true
      lastStarted = Date.now()
      setBusy(true)
      try {
        const usage = await query(id, revision)
        if (disposed) return
        setReading({ ...usage, updatedAt: new Date() })
        setFailed(false)
      } catch {
        if (!disposed) setFailed(true)
      } finally {
        pending = false
        if (!disposed) setBusy(false)
      }
    }
    const resume = () => { if (Date.now() - lastStarted > 5000) void refresh() }
    void refresh()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [query, id, revision, lastEndedRun, manual])

  const windows = reading?.windows.map(({ seconds, usedPercent, resetsAt }) => ({
    label: usageWindowLabel(seconds), remaining: remainingPercent(usedPercent),
    reset: resetsAt && usageResetLabel(resetsAt),
  }))
  return <details className="chat-quota" ref={details}>
    <summary title="查看 ChatGPT 剩余额度和重置时间">
      <span>{failed ? (reading ? '上次剩余' : '额度暂不可用') : reading ? '剩余' : '查询额度…'}</span>
      {windows?.map(({ label, remaining }) => <span key={label}>
        {label} <b data-low={remaining <= 10}>{remaining}%</b>
      </span>)}
      <ChevronDown size={13} />
    </summary>
    <div className="chat-quota__panel">
      <strong>ChatGPT 剩余额度</strong>
      <small>{chatGPTAccountLabel(account)}</small>
      {windows?.map(({ label, remaining, reset }) => <div key={label} className="chat-quota__window">
        <div>{label}<b data-low={remaining <= 10}>{remaining}%</b></div>
        <progress aria-label={label + '剩余额度'} max={100} value={remaining} data-low={remaining <= 10} />
        {reset && <small>{reset}</small>}
      </div>)}
      {failed && <span role="status">{reading ? '刷新失败，显示上次查询结果。' : '暂时无法获取额度，请稍后重试。'}</span>}
      <div className="chat-quota__actions">
        <small>{reading && reading.updatedAt.toLocaleTimeString('zh-CN') + ' 更新'}</small>
        <button type="button" disabled={busy} onClick={() => setManual(n => n + 1)}>
          <RefreshCw size={13} />{busy ? '正在刷新' : '刷新额度'}
        </button>
      </div>
    </div>
  </details>
}
