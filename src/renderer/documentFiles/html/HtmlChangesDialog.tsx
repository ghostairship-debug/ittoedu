import { useLayoutEffect, useRef, useState } from 'react'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import { htmlOriginalChanges, restoreHtmlOriginal, type HtmlOriginalChange } from './htmlOriginalChanges'
import './htmlChangesDialog.css'

type Props = {
  api: DocumentHostAPI
  snapshot: DocumentSnapshot
  path?: string
  source: string
  disabled?: boolean
  onLocate?(address: HtmlSourceAddress): void
  onRestore(source: string): Promise<unknown>
  onClose(): void
}

export function HtmlChangesDialog({ api, snapshot, path, source, disabled, onLocate, onRestore, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, search] = useState('')
  const [rows, show] = useState<HtmlOriginalChange[]>()
  const [error, report] = useState('')
  const [busy, setBusy] = useState(false)
  const { documentId, epoch, revision } = snapshot

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    show(undefined)
    report('')
    let active = true
    async function read() {
      const before = await api.readOriginalHtml?.(documentId, epoch, revision, path)
      if (!active) return
      if (before === undefined) return report('当前撤销记录中没有可对照的网页原文。')
      show(htmlOriginalChanges(before, source))
    }
    void read().catch(reason => { if (active) report(reason instanceof Error ? reason.message : '读取原文失败。') })
    return () => { active = false }
  }, [api, documentId, epoch, revision, path, source])

  async function restore(row: HtmlOriginalChange) {
    setBusy(true)
    report('')
    try { await onRestore(restoreHtmlOriginal(source, row)) }
    catch (reason) { report(reason instanceof Error ? reason.message : '恢复失败，请核对当前稿。') }
    finally { setBusy(false) }
  }

  const result = rows?.filter(row => [row.label, row.before, row.after, row.field].some(value =>
    value.toLowerCase().includes(query.trim().toLowerCase())))
  return <dialog ref={ref} className="html-changes" aria-label="本次修改" onKeyDown={event => event.stopPropagation()} onCancel={onClose}>
    <header><strong>本次修改{path && ' · ' + path}</strong><button type="button" onClick={onClose}>关闭</button></header>
    <p>与撤销记录中此网页的最早版本对照。仅列出可定位的正文和行内位置。关闭文档后不保留这份对照。</p>
    <input type="search" aria-label="查找本次修改" placeholder="查找原文、现文或元素" value={query}
      onChange={event => search(event.target.value)} />
    {error && <p role="alert">{error}</p>}
    {!error && !result && <p role="status">正在读取原文…</p>}
    {result && !result.length && <p role="status">{rows?.length ? '没有匹配的修改。' : '当前没有可单独恢复的文字或位置。'}</p>}
    {result?.map(row => <section key={row.command.target.from + row.field}>
      <small>{row.label || '正文'} · {row.field}</small>
      {onLocate && <button type="button" disabled={busy} onClick={() => { onClose(); onLocate(row.command.target) }}>定位源码</button>}
      <div><span>原来</span>{row.before}</div>
      <button type="button" disabled={busy || disabled} onClick={() => void restore(row)}>
        {row.field === '文字' ? '恢复原文' : '恢复 ' + row.field}
      </button>
      <div><span>现在</span>{row.after}</div>
    </section>)}
  </dialog>
}
