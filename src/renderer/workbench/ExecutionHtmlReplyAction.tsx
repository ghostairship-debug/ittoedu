import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppWindow } from 'lucide-react'
import { htmlReplyCandidates, mayContainHtmlReply } from '../../shared/html/htmlReplyCandidates'

export interface HtmlReplyTarget {
  runId: string
  open(runId: string, source: string, replyTitle?: string): Promise<void>
  /** When a response spans text and blobs, never parse one part as the whole response. */
  readWhole?(): Promise<string>
}

type Pages = ReturnType<typeof htmlReplyCandidates>

// This subtitle only distinguishes unnamed tabs. Never use it as a file name.
function choiceTitle(title: string, index: number) {
  if (/[\\/]/.test(title)) return `网页 ${index + 1}`
  const chars = Array.from(title)
  return chars.length > 32 ? chars.slice(0, 20).join('') + '…' + chars.slice(-10).join('') : title
}

/** The transcript remains inert. Only a user click may read past its visible window or open a page. */
export function ExecutionHtmlReplyAction({ target, shown, readMore }: {
  target: HtmlReplyTarget; shown: string; readMore?: () => Promise<string>
}) {
  const deferred = target.readWhole ?? readMore
  const partial = Boolean(deferred)
  const visible = useMemo(() => partial ? undefined : htmlReplyCandidates(shown), [partial, shown])
  const [choices, setChoices] = useState<Pages>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  if (partial ? !mayContainHtmlReply(shown) : !visible?.length) return null

  async function open(source?: string, replyTitle?: string) {
    if (busy) return
    setBusy(true)
    setIssue('')
    try {
      if (!source && deferred) {
        const text = await deferred()
        if (!active.current) return
        const pages = htmlReplyCandidates(text)
        if (!pages.length) throw new Error('完整回复中没有可独立打开的网页。')
        if (pages.length > 1) { setChoices(pages); return }
        source = pages[0].source
      }
      if (source && replyTitle) await target.open(target.runId, source, replyTitle)
      else if (source) await target.open(target.runId, source)
    } catch (error) {
      if (active.current) setIssue(error instanceof Error ? error.message : '未能打开网页，请重试。')
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const pages = visible ?? choices
  return <>
    {pages && pages.length > 1 ? pages.map((page, index) =>
      <button key={index} type="button" className="execution-reply__open-page" disabled={busy}
        onClick={() => void open(page.source, choiceTitle(page.title, index))} title={page.title}>
        <AppWindow size={14} aria-hidden="true" /><span>作为网页打开 · {page.title}</span>
      </button>) : <button type="button" className="execution-reply__open-page" disabled={busy}
      onClick={() => void open(pages?.[0]?.source)} title="将回复中的网页作为独立草稿打开">
      <AppWindow size={14} aria-hidden="true" />{busy ? '正在打开…' : '作为网页打开'}
    </button>}
    <DismissibleError message={issue} onDismiss={() => setIssue('')} />
  </>
}
